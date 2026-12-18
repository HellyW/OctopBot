import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, AppState } from 'react-native';
import { useNavigationContainerRef, useRouter } from 'expo-router';

import type { DrawerRoute, DrawerTaskGroup, DrawerThread } from '@/components/AppDrawer';
import type { AgentSummary, ThreadSummary } from '@/core/api/types';
import { OctopApiError } from '@/core/api/errors';
import { ThreadsApi } from '@/core/api/threads';
import {
  agentsWithActivity,
  threadActivityFromSummary,
  withThreadActivity,
  type ThreadActivity,
} from '@/core/chat/thread-activity';
import { createRequestSequence, type RequestTicket } from '@/core/request-sequence';
import { cacheScope } from '@/core/data-cache';
import { fetchAgents, useAuth } from '@/features/auth';
import { readDataCache, writeDataCache } from '@/platform/data-cache';
import {
  AppShellContext,
  type ActiveChat,
  type AppShellValue,
  useAppShell,
} from '@/features/app-shell-context';
import { planThreadOpen, readChatStack } from '@/features/chat-stack';
import { useI18n } from '@/i18n/I18nProvider';
import { threadActivityTime } from '@/utils/drawer-threads';

export type { DrawerRoute };
export { useAppShell };

/**
 * How often the open drawer re-reads the lists that show a reply in progress
 * or a pending approval. The session socket announces neither state change,
 * so without this a row would keep saying "replying" while it is on screen.
 */
const LIVE_REFRESH_MS = 5000;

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

/** Request key for the whole drawer tree (experts + every thread list). */
const TREE_REQUEST = 'tree';
/** Request key for one expert's thread list. */
const threadsRequest = (agentId: string) => `threads:${agentId}`;

function sortThreads(items: DrawerThread[]): DrawerThread[] {
  return [...items].sort((a, b) => {
    if (a.pinned !== b.pinned) {
      return a.pinned ? -1 : 1;
    }
    return 0;
  });
}

