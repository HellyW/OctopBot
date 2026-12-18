import { useEffect, useRef, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { useNavigationContainerRef, useRouter } from 'expo-router';

import { cacheScope } from '@/core/data-cache';
import {
  bindAppShellExtensionRouter,
  bindAppShellLoadErrorStrings,
  reloadAppShell,
  useAppShell,
  useAppShellExtensionStore,
} from '@/features/app-shell-context';
import { writeDataCache } from '@/platform/data-cache';
import {
  bindAppShellRouter,
  bindAppShellStrings,
  LIVE_REFRESH_MS,
  liveAgentsKeyFromGroups,
  useAppShellStore,
} from '@/store/app-shell-store';
import { useAuthStore } from '@/store/auth-store';
import { useI18n } from '@/i18n/I18nProvider';

export type { DrawerRoute } from '@/components/AppDrawer';
export type { ActiveChat, AppShellValue } from '@/features/app-shell-context';
export { useAppShell };

/**
 * Binds router / i18n into the app-shell store and keeps the drawer tree
 * in sync with the signed-in session. Fork additions on top of the store:
 * the expert-panel extension bindings, the stale-while-revalidate
 * drawer-tree cache (painted in `reloadAppShell`, written here), and a
 * foreground-return reload so badges that landed while backgrounded do
 * not stay stale until the drawer opens.
 */
export function AppShellBootstrap({ children }: { children: ReactNode }) {
  const router = useRouter();
  const navigationRef = useNavigationContainerRef();
  const { t: strings } = useI18n();
  const userId = useAuthStore(s => s.user?.id ?? null);
  const baseUrl = useAuthStore(s => s.baseUrl);
  const ready = useAuthStore(s => s.ready);
  const user = useAuthStore(s => s.user);
  const drawerPresented = useAppShellStore(s => s.drawerPresented);
  const groups = useAppShellStore(s => s.drawerGroups);
  const agents = useAppShellExtensionStore(s => s.agents);
  const agentsFresh = useAppShellExtensionStore(s => s.agentsFresh);
  const liveAgentsKey = liveAgentsKeyFromGroups(groups);

  useEffect(() => {
    bindAppShellRouter(router, navigationRef);
    bindAppShellExtensionRouter(router);
  }, [router, navigationRef]);

  useEffect(() => {
    bindAppShellStrings({
      pin: strings.drawer.pin,
      pinFailed: strings.drawer.pinFailed,
      renameTitle: strings.drawer.renameTitle,
      renameFailed: strings.drawer.renameFailed,
      deleteThreadTitle: strings.drawer.deleteThreadTitle,
      deleteThreadActive: strings.drawer.deleteThreadActive,
      deleteThreadFailed: strings.drawer.deleteThreadFailed,
    });
    bindAppShellLoadErrorStrings({
      title: strings.loadError.title,
      refreshFailed: strings.loadError.refreshFailed,
      retry: strings.loadError.retry,
      cancel: strings.common.cancel,
    });
  }, [strings.drawer, strings.loadError, strings.common.cancel]);

  useEffect(() => {
    useAppShellStore.getState().syncActiveUserId(userId);
  }, [userId]);

  useEffect(() => {
    if (user && ready) {
      reloadAppShell();
      return;
    }
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (!cancelled) {
        useAppShellStore.getState().resetForSignedOut();
        useAppShellExtensionStore.getState().resetExtension();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, ready]);

  // Foreground return: approvals and replies that landed while the app was
  // backgrounded were never announced on the session socket, so the drawer
  // badges (needs-answer included) would stay stale until the drawer opens.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        reloadAppShell();
      }
    });
    return () => subscription.remove();
  }, []);

  // Persist the drawer tree for the next cold start's cache paint. Only
  // network-fresh agents are written, so a cache paint never re-stamps
  // stale rows as fresh; debounced because activity reports churn groups.
  const cacheTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const scope = cacheScope(baseUrl, userId);
    if (!scope || !agentsFresh || agents.length === 0 || groups.length === 0) {
      return;
    }
    if (cacheTimerRef.current !== null) {
      clearTimeout(cacheTimerRef.current);
    }
    cacheTimerRef.current = setTimeout(() => {
      cacheTimerRef.current = null;
      void writeDataCache(scope, 'drawer-tree', { agents, groups });
    }, 1_500);
    return () => {
      if (cacheTimerRef.current !== null) {
        clearTimeout(cacheTimerRef.current);
        cacheTimerRef.current = null;
      }
    };
  }, [baseUrl, userId, agents, agentsFresh, groups]);

  useEffect(() => {
    if (!drawerPresented || liveAgentsKey === '') {
      return;
    }
    const agentIds = liveAgentsKey.split('\n');
    const timer = setInterval(() => {
      const refresh = useAppShellStore.getState().refreshAgentThreads;
      for (const agentId of agentIds) {
        refresh(agentId);
      }
    }, LIVE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [drawerPresented, liveAgentsKey]);

  return children;
}

/** @deprecated Use AppShellBootstrap — kept for import path stability during migration. */
export const AppShellProvider = AppShellBootstrap;
