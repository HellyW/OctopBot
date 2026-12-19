import { useEffect, type ReactNode } from 'react';
import { AppState, Linking } from 'react-native';

import { AuthApi } from '@/core/api/auth';
import { HttpClient } from '@/core/api/http';
import { parseCachedProfile, resolveRestoredSession } from '@/core/session-restore';
import type { SecureStorage } from '@/platform/secure-storage';
import {
  authInternals,
  checkSession,
  configureAuthStore,
  fetchAgents,
  invalidateAgentsCache,
  LoginFlowError,
  MfaRequiredError,
  useAuth,
  useAuthStore,
} from '@/store/auth-store';

export {
  fetchAgents,
  invalidateAgentsCache,
  LoginFlowError,
  MfaRequiredError,
  useAuth,
  useAuthStore,
};
export type { AuthValue as AuthContextValue } from '@/store/auth-store';

const SESSION_RETRY_MS = 30_000;
const DEV_SESSION_PREFIX = 'octopbot://dev-session';

function parseDevSessionParams(url: string): { url: string; token: string } | null {
  const query = url.slice(url.indexOf('?') + 1);
  const param = (key: string) => {
    const hit = query.split('&').find(p => p.startsWith(`${key}=`));
    return hit ? decodeURIComponent(hit.slice(key.length + 1)) : null;
  };
  const seededUrl = param('url');
  const seededToken = param('token');
  if (seededUrl && seededToken) {
    return { url: seededUrl, token: seededToken };
  }
  return null;
}

/**
 * Configures auth storage, restores the session, and keeps unverified
 * sessions retrying in the background.
 */
export function AuthBootstrap({
  storage,
  children,
}: {
  storage: SecureStorage;
  children: ReactNode;
}) {
  useEffect(() => {
    configureAuthStore(storage);
  }, [storage]);

  // Restore a persisted session, then validate it against the server.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let storedBase: string | null = null;
      let storedToken: string | null = null;
      let storedProfile: string | null = null;
      try {
        [storedBase, storedToken, storedProfile] = await Promise.all([
          storage.get(authInternals.BASE_URL_KEY),
          storage.get(authInternals.TOKEN_KEY),
          storage.get(authInternals.PROFILE_KEY),
        ]);
        if (__DEV__) {
          const initialUrl = await Linking.getInitialURL();
          if (initialUrl?.startsWith(DEV_SESSION_PREFIX)) {
            const seeded = parseDevSessionParams(initialUrl);
            if (seeded) {
              storedBase = seeded.url;
              storedToken = seeded.token;
              storedProfile = null;
              authInternals.tokenRef.current = seeded.token;
              await Promise.all([
                storage.set(authInternals.BASE_URL_KEY, seeded.url),
                storage.set(authInternals.TOKEN_KEY, seeded.token),
                storage.delete(authInternals.PROFILE_KEY),
              ]);
            }
          }
        }
      } catch {
        // Keychain/keystore unavailable: fall through to the login gate.
      }
      if (cancelled) {
        return;
      }
      if (!storedBase || !storedToken) {
        useAuthStore.getState().setReady(true);
        return;
      }
      const restoreGen = authInternals.sessionGenRef.current;
      useAuthStore.getState().applyRestoredCredentials(storedBase, storedToken, null);
      const restoreClient = new HttpClient({
        baseUrl: storedBase,
        getToken: () => Promise.resolve(authInternals.tokenRef.current),
        onTokenRenewed: renewed => authInternals.persistToken(renewed, restoreGen),
        onUnauthorized: () => {
          if (authInternals.sessionGenRef.current !== restoreGen) {
            return;
          }
          useAuthStore.getState().dropSession();
        },
      });
      const cached = parseCachedProfile(storedProfile, storedBase);
      const initial = resolveRestoredSession({
        hasToken: true,
        cached,
        check: { kind: 'pending' },
      });
      if (initial.phase === 'signedIn') {
        useAuthStore.setState({ user: initial.user, ready: true });
      }
      await checkSession(restoreClient, storedBase, cached);
      if (!cancelled) {
        useAuthStore.getState().setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [storage]);

  const sessionVerified = useAuthStore(s => s.sessionVerified);
  const user = useAuthStore(s => s.user);
  const baseUrl = useAuthStore(s => s.baseUrl);
  const httpClient = useAuthStore(s => s.httpClient);

  useEffect(() => {
    if (sessionVerified || !user || !baseUrl) {
      return;
    }
    const retry = () => {
      void checkSession(httpClient, baseUrl, user);
    };
    const timer = setInterval(retry, SESSION_RETRY_MS);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        retry();
      }
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [sessionVerified, user, baseUrl, httpClient]);

  // Warm-launch seeds for E2E.
  useEffect(() => {
    if (!__DEV__) {
      return;
    }
    const sub = Linking.addEventListener('url', ({ url: initialUrl }) => {
      if (!initialUrl.startsWith(DEV_SESSION_PREFIX)) {
        return;
      }
      const seeded = parseDevSessionParams(initialUrl);
      if (!seeded) {
        return;
      }
      authInternals.bumpSessionGeneration();
      const seedGen = authInternals.sessionGenRef.current;
      useAuthStore.getState().applyRestoredCredentials(seeded.url, seeded.token, null);
      void Promise.all([
        storage.set(authInternals.BASE_URL_KEY, seeded.url),
        storage.set(authInternals.TOKEN_KEY, seeded.token),
        storage.delete(authInternals.PROFILE_KEY),
      ]).then(() => {
        const restoreClient = new HttpClient({
          baseUrl: seeded.url,
          getToken: () => Promise.resolve(authInternals.tokenRef.current),
          onTokenRenewed: value => authInternals.persistToken(value, seedGen),
          onUnauthorized: () => {
            if (authInternals.sessionGenRef.current !== seedGen) {
              return;
            }
            useAuthStore.getState().dropSession();
          },
        });
        new AuthApi(restoreClient)
          .me()
          .then(me => {
            if (authInternals.sessionGenRef.current === seedGen) {
              useAuthStore.setState({ user: me });
            }
          })
          .catch(() => undefined);
      });
    });
    return () => sub.remove();
  }, [storage]);

  return children;
}

/** @deprecated Use AuthBootstrap — kept for import path stability during migration. */
export const AuthProvider = AuthBootstrap;
