import { Alert } from 'react-native';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { useNavigationContainerRef, useRouter } from 'expo-router';

import type { DrawerRoute, DrawerTaskGroup, DrawerThread } from '@/components/AppDrawer';
import type { ThreadSummary } from '@/core/api/types';
import { OctopApiError } from '@/core/api/errors';
import { ThreadsApi } from '@/core/api/threads';
import {
  agentsWithActivity,
  threadActivityFromSummary,
  withThreadActivity,
  type ThreadActivity,
} from '@/core/chat/thread-activity';
import { createRequestSequence, type RequestTicket } from '@/core/request-sequence';
import { fetchAgents, useAuthStore } from '@/store/auth-store';
import { planThreadOpen, readChatStack } from '@/features/chat-stack';
import { MAIN_CHAT_THREAD_TITLE } from '@/core/main-chat';
import { useChatPreferencesStore } from '@/store/chat-preferences-store';
import { threadActivityTime } from '@/utils/drawer-threads';
import { ackRead, applyReadAcks, type ReadAckBaselines } from '@/utils/read-acks';

export type ActiveChat = { agentId: string; threadId: string };

const TREE_REQUEST = 'tree';
const threadsRequest = (agentId: string) => `threads:${agentId}`;
const requests = createRequestSequence();

const activeUserIdRef: { current: string | null } = { current: null };
const openChatRef: { current: ActiveChat | null } = { current: null };
const groupsRef: { current: DrawerTaskGroup[] } = { current: [] };
/**
 * Replies already read in the main chat (or on screen) whose server
 * unread count may not have caught up: refreshes subtract these
 * baselines so the expert thread never re-badges for a reply the user
 * already saw in the main chat. See src/utils/read-acks.ts.
 */
const readAckBaselinesRef: { current: ReadAckBaselines } = { current: new Map() };

function withReadAcks<G extends { agentId: string; items: DrawerThread[] }>(groups: G[]): G[] {
  const applied = applyReadAcks(groups, readAckBaselinesRef.current);
  readAckBaselinesRef.current = applied.baselines;
  return applied.groups;
}

type NavRef = ReturnType<typeof useNavigationContainerRef>;
type AppRouter = ReturnType<typeof useRouter>;

interface AppShellDeps {
  router: AppRouter | null;
  navigationRef: NavRef | null;
  strings: {
    pin: string;
    pinFailed: string;
    renameTitle: string;
    renameFailed: string;
    deleteThreadTitle: string;
    deleteThreadActive: string;
    deleteThreadFailed: string;
  };
}

const deps: AppShellDeps = {
  router: null,
  navigationRef: null,
  strings: {
    pin: '',
    pinFailed: '',
    renameTitle: '',
    renameFailed: '',
    deleteThreadTitle: '',
    deleteThreadActive: '',
    deleteThreadFailed: '',
  },
};

export function bindAppShellRouter(router: AppRouter, navigationRef: NavRef): void {
  deps.router = router;
  deps.navigationRef = navigationRef;
}

export function bindAppShellStrings(strings: AppShellDeps['strings']): void {
  deps.strings = strings;
}

function mapThread(
  t: Pick<
    ThreadSummary,
    | 'thread_id'
    | 'title'
    | 'pinned'
    | 'unread_count'
    | 'last_active'
    | 'created_at'
    | 'turn_active'
    | 'awaiting_user'
  >,
): DrawerThread {
  return {
    threadId: t.thread_id,
    title: t.title?.trim() ?? '',
    pinned: t.pinned,
    unreadCount: t.unread_count ?? 0,
    lastActive: threadActivityTime(t),
    activity: threadActivityFromSummary(t),
  };
}

function sortThreads(items: DrawerThread[]): DrawerThread[] {
  return [...items].sort((a, b) => {
    if (a.pinned !== b.pinned) {
      return a.pinned ? -1 : 1;
    }
    return 0;
  });
}

function isCurrentThreadsReply(ticket: RequestTicket): boolean {
  return ticket.isCurrent() && !requests.appliedSince(TREE_REQUEST, ticket);
}

