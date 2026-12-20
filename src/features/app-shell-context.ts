import { Alert } from 'react-native';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import type { useRouter } from 'expo-router';

import type { DrawerRoute, DrawerTaskGroup } from '@/components/AppDrawer';
import type { AgentSummary } from '@/core/api/types';
import { agentsWithActivity } from '@/core/chat/thread-activity';
import { cacheScope } from '@/core/data-cache';
import { readDataCache } from '@/platform/data-cache';
import {
  useAppShell as useAppShellStoreHook,
  useAppShellStore,
  type ActiveChat,
} from '@/store/app-shell-store';
import { fetchAgents, useAuthStore } from '@/store/auth-store';

export type { ActiveChat };

/**
 * App-shell state lives in the Zustand store (`src/store/app-shell-store.ts`,
 * upstream #105). The fork's expert panel, finger-following drawer drag and
 * drawer-tree cache have no store fields yet, so they ride in this small
 * extension store and `useAppShell` below composes both into the fork's
 * original value shape — existing callers keep working unchanged. Fold this
 * extension into `src/store/app-shell-store.ts` when that file is next
 * touched; nothing outside this module and `app-shell.tsx` should import it.
 */
interface AppShellExtensionState {
  /** Requested expert-panel state — the panel animates toward it. */
  expertOpen: boolean;
  /** True while the expert panel is mounted (open or animating shut). */
  expertPresented: boolean;
  /** Full expert summaries for the profile panel (drawer groups carry less). */
  agents: AgentSummary[];
  /** True once `agents` came from the network, not the drawer-tree cache. */
  agentsFresh: boolean;
  /** Reactive mirror of the store's active-chat ref, for the expert panel. */
  activeChat: ActiveChat | null;
  /**
   * True while the focused conversation is the one main chat. The
   * leftward swipe then pulls in the main-chat configuration panel,
   * never the host expert's profile.
   */
  activeMainChat: boolean;
  setAgents: (agents: AgentSummary[], fresh: boolean) => void;
  setActiveChatMirror: (chat: ActiveChat | null) => void;
  setActiveMainChat: (active: boolean) => void;
  resetExtension: () => void;
}

export const useAppShellExtensionStore = create<AppShellExtensionState>(set => ({
  expertOpen: false,
  expertPresented: false,
  agents: [],
  agentsFresh: false,
  activeChat: null,
  activeMainChat: false,
  setAgents: (agents, fresh) => set({ agents, agentsFresh: fresh }),
  setActiveChatMirror: chat => set({ activeChat: chat }),
  setActiveMainChat: active => set({ activeMainChat: active }),
  resetExtension: () =>
    set({
      expertOpen: false,
      expertPresented: false,
      agents: [],
      agentsFresh: false,
      activeChat: null,
      activeMainChat: false,
    }),
}));

type AppRouter = ReturnType<typeof useRouter>;

interface AppShellExtensionDeps {
  router: AppRouter | null;
  loadError: { title: string; refreshFailed: string; retry: string; cancel: string };
}

const deps: AppShellExtensionDeps = {
  router: null,
  loadError: { title: '', refreshFailed: '', retry: '', cancel: '' },
};

/** Bound by AppShellBootstrap (router + i18n live in React, state does not). */
export function bindAppShellExtensionRouter(router: AppRouter): void {
  deps.router = router;
}

export function bindAppShellLoadErrorStrings(strings: AppShellExtensionDeps['loadError']): void {
  deps.loadError = strings;
}

function closeExpertPanel(): void {
  useAppShellExtensionStore.setState({ expertOpen: false });
}

/** Panels are mutually exclusive: opening one closes the other. */
function openDrawer(): void {
  closeExpertPanel();
  useAppShellStore.getState().openDrawer();
}

/**
 * Edge drag began: mount the drawer (still closed) so it can follow the
 * finger, and refresh the rows that may have settled since the last read —
 * the store's `openDrawer` without flipping `drawerOpen`.
 */
