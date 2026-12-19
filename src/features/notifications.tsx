import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { Alert, AppState } from 'react-native';

import { ChatApi } from '@/core/api/chat';
import type { HitlRequest } from '@/core/api/types';
import { stripCitationMarkers } from '@/core/chat/knowledge-citations';
import { parseHitlRequest } from '@/core/chat/turn-reducer';
import {
  APPROVAL_CATEGORY_ID,
  approvalActionCount,
  approvalActionKey,
  approvalDecisions,
  approvalNotificationData,
  parseApprovalActionTap,
  type ApprovalActionTap,
} from '@/core/notifications/approval-action';
import { mayAskForNotifications } from '@/core/notifications/ask-cooldown';
import { parseDashboardPush } from '@/core/notifications/push-frame';
import { reloadAppShell } from '@/features/app-shell-context';
import {
  approvalHandlerRegistry,
  notificationsExtensionActions,
  useNotifications,
  type ApprovalActionHandler,
  type NotificationsValue,
} from '@/features/notifications-context';
import type { SecureStorage } from '@/platform/secure-storage';
import { localNotifications, type NotificationTap } from '@/platform/notifications';
import { useAuthStore } from '@/store/auth-store';
import { useAppShellStore } from '@/store/app-shell-store';
import { useSessionSocketStore } from '@/store/session-socket-store';
import {
  configureNotificationsStore,
  notificationsActions,
  notificationsStorage,
  useNotificationsStore,
} from '@/store/notifications-store';
import { countUnreadThreads } from '@/utils/count-unread';
import { cacheScope } from '@/core/data-cache';
import { MAIN_CHAT_THREAD_TITLE } from '@/core/main-chat';
import { loadMainChatSnapshot } from '@/features/main-chat-state';
import { replyPreview } from '@/utils/reply-preview';
import { useI18n } from '@/i18n/I18nProvider';

export { useNotifications };
export type {
  ApprovalActionHandler,
  ApprovalNotificationInfo,
  NotificationsValue,
} from '@/features/notifications-context';

const ASK_DECLINED_KEY = 'notifications.askDeclinedAt';
const RELOAD_THROTTLE_MS = 8_000;

/**
 * Notification bootstrap: permission/ask flow, dashboard pushes, reply
 * notifications and badge count on the Zustand store (upstream #105),
 * plus the fork's approval shade actions — a paused turn notifies with
 * Approve / Reject in the shade, and a shade decision either enters the
 * mounted thread's live approval flow or resumes directly.
 */