function setGroups(updater: (prev: DrawerTaskGroup[]) => DrawerTaskGroup[]): void {
  const next = updater(useAppShellStore.getState().drawerGroups);
  groupsRef.current = next;
  useAppShellStore.setState({ drawerGroups: next });
}

export interface AppShellStoreState {
  drawerOpen: boolean;
  drawerPresented: boolean;
  drawerGroups: DrawerTaskGroup[];
  drawerActiveChat: ActiveChat | null;
  openDrawer: () => void;
  closeDrawer: () => void;
  finishDrawerClose: () => void;
  reload: () => void;
  refreshAgentThreads: (agentId: string) => void;
  getActiveChat: () => ActiveChat | null;
  navigate: (route: DrawerRoute) => void;
  loadGroupThreads: (group: DrawerTaskGroup) => void;
  openThread: (group: DrawerTaskGroup, thread: { threadId: string; title: string }) => void;
  openConversation: (agentId: string, threadId: string, title?: string) => void;
  setActiveChat: (chat: ActiveChat | null) => void;
  clearActiveChatIf: (chat: ActiveChat) => void;
  /**
   * Clear a thread's unread locally and baseline it against refreshes.
   * `ackedReplies` counts replies read before any drawer row existed
   * (a main-chat reply settling on a new expert thread).
   */
  markThreadRead: (agentId: string, threadId: string, ackedReplies?: number) => void;
  /** Paint the cached drawer tree, read-ack baselines applied. */
  hydrateDrawerGroups: (groups: DrawerTaskGroup[]) => void;
  reportThreadActivity: (agentId: string, threadId: string, activity: ThreadActivity) => void;
  pinThread: (group: DrawerTaskGroup, thread: DrawerThread) => void;
  renameThread: (group: DrawerTaskGroup, thread: DrawerThread, title: string) => void;
  deleteThread: (group: DrawerTaskGroup, thread: DrawerThread) => void;
  /** Clears account-scoped drawer state after logout. */
  resetForSignedOut: () => void;
  syncActiveUserId: (userId: string | null) => void;
}

