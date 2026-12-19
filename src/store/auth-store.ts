import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import { AuthApi, isMfaChallenge, sendLogout } from '@/core/api/auth';
import { classifyLoginError } from '@/core/auth-errors';
import { OctopApiError } from '@/core/api/errors';
import { HttpClient } from '@/core/api/http';
import { normalizeBaseUrl } from '@/core/api/urls';
import type { AgentSummary, LoginResult, MfaChallenge, OctopUser } from '@/core/api/types';
import { AgentsApi } from '@/core/api/agents';
import { resetChatEntry } from '@/features/chat-entry';
import { canListBridgeExperts, fetchBridgeRoster, mergeAgentRosters } from '@/core/bridge/roster';
import {
  classifySessionCheckError,
  resolveRestoredSession,
  sameProfile,
  serializeCachedProfile,
  type SessionCheck,
} from '@/core/session-restore';
import { classifyFetchFailure } from '@/platform/network-failure';
import { StorageKeys, type SecureStorage } from '@/platform/secure-storage';

const BASE_URL_KEY = StorageKeys.baseUrl;
const TOKEN_KEY = StorageKeys.accessToken;
const PROFILE_KEY = StorageKeys.cachedProfile;

export class LoginFlowError extends Error {
  constructor(
    readonly code:
      | 'invalid_url'
      | 'unreachable'
      | 'cors'
      | 'offline'
      | 'bad_credentials'
      | 'captcha_failed'
      | 'captcha'
      | 'mfa_required'
      | 'mfa_invalid'
      | 'locked'
      | 'disabled'
      | 'setup'
      | 'unavailable'
      | 'unknown',
    message: string,
    /** For `locked`: minutes until sign-in opens again, when the server says. */
    readonly minutes: number | null = null,
  ) {
    super(message);
  }
}

export class MfaRequiredError extends LoginFlowError {
  readonly challenge: MfaChallenge;

  constructor(challenge: MfaChallenge) {
    super('mfa_required', 'mfa required');
    this.challenge = challenge;
  }
}

function anonymousClient(base: string): HttpClient {
  return new HttpClient({
    baseUrl: base,
    getToken: () => Promise.resolve(null),
    onTokenRenewed: () => Promise.resolve(),
    onUnauthorized: () => undefined,
  });
}

function throwLoginError(error: unknown): never {
  if (error instanceof OctopApiError && error.code === 'MFA_INVALID') {
    throw new LoginFlowError('mfa_invalid', 'mfa invalid');
  }
  const failure = classifyLoginError(error);
  const code = failure.kind === 'captcha' ? 'captcha_failed' : failure.kind;
  throw new LoginFlowError(
    code,
    `sign-in failed (${failure.kind})`,
    failure.kind === 'locked' ? failure.minutes : null,
  );
}

let storage: SecureStorage | null = null;
const tokenRef: { current: string | null } = { current: null };
const sessionGenRef: { current: number } = { current: 0 };
const checkFailedRef: { current: boolean } = { current: false };

export function configureAuthStore(next: SecureStorage): void {
  storage = next;
}

function requireStorage(): SecureStorage {
  if (!storage) {
    throw new Error('auth store is not configured');
  }
  return storage;
}

function bumpSessionGeneration(): void {
  sessionGenRef.current += 1;
  useAuthStore.setState({ sessionGeneration: sessionGenRef.current });
}

function rebuildHttpClient(baseUrl: string | null): HttpClient {
  const gen = sessionGenRef.current;
  return new HttpClient({
    baseUrl: baseUrl ?? 'http://localhost',
    getToken: () => Promise.resolve(tokenRef.current),
    onTokenRenewed: value => persistToken(value, gen),
    onUnauthorized: () => {
      if (sessionGenRef.current !== gen) {
        return;
      }
      useAuthStore.getState().dropSession();
    },
  });
}

async function persistToken(value: string, expectedGen: number): Promise<void> {
  if (expectedGen !== sessionGenRef.current) {
    return;
  }
  tokenRef.current = value;
  useAuthStore.setState({ token: value });
  await requireStorage().set(TOKEN_KEY, value);
}

