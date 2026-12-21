import {
  advancePhaseTimer,
  advanceStableTaskPhase,
  createStableTaskPhase,
  createTaskPhaseTimer,
  mainTaskStatus,
  TASK_PHASE_DEBOUNCE_MS,
  TASK_FINISH_LINGER_MS,
  taskDurationLabel,
  taskElapsedLabel,
  taskPhaseTimerView,
} from '../main-task-status';

describe('mainTaskStatus', () => {
  it('hides when idle with an empty queue', () => {
    expect(
      mainTaskStatus({ routing: false, busy: false, waiting: false, queued: 0, held: false })
        .visible,
    ).toBe(false);
  });

  it('shows assign active while routing, execute pending', () => {
    const status = mainTaskStatus({
      routing: true,
      busy: false,
      waiting: false,
      queued: 2,
      held: false,
    });
    expect(status).toMatchObject({
      visible: true,
      assign: 'active',
      execute: 'pending',
      queued: 2,
    });
  });

  it('marks assign done and execute active while the expert works', () => {
    const status = mainTaskStatus({
      routing: false,
      busy: true,
      waiting: false,
      queued: 0,
      held: false,
    });
    expect(status).toMatchObject({ assign: 'done', execute: 'active', finish: 'pending' });
  });

  it('shows execute waiting on a decision pause', () => {
    const status = mainTaskStatus({
      routing: false,
      busy: false,
      waiting: true,
      queued: 1,
      held: false,
    });
    expect(status).toMatchObject({ visible: true, assign: 'done', execute: 'waiting' });
  });

  it('stays visible for a held queue with nothing running', () => {
    const status = mainTaskStatus({
      routing: false,
      busy: false,
      waiting: false,
      queued: 1,
      held: true,
    });
    expect(status).toMatchObject({ visible: true, held: true, assign: 'pending' });
  });

  it('shows exactly one loading when routing and busy overlap', () => {
    // Furthest stage wins: a parallel task routing behind a running
    // one must not pull the capsule back to assign (alpha.57).
    const status = mainTaskStatus({
      routing: true,
      busy: true,
      waiting: false,
      queued: 0,
      held: false,
    });
    expect(status.phase).toBe('execute');
    expect(status.assign).toBe('done');
    expect([status.assign, status.execute, status.finish].filter(x => x === 'active')).toHaveLength(
      1,
    );
    const executing = mainTaskStatus({
      routing: false,
      busy: true,
      waiting: true,
      queued: 0,
      held: false,
    });
    expect(executing.phase).toBe('waiting');
    expect([executing.assign, executing.execute].filter(x => x === 'active')).toHaveLength(0);
  });
});

describe('taskElapsedLabel', () => {
  it('formats seconds and minutes', () => {
    expect(taskElapsedLabel(1000, 13000)).toBe('12s');
    expect(taskElapsedLabel(0, 65000)).toBe('1:05');
    expect(taskElapsedLabel(5000, 1000)).toBe('0s');
  });

  it('formats durations directly, switching to m:ss at a minute', () => {
    expect(taskDurationLabel(0)).toBe('0s');
    expect(taskDurationLabel(59_999)).toBe('59s');
    expect(taskDurationLabel(60_000)).toBe('1:00');
    expect(taskDurationLabel(750_000)).toBe('12:30');
    expect(taskDurationLabel(-5_000)).toBe('0s');
  });
});

