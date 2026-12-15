/**
 * Expert runtime state as the app shows it. The server keeps a free-form
 * `last_state` per agent (`created`, `starting`, `running`, `stopping`,
 * `stopped`, `failed`, …, `unknown` when never recorded); this folds it into
 * the few phases the chat and roster distinguish.
 */
export type AgentRuntimePhase =
  'running' | 'starting' | 'stopping' | 'stopped' | 'failed' | 'unknown';

export function agentRuntimePhase(state: string | null | undefined): AgentRuntimePhase {
  switch ((state ?? '').trim().toLowerCase()) {
    case 'running':
      return 'running';
    case 'starting':
      return 'starting';
    case 'stopping':
      return 'stopping';
    // `created` is a row whose runtime was never loaded: same remedy as stopped.
    case 'stopped':
    case 'created':
      return 'stopped';
    case 'failed':
    case 'error':
      return 'failed';
    default:
      return 'unknown';
  }
}

/**
 * True when a turn sent now would be rejected. `unknown` is not blocked: an
 * older or partial payload must never lock the composer on a guess.
 */
export function isAgentBlocked(phase: AgentRuntimePhase): boolean {
  return phase !== 'running' && phase !== 'unknown';
}

/** States the server moves out of on its own; the client polls through them. */
export function isAgentTransient(phase: AgentRuntimePhase): boolean {
  return phase === 'starting' || phase === 'stopping';
}

/**
 * Start / stop are owner-or-admin on the server (`assert_agent_owner`).
 * `is_owner` arrived in Octop 1.0.3b5; when it is missing the app offers the
 * action and lets the server answer, like the web console does.
 */
export function canManageAgent(
  agent: { is_owner?: boolean | null },
  user: { role?: string | null } | null | undefined,
): boolean {
  if (user?.role === 'admin') {
    return true;
  }
  return agent.is_owner !== false;
}

/** Chat error codes that mean "the expert is not loaded", not a turn failure. */
export function isAgentUnavailableCode(code: unknown): boolean {
  return code === 'AGENT_NOT_RUNNING' || code === 'AGENT_FAILED';
}

/** Interval and cap for polling a transient state (about a minute in all). */
export const AGENT_STATE_POLL_MS = 2_000;
export const AGENT_STATE_POLL_LIMIT = 30;

/** Start failures the server reports as a message key (`octop:agent_errors.<code>`). */
export type AgentStartError = 'no_models_configured' | 'model_ref_unavailable' | 'start_timeout';

const START_ERRORS: readonly AgentStartError[] = [
  'no_models_configured',
  'model_ref_unavailable',
  'start_timeout',
];

/**
 * What a failed start's `last_error` should read: the app's own sentence for
 * a known server key, a generic one for an unknown key (never the raw key),
 * and the server's text as is when it is already prose.
 */
export function describeStartError(
  raw: string | null | undefined,
  messages: Readonly<Record<AgentStartError, string>> & { unknown: string },
): string | null {
  const text = (raw ?? '').trim();
  if (!text) {
    return null;
  }
  const match = /^octop:agent_errors\.([a-z_]+)$/.exec(text);
  if (match) {
    const code = START_ERRORS.find(item => item === match[1]);
    return code ? messages[code] : messages.unknown;
  }
  return /^octop:[\w.]+$/.test(text) ? messages.unknown : text;
}