export const useAppShellStore = create<AppShellStoreState>((set, get) => ({
  drawerOpen: false,
  drawerPresented: false,
  drawerGroups: [],
  drawerActiveChat: null,
  syncActiveUserId: userId => {
    if (activeUserIdRef.current !== userId) {
      readAckBaselinesRef.current = new Map();
    }
    activeUserIdRef.current = userId;
  },
  resetForSignedOut: () => {
    requests.reset();
    groupsRef.current = [];
    readAckBaselinesRef.current = new Map();
    openChatRef.current = null;
    set({
      drawerGroups: [],
      drawerOpen: false,
      drawerPresented: false,
      drawerActiveChat: null,
    });
  },
  closeDrawer: () => set({ drawerOpen: false }),
  // A stale cancel/settle callback (a swipe that lost to the menu tap, a
  // close animation superseded by a reopen) must not unmount a drawer that
  // is currently requested open — that left the main surface shifted with
  // no panel until a second menu tap remounted it.
  finishDrawerClose: () => {
    if (!get().drawerOpen) {
      set({ drawerPresented: false });
    }
  },
  getActiveChat: () => openChatRef.current,
  reload: () => {
    const { ready, user, httpClient } = useAuthStore.getState();
    if (!ready || !user) {
      return;
    }
    const forUserId = user.id;
    const ticket = requests.begin(TREE_REQUEST);
    void (async () => {
      try {
        const agents = await fetchAgents(httpClient, user);
        const threadsApi = new ThreadsApi(httpClient);
        const populated = await Promise.all(
          agents.map(async a => ({
            agent: a,
            threads: await threadsApi.list(a.agent_id).catch(() => null),
          })),
        );
        if (activeUserIdRef.current !== forUserId || !ticket.isCurrent()) {
          return;
        }
        ticket.markApplied();
        setGroups(prev =>
          withReadAcks(
            populated
              .map(({ agent, threads }): DrawerTaskGroup => {
                const existing = prev.find(g => g.agentId === agent.agent_id);
                const keep =
                  existing !== undefined &&
                  (threads === null ||
                    requests.appliedSince(threadsRequest(agent.agent_id), ticket));
                return {
                  name: agent.name,
                  agentId: agent.agent_id,
                  items: keep ? existing.items : sortThreads((threads ?? []).map(mapThread)),
                  threadsLoaded: true,
                  iconName: agent.icon_name,
                  iconUrl: agent.icon_url,
                  color: agent.color,
                  bridge: agent.bridge,
                  bridgeConnectionName: agent.bridge_connection_name ?? undefined,
                };
              })
              .filter(group => group.items.length > 0),
          ),
        );
      } catch {
        // Drawer keeps the previous tree on refresh failures.
      }
    })();
  },
  refreshAgentThreads: (agentId: string) => {
    const { ready, user, httpClient } = useAuthStore.getState();
    if (!ready || !user) {
      return;
    }
    const forUserId = user.id;
    const ticket = requests.begin(threadsRequest(agentId));
    void (async () => {
      try {
        const threads = await new ThreadsApi(httpClient).list(agentId).catch(() => null);
        if (!threads || activeUserIdRef.current !== forUserId || !isCurrentThreadsReply(ticket)) {
          return;
        }
        const known = groupsRef.current.some(g => g.agentId === agentId);
        let meta: {
          name: string;
          iconName?: string | null;
          iconUrl?: string | null;
          color?: string | null;
          bridge?: boolean;
          bridgeConnectionName?: string;
        } | null = null;
        if (!known) {
          const agents = await fetchAgents(httpClient, user).catch(() => []);
          const agent = agents.find(a => a.agent_id === agentId);
          if (!agent) {
            return;
          }
          meta = {
            name: agent.name,
            iconName: agent.icon_name,
            iconUrl: agent.icon_url,
            color: agent.color,
            bridge: agent.bridge,
            bridgeConnectionName: agent.bridge_connection_name ?? undefined,
          };
        }
        if (activeUserIdRef.current !== forUserId || !isCurrentThreadsReply(ticket)) {
          return;
        }
        ticket.markApplied();
        setGroups(prev => {
          const existing = prev.find(g => g.agentId === agentId);
          if (existing) {
            return prev.map(g =>
              g.agentId === agentId
                ? {
                    ...g,
                    threadsLoaded: true,
                    items: sortThreads(
                      withReadAcks([{ agentId, items: threads.map(mapThread) }])[0].items,
                    ),
                  }
                : g,
            );
          }
          if (!meta || threads.length === 0) {
            return prev;
          }
          return [
            ...prev,
            {
              name: meta.name,
              agentId,
              items: sortThreads(
                withReadAcks([{ agentId, items: threads.map(mapThread) }])[0].items,
              ),
              threadsLoaded: true,
              iconName: meta.iconName,
              iconUrl: meta.iconUrl,
              color: meta.color,
              bridge: meta.bridge,
              bridgeConnectionName: meta.bridgeConnectionName,
            },
          ];
        });
      } catch {
        // A failed refresh leaves the current tree alone.
      }
    })();
  },
  loadGroupThreads: (group: DrawerTaskGroup) => {
    if (group.threadsLoaded) {
      return;
    }
    const { httpClient } = useAuthStore.getState();
    const ticket = requests.begin(threadsRequest(group.agentId));
    void new ThreadsApi(httpClient)
      .list(group.agentId)
      .then(threads => {
        if (!isCurrentThreadsReply(ticket)) {
          return;
        }
        ticket.markApplied();
        setGroups(prev =>
          prev.map(g =>
            g.agentId === group.agentId
              ? {
                  ...g,
                  threadsLoaded: true,
                  items: sortThreads(
                    withReadAcks([{ agentId: group.agentId, items: threads.map(mapThread) }])[0]
                      .items,
                  ),
                }
              : g,
          ),
        );
      })
      .catch(() => {
        // Leave unloaded; the next expand retries.
      });
  },
  openConversation: (agentId, threadId, title) => {
    set({ drawerOpen: false });
    const router = deps.router;
    const navigationRef = deps.navigationRef;
    if (!router || !navigationRef) {
      return;
    }
    const open = openChatRef.current;
    const stack = readChatStack(navigationRef.getRootState());
    const plan = planThreadOpen(stack, open?.agentId === agentId && open.threadId === threadId);
    if (plan === 'close') {
      return;
    }
    if (plan === 'focus') {
      // Already on top of the chat stack behind another tab: reveal it.
      router.navigate('/chat');
      return;
    }
    const href = {
      pathname: '/chat/[threadId]',
      params: {
        threadId: 'open',
        agent: agentId,
        thread: threadId,
        ...(title ? { title } : {}),
        // The main-chat thread always opens as the main chat, never as a
        // direct conversation with the default expert.
        ...(title === MAIN_CHAT_THREAD_TITLE && useChatPreferencesStore.getState().mainChatEnabled
          ? { main: '1' }
          : {}),
      },
    } as const;
    if (plan === 'replace') {
      router.replace(href);
      return;
    }
    if (plan === 'rebase' && stack?.chatStackKey) {
      navigationRef.dispatch({ type: 'POP_TO_TOP', target: stack.chatStackKey });
    }
    router.push(href);
  },
  openThread: (group, thread) => {
    get().openConversation(group.agentId, thread.threadId, thread.title);
  },
  setActiveChat: chat => {
    const previous = openChatRef.current;
    openChatRef.current = chat;
    const changed =
      chat !== null &&
      (previous === null ||
        previous.agentId !== chat.agentId ||
        previous.threadId !== chat.threadId);
    if (changed) {
      get().refreshAgentThreads(chat.agentId);
    }
  },
  clearActiveChatIf: chat => {
    const open = openChatRef.current;
    if (open && open.agentId === chat.agentId && open.threadId === chat.threadId) {
      openChatRef.current = null;
    }
  },
  markThreadRead: (agentId, threadId, ackedReplies = 0) => {
    const observed =
      groupsRef.current
        .find(g => g.agentId === agentId)
        ?.items.find(item => item.threadId === threadId)?.unreadCount ?? 0;
    readAckBaselinesRef.current = ackRead(
      readAckBaselinesRef.current,
      agentId,
      threadId,
      observed,
      ackedReplies,
    );
    setGroups(prev =>
      prev.map(g =>
        g.agentId !== agentId
          ? g
          : {
              ...g,
              items: g.items.map(item =>
                item.threadId === threadId ? { ...item, unreadCount: 0 } : item,
              ),
            },
      ),
    );
  },
  hydrateDrawerGroups: groups => {
    setGroups(() => withReadAcks(groups));
  },
  reportThreadActivity: (agentId, threadId, activity) => {
    setGroups(prev => {
      let changed = false;
      const next = prev.map(g => {
        if (g.agentId !== agentId) {
          return g;
        }
        const items = withThreadActivity(g.items, threadId, activity);
        if (items === g.items) {
          return g;
        }
        changed = true;
        return { ...g, items };
      });
      return changed ? next : prev;
    });
  },
  pinThread: (group, thread) => {
    const previous = thread.pinned;
    const next = !previous;
    const { httpClient } = useAuthStore.getState();
    setGroups(prev =>
      prev.map(g =>
        g.agentId !== group.agentId
          ? g
          : {
              ...g,
              items: sortThreads(
                g.items.map(item =>
                  item.threadId === thread.threadId ? { ...item, pinned: next } : item,
                ),
              ),
            },
      ),
    );
    void new ThreadsApi(httpClient)
      .update(group.agentId, thread.threadId, { pinned: next })
      .catch(() => {
        setGroups(prev =>
          prev.map(g =>
            g.agentId !== group.agentId
              ? g
              : {
                  ...g,
                  items: sortThreads(
                    g.items.map(item =>
                      item.threadId === thread.threadId ? { ...item, pinned: previous } : item,
                    ),
                  ),
                },
          ),
        );
        Alert.alert(deps.strings.pin, deps.strings.pinFailed);
      });
  },
  renameThread: (group, thread, title) => {
    const { httpClient } = useAuthStore.getState();
    const replaceTitle = (from: string | null, to: string) =>
      setGroups(prev =>
        prev.map(g =>
          g.agentId !== group.agentId
            ? g
            : {
                ...g,
                items: g.items.map(item =>
                  item.threadId === thread.threadId && (from === null || item.title === from)
                    ? { ...item, title: to }
                    : item,
                ),
              },
        ),
      );
    replaceTitle(null, title);
    void new ThreadsApi(httpClient).update(group.agentId, thread.threadId, { title }).then(
      updated => {
        const stored = updated.title?.trim();
        if (stored && stored !== title) {
          replaceTitle(title, stored);
        }
      },
      () => {
        replaceTitle(title, thread.title);
        Alert.alert(deps.strings.renameTitle, deps.strings.renameFailed);
      },
    );
  },
  deleteThread: (group, thread) => {
    const { httpClient } = useAuthStore.getState();
    const router = deps.router;
    void (async () => {
      try {
        await new ThreadsApi(httpClient).remove(group.agentId, thread.threadId);
      } catch (error) {
        const active =
          error instanceof OctopApiError &&
          (error.code === 'THREAD_TURN_ACTIVE' || error.status === 409);
        Alert.alert(
          deps.strings.deleteThreadTitle,
          active ? deps.strings.deleteThreadActive : deps.strings.deleteThreadFailed,
        );
        return;
      }

      setGroups(prev =>
        prev
          .map(g =>
            g.agentId !== group.agentId
              ? g
              : {
                  ...g,
                  items: g.items.filter(item => item.threadId !== thread.threadId),
                },
          )
          .filter(g => g.items.length > 0),
      );

      const open = openChatRef.current;
      if (open?.agentId === group.agentId && open.threadId === thread.threadId) {
        openChatRef.current = null;
        router?.dismissTo('/chat');
      }
    })();
  },
  openDrawer: () => {
    set({ drawerPresented: true, drawerOpen: true });
    const agentIds = new Set(agentsWithActivity(groupsRef.current));
    const active = openChatRef.current;
    set({ drawerActiveChat: active });
    if (active) {
      agentIds.add(active.agentId);
    }
    for (const agentId of agentIds) {
      get().refreshAgentThreads(agentId);
    }
  },
  navigate: route => {
    set({ drawerOpen: false });
    const router = deps.router;
    if (!router) {
      return;
    }
    if (route === 'chat' || route === 'experts' || route === 'automation' || route === 'me') {
      router.navigate(`/${route}`);
      return;
    }
    if (route === 'knowledge') {
      router.push('/knowledge');
      return;
    }
    if (route === 'usage') {
      router.push('/usage');
      return;
    }
    if (route === 'connect') {
      router.push('/connect');
      return;
    }
    router.push('/settings');
  },
}));

