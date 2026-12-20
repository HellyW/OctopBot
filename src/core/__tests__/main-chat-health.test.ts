import {
  HELD_RELEASE_AFTER_MS,
  ROUTING_FAIL_AFTER_MS,
  diagnoseMainChatHealth,
  isTerminalEntryStatus,
  type MainChatHealthInput,
} from '../main-chat-health';

const NOW = 1_700_000_000_000;

function input(overrides: Partial<MainChatHealthInput> = {}): MainChatHealthInput {
  return {
    entries: [{ status: 'done' }],
    turnOpen: false,
    held: false,
    busy: false,
    routing: false,
    hasActiveRoute: false,
    now: NOW,
    lastActivityAt: NOW,
    queuedCount: 0,
    ...overrides,
  };
}

describe('isTerminalEntryStatus', () => {
  it('treats done and failed as terminal', () => {
    expect(isTerminalEntryStatus('done')).toBe(true);
    expect(isTerminalEntryStatus('failed')).toBe(true);
  });

  it('treats in-flight and unknown statuses as live', () => {
    expect(isTerminalEntryStatus('routing')).toBe(false);
    expect(isTerminalEntryStatus('waiting')).toBe(false);
    expect(isTerminalEntryStatus('running')).toBe(false);
    expect(isTerminalEntryStatus('something-new')).toBe(false);
    expect(isTerminalEntryStatus('')).toBe(false);
  });
});

describe('diagnoseMainChatHealth releaseTurn', () => {
  it('releases a turn left open after every exchange finished', () => {
    const result = diagnoseMainChatHealth(
      input({ entries: [{ status: 'done' }, { status: 'failed' }], turnOpen: true }),
    );
    expect(result.releaseTurn).toBe(true);
    expect(result.reasons).toHaveLength(1);
  });

  it('releases a turn left open with no exchanges at all', () => {
    expect(diagnoseMainChatHealth(input({ entries: [], turnOpen: true })).releaseTurn).toBe(true);
  });

  it('does not release while an exchange is waiting or running', () => {
    for (const status of ['waiting', 'running', 'routing']) {
      const result = diagnoseMainChatHealth(
        input({ entries: [{ status: 'done' }, { status }], turnOpen: true }),
      );
      expect(result.releaseTurn).toBe(false);
    }
  });

  it('does not release while a route is still tracked', () => {
    const result = diagnoseMainChatHealth(input({ turnOpen: true, hasActiveRoute: true }));
    expect(result.releaseTurn).toBe(false);
    expect(result.reasons).toEqual([]);
  });

  it('stays quiet when the turn is not open', () => {
    const result = diagnoseMainChatHealth(input({ entries: [] }));
    expect(result).toEqual({
      releaseTurn: false,
      releaseHeld: false,
      resetBusy: false,
      failRouting: false,
      reasons: [],
    });
  });
});

describe('diagnoseMainChatHealth releaseHeld', () => {
  it('releases a hold after the silence timeout with nothing live', () => {
    const result = diagnoseMainChatHealth(
      input({ held: true, queuedCount: 2, lastActivityAt: NOW - HELD_RELEASE_AFTER_MS - 1 }),
    );
    expect(result.releaseHeld).toBe(true);
    expect(result.reasons[0]).toContain('2 queued');
  });

  it('keeps a recent hold: reconnect may still be in flight', () => {
    const result = diagnoseMainChatHealth(
      input({ held: true, queuedCount: 2, lastActivityAt: NOW - HELD_RELEASE_AFTER_MS }),
    );
    expect(result.releaseHeld).toBe(false);
  });

  it('releases a restored hold with no activity record when all is terminal', () => {
    const result = diagnoseMainChatHealth(input({ held: true, lastActivityAt: undefined }));
    expect(result.releaseHeld).toBe(true);
  });

  it('never releases into a live exchange, however old or queued', () => {
    for (const status of ['waiting', 'running', 'routing']) {
      const result = diagnoseMainChatHealth(
        input({
          entries: [{ status }],
          held: true,
          queuedCount: 3,
          lastActivityAt: NOW - HELD_RELEASE_AFTER_MS * 10,
        }),
      );
      expect(result.releaseHeld).toBe(false);
    }
  });

  it('does not release while a route is tracked or time runs backwards', () => {
    expect(
      diagnoseMainChatHealth(
        input({
          held: true,
          hasActiveRoute: true,
          lastActivityAt: NOW - HELD_RELEASE_AFTER_MS * 2,
        }),
      ).releaseHeld,
    ).toBe(false);
    expect(
      diagnoseMainChatHealth(input({ held: true, lastActivityAt: NOW + 60_000 })).releaseHeld,
    ).toBe(false);
  });
});