function beginDrawerDrag(): void {
  const store = useAppShellStore.getState();
  const active = store.getActiveChat();
  useAppShellStore.setState({ drawerPresented: true, drawerActiveChat: active });
  const agentIds = new Set(agentsWithActivity(store.drawerGroups));
  if (active) {
    agentIds.add(active.agentId);
  }
  for (const agentId of agentIds) {
    store.refreshAgentThreads(agentId);
  }
}

function openExpert(): void {
  useAppShellStore.getState().closeDrawer();
  useAppShellExtensionStore.setState({ expertPresented: true, expertOpen: true });
}

/** Chat swipe locked leftward: mount the panel so it can follow the finger. */
function beginExpertDrag(): void {
  useAppShellStore.getState().closeDrawer();
  useAppShellExtensionStore.setState({ expertPresented: true });
}

function closeExpert(): void {
  closeExpertPanel();
}

/** Called by the panel once its close animation completes. */
function finishExpertClose(): void {
  // Same stale-callback guard as the drawer's finishDrawerClose: never
  // unmount a panel that is currently requested open.
  if (!useAppShellExtensionStore.getState().expertOpen) {
    useAppShellExtensionStore.setState({ expertPresented: false });
  }
}

/** Opens the active expert's detail/settings screen. */
function openActiveExpertDetail(): void {
  const { activeChat, agents } = useAppShellExtensionStore.getState();
  const agentId = activeChat?.agentId ?? useAppShellStore.getState().getActiveChat()?.agentId;
  if (!agentId || !deps.router) {
    return;
  }
  closeExpertPanel();
  deps.router.push({
    pathname: '/experts/[agentId]',
    params: { agentId, name: agents.find(a => a.agent_id === agentId)?.name ?? '' },
  });
}

/** Opens 设置 → 默认主聊专家 from the main-chat panel. */
function openMainChatExpertSettings(): void {
  if (!deps.router) {
    return;
  }
  closeExpertPanel();
  deps.router.push('/settings/main-chat-expert');
}

/** Opens 设置 → 主聊头像 from the main-chat panel. */
function openMainChatAvatarSettings(): void {
  if (!deps.router) {
    return;
  }
  closeExpertPanel();
  deps.router.push('/settings/main-chat-avatar');
}

/**
 * Drawer navigation. The store knows the upstream routes; the fork's
 * 资源库 route is handled here so it does not fall through to Settings.
 */
function navigate(route: DrawerRoute): void {
  if ((route === 'resources' || route === 'browser' || route === 'spaces') && deps.router) {
    useAppShellStore.getState().closeDrawer();
    deps.router.push(route === 'resources' ? '/resources' : route === 'spaces' ? '/spaces' : '/browser');
    return;
  }
  useAppShellStore.getState().navigate(route);
}

function setActiveChat(chat: ActiveChat | null): void {
  useAppShellStore.getState().setActiveChat(chat);
  useAppShellExtensionStore.getState().setActiveChatMirror(chat);
}

function clearActiveChatIf(chat: ActiveChat): void {
  useAppShellStore.getState().clearActiveChatIf(chat);
  const mirror = useAppShellExtensionStore.getState().activeChat;
  if (mirror && mirror.agentId === chat.agentId && mirror.threadId === chat.threadId) {
    useAppShellExtensionStore.getState().setActiveChatMirror(null);
  }
}

let lastLoadAlertAt = 0;

/**
 * Drawer-tree reload with the fork's stale-while-revalidate cache: paint the
 * cached tree first so the drawer is never blank, then let the store's
 * network reload replace it. The store does not expose its agent list or a
 * completion signal, so the full summaries are fetched alongside (one extra
 * agents request per reload) and a failure with rows already on screen
 * alerts with retry, throttled — instead of failing silently behind stale
 * rows. Cache writes happen in AppShellBootstrap, which watches the tree.
 */
