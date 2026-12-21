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
}

export type ExpertTurnWatchAction =
  | { kind: 'continue' }
  | { kind: 'pending'; outcome: ExpertTurnOutcome }
  | { kind: 'resumed' }
  | { kind: 'finish'; outcome: ExpertTurnOutcome };

export function createExpertTurnWatch(): ExpertTurnWatchState {
  return { pending: null };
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
      return { state: { pending: null }, action: { kind: 'resumed' } };
    }
    return { state, action: { kind: 'continue' } };
  }
  if (frame.type === 'hitl_required') {
    return {
      state: { pending: null },
      action: {
        kind: 'finish',
        outcome: { hitlPaused: true, failed: false, errorMessage: null },
      },
    };
  }
  if (frame.type === 'done') {
    if (frame.team_member_continuing === true) {
      return { state: { pending: null }, action: { kind: 'continue' } };
    }
    if (frame.hitl_paused === true) {
      return {
        state: { pending: null },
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
      return { state: { pending: outcome }, action: { kind: 'pending', outcome } };
    }
    return { state: { pending: null }, action: { kind: 'finish', outcome } };
  }
  if (frame.type === 'error') {
    const outcome: ExpertTurnOutcome = {
      hitlPaused: false,
      failed: true,
      errorMessage: typeof frame.message === 'string' ? frame.message : null,
    };
    if (options.awaitTurnEnd) {
      return { state: { pending: outcome }, action: { kind: 'pending', outcome } };
    }
    return { state: { pending: null }, action: { kind: 'finish', outcome } };
  }
  if (frame.type === 'turn.ended') {
    return {
      state: { pending: null },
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
        state: { pending: null },
        action: { kind: 'finish', outcome: state.pending },
      };
    }
    if (!options.send && frame.active !== true) {
      return {
        state,
        action: {
          kind: 'finish',
          outcome: { hitlPaused: false, failed: false, inactive: true, errorMessage: null },
        },
      };
    }
    return { state, action: { kind: 'continue' } };
  }
  return { state, action: { kind: 'continue' } };
}