export async function checkSession(
  client: HttpClient,
  base: string,
  cached: OctopUser | null,
): Promise<void> {
  const gen = sessionGenRef.current;
  let check: SessionCheck;
  try {
    check = { kind: 'valid', user: await new AuthApi(client).me() };
  } catch (error) {
    check = { kind: classifySessionCheckError(error) };
  }
  if (gen !== sessionGenRef.current) {
    return;
  }
  const outcome = resolveRestoredSession({ hasToken: true, cached, check });
  if (outcome.phase === 'signedIn') {
    if (outcome.verified) {
      const recovered = checkFailedRef.current;
      checkFailedRef.current = false;
      void requireStorage()
        .set(PROFILE_KEY, serializeCachedProfile(base, outcome.user))
        .catch(() => undefined);
      const prev = useAuthStore.getState().user;
      useAuthStore.setState({
        user: prev && !recovered && sameProfile(prev, outcome.user) ? prev : outcome.user,
        sessionVerified: true,
      });
    } else {
      checkFailedRef.current = true;
      const prev = useAuthStore.getState().user;
      useAuthStore.setState({
        user: prev ?? outcome.user,
        sessionVerified: false,
      });
    }
  } else if (outcome.phase === 'signedOut' && outcome.expired) {
    useAuthStore.getState().dropSession();
  }
}

async function commitSession(base: string, result: LoginResult): Promise<void> {
  bumpSessionGeneration();
  const store = requireStorage();
  await Promise.all([
    store.set(BASE_URL_KEY, base),
    store.set(TOKEN_KEY, result.access_token),
    store.set(PROFILE_KEY, serializeCachedProfile(base, result.user)),
  ]);
  tokenRef.current = result.access_token;
  checkFailedRef.current = false;
  useAuthStore.setState({
    baseUrl: base,
    token: result.access_token,
    user: result.user,
    sessionVerified: true,
    sessionExpired: false,
    httpClient: rebuildHttpClient(base),
  });
}

export interface AuthStoreState {
  ready: boolean;
  baseUrl: string | null;
  token: string | null;
  user: OctopUser | null;
  sessionExpired: boolean;
  sessionVerified: boolean;
  sessionGeneration: number;
  httpClient: HttpClient;
  clearSessionExpired: () => void;
  dropSession: () => void;
  login: (
    rawBaseUrl: string,
    username: string,
    password: string,
    captchaToken?: string,
  ) => Promise<void>;
  completeMfa: (
    rawBaseUrl: string,
    mfaToken: string,
    method: 'totp' | 'recovery',
    code: string,
  ) => Promise<void>;
  logout: () => Promise<void>;
  changePassword: (oldPassword: string, newPassword: string) => Promise<void>;
  /** Apply restored credentials after cold-start / warm seed. */
  applyRestoredCredentials: (base: string, token: string, user: OctopUser | null) => void;
  setReady: (ready: boolean) => void;
  /** Rebind httpClient after generation / identity changes. */
  refreshHttpClient: () => void;
}

const placeholderClient = new HttpClient({
  baseUrl: 'http://localhost',
  getToken: () => Promise.resolve(null),
  onTokenRenewed: () => Promise.resolve(),
  onUnauthorized: () => undefined,
});

export const useAuthStore = create<AuthStoreState>((set, get) => ({
  ready: false,
  baseUrl: null,
  token: null,
  user: null,
  sessionExpired: false,
  sessionVerified: true,
  sessionGeneration: 0,
  httpClient: placeholderClient,
  setReady: ready => set({ ready }),
  clearSessionExpired: () => set({ sessionExpired: false }),
  refreshHttpClient: () => {
    set({ httpClient: rebuildHttpClient(get().baseUrl) });
  },
  applyRestoredCredentials: (base, token, user) => {
    tokenRef.current = token;
    set({
      baseUrl: base,
      token,
      user,
      httpClient: rebuildHttpClient(base),
    });
  },
  dropSession: () => {
    const hadSession = tokenRef.current !== null;
    bumpSessionGeneration();
    tokenRef.current = null;
    set({
      token: null,
      user: null,
      sessionVerified: true,
      sessionExpired: hadSession,
      httpClient: rebuildHttpClient(get().baseUrl),
    });
    void requireStorage().delete(TOKEN_KEY);
    void requireStorage().delete(PROFILE_KEY);
  },
  login: async (rawBaseUrl, username, password, captchaToken) => {
    let base: string;
    try {
      base = normalizeBaseUrl(rawBaseUrl);
    } catch {
      throw new LoginFlowError('invalid_url', 'invalid server URL');
    }
    const api = new AuthApi(anonymousClient(base));
    try {
      await api.health();
    } catch (error) {
      if (error instanceof OctopApiError && error.code === 'NETWORK_ERROR') {
        const failure = await classifyFetchFailure(`${base}/api/health`);
        throw new LoginFlowError(failure, `cannot reach server (${failure})`);
      }
      if (error instanceof OctopApiError && error.isSetupRequired) {
        throw new LoginFlowError('setup', 'server needs first-run setup');
      }
      throw error;
    }
    let result;
    try {
      result = await api.login(username, password, captchaToken);
    } catch (error) {
      throwLoginError(error);
    }
    if (isMfaChallenge(result)) {
      throw new MfaRequiredError(result);
    }
    await commitSession(base, result);
  },
  completeMfa: async (rawBaseUrl, mfaToken, method, code) => {
    let base: string;
    try {
      base = normalizeBaseUrl(rawBaseUrl);
    } catch {
      throw new LoginFlowError('invalid_url', 'invalid server URL');
    }
    let result;
    try {
      result = await new AuthApi(anonymousClient(base)).verifyMfa(mfaToken, { method, code });
    } catch (error) {
      throwLoginError(error);
    }
    if (isMfaChallenge(result)) {
      throw new LoginFlowError('mfa_invalid', 'mfa invalid');
    }
    await commitSession(base, result);
  },
  logout: async () => {
    const { baseUrl } = get();
    const signingOut = tokenRef.current;
    if (baseUrl && signingOut) {
      void sendLogout(baseUrl, signingOut);
    }
    bumpSessionGeneration();
    resetChatEntry();
    tokenRef.current = null;
    await Promise.all([requireStorage().delete(TOKEN_KEY), requireStorage().delete(PROFILE_KEY)]);
    set({
      token: null,
      user: null,
      sessionVerified: true,
      sessionExpired: false,
      httpClient: rebuildHttpClient(baseUrl),
    });
  },
  changePassword: async (oldPassword, newPassword) => {
    await new AuthApi(get().httpClient).changePassword(oldPassword, newPassword);
  },
}));