export function reloadAppShell(): void {
  const { ready, user, baseUrl, httpClient } = useAuthStore.getState();
  if (!ready || !user) {
    return;
  }
  const forUserId = user.id;
  const scope = cacheScope(baseUrl, user.id);
  if (scope && useAppShellStore.getState().drawerGroups.length === 0) {
    void readDataCache<{ agents: AgentSummary[]; groups: DrawerTaskGroup[] }>(
      scope,
      'drawer-tree',
    ).then(cached => {
      if (
        cached &&
        useAuthStore.getState().user?.id === forUserId &&
        useAppShellStore.getState().drawerGroups.length === 0
      ) {
        useAppShellExtensionStore.getState().setAgents(cached.agents, false);
        useAppShellStore.getState().hydrateDrawerGroups(cached.groups);
      }
    });
  }
  useAppShellStore.getState().reload();
  void fetchAgents(httpClient, user).then(
    agents => {
      if (useAuthStore.getState().user?.id === forUserId) {
        useAppShellExtensionStore.getState().setAgents(agents, true);
      }
    },
    () => {
      const now = Date.now();
      if (
        useAppShellStore.getState().drawerGroups.length > 0 &&
        now - lastLoadAlertAt > 60_000 &&
        deps.loadError.title
      ) {
        lastLoadAlertAt = now;
        Alert.alert(deps.loadError.title, deps.loadError.refreshFailed, [
          { text: deps.loadError.cancel, style: 'cancel' },
          { text: deps.loadError.retry, onPress: () => reloadAppShell() },
        ]);
      }
    },
  );
}

export type AppShellValue = ReturnType<typeof useAppShellStoreHook> & {
  /** Edge drag began: mount the drawer (still closed) so it can follow. */
  beginDrawerDrag: () => void;
  /** Requested expert-panel state — the panel animates toward it. */
  expertOpen: boolean;
  /** True while the expert panel is mounted (open or animating shut). */
  expertPresented: boolean;
  openExpert: () => void;
  /** Chat swipe locked leftward: mount the panel so it can follow. */
  beginExpertDrag: () => void;
  closeExpert: () => void;
  /** Called by the panel once its close animation completes. */
  finishExpertClose: () => void;
  /** The on-screen conversation's expert summary, when known. */
  activeAgent: AgentSummary | null;
  /** Full expert summaries, for panel current-value rows. */
  agents: AgentSummary[];
  /** True while the focused conversation is the one main chat. */
  activeMainChat: boolean;
  /** The focused thread reports whether it is the main chat. */
  setActiveMainChat: (active: boolean) => void;
  /** Opens 设置 → 默认主聊专家 from the main-chat panel. */
  openMainChatExpertSettings: () => void;
  /** Opens 设置 → 主聊头像 from the main-chat panel. */
  openMainChatAvatarSettings: () => void;
  /** Opens the active expert's detail/settings screen. */
  openActiveExpertDetail: () => void;
};

/**
 * Compatibility hook: the upstream store value plus the fork extension,
 * in the shape fork callers already destructure. Action identities are
 * module-stable so effect dependencies on them do not churn.
 */
export function useAppShell(): AppShellValue {
  const shell = useAppShellStoreHook();
  const user = useAuthStore(s => s.user);
  const extension = useAppShellExtensionStore(
    useShallow(s => ({
      expertOpen: s.expertOpen,
      expertPresented: s.expertPresented,
      agents: s.agents,
      activeChat: s.activeChat,
      activeMainChat: s.activeMainChat,
    })),
  );
  const activeAgent =
    extension.agents.find(a => a.agent_id === extension.activeChat?.agentId) ?? null;
  return {
    ...shell,
    openDrawer,
    beginDrawerDrag,
    expertOpen: extension.expertOpen,
    expertPresented: extension.expertPresented,
    openExpert,
    beginExpertDrag,
    closeExpert,
    finishExpertClose,
    activeAgent: user ? activeAgent : null,
    agents: user ? extension.agents : [],
    activeMainChat: user ? extension.activeMainChat : false,
    setActiveMainChat: useAppShellExtensionStore.getState().setActiveMainChat,
    openMainChatExpertSettings,
    openMainChatAvatarSettings,
    openActiveExpertDetail,
    reload: reloadAppShell,
    navigate,
    setActiveChat,
    clearActiveChatIf,
  };
}
