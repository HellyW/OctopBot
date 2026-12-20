/**
 * Main-chat self-healing diagnosis — pure logic, no side effects.
 *
 * The main chat serializes routed exchanges behind a handful of flags
 * (`turnOpen` / `held` in the message queue, plus the screen's `busy` /
 * `routing`). Each flag is normally cleared by a frame or a settle path;
 * when that frame never arrives (socket dropped mid-turn, routing turn
 * died silently) the flag strands every later message behind a finished
 * conversation. This module decides, from a snapshot of those flags and
 * the transcript entries, which flags are provably stale and may be
 * released. It only *diagnoses*: the caller applies the releases through
 * the existing queue actions / state setters.
 *
 * The bias is strictly conservative — never kill live work:
 * - any non-terminal entry (`routing` / `waiting` / `running`, or an
 *   unknown status from a newer build) blocks the turn/busy releases;
 * - an active route (a routed turn the caller still tracks) blocks
 *   every release, whatever the entries say;
 * - time-based releases need the full timeout to have elapsed since the
 *   last observed activity; a missing or future timestamp (clock skew)
 *   never counts as elapsed, except where the flag is already provably
 *   orphaned (all entries terminal, no active route).
 */

export interface MainChatHealthInput {
  /** Transcript entries, oldest first; only the status is consulted. */
  entries: readonly { status: string }[];
  /** Queue: the server still counts a turn open on the main thread. */
  turnOpen: boolean;
  /** Queue: sends are parked after a delivery failure. */
  held: boolean;
  /** Screen: a routed reply is (believed to be) streaming. */
  busy: boolean;
  /** Screen: a message is (believed to be) being classified. */
  routing: boolean;
  /**
   * The caller still tracks a live routed turn (socket / pending-routed
   * record). While true, nothing here may release anything: the entries
   * may simply not have caught up with the turn yet.
   */
  hasActiveRoute: boolean;
  /** Epoch ms now (injected so the diagnosis stays pure/testable). */
  now: number;
  /**
   * Epoch ms of the last observed main-chat activity (frame, send, route
   * progress). Absent when the caller has never recorded one.
   */
  lastActivityAt?: number;
  /**
   * Drafts parked in the queue. Informational for the diagnosis (a held
   * queue with drafts is stranding real messages); it never bypasses the
   * terminal-entry requirement for releasing the hold.
   */
  queuedCount?: number;
}

export interface MainChatHealthDiagnosis {
  /** `turnOpen` is stale: dispatch the queue's turn-settled release. */
  releaseTurn: boolean;
  /** `held` is stale: lift the failure hold so queued drafts can drain. */
  releaseHeld: boolean;
  /** `busy` is stale: clear the streaming flag. */
  resetBusy: boolean;
  /** `routing` never settled: fail the classification and fall back. */
  failRouting: boolean;
  /** One human-readable reason per flag set above, in flag order. */
  reasons: string[];
}

/** A failure hold with nothing live behind it lifts after this silence. */
export const HELD_RELEASE_AFTER_MS = 60_000;
/** Classification with no route and no progress for this long is dead. */
export const ROUTING_FAIL_AFTER_MS = 120_000;

/**
 * Terminal exchange statuses (`MainChatEntryStatus` in `main-chat.ts`):
 * the exchange finished, one way or the other, and will never move
 * again. Anything else — `routing`, `waiting`, `running`, or a status
 * this build does not know — counts as live.
 */
export function isTerminalEntryStatus(status: string): boolean {
  return status === 'done' || status === 'failed';
}

export function diagnoseMainChatHealth(input: MainChatHealthInput): MainChatHealthDiagnosis {
  const { entries, turnOpen, held, busy, routing, hasActiveRoute, now, lastActivityAt } = input;
  const queuedCount = input.queuedCount ?? 0;

  // Vacuously true for an empty transcript: no exchange exists that any
  // of these flags could still be describing.
  const allTerminal = entries.every(entry => isTerminalEntryStatus(entry.status));
  // An exchange already forwarded (or accepted and waiting its turn) is
  // real work in progress; a lone `routing` entry is not — it is exactly
  // the thing a routing timeout exists to fail.
  const hasWaitingOrRunning = entries.some(
    entry => entry.status === 'waiting' || entry.status === 'running',
  );
  const hasUnknownStatus = entries.some(
    entry =>
      !isTerminalEntryStatus(entry.status) &&
      entry.status !== 'routing' &&
      entry.status !== 'waiting' &&
      entry.status !== 'running',
  );
  // Elapsed silence, or null when it cannot be established. A future
  // timestamp (clock skew, restored snapshot) yields a negative age and
  // must not read as "timed out".
  const silentForMs =
    lastActivityAt !== undefined && Number.isFinite(lastActivityAt) ? now - lastActivityAt : null;

  const reasons: string[] = [];

  // The turn flag only ever describes the routed exchange; once every
  // exchange is terminal (or none exists) and no route is tracked, the
  // `turn.ended` it waits for is never coming.
  const releaseTurn = turnOpen && allTerminal && !hasActiveRoute;
  if (releaseTurn) {
    reasons.push('turnOpen with no live exchange and no active route');
  }

  // A hold parks the queue after a delivery failure. Lift it only when
  // nothing is live behind it AND either the failure is a minute old
  // (reconnect had its chance) or there is no activity record at all
  // while every exchange is already terminal (restored stale state).
  // Queued drafts never shortcut this: releasing into a live exchange
  // would fire them at a thread that is still busy.
  const releaseHeld =
    held &&
    allTerminal &&
    !hasActiveRoute &&
    (silentForMs === null || silentForMs > HELD_RELEASE_AFTER_MS);
  if (releaseHeld) {
    reasons.push(
      queuedCount > 0
        ? `held with ${queuedCount} queued draft(s) and no live exchange`
        : 'held with no live exchange',
    );
  }

  const resetBusy = busy && allTerminal && !hasActiveRoute;
  if (resetBusy) {
    reasons.push('busy with no live exchange and no active route');
  }

  // Classification is dead when no route materialised and nothing has
  // progressed for the full timeout. Waiting/running entries mean real
  // work exists that routing state may still belong to, and an unknown
  // status means a newer build's lifecycle — neither may be failed from
  // here. With no activity record, only an already-orphaned flag (all
  // entries terminal) may fail; a `routing` entry of unknown age gets
  // the benefit of the doubt.
  const failRouting =
    routing &&
    !hasActiveRoute &&
    !hasWaitingOrRunning &&
    !hasUnknownStatus &&
    (silentForMs !== null ? silentForMs > ROUTING_FAIL_AFTER_MS : allTerminal);
  if (failRouting) {
    reasons.push('routing produced no route within the timeout');
  }

  return { releaseTurn, releaseHeld, resetBusy, failRouting, reasons };
}