describe('task phase timer', () => {
  it('starts hidden with placeholder labels', () => {
    const view = taskPhaseTimerView(createTaskPhaseTimer(), 10_000);
    expect(view).toEqual({
      shouldShow: false,
      completed: false,
      assignLabel: '--',
      executeLabel: '--',
      finishLabel: '--',
      totalLabel: null,
    });
  });

  it('ticks the running phase each second and leaves pending as placeholder', () => {
    const timer = advancePhaseTimer(createTaskPhaseTimer(), 'assign', 1_000);
    expect(taskPhaseTimerView(timer, 1_000)).toMatchObject({
      shouldShow: true,
      assignLabel: '0s',
      executeLabel: '--',
      finishLabel: '--',
      totalLabel: '0s',
    });
    expect(taskPhaseTimerView(timer, 4_500).assignLabel).toBe('3s');
    expect(taskPhaseTimerView(timer, 62_000).assignLabel).toBe('1:01');
  });

  it('freezes assign when execute starts and ticks execute from there', () => {
    let timer = advancePhaseTimer(createTaskPhaseTimer(), 'assign', 0);
    timer = advancePhaseTimer(timer, 'execute', 3_000);
    expect(timer).toMatchObject({
      phase: 'execute',
      assignStartedAt: 0,
      assignEndedAt: 3_000,
      executeStartedAt: 3_000,
      executeEndedAt: null,
      finishedAt: null,
    });
    const view = taskPhaseTimerView(timer, 65_000);
    expect(view.assignLabel).toBe('3s');
    expect(view.executeLabel).toBe('1:02');
    expect(view.finishLabel).toBe('--');
    expect(view.totalLabel).toBe('1:05');
  });

  it('counts a waiting pause inside execute without restarting it', () => {
    let timer = advancePhaseTimer(createTaskPhaseTimer(), 'assign', 0);
    timer = advancePhaseTimer(timer, 'execute', 2_000);
    const waiting = advancePhaseTimer(timer, 'waiting', 9_000);
    expect(waiting).toBe(timer);
    expect(taskPhaseTimerView(waiting, 12_000).executeLabel).toBe('10s');
    // Back to busy after the decision: still the same execute stretch.
    expect(advancePhaseTimer(waiting, 'execute', 12_000)).toBe(timer);
  });

  it('is a no-op for repeated observations of the same phase', () => {
    const timer = advancePhaseTimer(createTaskPhaseTimer(), 'assign', 1_000);
    expect(advancePhaseTimer(timer, 'assign', 5_000)).toBe(timer);
    const idle = createTaskPhaseTimer();
    expect(advancePhaseTimer(idle, null, 5_000)).toBe(idle);
    expect(advancePhaseTimer(idle, 'queued', 5_000)).toBe(idle);
    expect(advancePhaseTimer(idle, 'held', 5_000)).toBe(idle);
  });

  it('completes on idle, freezes every phase and lingers, then hides', () => {
    let timer = advancePhaseTimer(createTaskPhaseTimer(), 'assign', 0);
    timer = advancePhaseTimer(timer, 'execute', 4_000);
    timer = advancePhaseTimer(timer, null, 64_000);
    expect(timer).toMatchObject({ phase: null, executeEndedAt: 64_000, finishedAt: 64_000 });

    const done = taskPhaseTimerView(timer, 64_000);
    expect(done).toEqual({
      shouldShow: true,
      completed: true,
      assignLabel: '4s',
      executeLabel: '1:00',
      finishLabel: '1:04',
      totalLabel: '1:04',
    });
    // Frozen while lingering: labels do not keep ticking.
    expect(taskPhaseTimerView(timer, 66_000)).toMatchObject({
      shouldShow: true,
      executeLabel: '1:00',
      totalLabel: '1:04',
    });
    expect(taskPhaseTimerView(timer, 64_000 + TASK_FINISH_LINGER_MS - 1).shouldShow).toBe(true);
    expect(taskPhaseTimerView(timer, 64_000 + TASK_FINISH_LINGER_MS).shouldShow).toBe(false);
    // Repeated idle observations keep the original finish stamp.
    expect(advancePhaseTimer(timer, null, 90_000)).toBe(timer);
  });

  it('completes into a queued phase, keeping the linger', () => {
    let timer = advancePhaseTimer(createTaskPhaseTimer(), 'execute', 0);
    timer = advancePhaseTimer(timer, 'queued', 10_000);
    expect(taskPhaseTimerView(timer, 11_000)).toMatchObject({
      shouldShow: true,
      completed: true,
      executeLabel: '10s',
      finishLabel: '10s',
    });
    expect(taskPhaseTimerView(timer, 10_000 + TASK_FINISH_LINGER_MS).shouldShow).toBe(false);
  });

  it('resets for the next task after finishing', () => {
    let timer = advancePhaseTimer(createTaskPhaseTimer(), 'assign', 0);
    timer = advancePhaseTimer(timer, 'execute', 3_000);
    timer = advancePhaseTimer(timer, null, 30_000);
    timer = advancePhaseTimer(timer, 'assign', 31_000);
    expect(timer).toEqual({
      phase: 'assign',
      assignStartedAt: 31_000,
      assignEndedAt: null,
      executeStartedAt: null,
      executeEndedAt: null,
      finishedAt: null,
    });
    expect(taskPhaseTimerView(timer, 33_000)).toMatchObject({
      completed: false,
      assignLabel: '2s',
      executeLabel: '--',
      totalLabel: '2s',
    });
  });

  it('never pulls a running execute back to assign (parallel routing)', () => {
    let timer = advancePhaseTimer(createTaskPhaseTimer(), 'assign', 0);
    timer = advancePhaseTimer(timer, 'execute', 3_000);
    const after = advancePhaseTimer(timer, 'assign', 40_000);
    expect(after).toBe(timer);
    expect(after).toMatchObject({ phase: 'execute', executeStartedAt: 3_000, finishedAt: null });
  });

  it('leaves unobserved phases as placeholders instead of fake zeros', () => {
    // Execute with no routing beat.
    let timer = advancePhaseTimer(createTaskPhaseTimer(), 'execute', 5_000);
    expect(taskPhaseTimerView(timer, 8_000)).toMatchObject({
      assignLabel: '--',
      executeLabel: '3s',
      totalLabel: '3s',
    });
    // Reply landing straight out of assign.
    timer = advancePhaseTimer(createTaskPhaseTimer(), 'assign', 0);
    timer = advancePhaseTimer(timer, null, 7_000);
    expect(taskPhaseTimerView(timer, 7_000)).toMatchObject({
      completed: true,
      assignLabel: '7s',
      executeLabel: '--',
      finishLabel: '7s',
    });
  });

  it('resets instead of completing when the queue is held mid-task', () => {
    let timer = advancePhaseTimer(createTaskPhaseTimer(), 'assign', 0);
    timer = advancePhaseTimer(timer, 'execute', 3_000);
    timer = advancePhaseTimer(timer, 'held', 20_000);
    expect(timer).toEqual(createTaskPhaseTimer());
    expect(taskPhaseTimerView(timer, 20_000).shouldShow).toBe(false);
  });
});