export function NotificationsBootstrap({
  storage,
  children,
}: {
  storage: SecureStorage;
  children: ReactNode;
}) {
  const { t: strings } = useI18n();
  const user = useAuthStore(s => s.user);
  const ready = useAuthStore(s => s.ready);
  const dropSession = useAuthStore(s => s.dropSession);
  const httpClient = useAuthStore(s => s.httpClient);
  const baseUrl = useAuthStore(s => s.baseUrl);
  const getActiveChat = useAppShellStore(s => s.getActiveChat);
  const openConversation = useAppShellStore(s => s.openConversation);
  const drawerGroups = useAppShellStore(s => s.drawerGroups);
  const enabled = useNotificationsStore(s => s.enabled);
  const liveUnread = useNotificationsStore(s => s.liveUnread);
  const sessionStatus = useSessionSocketStore(s => s.status);
  const subscribe = useSessionSocketStore(s => s.subscribe);
  const resume = useSessionSocketStore(s => s.resume);

  const lastReloadAtRef = useRef(0);
  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const askedOnceRef = useRef(false);
  const initialTapHandledRef = useRef(false);
  const handlePushRef = useRef<
    (agentId: string, threadId: string | null, text: string, agentName: string | null) => void
  >(() => undefined);
  // Mounted threads that can take a shade decision into their live flow,
  // keyed `agentId\nthreadId` — the registry shared with the context slot,
  // so registrations that beat the bind effect below still land here.
  const approvalHandlersRef = useRef(approvalHandlerRegistry);
  // Shade answers already taken: the warm listener and the cold-start
  // response can both report one tap, and a decision must land once.
  const handledApprovalsRef = useRef(new Set<string>());
  // A shade answer that arrived before sign-in restored; taken once ready.
  const queuedApprovalRef = useRef<ApprovalActionTap | null>(null);
  const stringsRef = useRef(strings);
  useEffect(() => {
    stringsRef.current = strings;
  }, [strings]);

  useEffect(() => {
    configureNotificationsStore(storage);
    void useNotificationsStore.getState().hydrateEnabled();
  }, [storage]);

  const refreshPermission = useCallback(
    () =>
      localNotifications.getPermissionStatus().then(state => {
        useNotificationsStore.getState().setPermission(state);
      }),
    [],
  );

  const requestPermission = useCallback(() => {
    return localNotifications.requestPermission().then(state => {
      useNotificationsStore.getState().setPermission(state);
      return state;
    });
  }, []);

  const askPermissionInContext = useCallback(() => {
    void (async () => {
      const status = await localNotifications.getPermissionStatus();
      useNotificationsStore.getState().setPermission(status);
      if (status !== 'undetermined') {
        return;
      }
      if (askedOnceRef.current || AppState.currentState !== 'active') {
        return;
      }
      askedOnceRef.current = true;
      const store = notificationsStorage();
      const declinedAt = store ? await store.get(ASK_DECLINED_KEY).catch(() => null) : null;
      if (!mayAskForNotifications(declinedAt, Date.now())) {
        return;
      }
      Alert.alert(strings.notifications.askTitle, strings.notifications.askBody, [
        {
          text: strings.notifications.notNow,
          style: 'cancel',
          onPress: () => {
            void store?.set(ASK_DECLINED_KEY, String(Date.now())).catch(() => undefined);
          },
        },
        {
          text: strings.notifications.enable,
          onPress: () => {
            void requestPermission();
          },
        },
      ]);
    })();
  }, [requestPermission, strings.notifications]);

  useEffect(() => {
    if (!user) {
      askedOnceRef.current = false;
      let cancelled = false;
      void Promise.resolve().then(() => {
        if (!cancelled) {
          useNotificationsStore.getState().setLiveUnread(false);
        }
      });
      return () => {
        cancelled = true;
      };
    }
  }, [user]);

  const openFromTap = useCallback(
    (data: Record<string, unknown>) => {
      if (!ready || !user) {
        return;
      }
      const agentId = typeof data.agentId === 'string' ? data.agentId : null;
      const threadId = typeof data.threadId === 'string' ? data.threadId : null;
      if (!agentId || !threadId) {
        return;
      }
      const title = typeof data.title === 'string' ? data.title : '';
      openConversation(agentId, threadId, title);
    },
    [ready, user, openConversation],
  );

  const registerApprovalHandler = useCallback(
    (agentId: string, threadId: string, handler: ApprovalActionHandler) => {
      const key = `${agentId}\n${threadId}`;
      approvalHandlersRef.current.set(key, handler);
      return () => {
        if (approvalHandlersRef.current.get(key) === handler) {
          approvalHandlersRef.current.delete(key);
        }
      };
    },
    [],
  );

  // Latest tap routing; the listeners below subscribe once for the
  // bootstrap's lifetime and read through this ref.
  const handleTapRef = useRef<(tap: NotificationTap) => void>(() => undefined);

  // Configure once; register warm taps for the bootstrap lifetime. The
  // approval category re-registers when the locale changes so the shade
  // buttons follow the app language.
  useEffect(() => {
    localNotifications.configure();
    const unsubscribe = localNotifications.onTap(tap => handleTapRef.current(tap));
    return unsubscribe;
  }, []);
  useEffect(() => {
    localNotifications.registerApprovalCategory({
      approve: strings.notifications.approvalApprove,
      reject: strings.notifications.approvalReject,
    });
  }, [strings.notifications.approvalApprove, strings.notifications.approvalReject]);

  // Cold start: a tap may have launched the app. Routed only once the auth
  // gate has mounted a navigator — earlier pushes cannot be delivered by
  // the router and are consumed without replay (one-shot). A shade
  // decision that launched the app is taken the same way.
  useEffect(() => {
    if (!ready || !user) {
      return;
    }
    if (initialTapHandledRef.current) {
      return;
    }
    initialTapHandledRef.current = true;
    void localNotifications.getInitialTap().then(tap => {
      void localNotifications.clearInitialTap();
      if (tap) {
        handleTapRef.current(tap);
      }
    });
  }, [ready, user]);

  const handlePush = useCallback(
    (agentId: string, threadId: string | null, text: string, agentName: string | null) => {
      const active = getActiveChat();
      if (threadId && active?.agentId === agentId && active?.threadId === threadId) {
        return;
      }
      useNotificationsStore.getState().setLiveUnread(true);
      const now = Date.now();
      const since = now - lastReloadAtRef.current;
      if (since > RELOAD_THROTTLE_MS) {
        lastReloadAtRef.current = now;
        reloadAppShell();
      } else if (reloadTimerRef.current === null) {
        reloadTimerRef.current = setTimeout(() => {
          reloadTimerRef.current = null;
          lastReloadAtRef.current = Date.now();
          reloadAppShell();
        }, RELOAD_THROTTLE_MS - since);
      }
      void (async () => {
        const status = await localNotifications.getPermissionStatus();
        useNotificationsStore.getState().setPermission(status);
        if (status === 'denied') {
          return;
        }
        if (status === 'undetermined') {
          askPermissionInContext();
          return;
        }
        if (threadId === null) {
          return;
        }
        await localNotifications.presentLocal({
          title: agentName ?? strings.notifications.defaultTitle,
          body: stripCitationMarkers(text),
          data: { agentId, threadId, title: agentName ?? '' },
        });
      })();
    },
    [getActiveChat, askPermissionInContext, strings.notifications],
  );

  const notifyReply = useCallback(
    (agentId: string, threadId: string, markdown: string, title?: string | null) => {
      if (!useNotificationsStore.getState().enabled) {
        return;
      }
      void (async () => {
        const status = await localNotifications.getPermissionStatus();
        useNotificationsStore.getState().setPermission(status);
        if (status !== 'granted') {
          return;
        }
        await localNotifications.presentLocal({
          title: title?.trim() || strings.notifications.defaultTitle,
          body: replyPreview(markdown),
          data: { agentId, threadId, title: title ?? '' },
        });
      })();
    },
    [strings.notifications],
  );

  // A turn paused for approval while the user is elsewhere: without this
  // the pause only exists inside the thread, so nothing tells them an
  // action is waiting. When the pause can be answered in one tap the
  // shade carries Approve / Reject; otherwise the tap deep-links back to
  // the approval card.
  const notifyApproval = useCallback<NotificationsValue['notifyApproval']>(
    (agentId, threadId, title, approval) => {
      if (!useNotificationsStore.getState().enabled || !threadId) {
        return;
      }
      void (async () => {
        const status = await localNotifications.getPermissionStatus();
        useNotificationsStore.getState().setPermission(status);
        if (status !== 'granted') {
          return;
        }
        await localNotifications.presentLocal({
          title: strings.notifications.approvalTitle,
          body: title?.trim()
            ? `${title.trim()} · ${strings.notifications.approvalBody}`
            : strings.notifications.approvalBody,
          data: approval
            ? approvalNotificationData({
                agentId,
                threadId,
                pendingId: approval.pendingId,
                actionCount: approval.actionCount,
                title: title ?? '',
              })
            : { agentId, threadId, title: title ?? '' },
          ...(approval ? { categoryId: APPROVAL_CATEGORY_ID } : {}),
        });
      })();
    },
    [strings.notifications],
  );

  /** The shade answer did not land: say so where the user answered. */
  const notifyApprovalFailed = useCallback((tap: ApprovalActionTap) => {
    const copy = stringsRef.current.notifications;
    void localNotifications.presentLocal({
      title: copy.approvalFailedTitle,
      body: copy.approvalFailedBody,
      data: {
        agentId: tap.target.agentId,
        threadId: tap.target.threadId,
        title: tap.target.title,
      },
    });
  }, []);

  /**
   * A shade decision with no mounted thread behind it (cold start, or the
   * thread was never opened): resume directly and drain the stream. A
   * follow-up pause re-notifies with its own actions; the finished reply
   * notifies like any background reply. Failure is announced, never
   * swallowed — the pause is still waiting in the thread.
   */
  const resumeFromShade = useCallback(
    async (tap: ApprovalActionTap) => {
      const { target, decision } = tap;
      // A main-chat pause notifies under the main thread (so the tap opens
      // the main chat), but the pause itself lives on the routed expert's
      // thread: resume there, via the persisted pending-routed record.
      let resumeAgentId = target.agentId;
      let resumeThreadId = target.threadId;
      if (target.title === MAIN_CHAT_THREAD_TITLE) {
        const snapshot = await loadMainChatSnapshot(cacheScope(baseUrl, user?.id ?? null)).catch(
          () => null,
        );
        if (
          snapshot?.pendingRouted &&
          snapshot.entries.some(
            entry => entry.id === snapshot.pendingRouted?.entryId && entry.status === 'waiting',
          )
        ) {
          resumeAgentId = snapshot.pendingRouted.agentId;
          resumeThreadId = snapshot.pendingRouted.threadId;
        }
      }
      let replyText = '';
      let pausedAgain = false;
      try {
        await new ChatApi(httpClient).resumeHitl(
          resumeAgentId,
          {
            thread_id: resumeThreadId,
            pending_id: target.pendingId,
            decisions: approvalDecisions(decision, target.actionCount),
          },
          frame => {
            if (frame.type === 'token' && typeof frame.content === 'string') {
              replyText = (replyText + frame.content).slice(-4096);
            }
            if (frame.type === 'hitl_required') {
              pausedAgain = true;
              const request = (frame as { request?: HitlRequest }).request;
              const parsed = request
                ? parseHitlRequest(
                    request,
                    stringsRef.current.chat.hitlTitle,
                    stringsRef.current.chat.hitlQuestionTitle,
                  )
                : null;
              const count = parsed ? approvalActionCount(parsed.actionType, parsed.actions) : null;
              notifyApproval(
                target.agentId,
                target.threadId,
                target.title || null,
                count !== null && request && typeof request.pending_id === 'string'
                  ? { pendingId: request.pending_id, actionCount: count }
                  : null,
              );
            }
          },
        );
      } catch {
        notifyApprovalFailed(tap);
        return;
      }
      if (!pausedAgain && replyText.trim()) {
        notifyReply(target.agentId, target.threadId, replyText, target.title || null);
      }
    },
    [httpClient, baseUrl, user, notifyApproval, notifyApprovalFailed, notifyReply],
  );

  const handleApprovalTap = useCallback(
    (tap: ApprovalActionTap) => {
      const key = approvalActionKey(tap);
      if (handledApprovalsRef.current.has(key)) {
        return;
      }
      handledApprovalsRef.current.add(key);
      if (!ready || !user) {
        // Sign-in is still restoring (cold start): take it once ready.
        queuedApprovalRef.current = tap;
        return;
      }
      const handler = approvalHandlersRef.current.get(
        `${tap.target.agentId}\n${tap.target.threadId}`,
      );
      if (handler) {
        // The mounted thread runs its ordinary approval flow — transcript,
        // busy state and failure restore included.
        if (handler(tap.target.pendingId, tap.decision) === 'stale') {
          notifyApprovalFailed(tap);
        }
        return;
      }
      void resumeFromShade(tap);
    },
    [ready, user, notifyApprovalFailed, resumeFromShade],
  );

  // A queued shade answer lands as soon as sign-in has restored.
  useEffect(() => {
    if (ready && user && queuedApprovalRef.current) {
      const tap = queuedApprovalRef.current;
      queuedApprovalRef.current = null;
      // Already in the handled set from queueing; take it directly.
      const handler = approvalHandlersRef.current.get(
        `${tap.target.agentId}\n${tap.target.threadId}`,
      );
      if (handler) {
        if (handler(tap.target.pendingId, tap.decision) === 'stale') {
          notifyApprovalFailed(tap);
        }
      } else {
        void resumeFromShade(tap);
      }
    }
  }, [ready, user, notifyApprovalFailed, resumeFromShade]);

  useEffect(() => {
    handleTapRef.current = tap => {
      const approvalTap = parseApprovalActionTap(tap.actionId, tap.data);
      if (approvalTap) {
        if (tap.notificationId) {
          void localNotifications.dismiss(tap.notificationId);
        }
        handleApprovalTap(approvalTap);
        return;
      }
      openFromTap(tap.data);
    };
  }, [handleApprovalTap, openFromTap]);

  useEffect(() => {
    handlePushRef.current = handlePush;
  }, [handlePush]);

  useEffect(() => {
    notificationsActions.refreshPermission = refreshPermission;
    notificationsActions.requestPermission = requestPermission;
    notificationsActions.notifyReply = notifyReply;
    notificationsActions.askPermissionInContext = askPermissionInContext;
    notificationsExtensionActions.notifyApproval = notifyApproval;
    notificationsExtensionActions.registerApprovalHandler = registerApprovalHandler;
  }, [
    refreshPermission,
    requestPermission,
    notifyReply,
    askPermissionInContext,
    notifyApproval,
    registerApprovalHandler,
  ]);

  useEffect(
    () =>
      subscribe(frame => {
        const push = parseDashboardPush(frame);
        if (push && enabled) {
          handlePushRef.current(push.agent_id, push.thread_id, push.text, push.agent_name);
        }
      }),
    [subscribe, enabled],
  );

  useEffect(() => {
    if (sessionStatus === 'unauthorized') {
      dropSession();
    }
  }, [sessionStatus, dropSession]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        void refreshPermission();
        resume();
      }
    });
    return () => subscription.remove();
  }, [refreshPermission, resume]);

  const unreadTotal = countUnreadThreads(drawerGroups);
  useEffect(() => {
    const total = unreadTotal + (liveUnread && unreadTotal === 0 ? 1 : 0);
    void localNotifications.setBadgeCount(total);
  }, [unreadTotal, liveUnread]);

  return children;
}

/** @deprecated Use NotificationsBootstrap — kept for import path stability during migration. */
export const NotificationsProvider = NotificationsBootstrap;
