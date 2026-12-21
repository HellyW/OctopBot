/**
 * Main-chat continuous conversation (alpha.64, refined alpha.65).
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

import { isCorrectionMessage, isFollowUpMessage } from './main-chat';

export type FollowUpKind = 'correction' | 'supplement' | 'fragment' | 'independent';

/**
 * Supplement leads: the message adds to the previous thought rather
 * than starting a new one. Narrow on purpose — a false positive pins
 * a new topic to the wrong conversation. "补充" alone is excluded
 * (补充协议… is a topic, not a supplement); 补充一下/再补充 are
 * already corrections via isCorrectionMessage.
 */
const SUPPLEMENT_LEAD =
  /^(还有[，,、：:]|还有一个|还有一点|还有就是|另外[，,、]|另外再|对了[，,、：:]|顺便|顺带|再加(上|一|个|点)|加上|同时再|以及再|补充一句|补一句|再说一句|多说一句|追加|忘说了|忘了说|差点忘了|and also\b|also[，,]|oh and\b|one more thing\b|plus[，,])/i;

/**
 * Constraint leads (alpha.65): the message narrows the previous task
 * (budget / must / must-not / remember) instead of naming a new one.
 * Standing alone these read as fragments of an instruction the expert
 * already has, so they fold/pin like supplements. Deliberately verb-
 * or limit-led: a noun-led "预算怎么做" is a question, not a limit.
 */
const CONSTRAINT_LEAD =
  /^(记得|别忘了|注意[，,、：:]|要注意|最好|尽量|必须|一定要|不要|不能|别(订|买|选|用|去)|只看|只查|只订|只选|限定|优先|预算(控制|在|是|不超过|上限)|时间上|地点上|人数上|口味上|make sure\b|remember to\b|preferably\b|budget (is|under|within)\b|no more than\b)/i;

/**
 * Sequential / conditional leads (alpha.65): next step of the same
 * plan, or a condition on it. "然后呢" alone is a follow-up (below);
 * "然后订回程" continues the itinerary being built.
 */
const SEQUENTIAL_LEAD =
  /^(然后|接着|之后|再然后|最后再|最后[，,、]|那就|这样的话|所以[，,、]|如果|要是|万一|then\b|after that\b|if so\b)/i;

/**
 * Anaphoric leads (alpha.65): points at the previous exchange
 * (这个/那个/它/上面/刚才那个) and says something about it. Only when
 * short — a long message starting with 这个 is usually self-contained
 * ("这个方案的优缺点是什么" asks fresh, though routing context still
 * prefers the context expert for it).
 */
const ANAPHORIC_LEAD = /^(这个|那个|它|上面(那个|的)?|刚才那个|前面那个|这条|那条)/;
export const ANAPHORIC_MAX_CHARS = 28;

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
  // Pure follow-ups (继续 / 然后呢 / 这个呢) carry no topic of their
  // own; they can only mean the previous exchange.
  if (isFollowUpMessage(trimmed)) return 'supplement';
  if (SUPPLEMENT_LEAD.test(trimmed)) return 'supplement';
  if (CONSTRAINT_LEAD.test(trimmed)) return 'supplement';
  if (SEQUENTIAL_LEAD.test(trimmed)) return 'supplement';
  if (ANAPHORIC_LEAD.test(trimmed) && trimmed.length <= ANAPHORIC_MAX_CHARS) {
    return 'supplement';
  }
  return 'independent';
}

export interface BurstContext {
  text: string;
  hasAttachments: boolean;
  /** Phase of the most recent in-flight task, if any. */
  prevPhase: 'routing' | 'waiting' | 'running' | null;
  /** Milliseconds since the previous message was sent. */
  msSincePrevSend: number | null;
  /** Text of the previous message, when known (fragment tightening). */
  prevText?: string | null;
  /** How many messages already folded into the previous task. */
  foldCount?: number;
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
 * Fold cap (alpha.65): past this many folded fragments the merged
 * instruction stops being coherent; further supplements pin as their
 * own turn on the same conversation instead of growing one mega-text.
 */
export const BURST_MAX_FOLDS = 8;

/**
 * A complete question is a new thought, not a sentence fragment —
 * "股票呢？" seconds after a weather ask must dispatch (routing
 * context may still prefer the context expert), not fold into the
 * weather instruction. Anaphoric follow-ups (这个呢) are supplements
 * by kind and never reach this guard.
 */
const COMPLETE_QUESTION = /[？?]$|(什么|怎么|为什么|多少|哪(个|里|儿)?|吗|呢[？?]?)$/;
/**
 * A complete command starts its own task even when short and fast:
 * "查一下股票" / "订一张票" / "帮我翻译" are instructions, not the
 * tail of the previous sentence.
 */
const COMPLETE_COMMAND =
  /^(帮我|请帮|查一下|查下|搜一下|写(一|个|篇)?|做(一|个)?|订(一|张|个)?|买(一|个|张)?|翻译|总结|整理|生成|画(一|个|张)?|播放|打开|关闭|提醒我|告诉我|book\b|write\b|search\b|translate\b)/i;

export function looksLikeCompleteMessage(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (COMPLETE_COMMAND.test(trimmed) && trimmed.length >= 4) return true;
  return COMPLETE_QUESTION.test(trimmed) && trimmed.length >= 3;
}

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
    !looksLikeCompleteMessage(trimmed) &&
    ((since <= BURST_FRAGMENT_WINDOW_MS && trimmed.length <= BURST_FRAGMENT_MAX_CHARS) ||
      (since <= BURST_INSTANT_WINDOW_MS && trimmed.length <= BURST_INSTANT_MAX_CHARS));
  const effective: FollowUpKind = isFragment ? 'fragment' : kind;

  if (context.prevPhase === 'routing') {
    // Nothing has reached an expert yet: folding is safe and strictly
    // better than a second classification race — until the fold cap,
    // past which a supplement becomes its own (pinned) turn.
    if (effective !== 'independent') {
      if ((context.foldCount ?? 0) >= BURST_MAX_FOLDS && effective !== 'correction') {
        return { action: 'pin', kind: effective };
      }
      return { action: 'fold', kind: effective };
    }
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

export interface BurstFold {
  text: string;
  kind: FollowUpKind;
}

/**
 * Merge folded burst messages into the forwarded instruction
 * (alpha.65). Fragments are the tail of the same sentence and join
 * naturally; supplements/corrections are labelled so the expert
 * applies them over the original where they conflict. Before this,
 * every fold was labelled, so "帮我查一下" + fragment
 * "明天的天气" reached the expert as a correction of itself.
 */
export function mergeBurstText(original: string, folds: readonly BurstFold[]): string {
  if (folds.length === 0) return original;
  let head = original.trim();
  const labelled: string[] = [];
  for (const fold of folds) {
    const text = fold.text.trim();
    if (!text) continue;
    if (fold.kind === 'fragment') {
      head = /[，。；：、,.!?！？]$/.test(head) ? `${head}${text}` : `${head} ${text}`;
    } else {
      labelled.push(`${text}`);
    }
  }
  if (labelled.length === 0) return head;
  return `${head}\n\n${labelled.join('\n')}\n（以上改正/补充优先于原文冲突之处。）`;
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
