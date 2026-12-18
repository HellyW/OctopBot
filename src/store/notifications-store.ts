import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import type { NotificationPermissionState } from '@/platform/notifications';
import type { SecureStorage } from '@/platform/secure-storage';

const ENABLED_KEY = 'notifications.enabled';

export interface NotificationsStoreState {
  enabled: boolean;
  permission: NotificationPermissionState;
  liveUnread: boolean;
  setEnabled: (next: boolean) => void;
  setPermission: (permission: NotificationPermissionState) => void;
  setLiveUnread: (liveUnread: boolean) => void;
  clearLiveUnread: () => void;
  hydrateEnabled: () => Promise<void>;
}

let storage: SecureStorage | null = null;

export function configureNotificationsStore(next: SecureStorage): void {
  storage = next;
}

export function notificationsStorage(): SecureStorage | null {
  return storage;
}

export const ENABLED_STORAGE_KEY = ENABLED_KEY;

export const useNotificationsStore = create<NotificationsStoreState>(set => ({
  enabled: true,
  permission: 'undetermined',
  liveUnread: false,
  setPermission: permission => set({ permission }),
  setLiveUnread: liveUnread => set({ liveUnread }),
  clearLiveUnread: () => set({ liveUnread: false }),
  setEnabled: next => {
    set({ enabled: next, ...(next ? {} : { liveUnread: false }) });
    if (storage) {
      void storage.set(ENABLED_KEY, String(next)).catch(() => undefined);
    }
  },
  hydrateEnabled: async () => {
    if (!storage) {
      return;
    }
    try {
      const value = await storage.get(ENABLED_KEY);
      if (value === 'false') {
        set({ enabled: false });
      }
    } catch {
      // Keep default (enabled).
    }
  },
}));

export type NotificationsValue = {
  enabled: boolean;
  setEnabled: (next: boolean) => void;
  permission: NotificationPermissionState;
  refreshPermission: () => Promise<void>;
  requestPermission: () => Promise<NotificationPermissionState>;
  liveUnread: boolean;
  clearLiveUnread: () => void;
  notifyReply: (agentId: string, threadId: string, markdown: string, title?: string | null) => void;
  askPermissionInContext: () => void;
};

/** Bound action slots filled by NotificationsBootstrap. */
export const notificationsActions: {
  refreshPermission: () => Promise<void>;
  requestPermission: () => Promise<NotificationPermissionState>;
  notifyReply: (agentId: string, threadId: string, markdown: string, title?: string | null) => void;
  askPermissionInContext: () => void;
} = {
  refreshPermission: async () => undefined,
  requestPermission: async () => 'undetermined',
  notifyReply: () => undefined,
  askPermissionInContext: () => undefined,
};

export function useNotifications(): NotificationsValue {
  const state = useNotificationsStore(
    useShallow(s => ({
      enabled: s.enabled,
      setEnabled: s.setEnabled,
      permission: s.permission,
      liveUnread: s.liveUnread,
      clearLiveUnread: s.clearLiveUnread,
    })),
  );
  return {
    ...state,
    refreshPermission: () => notificationsActions.refreshPermission(),
    requestPermission: () => notificationsActions.requestPermission(),
    notifyReply: (...args) => notificationsActions.notifyReply(...args),
    askPermissionInContext: () => notificationsActions.askPermissionInContext(),
  };
}