export function useAppShell(): Omit<
  AppShellStoreState,
  'refreshAgentThreads' | 'resetForSignedOut' | 'syncActiveUserId' | 'hydrateDrawerGroups'
> {
  const user = useAuthStore(s => s.user);
  const shell = useAppShellStore(
    useShallow(s => ({
      drawerOpen: s.drawerOpen,
      drawerPresented: s.drawerPresented,
      drawerGroups: s.drawerGroups,
      drawerActiveChat: s.drawerActiveChat,
      openDrawer: s.openDrawer,
      closeDrawer: s.closeDrawer,
      finishDrawerClose: s.finishDrawerClose,
      reload: s.reload,
      getActiveChat: s.getActiveChat,
      navigate: s.navigate,
      loadGroupThreads: s.loadGroupThreads,
      openThread: s.openThread,
      openConversation: s.openConversation,
      setActiveChat: s.setActiveChat,
      clearActiveChatIf: s.clearActiveChatIf,
      markThreadRead: s.markThreadRead,
      reportThreadActivity: s.reportThreadActivity,
      pinThread: s.pinThread,
      renameThread: s.renameThread,
      deleteThread: s.deleteThread,
    })),
  );
  return {
    ...shell,
    drawerGroups: user ? shell.drawerGroups : [],
  };
}

/** Live agent ids joined for the drawer refresh timer. */
export function liveAgentsKeyFromGroups(groups: DrawerTaskGroup[]): string {
  return agentsWithActivity(groups).join('\n');
}

export const LIVE_REFRESH_MS = 5000;
