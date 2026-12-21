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
  // Aggregate precedence is by furthest stage reached, never by the
  // newest task: with parallel dispatch one task can still be routing
  // while another already executes, and routing-first precedence made
  // the capsule jump execute → assign → execute. Waiting (needs the
  // user) outranks execute; execute outranks assign.
  const phase: MainTaskPhase = waiting
    ? 'waiting'
    : busy
      ? 'execute'
      : routing
        ? 'assign'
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


/** Status steps for an already-decided (stabilized) phase. */
export function mainTaskStatusForPhase(
  phase: MainTaskPhase,
  queued: number,
  held: boolean,
): MainTaskStatus {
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

/**
 * How long a backward / terminal observation must persist before the
 * capsule believes it. Reconcile and history reloads briefly drop the
 * busy flag (turnActive false, then true again when the watcher
 * re-attaches); without this hold that read as 回复完成 flashing
 * mid-task, then 专家执行 again.
 */
export const TASK_PHASE_DEBOUNCE_MS = 1200;

export interface StableTaskPhaseState {
  phase: MainTaskPhase;
  candidate: MainTaskPhase;
  candidateSince: number | null;
}

export function createStableTaskPhase(): StableTaskPhaseState {
  return { phase: null, candidate: null, candidateSince: null };
}

/** Stage rank: assign < execute/waiting; terminal/idle ranks lowest. */
function phaseRank(phase: MainTaskPhase): number {
  if (phase === 'assign') return 1;
  if (phase === 'execute' || phase === 'waiting') return 2;
  return 0;
}

/**
 * Monotonic phase stabilizer (alpha.57). Forward moves (idle → assign
 * → execute, execute → waiting for the user) apply at once. Backward
 * or terminal moves (execute → assign from a parallel task still
 * routing, execute → idle from a reconcile busy-drop, waiting →
 * execute flicker) must persist for TASK_PHASE_DEBOUNCE_MS before
 * they apply; if the current phase reappears first, the candidate is
 * dropped and nothing ever flashed. A genuinely finished task still
 * settles: idle persists, the hold expires, finish lingers as before.
 */
export function advanceStableTaskPhase(
  state: StableTaskPhaseState,
  observed: MainTaskPhase,
  now: number,
): StableTaskPhaseState {
  if (observed === state.phase) {
    return state.candidateSince === null
      ? state
      : { phase: state.phase, candidate: null, candidateSince: null };
  }
  const forward =
    phaseRank(observed) > phaseRank(state.phase) ||
    (state.phase === 'execute' && observed === 'waiting') ||
    (phaseRank(state.phase) === 0 && observed !== null);
  if (forward) {
    return { phase: observed, candidate: null, candidateSince: null };
  }
  if (state.candidate === observed && state.candidateSince !== null) {
    if (now - state.candidateSince >= TASK_PHASE_DEBOUNCE_MS) {
      return { phase: observed, candidate: null, candidateSince: null };
    }
    return state;
  }
  return { phase: state.phase, candidate: observed, candidateSince: now };
}

/** When the pending candidate may apply, or null if none is pending. */
export function stableTaskPhaseDeadline(state: StableTaskPhaseState): number | null {
  return state.candidateSince === null
    ? null
    : state.candidateSince + TASK_PHASE_DEBOUNCE_MS;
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
 * - execute → assign: ignored (monotonic); a parallel task routing
 *   behind a running one must not restart the capsule.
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
    // Monotonic: a parallel task still routing never pulls a running
    // execute back to assign (alpha.57); assign only starts a task
    // from idle/finished.
    if (state.phase !== null) {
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
