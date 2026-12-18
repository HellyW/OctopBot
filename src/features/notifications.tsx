import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
import type { SecureStorage } from '@/platform/secure-storage';
import {
  localNotifications,
  type NotificationPermissionState,
  type NotificationTap,
} from '@/platform/notifications';

import { useAuth } from '@/features/auth';
import { useAppShell } from '@/features/app-shell';
import { useSessionSocket } from '@/features/session-socket-context';
import { countUnreadThreads } from '@/utils/count-unread';
import { replyPreview } from '@/utils/reply-preview';
import { useI18n } from '@/i18n/I18nProvider';
import {
  NotificationsContext,
  type ApprovalActionHandler,
  type NotificationsValue,
} from '@/features/notifications-context';

/** Persisted master switch (secure storage, ThemeProvider pattern). */
const ENABLED_KEY = 'notifications.enabled';
/** When the user last answered "Not now" to the in-context ask (epoch ms). */
const ASK_DECLINED_KEY = 'notifications.askDeclinedAt';
/** Server pushes may burst; the drawer tree refetch is throttled to this. */
const RELOAD_THROTTLE_MS = 8_000;

export function NotificationsProvider({
  storage,
  children,
}: {
  storage: SecureStorage;
  children: ReactNode;
}) {
  const { t: strings } = useI18n();
  const { user, ready, dropSession, httpClient } = useAuth();
  const { reload, getActiveChat, drawerGroups, openConversation } = useAppShell();

  const [enabled, setEnabledState] = useState(true);
  const [permission, setPermission] = useState<NotificationPermissionState>('undetermined');
  const [liveUnread, setLiveUnread] = useState(false);
  const lastReloadAtRef = useRef(0);
  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const askedOnceRef = useRef(false);
  // The cold-start tap is consumed exactly once, and only once a navigator
  // can actually route (see the tap effect below).
  const initialTapHandledRef = useRef(false);
  // Latest push handler; the socket subscription reads it through the ref so
  // a re-render never tears the subscription down.
  const handlePushRef = useRef<
    (agentId: string, threadId: string | null, text: string, agentName: string | null) => void
  >(() => undefined);
  // Mounted threads that can take a shade decision into their live flow,
  // keyed `agentId\nthreadId`.
  const approvalHandlersRef = useRef(new Map<string, ApprovalActionHandler>());
  // Shade answers already taken: the warm listener and the cold-start
  // response can both report one tap, and a decision must land once.
  const handledApprovalsRef = useRef(new Set<string>());
  // A shade answer that arrived before sign-in restored; taken once ready.
  const queuedApprovalRef = useRef<ApprovalActionTap | null>(null);
  const stringsRef = useRef(strings);
  useEffect(() => {
    stringsRef.current = strings;
  }, [strings]);

  // Hydrate the persisted switch once per mount. Storage failure keeps the
  // default (enabled) — the OS permission still gates presentation.
  useEffect(() => {
    let cancelled = false;
    void storage
      .get(ENABLED_KEY)
      .then(value => {
        if (!cancelled && value === 'false') {
          setEnabledState(false);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [storage]);

  const setEnabled = useCallback(
    (next: boolean) => {
      setEnabledState(next);
      if (!next) {
        // The socket that feeds this signal is torn down — drop the stale dot.
        setLiveUnread(false);
      }
      void storage.set(ENABLED_KEY, String(next)).catch(() => undefined);
    },
    [storage],
  );

  const refreshPermission = useCallback(
    () => localNotifications.getPermissionStatus().then(setPermission),
    [],
  );

  const requestPermission = useCallback(() => {
    return localNotifications.requestPermission().then(state => {
      setPermission(state);
      return state;
    });
  }, []);

  // Contextual ask, not a launch prompt — and only while the app is
  // foregrounded: an Alert fired in the background is invisible yet would
  // burn the one-shot ask. "Not now" is stored, so later launches stay quiet
  // for the cooldown; Settings can still turn notifications on.
  const askPermissionInContext = useCallback(() => {
    void (async () => {
      const status = await localNotifications.getPermissionStatus();
      setPermission(status);
      if (status !== 'undetermined') {
        return;
      }
      if (askedOnceRef.current || AppState.currentState !== 'active') {
        return;
      }
      askedOnceRef.current = true;
      const declinedAt = await storage.get(ASK_DECLINED_KEY).catch(() => null);
      if (!mayAskForNotifications(declinedAt, Date.now())) {
        return;
      }
      Alert.alert(strings.notifications.askTitle, strings.notifications.askBody, [
        {
          text: strings.notifications.notNow,
          style: 'cancel',
          onPress: () => {
            void storage.set(ASK_DECLINED_KEY, String(Date.now())).catch(() => undefined);
          },
        },
        {
          text: strings.notifications.enable,
          onPress: () => {
            // A hard denial leaves recovery to the Settings row that opens
            // system settings; surprising the user with a settings jump here
            // would read as punishment for answering.
            void requestPermission();
          },
        },
      ]);
    })();
  }, [requestPermission, storage, strings.notifications]);

  const clearLiveUnread = useCallback(() => {
    setLiveUnread(false);
  }, []);

  // Sign-out must not leak the dot/badge or the ask flag into the next
  // account's session. Refs reset synchronously; state flips in a microtask
  // (set-state-in-effect).
  useEffect(() => {
    if (!user) {
      askedOnceRef.current = false;
      let cancelled = false;
      void Promise.resolve().then(() => {
        if (!cancelled) {
          setLiveUnread(false);
        }
      });
      return () => {
        cancelled = true;
      };
    }
  }, [user]);

  const openFromTap = useCallback(
    (data: Record<string, unknown>) => {
      // No navigator exists before the auth gate renders the Stack — a tap
      // on a stale notification while logged out cannot route.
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
  // provider's lifetime and read through this ref.
  const handleTapRef = useRef<(tap: NotificationTap) => void>(() => undefined);

  // Configure once; register warm taps for the provider lifetime. The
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
      // The user is watching this exact conversation — the frames land in
      // the thread itself; a notification would only duplicate them.
      if (threadId && active?.agentId === agentId && active?.threadId === threadId) {
        return;
      }
      setLiveUnread(true);
      // Leading-edge throttled reload with a trailing catch-up: a push
      // inside the window must not lose its drawer refresh forever.
      const now = Date.now();
      const since = now - lastReloadAtRef.current;
      if (since > RELOAD_THROTTLE_MS) {
        lastReloadAtRef.current = now;
        reload();
      } else if (reloadTimerRef.current === null) {
        reloadTimerRef.current = setTimeout(() => {
          reloadTimerRef.current = null;
          lastReloadAtRef.current = Date.now();
          reload();
        }, RELOAD_THROTTLE_MS - since);
      }
      void (async () => {
        const status = await localNotifications.getPermissionStatus();
        setPermission(status);
        if (status === 'denied') {
          return;
        }
        if (status === 'undetermined') {
          askPermissionInContext();
          return;
        }
        // A push without a thread has nothing to deep-link to — the drawer
        // signal + badge above already cover it; a dead-end tap serves nobody.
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
    [getActiveChat, reload, askPermissionInContext, strings.notifications],
  );

  // A reply this device streamed itself finished while the app was in the
  // background (the server does not push in that case — the socket is the
  // subscriber). Never prompts: a permission dialog cannot be answered
  // from the background, so an ungranted permission simply stays silent.
  const notifyReply = useCallback(
    (agentId: string, threadId: string, markdown: string, title?: string | null) => {
      if (!enabled) {
        return;
      }
      void (async () => {
        const status = await localNotifications.getPermissionStatus();
        setPermission(status);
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
    [enabled, strings.notifications],
  );

  // A turn paused for approval while the user is elsewhere: without this
  // the pause only exists inside the thread, so nothing tells them an
  // action is waiting. When the pause can be answered in one tap the
  // shade carries Approve / Reject; otherwise the tap deep-links back to
  // the approval card.
  const notifyApproval = useCallback<NotificationsValue['notifyApproval']>(
    (agentId, threadId, title, approval) => {
      if (!enabled || !threadId) {
        return;
      }
      void (async () => {
        const status = await localNotifications.getPermissionStatus();
        setPermission(status);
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
    [enabled, strings.notifications],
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
      let replyText = '';
      let pausedAgain = false;
      try {
        await new ChatApi(httpClient).resumeHitl(
          target.agentId,
          {
            thread_id: target.threadId,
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
    [httpClient, notifyApproval, notifyApprovalFailed, notifyReply],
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

  // Latest handler into the ref after commit — never during render.
  useEffect(() => {
    handlePushRef.current = handlePush;
  }, [handlePush]);

  // Pushes arrive on the shared session socket; the master switch gates
  // presentation only — the socket stays up for device presence either way.
  const { status: sessionStatus, subscribe, resume } = useSessionSocket();

  useEffect(
    () =>
      subscribe(frame => {
        const push = parseDashboardPush(frame);
        if (push && enabled) {
          handlePushRef.current(push.agent_id, push.thread_id, push.text, push.agent_name);
        }
      }),
    // handlePush is read through its ref; `enabled` re-registers the filter.
    [subscribe, enabled],
  );

  useEffect(() => {
    if (sessionStatus === 'unauthorized') {
      dropSession();
    }
  }, [sessionStatus, dropSession]);

  // Foreground resume: the OS permission may have changed in system
  // settings (re-read it); the socket itself is probed by its own provider.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        void refreshPermission();
        resume();
      }
    });
    return () => subscription.remove();
  }, [refreshPermission, resume]);

  // App-icon badge = conversations with server-reported unread; the live
  // signal only adds one when nothing in the drawer reports unread yet.
  const unreadTotal = countUnreadThreads(drawerGroups);
  useEffect(() => {
    const total = unreadTotal + (liveUnread && unreadTotal === 0 ? 1 : 0);
    void localNotifications.setBadgeCount(total);
  }, [unreadTotal, liveUnread]);

  const value = useMemo<NotificationsValue>(
    () => ({
      enabled,
      setEnabled,
      permission,
      refreshPermission,
      requestPermission,
      liveUnread,
      clearLiveUnread,
      notifyReply,
      notifyApproval,
      registerApprovalHandler,
      askPermissionInContext,
    }),
    [
      enabled,
      setEnabled,
      permission,
      refreshPermission,
      requestPermission,
      liveUnread,
      clearLiveUnread,
      notifyReply,
      notifyApproval,
      registerApprovalHandler,
      askPermissionInContext,
    ],
  );

  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>;
}