describe('stable task phase (alpha.57)', () => {
  const feed = (
    state: ReturnType<typeof createStableTaskPhase>,
    phase: Parameters<typeof advanceStableTaskPhase>[1],
    now: number,
  ) => advanceStableTaskPhase(state, phase, now);

  it('applies forward moves at once: idle → assign → execute → waiting', () => {
    let state = createStableTaskPhase();
    state = feed(state, 'assign', 0);
    expect(state.phase).toBe('assign');
    state = feed(state, 'execute', 100);
    expect(state.phase).toBe('execute');
    state = feed(state, 'waiting', 200);
    expect(state.phase).toBe('waiting');
  });

  it('ignores a parallel task routing behind a running one', () => {
    let state = feed(createStableTaskPhase(), 'execute', 0);
    state = feed(state, 'assign', 1_000);
    expect(state.phase).toBe('execute');
    // Routing task joins execution before the hold expires: no jump.
    state = feed(state, 'execute', 1_500);
    expect(state.phase).toBe('execute');
    expect(state.candidateSince).toBeNull();
  });

  it('does not flash finished when busy drops briefly in reconcile', () => {
    let state = feed(createStableTaskPhase(), 'execute', 0);
    state = feed(state, null, 5_000);
    expect(state.phase).toBe('execute');
    state = feed(state, 'execute', 5_400);
    expect(state.phase).toBe('execute');
    expect(state.candidateSince).toBeNull();
  });

  it('settles to finished only after idle persists past the debounce', () => {
    let state = feed(createStableTaskPhase(), 'execute', 0);
    state = feed(state, null, 10_000);
    state = feed(state, null, 10_000 + TASK_PHASE_DEBOUNCE_MS - 1);
    expect(state.phase).toBe('execute');
    state = feed(state, null, 10_000 + TASK_PHASE_DEBOUNCE_MS);
    expect(state.phase).toBeNull();
    // Next task starts fresh, forward at once.
    state = feed(state, 'assign', 20_000);
    expect(state.phase).toBe('assign');
  });

  it('debounces waiting → execute flicker but not execute → waiting', () => {
    let state = feed(createStableTaskPhase(), 'waiting', 0);
    state = feed(state, 'execute', 1_000);
    expect(state.phase).toBe('waiting');
    state = feed(state, 'waiting', 1_300);
    expect(state.phase).toBe('waiting');
    expect(state.candidateSince).toBeNull();
  });
});