describe('diagnoseMainChatHealth resetBusy', () => {
  it('resets busy when every exchange is terminal and no route is tracked', () => {
    expect(diagnoseMainChatHealth(input({ busy: true })).resetBusy).toBe(true);
    expect(diagnoseMainChatHealth(input({ entries: [], busy: true })).resetBusy).toBe(true);
  });

  it('keeps busy while an exchange is live or a route is tracked', () => {
    expect(
      diagnoseMainChatHealth(input({ entries: [{ status: 'running' }], busy: true })).resetBusy,
    ).toBe(false);
    expect(
      diagnoseMainChatHealth(input({ entries: [{ status: 'waiting' }], busy: true })).resetBusy,
    ).toBe(false);
    expect(diagnoseMainChatHealth(input({ busy: true, hasActiveRoute: true })).resetBusy).toBe(
      false,
    );
  });
});

describe('diagnoseMainChatHealth failRouting', () => {
  it('fails routing that produced no route within the timeout', () => {
    const result = diagnoseMainChatHealth(
      input({
        entries: [{ status: 'done' }, { status: 'routing' }],
        routing: true,
        lastActivityAt: NOW - ROUTING_FAIL_AFTER_MS - 1,
      }),
    );
    expect(result.failRouting).toBe(true);
    // The routing entry is still live, so turn/busy stay untouched.
    expect(result.releaseTurn).toBe(false);
    expect(result.resetBusy).toBe(false);
  });

  it('gives routing the full timeout before failing it', () => {
    const result = diagnoseMainChatHealth(
      input({
        entries: [{ status: 'routing' }],
        routing: true,
        lastActivityAt: NOW - ROUTING_FAIL_AFTER_MS,
      }),
    );
    expect(result.failRouting).toBe(false);
  });

  it('fails an orphaned routing flag with no activity record', () => {
    const result = diagnoseMainChatHealth(input({ routing: true, lastActivityAt: undefined }));
    expect(result.failRouting).toBe(true);
  });

  it('does not fail a routing entry of unknown age', () => {
    const result = diagnoseMainChatHealth(
      input({ entries: [{ status: 'routing' }], routing: true, lastActivityAt: undefined }),
    );
    expect(result.failRouting).toBe(false);
  });

  it('never fails routing while work is waiting, running, or routed', () => {
    const stale = NOW - ROUTING_FAIL_AFTER_MS * 5;
    for (const status of ['waiting', 'running']) {
      expect(
        diagnoseMainChatHealth(
          input({ entries: [{ status }], routing: true, lastActivityAt: stale }),
        ).failRouting,
      ).toBe(false);
    }
    expect(
      diagnoseMainChatHealth(input({ routing: true, hasActiveRoute: true, lastActivityAt: stale }))
        .failRouting,
    ).toBe(false);
  });

  it('does not fail routing over an unknown entry status', () => {
    const result = diagnoseMainChatHealth(
      input({
        entries: [{ status: 'paused-v2' }],
        routing: true,
        lastActivityAt: NOW - ROUTING_FAIL_AFTER_MS * 5,
      }),
    );
    expect(result.failRouting).toBe(false);
    expect(result.releaseTurn).toBe(false);
  });
});

describe('diagnoseMainChatHealth combined', () => {
  it('releases every stale flag at once, one reason each', () => {
    const result = diagnoseMainChatHealth(
      input({
        entries: [{ status: 'failed' }],
        turnOpen: true,
        held: true,
        busy: true,
        routing: true,
        queuedCount: 1,
        lastActivityAt: NOW - ROUTING_FAIL_AFTER_MS - 1,
      }),
    );
    expect(result.releaseTurn).toBe(true);
    expect(result.releaseHeld).toBe(true);
    expect(result.resetBusy).toBe(true);
    expect(result.failRouting).toBe(true);
    expect(result.reasons).toHaveLength(4);
  });

  it('releases nothing while a route is active, however stale the flags', () => {
    const result = diagnoseMainChatHealth(
      input({
        entries: [],
        turnOpen: true,
        held: true,
        busy: true,
        routing: true,
        hasActiveRoute: true,
        queuedCount: 2,
        lastActivityAt: NOW - ROUTING_FAIL_AFTER_MS * 10,
      }),
    );
    expect(result).toEqual({
      releaseTurn: false,
      releaseHeld: false,
      resetBusy: false,
      failRouting: false,
      reasons: [],
    });
  });
});
