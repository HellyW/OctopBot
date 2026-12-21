/**
 * Main-chat continuous conversation (alpha.64).
 *
 * Wilson sends messages in bursts — fragment, supplement, correction,
 * next thought — and every one must land correctly. Before this module
 * each burst message classified independently and raced the others:
 * a supplement phrased without explicit correction language routed
 * fresh (possibly to another expert), and same-conversation tasks
 * took the thread lock in classification-completion order, not send
 * order, so an expert could receive "补充预算 5000" before the task
 * it supplements.
 *
 * The continuity model has three rules:
 *
 * 1. Fold while unforwarded. A correction / supplement / burst
 *    fragment that arrives while the previous message is still being
 *    classified folds into that message — one coherent instruction
 *    reaches one expert, no extra classification, no split context.
 * 2. Pin while busy. A correction / supplement that arrives after
 *    forwarding pins to the same expert conversation and queues on
 *    its turn lock; it never re-classifies into a different context.
 * 3. Send order is execution order. Tasks classify in parallel, but
 *    a task may only enqueue on its conversation lock after every
 *    earlier-sent task has enqueued (or settled). Independent tasks
 *    on different conversations still run in parallel — the gate
 *    releases at enqueue time, not at completion.
 *
 * A genuinely independent new task is never folded or pinned: it
 * dispatches in parallel exactly as before (alpha.45).
 */

import { isCorrectionMessage } from './main-chat';

export type FollowUpKind = 'correction' | 'supplement' | 'fragment' | 'independent';

/**
 * Supplement leads: the message adds to the previous thought rather
 * than starting a new one. Narrow on purpose — a false positive pins
 * a new topic to the wrong conversation. "补充" alone is excluded
 * (补充协议… is a topic, not a supplement); 补充一下/再补充 are
 * already corrections via isCorrectionMessage.
 */
const SUPPLEMENT_LEAD =
  /^(还有[，,、：:]|还有一个|还有一点|还有就是|另外再|对了[，,、：:]|顺便|再加(上|一|个|点)|加上|同时再|以及再|补充一句|多说一句|忘说了|忘了说|差点忘了|and also\b|also,|oh and\b|one more thing\b)/i;

/** Explicit topic switches are independent even when phrased as additions. */
const NEW_TOPIC_LEAD =
  /^(另外一个问题|另一个问题|换个话题|换一个话题|新问题|新任务|再问一个|问个别的|separately\b|another question\b|new topic\b)/i;

/**
 * Classify how a message relates to the immediately previous one.
 * `fragment` is timing-dependent and decided by decideBurstFold; this
 * function only reads the text.
 */
export function followUpKind(text: string): FollowUpKind {
  const trimmed = text.trim();
  if (!trimmed) return 'independent';
  if (NEW_TOPIC_LEAD.test(trimmed)) return 'independent';
  if (isCorrectionMessage(trimmed)) return 'correction';
  if (SUPPLEMENT_LEAD.test(trimmed)) return 'supplement';
  return 'independent';
}

export interface BurstContext {
  text: string;
  hasAttachments: boolean;
  /** Phase of the most recent in-flight task, if any. */
  prevPhase: 'routing' | 'waiting' | 'running' | null;
  /** Milliseconds since the previous message was sent. */
  msSincePrevSend: number | null;
}

export type BurstDecision =
  /** Fold into the still-classifying previous message. */
  | { action: 'fold'; kind: FollowUpKind }
  /** Forward pinned to the busy expert conversation (lock-queued). */
  | { action: 'pin'; kind: FollowUpKind }
  /** Dispatch as its own task (parallel). */
  | { action: 'dispatch'; kind: FollowUpKind };

/** A short message this soon after the previous send reads as a fragment. */
export const BURST_FRAGMENT_WINDOW_MS = 4_000;
export const BURST_FRAGMENT_MAX_CHARS = 24;
/** Even a longer continuation folds if it lands almost instantly. */
export const BURST_INSTANT_WINDOW_MS = 1_500;
export const BURST_INSTANT_MAX_CHARS = 36;

