import {
  agentRuntimePhase,
  canManageAgent,
  describeStartError,
  isAgentBlocked,
  isAgentTransient,
  isAgentUnavailableCode,
} from '../agent-runtime';

describe('agentRuntimePhase', () => {
  it.each([
    ['running', 'running'],
    ['Running ', 'running'],
    ['starting', 'starting'],
    ['stopping', 'stopping'],
    ['stopped', 'stopped'],
    ['created', 'stopped'],
    ['failed', 'failed'],
    ['error', 'failed'],
    ['unknown', 'unknown'],
    ['idle', 'unknown'],
    ['', 'unknown'],
    [null, 'unknown'],
    [undefined, 'unknown'],
  ] as const)('maps %p to %p', (state, phase) => {
    expect(agentRuntimePhase(state)).toBe(phase);
  });
});

describe('isAgentBlocked / isAgentTransient', () => {
  it('blocks every known non-running phase', () => {
    expect(isAgentBlocked('running')).toBe(false);
    expect(isAgentBlocked('unknown')).toBe(false);
    expect(isAgentBlocked('stopped')).toBe(true);
    expect(isAgentBlocked('failed')).toBe(true);
    expect(isAgentBlocked('starting')).toBe(true);
    expect(isAgentBlocked('stopping')).toBe(true);
  });

  it('treats only starting and stopping as transient', () => {
    expect(isAgentTransient('starting')).toBe(true);
    expect(isAgentTransient('stopping')).toBe(true);
    expect(isAgentTransient('stopped')).toBe(false);
    expect(isAgentTransient('failed')).toBe(false);
    expect(isAgentTransient('running')).toBe(false);
  });
});

describe('canManageAgent', () => {
  it('lets admins manage any expert', () => {
    expect(canManageAgent({ is_owner: false }, { role: 'admin' })).toBe(true);
  });

  it('follows is_owner for everyone else', () => {
    expect(canManageAgent({ is_owner: true }, { role: 'user' })).toBe(true);
    expect(canManageAgent({ is_owner: false }, { role: 'user' })).toBe(false);
  });

  it('offers the action when the server predates is_owner', () => {
    expect(canManageAgent({}, { role: 'user' })).toBe(true);
    expect(canManageAgent({ is_owner: null }, null)).toBe(true);
  });
});

describe('isAgentUnavailableCode', () => {
  it('recognises the not-loaded codes only', () => {
    expect(isAgentUnavailableCode('AGENT_NOT_RUNNING')).toBe(true);
    expect(isAgentUnavailableCode('AGENT_FAILED')).toBe(true);
    expect(isAgentUnavailableCode('AGENT_NOT_FOUND')).toBe(false);
    expect(isAgentUnavailableCode(undefined)).toBe(false);
  });
});

describe('describeStartError', () => {
  const messages = {
    no_models_configured: 'no models',
    model_ref_unavailable: 'model gone',
    start_timeout: 'too slow',
    unknown: 'something failed',
  };

  it("reads known server keys as the app's own sentence", () => {
    expect(describeStartError('octop:agent_errors.no_models_configured', messages)).toBe(
      'no models',
    );
    expect(describeStartError('octop:agent_errors.start_timeout', messages)).toBe('too slow');
  });

  it('never shows a raw key', () => {
    expect(describeStartError('octop:agent_errors.brand_new', messages)).toBe('something failed');
    expect(describeStartError('octop:other.key', messages)).toBe('something failed');
  });

  it('keeps prose and drops empty values', () => {
    expect(describeStartError('Disk full', messages)).toBe('Disk full');
    expect(describeStartError('  ', messages)).toBeNull();
    expect(describeStartError(null, messages)).toBeNull();
  });
});
