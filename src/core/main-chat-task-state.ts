/**
 * Main-chat task state — one source of truth (alpha.70).
 *
 * A routed task's entry status is the only fact. The capsule, the
 * avatar, the task board and the reply bubble all derive from the
 * entries; none of them keeps a parallel guess. Before this, four
 * states coexisted — activeRoutes phases, entry status, the chat
 * reducer's busy flag, and the capsule stabilizer — and they could
 * disagree: the capsule showed 回复完成 while the expert conversation
 * was still processing and no reply had landed in the main chat.
 *
 * The other half is when a task may settle at all. The server counts
 * a turn as busy until `turn.ended`; `done` arrives before the turn
 * is released, and `done {team_member_continuing: true}` means a team
 * member is still working. Settling on `done` (plus a 1.5s grace)
 * closed the socket, marked the entry done with an empty/partial
 * reply, and stranded the real answer in the expert thread. Now a
 * routed turn settles only on `turn.ended`, on HITL pause, or on a
 * `turn_status` probe proving the server turn inactive.
 */

import type { MainChatEntry } from './main-chat';

export interface MainTaskFlags {
  /** A task is still being classified (no expert thread yet). */
  routing: boolean;
  /** A task is assigned: waiting on its conversation lock, or running. */
  executing: boolean;
}

/** Capsule/avatar flags derived from entry status alone. */
export function deriveMainTaskFlags(entries: readonly MainChatEntry[]): MainTaskFlags {
  let routing = false;
  let executing = false;
  for (const entry of entries) {
    if (entry.status === 'routing' || (entry.status === 'waiting' && !entry.threadId)) {
      routing = true;
    } else if (entry.status === 'running' || (entry.status === 'waiting' && !!entry.threadId)) {
      executing = true;
    }
  }
  return { routing, executing };
}

export interface ExpertTurnOutcome {
  hitlPaused: boolean;
  failed: boolean;
  errorMessage: string | null;
  inactive?: boolean;
  /** Settled by an inactive probe, not turn.ended: stored history is
   * the arbiter — if it still says running, the entry stays running. */
  probedInactive?: boolean;
}

export interface ExpertTurnWatchState {
  /**
   * A terminal-looking frame (`done` / `error`) arrived but the server
   * turn is not proven released yet. The outcome is held until
   * `turn.ended` or an inactive `turn_status` probe confirms it;
   * fresh activity (token/tool frames) cancels it — that `done` was
   * a sub-turn boundary, not the end.
   */
  pending: ExpertTurnOutcome | null;
  /** Any activity frame seen: an inactive probe after this proves the
   * turn ended even when done/turn.ended never arrived (alpha.78). */
  sawActivity: boolean;
}

export type ExpertTurnWatchAction =
  | { kind: 'continue' }
  | { kind: 'pending'; outcome: ExpertTurnOutcome }
  | { kind: 'resumed' }
  | { kind: 'finish'; outcome: ExpertTurnOutcome };

export function createExpertTurnWatch(): ExpertTurnWatchState {
  return { pending: null, sawActivity: false };
}

interface WatchFrame {
  type: string;
  hitl_paused?: unknown;
  team_member_continuing?: unknown;
  failed?: unknown;
  active?: unknown;
  message?: unknown;
}

const ACTIVITY_FRAMES = new Set([
  'token',
  'reasoning',
  'tool_call_chunk',
  'tool_result',
  'state_update',
  'attachment',
  'turn.started',
  'turn.resumed',
]);

/**
 * One frame through the expert-turn watch. Pure: the caller owns the
 * socket, the probe timer and text collection.
 *
 * - `done {team_member_continuing: true}` never settles: a team
 *   member is still working on the expert thread.
 * - `done` / `error` with `awaitTurnEnd` become pending, not final.
 *   Errors are always followed by `done`; the held failure survives it.
 * - Activity after a pending outcome resumes the watch.
 * - `turn.ended` is the server's release: always final.
 * - `turn_status` inactive proves release for a pending outcome;
 *   active keeps waiting (caller re-probes). In watch mode an
 *   inactive status with nothing pending means already finished.
 */
