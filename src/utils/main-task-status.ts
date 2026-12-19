/**
 * The main chat's current task, decomposed Muse-style into visible
 * steps: assign an expert, the expert works, the reply lands. One
 * main-chat message is one routed task (the client does not split a
 * message across experts), so the steps describe that task's stage —
 * plus the queue behind it — rather than invented subtasks.
 */

export type MainTaskStepState = 'done' | 'active' | 'waiting' | 'pending';

export interface MainTaskStatus {
  /** Show the status card at all (idle with an empty queue hides it). */
  visible: boolean;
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
  const active = routing || busy || waiting;
  return {
    visible: active || queued > 0 || held,
    assign: routing ? 'active' : active ? 'done' : 'pending',
    execute: waiting ? 'waiting' : busy ? 'active' : 'pending',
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
