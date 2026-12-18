import { createContext, useContext } from 'react';

import type { ApprovalDecision } from '@/core/notifications/approval-action';
import type { NotificationPermissionState } from '@/platform/notifications';

/** A pause the notification shade can answer in one tap. */
export interface ApprovalNotificationInfo {
  pendingId: string;
  /** Action requests the one decision answers. */
  actionCount: number;
}

/**
 * A mounted thread's answer to a shade decision: `handled` when its live
 * approval flow took it, `stale` when the pause it shows is a different
 * one (already answered, superseded) — the provider then reports the
 * failure instead of guessing.
 */
export type ApprovalActionHandler = (
  pendingId: string,
  decision: ApprovalDecision,
) => 'handled' | 'stale';

/**
 * Isolated from `notifications.tsx` so Fast Refresh of provider logic does
 * not recreate the context object (which would make consumers see `null`).
 */

export interface NotificationsValue {
  /**
   * Master switch (persisted). When false: no socket, no in-app signals,
   * no local notifications — the OS permission still gates presentation
   * independently.
   */
  enabled: boolean;
  setEnabled: (next: boolean) => void;
  /** OS notification permission, refreshed after asks and app resumes. */
  permission: NotificationPermissionState;
  /** Re-reads the OS permission state (settings return, screen focus). */
  refreshPermission: () => Promise<void>;
  /** Requests the OS permission; resolves with the resulting state. */
  requestPermission: () => Promise<NotificationPermissionState>;
  /** True while an unconsumed push has arrived (drives the tab dot). */
  liveUnread: boolean;
  /** Consumes the live-unread signal (called when a thread is opened). */
  clearLiveUnread: () => void;
  /**
   * Posts a system notification for a reply the device streamed itself
   * (socket alive, app in the background). Never prompts: a permission
   * dialog cannot be answered from the background.
   */
  notifyReply: (agentId: string, threadId: string, markdown: string, title?: string | null) => void;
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
   * (cold start, thread never opened) the provider resumes directly.
   */
  registerApprovalHandler: (
    agentId: string,
    threadId: string,
    handler: ApprovalActionHandler,
  ) => () => void;
  /**
   * Contextual one-shot permission ask while the app is foregrounded —
   * called when the user has a reason to want notifications (just sent a
   * message, a push arrived).
   */
  askPermissionInContext: () => void;
}

export const NotificationsContext = createContext<NotificationsValue | null>(null);

export function useNotifications(): NotificationsValue {
  const value = useContext(NotificationsContext);
  if (!value) {
    throw new Error('useNotifications must be used inside NotificationsProvider');
  }
  return value;
}