export function advanceExpertTurnWatch(
  state: ExpertTurnWatchState,
  frame: WatchFrame,
  options: { awaitTurnEnd: boolean; send: boolean },
): { state: ExpertTurnWatchState; action: ExpertTurnWatchAction } {
  if (ACTIVITY_FRAMES.has(frame.type)) {
    if (state.pending) {
      return { state: { pending: null, sawActivity: true }, action: { kind: 'resumed' } };
    }
    return { state: { ...state, sawActivity: true }, action: { kind: 'continue' } };
  }
  if (frame.type === 'hitl_required') {
    return {
      state: { pending: null, sawActivity: state.sawActivity },
      action: {
        kind: 'finish',
        outcome: { hitlPaused: true, failed: false, errorMessage: null },
      },
    };
  }
  if (frame.type === 'done') {
    if (frame.team_member_continuing === true) {
      // Alpha.78: continuing used to clear pending and wait for frames
      // that may never come on this thread (the member finishes on its
      // own), stranding the entry in 处理中 forever. Hold it pending:
      // activity resumes, turn.ended finishes, and the turn_status
      // probe settles it once the server turn is truly inactive —
      // stored-history reconcile then supplies the complete reply.
      const outcome: ExpertTurnOutcome = state.pending ?? {
        hitlPaused: false,
        failed: false,
        errorMessage: null,
      };
      if (options.awaitTurnEnd) {
        return {
          state: { pending: outcome, sawActivity: true },
          action: { kind: 'pending', outcome },
        };
      }
      return { state: { pending: null, sawActivity: true }, action: { kind: 'continue' } };
    }
    if (frame.hitl_paused === true) {
      return {
        state: { pending: null, sawActivity: state.sawActivity },
        action: {
          kind: 'finish',
          outcome: { hitlPaused: true, failed: false, errorMessage: null },
        },
      };
    }
    // Errors are always followed by done: keep the held failure.
    const outcome: ExpertTurnOutcome = state.pending ?? {
      hitlPaused: false,
      failed: false,
      errorMessage: null,
    };
    if (options.awaitTurnEnd) {
      return {
        state: { pending: outcome, sawActivity: true },
        action: { kind: 'pending', outcome },
      };
    }
    return {
      state: { pending: null, sawActivity: state.sawActivity },
      action: { kind: 'finish', outcome },
    };
  }
  if (frame.type === 'error') {
    const outcome: ExpertTurnOutcome = {
      hitlPaused: false,
      failed: true,
      errorMessage: typeof frame.message === 'string' ? frame.message : null,
    };
    if (options.awaitTurnEnd) {
      return {
        state: { pending: outcome, sawActivity: true },
        action: { kind: 'pending', outcome },
      };
    }
    return {
      state: { pending: null, sawActivity: state.sawActivity },
      action: { kind: 'finish', outcome },
    };
  }
  if (frame.type === 'turn.ended') {
    return {
      state: { pending: null, sawActivity: state.sawActivity },
      action: {
        kind: 'finish',
        outcome: {
          hitlPaused: frame.hitl_paused === true,
          failed: state.pending ? state.pending.failed : frame.failed === true,
          errorMessage: state.pending?.errorMessage ?? null,
        },
      },
    };
  }
  if (frame.type === 'turn_status') {
    if (state.pending) {
      if (frame.active === true) {
        return { state, action: { kind: 'continue' } };
      }
      return {
        state: { pending: null, sawActivity: state.sawActivity },
        action: { kind: 'finish', outcome: { ...state.pending, probedInactive: true } },
      };
    }
    if (frame.active !== true && state.sawActivity && options.awaitTurnEnd) {
      // Activity happened, then the server says inactive, but no
      // done/turn.ended ever landed: the turn is over. Settle now;
      // history reconcile decides running-vs-done and the full text.
      return {
        state,
        action: {
          kind: 'finish',
          outcome: {
            hitlPaused: false,
            failed: false,
            inactive: !options.send,
            probedInactive: true,
            errorMessage: null,
          },
        },
      };
    }
    if (!options.send && frame.active !== true) {
      return {
        state,
        action: {
          kind: 'finish',
          outcome: {
            hitlPaused: false,
            failed: false,
            inactive: true,
            probedInactive: true,
            errorMessage: null,
          },
        },
      };
    }
    return { state, action: { kind: 'continue' } };
  }
  return { state, action: { kind: 'continue' } };
}

/** Frames for another thread on the same agent socket must never
 * settle, resume, or pollute this turn (alpha.78). Absent thread_id
 * is this thread (older servers omit it). */
export function frameBelongsToThread(frame: { thread_id?: unknown }, threadId: string): boolean {
  return typeof frame.thread_id !== 'string' || !frame.thread_id || frame.thread_id === threadId;
}

/**
 * The complete reply: stored history wins when it carries more than
 * the streamed tokens (missed frames, team wrap-up, reconnect gaps);
 * streamed text wins when storage is shorter/different (device
 * protocol stripping, history not yet projected).
 */
export function chooseCompleteReply(streamed: string, stored: string): string {
  const a = streamed.trim();
  const b = stored.trim();
  if (!b) return streamed;
  if (!a) return stored;
  if (b.length >= a.length) return stored;
  return streamed;
}

export interface StoredAnswerRow {
  role: string;
  status?: string;
  content: readonly { type: string; text?: string }[];
}

/**
 * Stored answer for one exchange: assistant text after the newest
 * user row matching this message, stopping at the next user row so
 * a reused thread never leaks later exchanges into this reply.
 */
export function extractStoredAnswer(
  messages: readonly StoredAnswerRow[],
  userText: string,
): { found: boolean; text: string; failed: boolean } {
  const firstLine = userText.split('\n')[0]?.trim() ?? '';
  const rowText = (row: StoredAnswerRow): string =>
    row.content
      .filter(block => block.type === 'text' && typeof block.text === 'string')
      .map(block => block.text as string)
      .join('');
  let userAt = -1;
  messages.forEach((message, index) => {
    if (message.role !== 'user') return;
    const text = rowText(message).trim();
    if (text === userText.trim() || (firstLine && text.startsWith(firstLine))) {
      userAt = index;
    }
  });
  if (userAt < 0) return { found: false, text: '', failed: false };
  const answers: string[] = [];
  let failed = false;
  for (const message of messages.slice(userAt + 1)) {
    if (message.role === 'user') break;
    if (message.status === 'error') failed = true;
    if (message.role === 'assistant') {
      const text = rowText(message);
      if (text) answers.push(text);
    }
  }
  return { found: true, text: answers.join('\n'), failed: failed && answers.length === 0 };
}