/** Token / generation refs for bootstraps that build one-off HttpClients. */
export const authInternals = {
  tokenRef,
  sessionGenRef,
  checkFailedRef,
  persistToken,
  rebuildHttpClient,
  bumpSessionGeneration,
  BASE_URL_KEY,
  TOKEN_KEY,
  PROFILE_KEY,
};

export type AuthValue = Omit<
  AuthStoreState,
  'sessionVerified' | 'setReady' | 'applyRestoredCredentials' | 'refreshHttpClient'
>;

/** Compatibility hook: full auth object (same shape as the old Context). */
export function useAuth(): AuthValue {
  return useAuthStore(
    useShallow(s => ({
      ready: s.ready,
      baseUrl: s.baseUrl,
      token: s.token,
      user: s.user,
      sessionExpired: s.sessionExpired,
      clearSessionExpired: s.clearSessionExpired,
      dropSession: s.dropSession,
      login: s.login,
      completeMfa: s.completeMfa,
      logout: s.logout,
      changePassword: s.changePassword,
      httpClient: s.httpClient,
      sessionGeneration: s.sessionGeneration,
    })),
  );
}

/**
 * Agents fetch helper shared by the shell (drawer groups, home, experts).
 *
 * Roster reads sit on the main-chat send path, where a network round-trip
 * before routing is pure first-token latency. Reads are therefore
 * stale-while-revalidate: a cached roster younger than `freshMs` returns
 * as-is, an older one returns immediately while one background refresh
 * updates it, and concurrent callers share a single in-flight request.
 * Callers that must see a just-created expert pass `force: true`.
 */
const agentsCache = new Map<string, { at: number; agents: AgentSummary[] }>();
const agentsInFlight = new Map<string, Promise<AgentSummary[]>>();
export const AGENTS_FRESH_MS = 30_000;
export const AGENTS_STALE_MS = 10 * 60_000;

export function invalidateAgentsCache(): void {
  agentsCache.clear();
}

export async function fetchAgents(
  httpClient: HttpClient,
  user?: Pick<OctopUser, 'id' | 'role' | 'permissions'> | null,
  options: { force?: boolean; freshMs?: number } = {},
): Promise<AgentSummary[]> {
  const key = `${httpClient.baseUrl}|${user?.id ?? ''}|${user?.role ?? ''}|${(user?.permissions ?? []).join(',')}`;
  const load = (): Promise<AgentSummary[]> => {
    const pending = agentsInFlight.get(key);
    if (pending) return pending;
    const run = (async (): Promise<AgentSummary[]> => {
      const local = await new AgentsApi(httpClient).list();
      const agents = canListBridgeExperts(user)
        ? mergeAgentRosters(local, await fetchBridgeRoster(httpClient))
        : local;
      agentsCache.set(key, { at: Date.now(), agents });
      return agents;
    })().finally(() => {
      agentsInFlight.delete(key);
    });
    agentsInFlight.set(key, run);
    return run;
  };
  if (!options.force) {
    const cached = agentsCache.get(key);
    if (cached) {
      const age = Date.now() - cached.at;
      if (age < (options.freshMs ?? AGENTS_FRESH_MS)) {
        return cached.agents;
      }
      if (age < AGENTS_STALE_MS) {
        void load().catch(() => undefined);
        return cached.agents;
      }
    }
  }
  return load();
}
