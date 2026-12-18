import { useEffect, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { ChatSocket } from '@/core/chat/chat-socket';
import { sessionSocketProbe } from '@/core/chat/handshake-probe';
import { useAuthStore } from '@/store/auth-store';
import { useSessionSocket, useSessionSocketStore } from '@/store/session-socket-store';

export { useSessionSocket };

/**
 * Owns the always-on notifications/device-presence socket while signed in.
 */
export function SessionSocketBootstrap({ children }: { children: ReactNode }) {
  const ready = useAuthStore(s => s.ready);
  const user = useAuthStore(s => s.user);
  const baseUrl = useAuthStore(s => s.baseUrl);
  const sessionGeneration = useAuthStore(s => s.sessionGeneration);
  useEffect(() => {
    if (!ready || !user || !baseUrl) {
      return;
    }
    const store = useSessionSocketStore.getState();
    const socket = new ChatSocket({
      baseUrl,
      path: '/api/notifications/ws',
      name: 'session',
      tokenFactory: () => Promise.resolve(useAuthStore.getState().token),
      probeRejection: sessionSocketProbe(() => useAuthStore.getState().httpClient),
      onFrame: frame => store.dispatchFrame(frame),
      onStatus: status => store.setStatus(status),
    });
    store.setSocket(socket);
    void socket.connect().catch(() => undefined);
    return () => {
      socket.close();
      store.setSocket(null);
      store.setStatus('idle');
    };
  }, [ready, user, baseUrl, sessionGeneration]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') {
        return;
      }
      useSessionSocketStore.getState().resume();
    });
    return () => subscription.remove();
  }, []);

  return children;
}

/** @deprecated Use SessionSocketBootstrap — kept for import path stability during migration. */
export const SessionSocketProvider = SessionSocketBootstrap;
