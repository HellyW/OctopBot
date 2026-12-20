/**
 * The main chat's current task, decomposed Muse-style into visible
 * steps: assign an expert, the expert works, the reply lands. One
 * main-chat message is one routed task (the client does not split a
 * message across experts), so the steps describe that task's stage —
 * plus the queue behind it — rather than invented subtasks.
 *
 * The phase timer below is the pure state machine behind the per-step
 * elapsed times: the component only feeds it the observed phase and a
 * clock, so every transition (freeze on advance, linger after finish,
 * reset for the next task) is unit-testable without rendering.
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

/** Elapsed label for a duration: 12s, 1:05, 12:30. */
export function taskDurationLabel(durationMs: number): string {
  const seconds = Math.max(0, Math.floor(durationMs / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

/** Elapsed label for the running task: 12s, 1:05, 12:30. */
export function taskElapsedLabel(startedAt: number, now: number): string {
  return taskDurationLabel(now - startedAt);
}

/** How long the finished capsule lingers before hiding itself. */
export const TASK_FINISH_LINGER_MS = 2500;

/**
 * Per-phase timing for one task. `phase` is the stage currently being
 * timed ('waiting' counts as execute — the pause is part of the turn);
 * null means nothing is running, either never started or finished
 * (`finishedAt` set). A phase that was never observed (execute starting
 * without a routing beat, or a reply landing straight out of assign)
 * keeps null stamps and renders as a placeholder rather than a fake 0s.
 */
export interface TaskPhaseTimerState {
  phase: 'assign' | 'execute' | null;
  assignStartedAt: number | null;
  assignEndedAt: number | null;
  executeStartedAt: number | null;
  executeEndedAt: number | null;
  finishedAt: number | null;
}

export function createTaskPhaseTimer(): TaskPhaseTimerState {
  return {
    phase: null,
    assignStartedAt: null,
    assignEndedAt: null,
    executeStartedAt: null,
    executeEndedAt: null,
    finishedAt: null,
  };
}

/**
 * Feed one observed phase into the timer. Returns the same state object
 * when nothing changed, so callers can setState unconditionally.
 *
 * Transitions:
 * - idle/finished → assign or execute: a new task starts, old stamps go.
 * - assign → execute/waiting: assign freezes, execute starts.
 * - execute → assign: the next queued task started routing (the finish
 *   beat was never observed); reset as a new task.
 * - assign/execute → null or queued: the reply landed; the running
 *   phase freezes and `finishedAt` starts the linger window. Queued
 *   counts as finished because the current task ending is exactly what
 *   leaves only the queue behind.
 * - assign/execute → held: the turn failed and the queue paused; that
 *   is not a finish, so the timer resets instead of showing stale times
 *   under pending steps.
 */
export function advancePhaseTimer(
  state: TaskPhaseTimerState,
  phase: MainTaskPhase,
  now: number,
): TaskPhaseTimerState {
  if (phase === 'assign') {
    if (state.phase === 'assign') {
      return state;
    }
    return { ...createTaskPhaseTimer(), phase: 'assign', assignStartedAt: now };
  }
  if (phase === 'execute' || phase === 'waiting') {
    if (state.phase === 'execute') {
      return state;
    }
    if (state.phase === 'assign') {
      return { ...state, phase: 'execute', assignEndedAt: now, executeStartedAt: now };
    }
    // Execute with no observed routing beat: assign stays unobserved.
    return { ...createTaskPhaseTimer(), phase: 'execute', executeStartedAt: now };
  }
  if (phase === 'held') {
    return state.phase === null ? state : createTaskPhaseTimer();
  }
  // phase null or queued: finish if a task was running, else keep the
  // finished/idle state so the linger window can run out.
  if (state.phase === 'assign') {
    return { ...state, phase: null, assignEndedAt: now, finishedAt: now };
  }
  if (state.phase === 'execute') {
    return { ...state, phase: null, executeEndedAt: now, finishedAt: now };
  }
  return state;
}

export interface TaskPhaseTimerView {
  /**
   * The timer wants the capsule on screen: a task is running, or it
   * finished within the linger window. The component ORs this with the
   * status visibility (queued/held show regardless of the timer).
   */
  shouldShow: boolean;
  /** The reply landed; render every step done. */
  completed: boolean;
  /** Per-step elapsed labels; '--' for a phase not reached/observed. */
  assignLabel: string;
  executeLabel: string;
  /** The finish step carries the task's total elapsed time. */
  finishLabel: string;
  /** Total elapsed label, or null before any task has started. */
  totalLabel: string | null;
}

function phaseLabel(startedAt: number | null, endedAt: number | null, now: number): string {
  if (startedAt === null) {
    return '--';
  }
  return taskDurationLabel((endedAt ?? now) - startedAt);
}

export function taskPhaseTimerView(state: TaskPhaseTimerState, now: number): TaskPhaseTimerView {
  const completed = state.phase === null && state.finishedAt !== null;
  const startedAt = state.assignStartedAt ?? state.executeStartedAt;
  const totalLabel =
    startedAt === null ? null : taskDurationLabel((state.finishedAt ?? now) - startedAt);
  return {
    shouldShow:
      state.phase !== null ||
      (state.finishedAt !== null && now - state.finishedAt < TASK_FINISH_LINGER_MS),
    completed,
    assignLabel: phaseLabel(state.assignStartedAt, state.assignEndedAt, now),
    executeLabel: phaseLabel(state.executeStartedAt, state.executeEndedAt, now),
    finishLabel: completed && totalLabel !== null ? totalLabel : '--',
    totalLabel,
  };
}