export function AppShellProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const navigationRef = useNavigationContainerRef();
  const { user, ready, httpClient, baseUrl } = useAuth();
  const { t: strings } = useI18n();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerPresented, setDrawerPresented] = useState(false);
  const [expertOpen, setExpertOpen] = useState(false);
  const [expertPresented, setExpertPresented] = useState(false);
  // Full expert summaries for the profile panel; the drawer tree only
  // carries name/icon/color.
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  // Reactive mirror of openChatRef so the expert panel re-renders when the
  // on-screen conversation changes.
  const [activeChat, setActiveChatState] = useState<ActiveChat | null>(null);
  // The conversation on screen when the drawer opened; its row reads as current.
  const [drawerActiveChat, setDrawerActiveChat] = useState<ActiveChat | null>(null);
  const [groups, setGroups] = useState<DrawerTaskGroup[]>([]);
  const activeUserIdRef = useRef<string | null>(user?.id ?? null);
  const openChatRef = useRef<{ agentId: string; threadId: string } | null>(null);
  // Mirror of `groups` for callbacks that must know whether an agent already
  // has a row without reading stale state.
  const groupsRef = useRef<DrawerTaskGroup[]>([]);
  // Push frames, focus and drawer opens all reload, and replies can land in
  // any order: a reply for the tree, or for one expert's threads, may write
  // the drawer unless a newer one has already been written.
  const [requests] = useState(createRequestSequence);
  // A per-expert reply is superseded by a newer reply for the same expert
  // and by a whole-tree load that started after it, once either was written.
  const isCurrentThreadsReply = useCallback(
    (ticket: RequestTicket) => ticket.isCurrent() && !requests.appliedSince(TREE_REQUEST, ticket),
    [requests],
  );

  useEffect(() => {
    activeUserIdRef.current = user?.id ?? null;
  }, [user?.id]);

  useEffect(() => {
    groupsRef.current = groups;
  }, [groups]);

  // Live agent tree for the drawer: experts with at least one thread,
  // fetched in parallel — experts without conversations stay out of the
  // task tree entirely (design shows only populated groups).
  const lastLoadAlertRef = useRef(0);
  const reloadRef = useRef<() => void>(() => undefined);
  const reload = useCallback(() => {
    if (!ready || !user) {
      return;
    }
    const forUserId = user.id;
    const scope = cacheScope(baseUrl, user.id);
    // Stale-while-revalidate: paint the cached tree first so the drawer is
    // never blank on open, then let the network answer replace it below.
    if (scope && groupsRef.current.length === 0) {
      void readDataCache<{ agents: AgentSummary[]; groups: DrawerTaskGroup[] }>(
        scope,
        'drawer-tree',
      ).then(cached => {
        if (cached && activeUserIdRef.current === forUserId && groupsRef.current.length === 0) {
          setAgents(cached.agents);
          setGroups(cached.groups);
        }
      });
    }
    const ticket = requests.begin(TREE_REQUEST);
    void (async () => {
      try {
        const agents = await fetchAgents(httpClient, user);
        const threadsApi = new ThreadsApi(httpClient);
        const populated = await Promise.all(
          agents.map(async a => ({
            agent: a,
            // null = this expert's list failed, which is not "no threads".
            threads: await threadsApi.list(a.agent_id).catch(() => null),
          })),
        );
        // Ignore results that finished after logout / account switch, or
        // after a newer tree load was written.
        if (activeUserIdRef.current !== forUserId || !ticket.isCurrent()) {
          return;
        }
        ticket.markApplied();
        setAgents(agents);
        const nextGroups = populated
          .map(({ agent, threads }): DrawerTaskGroup => {
            const existing = groupsRef.current.find(g => g.agentId === agent.agent_id);
            // Keep what is on screen when this expert's list failed, or
            // when a newer per-expert refresh already wrote the answer.
            const keep =
              existing !== undefined &&
              (threads === null || requests.appliedSince(threadsRequest(agent.agent_id), ticket));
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
          .filter(group => group.items.length > 0);
        setGroups(nextGroups);
        if (scope) {
          void writeDataCache(scope, 'drawer-tree', { agents, groups: nextGroups });
        }
      } catch {
        // Drawer keeps the cached/previous tree; tell the reader once in a
        // while instead of failing silently behind stale rows.
        const now = Date.now();
        if (groupsRef.current.length > 0 && now - lastLoadAlertRef.current > 60_000) {
          lastLoadAlertRef.current = now;
          Alert.alert(strings.loadError.title, strings.loadError.refreshFailed, [
            { text: strings.common.cancel, style: 'cancel' },
            { text: strings.loadError.retry, onPress: () => reloadRef.current() },
          ]);
        }
      }
    })();
  }, [ready, user, httpClient, requests, baseUrl, strings]);
  useEffect(() => {
    reloadRef.current = reload;
  }, [reload]);

  useEffect(() => {
    if (user) {
      reload();
      return;
    }
    // Nothing still in flight may write the next account's drawer.
    requests.reset();
    // Clear account-scoped drawer state after logout without sync setState
    // in the effect body (react-hooks/set-state-in-effect).
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) {
        return;
      }
      setGroups([]);
      setAgents([]);
      setDrawerOpen(false);
      setDrawerPresented(false);
      setExpertOpen(false);
      setExpertPresented(false);
      setActiveChatState(null);
      openChatRef.current = null;
    })();
    return () => {
      cancelled = true;
    };
  }, [user, reload, requests]);

  /**
   * Refresh one agent's thread list. Called when a conversation is created or
   * opened and when the drawer is opened, so a thread started a second ago is
   * in the list without waiting for an app restart.
   */
  const refreshAgentThreads = useCallback(
    (agentId: string) => {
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
                  ? { ...g, threadsLoaded: true, items: sortThreads(threads.map(mapThread)) }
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
                items: sortThreads(threads.map(mapThread)),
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
    [ready, user, httpClient, requests, isCurrentThreadsReply],
  );

  const loadGroupThreads = useCallback(
    (group: DrawerTaskGroup) => {
      if (group.threadsLoaded) {
        return;
      }
      // Threads normally arrive pre-loaded with the tree; this is the
      // fallback refresh path for a group that missed the batch.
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
                    items: sortThreads(threads.map(mapThread)),
                  }
                : g,
            ),
          );
        })
        .catch(() => {
          // Leave unloaded; the next expand retries.
        });
    },
    [httpClient, requests, isCurrentThreadsReply],
  );

  const openConversation = useCallback(
    (agentId: string, threadId: string, title?: string) => {
      setDrawerOpen(false);
      const open = openChatRef.current;
      const stack = readChatStack(navigationRef.getRootState());
      const plan = planThreadOpen(stack, open?.agentId === agentId && open.threadId === threadId);
      if (plan === 'close') {
        return;
      }
      const href = {
        pathname: '/chat/[threadId]',
        params: { threadId: 'open', agent: agentId, thread: threadId, ...(title ? { title } : {}) },
      } as const;
      // One conversation screen at a time: switching threads swaps the one
      // on top instead of stacking another (each kept its socket open, and
      // Back walked through all of them).
      if (plan === 'replace') {
        router.replace(href);
        return;
      }
      if (plan === 'rebase' && stack?.chatStackKey) {
        // `dismissTo('/chat')` stops at the tab navigator while another tab
        // is on screen (tabs have no pop-to), and the push would then hand
        // the old conversation screen new params in place. Pop the chat
        // stack itself; it shares the router's queue, so it lands first.
        navigationRef.dispatch({ type: 'POP_TO_TOP', target: stack.chatStackKey });
      }
      router.push(href);
    },
    [router, navigationRef],
  );

  const openThread = useCallback(
    (group: DrawerTaskGroup, thread: { threadId: string; title: string }) =>
      openConversation(group.agentId, thread.threadId, thread.title),
    [openConversation],
  );

  const setActiveChat = useCallback(
    (chat: ActiveChat | null) => {
      const previous = openChatRef.current;
      openChatRef.current = chat;
      setActiveChatState(chat);
      const changed =
        chat !== null &&
        (previous === null ||
          previous.agentId !== chat.agentId ||
          previous.threadId !== chat.threadId);
      if (changed) {
        // A new (or newly opened) conversation must show up in the drawer.
        refreshAgentThreads(chat.agentId);
      }
    },
    [refreshAgentThreads],
  );

  const getActiveChat = useCallback(() => openChatRef.current, []);

  const markThreadRead = useCallback((agentId: string, threadId: string) => {
    // Optimistic local clear after the server confirm arrives — the drawer
    // row badge, group capsule and tab dot drop without a full reload.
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
  }, []);

  const reportThreadActivity = useCallback(
    (agentId: string, threadId: string, activity: ThreadActivity) => {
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
    [],
  );

  const clearActiveChatIf = useCallback((chat: { agentId: string; threadId: string }) => {
    const open = openChatRef.current;
    if (open && open.agentId === chat.agentId && open.threadId === chat.threadId) {
      openChatRef.current = null;
      setActiveChatState(null);
    }
  }, []);

  const pinThread = useCallback(
    (group: DrawerTaskGroup, thread: DrawerThread) => {
      const previous = thread.pinned;
      const next = !previous;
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
          Alert.alert(strings.drawer.pin, strings.drawer.pinFailed);
        });
    },
    [httpClient, strings.drawer.pin, strings.drawer.pinFailed],
  );

  const renameThread = useCallback(
    (group: DrawerTaskGroup, thread: DrawerThread, title: string) => {
      // With `from`, the row changes only while it still reads that title, so
      // a later rename or list refresh is never overwritten when this one
      // settles.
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
          // The server may clip a long title; show what it stored.
          const stored = updated.title?.trim();
          if (stored && stored !== title) {
            replaceTitle(title, stored);
          }
        },
        () => {
          replaceTitle(title, thread.title);
          Alert.alert(strings.drawer.renameTitle, strings.drawer.renameFailed);
        },
      );
    },
    [httpClient, strings.drawer.renameFailed, strings.drawer.renameTitle],
  );

  const deleteThread = useCallback(
    (group: DrawerTaskGroup, thread: DrawerThread) => {
      void (async () => {
        try {
          await new ThreadsApi(httpClient).remove(group.agentId, thread.threadId);
        } catch (error) {
          const active =
            error instanceof OctopApiError &&
            (error.code === 'THREAD_TURN_ACTIVE' || error.status === 409);
          Alert.alert(
            strings.drawer.deleteThreadTitle,
            active ? strings.drawer.deleteThreadActive : strings.drawer.deleteThreadFailed,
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
          // Back to the chat home already under the thread — a replace would
          // put a second home on top of it.
          router.dismissTo('/chat');
        }
      })();
    },
    [
      httpClient,
      router,
      strings.drawer.deleteThreadActive,
      strings.drawer.deleteThreadFailed,
      strings.drawer.deleteThreadTitle,
    ],
  );

  const presentDrawer = useCallback(() => {
    setDrawerPresented(true);
    // The open conversation's expert, plus every expert whose rows still
    // show a reply or an approval from the last read — those may be over.
    const agentIds = new Set(agentsWithActivity(groupsRef.current));
    const active = openChatRef.current;
    setDrawerActiveChat(active);
    if (active) {
      agentIds.add(active.agentId);
    }
    for (const agentId of agentIds) {
      refreshAgentThreads(agentId);
    }
  }, [refreshAgentThreads]);

  const openDrawer = useCallback(() => {
    // Panels are mutually exclusive: opening one closes the other.
    setExpertOpen(false);
    presentDrawer();
    setDrawerOpen(true);
  }, [presentDrawer]);

  const openExpert = useCallback(() => {
    setDrawerOpen(false);
    setExpertPresented(true);
    setExpertOpen(true);
  }, []);
  const beginExpertDrag = useCallback(() => {
    setDrawerOpen(false);
    setExpertPresented(true);
  }, []);

  // While the drawer is up, keep re-reading the experts that have a live row
  // until those states settle. Keyed on the agent list, not the tree, so a
  // refresh that changes nothing does not restart the timer.
  const liveAgentsKey = useMemo(() => agentsWithActivity(groups).join('\n'), [groups]);
  useEffect(() => {
    if (!drawerPresented || liveAgentsKey === '') {
      return;
    }
    const agentIds = liveAgentsKey.split('\n');
    const timer = setInterval(() => {
      for (const agentId of agentIds) {
        refreshAgentThreads(agentId);
      }
    }, LIVE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [drawerPresented, liveAgentsKey, refreshAgentThreads]);
  // Foreground return: approvals and replies that landed while the app was
  // backgrounded were never announced on the session socket, so the drawer
  // badges (needs-answer included) would stay stale until the drawer opens.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        reload();
      }
    });
    return () => subscription.remove();
  }, [reload]);

  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  const finishDrawerClose = useCallback(() => setDrawerPresented(false), []);
  const closeExpert = useCallback(() => setExpertOpen(false), []);
  const finishExpertClose = useCallback(() => setExpertPresented(false), []);
  const activeAgent = useMemo(
    () => agents.find(a => a.agent_id === activeChat?.agentId) ?? null,
    [agents, activeChat],
  );
  const openActiveExpertDetail = useCallback(() => {
    const agentId = openChatRef.current?.agentId;
    if (!agentId) {
      return;
    }
    setExpertOpen(false);
    router.push({
      pathname: '/experts/[agentId]',
      params: { agentId, name: activeAgent?.name ?? '' },
    });
  }, [router, activeAgent]);

  const value = useMemo<AppShellValue>(
    () => ({
      drawerOpen,
      drawerPresented,
      openDrawer,
      beginDrawerDrag: presentDrawer,
      closeDrawer,
      finishDrawerClose,
      expertOpen,
      expertPresented,
      openExpert,
      beginExpertDrag,
      closeExpert,
      finishExpertClose,
      activeAgent: user ? activeAgent : null,
      openActiveExpertDetail,
      // Render-level gate keeps the tree empty when signed out.
      drawerGroups: user ? groups : [],
      drawerActiveChat,
      reload,
      getActiveChat,
      markThreadRead,
      reportThreadActivity,
      navigate: route => {
        setDrawerOpen(false);
        if (route === 'chat' || route === 'experts' || route === 'automation' || route === 'me') {
          // A section keeps its own stack, as a tab would.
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
        if (route === 'resources') {
          router.push('/resources');
          return;
        }
        router.push('/settings');
      },
      loadGroupThreads,
      openThread,
      openConversation,
      setActiveChat,
      clearActiveChatIf,
      pinThread,
      renameThread,
      deleteThread,
    }),
    [
      drawerOpen,
      drawerPresented,
      openDrawer,
      presentDrawer,
      closeDrawer,
      finishDrawerClose,
      expertOpen,
      expertPresented,
      openExpert,
      beginExpertDrag,
      closeExpert,
      finishExpertClose,
      activeAgent,
      openActiveExpertDetail,
      groups,
      drawerActiveChat,
      user,
      router,
      reload,
      getActiveChat,
      markThreadRead,
      reportThreadActivity,
      loadGroupThreads,
      openThread,
      openConversation,
      setActiveChat,
      clearActiveChatIf,
      pinThread,
      renameThread,
      deleteThread,
    ],
  );

  return <AppShellContext.Provider value={value}>{children}</AppShellContext.Provider>;
}
