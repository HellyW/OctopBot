import type { ApprovalDecision } from '@/core/notifications/approval-action';
import {
  useNotifications as useNotificationsStoreHook,
  type NotificationsValue as StoreNotificationsValue,
} from '@/store/notifications-store';

/**
 * Notification state lives in the Zustand store
 * (`src/store/notifications-store.ts`, upstream #105). The fork's approval
 * shade actions （批准/拒绝按钮） have no store slots yet, so they bind here —
 * the same bound-action-slot pattern the store itself uses for
 * `notificationsActions` — and `useNotifications` composes both into the
 * fork's original value shape. Fold the slots into
 * `src/store/notifications-store.ts` when that file is next touched.
 */

/** A pause the notification shade can answer in one tap. */
export interface ApprovalNotificationInfo {
  pendingId: string;
  /** Action requests the one decision answers. */
  actionCount: number;
}

/**
 * A mounted thread's answer to a shade decision: `handled` when its live
 * approval flow took it, `stale` when the pause it shows is a different
 * one (already answered, superseded) — the bootstrap then reports the
 * failure instead of guessing.
 */
export type ApprovalActionHandler = (
  pendingId: string,
  decision: ApprovalDecision,
) => 'handled' | 'stale';

export type NotificationsValue = StoreNotificationsValue & {
  /**
   * Posts a system notification for a turn paused on approval while the user
   * is not looking at that thread (app backgrounded or another screen up).
   * With `approval` the shade itself offers Approve / Reject; without it
   * (a question, a mixed pause) tapping opens the thread's card. Never
   * prompts for permission, same as `notifyReply`.
   */
  notifyApproval: (
    agentId: string,
    threadId: string,
    title?: string | null,
    approval?: ApprovalNotificationInfo | null,
  ) => void;
  /**
   * A mounted thread registers how a shade decision reaches its live
   * approval flow, so the transcript, busy state and failure restore stay
   * exactly the in-thread ones. Returns the unregister. Without a handler
   * (cold start, thread never opened) the bootstrap resumes directly.
   */
  registerApprovalHandler: (
    agentId: string,
    threadId: string,
    handler: ApprovalActionHandler,
  ) => () => void;
};

/**
 * Mounted threads that can take a shade decision into their live flow,
 * keyed `agentId\nthreadId`. Shared between the default slot below and
 * NotificationsBootstrap so a thread that registers before the bootstrap's
 * bind effect runs (cold start straight into a thread; child effects run
 * first) is not lost.
 */
export const approvalHandlerRegistry = new Map<string, ApprovalActionHandler>();

function registerInRegistry(
  agentId: string,
  threadId: string,
  handler: ApprovalActionHandler,
): () => void {
  const key = `${agentId}\n${threadId}`;
  approvalHandlerRegistry.set(key, handler);
  return () => {
    if (approvalHandlerRegistry.get(key) === handler) {
      approvalHandlerRegistry.delete(key);
    }
  };
}

/** Bound action slots filled by NotificationsBootstrap. */
export const notificationsExtensionActions: {
  notifyApproval: NotificationsValue['notifyApproval'];
  registerApprovalHandler: NotificationsValue['registerApprovalHandler'];
} = {
  notifyApproval: () => undefined,
  registerApprovalHandler: registerInRegistry,
};

function notifyApproval(
  agentId: string,
  threadId: string,
  title?: string | null,
  approval?: ApprovalNotificationInfo | null,
): void {
  notificationsExtensionActions.notifyApproval(agentId, threadId, title, approval);
}

function registerApprovalHandler(
  agentId: string,
  threadId: string,
  handler: ApprovalActionHandler,
): () => void {
  return notificationsExtensionActions.registerApprovalHandler(agentId, threadId, handler);
}

/**
 * Compatibility hook: the upstream store value plus the fork's approval
 * actions, in the shape fork callers already destructure. Action
 * identities are module-stable so effect dependencies do not churn.
 */
export function useNotifications(): NotificationsValue {
  const notifications = useNotificationsStoreHook();
  return {
    ...notifications,
    notifyApproval,
    registerApprovalHandler,
  };
}
