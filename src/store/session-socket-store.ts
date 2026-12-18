import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import { ChatSocket, type ChatConnectionStatus } from '@/core/chat/chat-socket';
import type { ClientFrame, ServerFrame } from '@/core/api/types';

type FrameHandler = (frame: ServerFrame) => void;

const handlers = new Set<FrameHandler>();
const socketRef: { current: ChatSocket | null } = { current: null };

export interface SessionSocketStoreState {
  status: ChatConnectionStatus;
  setStatus: (status: ChatConnectionStatus) => void;
  send: (frame: ClientFrame) => boolean;
  subscribe: (handler: FrameHandler) => () => void;
  resume: () => void;
  connect: () => Promise<void>;
  /** Attach / detach the underlying ChatSocket instance. */
  setSocket: (socket: ChatSocket | null) => void;
  getSocket: () => ChatSocket | null;
  /** Fan-out an inbound frame to every subscriber. */
  dispatchFrame: (frame: ServerFrame) => void;
}

export const useSessionSocketStore = create<SessionSocketStoreState>(() => ({
  status: 'idle',
  setStatus: status => useSessionSocketStore.setState({ status }),
  setSocket: socket => {
    socketRef.current = socket;
  },
  getSocket: () => socketRef.current,
  dispatchFrame: frame => {
    for (const handler of handlers) {
      handler(frame);
    }
  },
  send: frame => socketRef.current?.sendFrame(frame) ?? false,
  subscribe: handler => {
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
    };
  },
  resume: () => {
    socketRef.current?.resume();
  },
  connect: async () => {
    await socketRef.current?.connect();
  },
}));

export function useSessionSocket(): Omit<
  SessionSocketStoreState,
  'setStatus' | 'setSocket' | 'getSocket' | 'dispatchFrame'
> {
  return useSessionSocketStore(
    useShallow(s => ({
      status: s.status,
      send: s.send,
      subscribe: s.subscribe,
      resume: s.resume,
      connect: s.connect,
    })),
  );
}
