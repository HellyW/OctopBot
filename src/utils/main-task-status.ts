/**
 * The main chat's current task, decomposed Muse-style into visible
 * steps: assign an expert, the expert works, the reply lands. One
 * main-chat message is one routed task (the client does not split a
 * message across experts), so the steps describe that task's stage —
 * plus the queue behind it — rather than invented subtasks.
 */

export type MainTaskStepState = 'done' | 'active' | 'waiting' | 'pending';

export type MainTaskPhase = 'assign' | 'execute' | 'waiting' | 'queued' | 'held' | null;

export interface MainTaskStatus {
  /** Show the status card at all (idle with an empty queue hides it). */
  visible: boolean;
  /** The one current stage; exactly one step is active/waiting. */
  phase: MainTaskPhase;
  assign: MainTaskStepState;
  execute: MainTaskStepState;
  finish: MainTaskStepState;
  queued: number;
  /** The queue is held after a failure; the next task needs a retry. */
  held: boolean;
}

export function mainTaskStatus(input: {
  routing: boolean;
  busy: boolean;
  waiting: boolean;
  queued: number;
  held: boolean;
}): MainTaskStatus {
  const { routing, busy, waiting, queued, held } = input;
  // Single-loading state machine, strict precedence: routing and busy
  // can overlap for a beat while the routed turn starts, and showing
  // two spinners (assign + execute) read as two unrelated loadings.
  // Exactly one stage is current: assign → execute (or waiting) → done.
  const phase: MainTaskPhase = routing
    ? 'assign'
    : waiting
      ? 'waiting'
      : busy
        ? 'execute'
        : held
          ? 'held'
          : queued > 0
            ? 'queued'
            : null;
  return {
    visible: phase !== null,
    phase,
    assign:
      phase === 'assign'
        ? 'active'
        : phase === 'execute' || phase === 'waiting'
          ? 'done'
          : 'pending',
    execute: phase === 'waiting' ? 'waiting' : phase === 'execute' ? 'active' : 'pending',
    finish: 'pending',
    queued,
    held,
  };
}

/** Elapsed label for the running task: 12s, 1:05, 12:30. */
export function taskElapsedLabel(startedAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}