/**
 * Decide where a burst message goes. Attachments never fold (their
 * workspace paths belong to a specific expert) and never pin to a
 * different expert; the caller applies that constraint.
 */
export function decideBurst(context: BurstContext): BurstDecision {
  const kind = followUpKind(context.text);
  if (context.hasAttachments || context.prevPhase === null) {
    return { action: 'dispatch', kind };
  }
  const trimmed = context.text.trim();
  const since = context.msSincePrevSend ?? Number.POSITIVE_INFINITY;
  const isFragment =
    kind === 'independent' &&
    ((since <= BURST_FRAGMENT_WINDOW_MS && trimmed.length <= BURST_FRAGMENT_MAX_CHARS) ||
      (since <= BURST_INSTANT_WINDOW_MS && trimmed.length <= BURST_INSTANT_MAX_CHARS));
  const effective: FollowUpKind = isFragment ? 'fragment' : kind;

  if (context.prevPhase === 'routing') {
    // Nothing has reached an expert yet: folding is always safe and
    // strictly better than a second classification race.
    if (effective !== 'independent') return { action: 'fold', kind: effective };
    return { action: 'dispatch', kind: effective };
  }
  // Previous task already forwarded (waiting on its lock or running):
  // corrections and supplements belong to that conversation. Fragments
  // do not pin — by the time the expert is running, a short new
  // message is as likely a new thought, and continuity routing
  // already prefers the context expert for it.
  if (effective === 'correction' || effective === 'supplement') {
    return { action: 'pin', kind: effective };
  }
  return { action: 'dispatch', kind: effective };
}

/**
 * Send-order gate. Every dispatched task takes a sequence number at
 * send time and calls `markRouted` once it has enqueued on its
 * conversation lock (or settled without enqueueing). `waitTurn`
 * resolves when every earlier sequence has marked — so same-thread
 * lock acquisition happens in send order even though classification
 * races. A timeout keeps one stuck classification (route-choice
 * alert, new-expert prompt) from head-of-line blocking the burst.
 */
export class SendOrderGate {
  private nextSeq = 0;
  private routed = new Set<number>();
  private prunedBelow = 0;
  private waiters = new Map<number, (() => void)[]>();

  /** Sequence number for a newly sent task (monotonic per screen). */
  takeSeq(): number {
    this.nextSeq += 1;
    return this.nextSeq;
  }

  /** This task enqueued on its lock or settled; later tasks may pass. */
  markRouted(seq: number): void {
    if (this.routed.has(seq)) return;
    this.routed.add(seq);
    for (const [waitingSeq, resolvers] of this.waiters) {
      if (this.earlierAllRouted(waitingSeq)) {
        this.waiters.delete(waitingSeq);
        resolvers.forEach(resolve => resolve());
      }
    }
    // Bound memory: sequences below every waiter are never checked again.
    if (this.routed.size > 200) {
      const floor = this.waiters.size > 0 ? Math.min(...this.waiters.keys()) : this.nextSeq;
      for (const done of this.routed) {
        if (done < floor) this.routed.delete(done);
      }
      this.prunedBelow = Math.max(this.prunedBelow, floor - 1);
    }
  }

  private earlierAllRouted(seq: number): boolean {
    for (let earlier = this.prunedBelow + 1; earlier < seq; earlier += 1) {
      if (!this.routed.has(earlier)) return false;
    }
    return true;
  }

  /**
   * Wait until all earlier-sent tasks have routed. Resolves true when
   * the order guarantee held, false on timeout (caller proceeds —
   * a late task beats a stuck burst).
   */
  waitTurn(seq: number, timeoutMs = 10_000): Promise<boolean> {
    if (seq <= 1 || this.earlierAllRouted(seq)) return Promise.resolve(true);
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      const resolvers = this.waiters.get(seq) ?? [];
      resolvers.push(() => {
        clearTimeout(timer);
        resolve(true);
      });
      this.waiters.set(seq, resolvers);
    });
  }
}
