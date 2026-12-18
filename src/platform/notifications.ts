import * as ExpoNotifications from 'expo-notifications';
// The eslint import resolver cannot follow the package's star-export chain
// to this enum — import it from its defining module (stable in the SDK).
import { AndroidImportance } from 'expo-notifications/build/NotificationChannelManager.types';
import { Platform } from 'react-native';

import {
  APPROVAL_ACTION_APPROVE,
  APPROVAL_ACTION_REJECT,
  APPROVAL_CATEGORY_ID,
} from '@/core/notifications/approval-action';

/**
 * Platform local notifications — the ONLY place expo-notifications is
 * imported (AGENTS.md wrapper hygiene; a HarmonyOS shim swaps this module).
 *
 * v1 scope: local notifications presented from the app's own live socket.
 * Remote push (server relay → APNs/FCM) plugs in here later behind the
 * same interface — registration/token plumbing is deliberately absent.
 *
 * Best-effort everywhere: a device without notification support, or a
 * denied permission, degrades to in-app badges — nothing here may throw
 * into the UI (haptics.ts run() pattern).
 */

export type NotificationPermissionState = 'granted' | 'denied' | 'undetermined';

export interface LocalNotificationPayload {
  title: string;
  body?: string;
  /** Tap-handling payload; flat string/null values only. */
  data?: Record<string, string | null>;
  /** Registered action category (see `registerApprovalCategory`). */
  categoryId?: string;
}

export interface NotificationTap {
  data: Record<string, unknown>;
  /** The action button pressed; absent for a plain tap on the body. */
  actionId?: string;
  /** The delivered notification, so a handled action can dismiss it. */
  notificationId?: string;
}

/** Labels for the approval category's two shade buttons (i18n at the caller). */
export interface ApprovalCategoryLabels {
  approve: string;
  reject: string;
}

export interface LocalNotifications {
  /** iOS foreground presentation + the Android channel. Call once at mount. */
  configure: () => void;
  /**
   * Registers the approval action category (Approve / Reject in the shade).
   * Call at mount and again when the locale changes — the OS keeps the
   * labels it was last given.
   */
  registerApprovalCategory: (labels: ApprovalCategoryLabels) => void;
  /** Removes one delivered notification (a handled approval leaves the shade). */
  dismiss: (notificationId: string) => Promise<void>;
  requestPermission: () => Promise<NotificationPermissionState>;
  getPermissionStatus: () => Promise<NotificationPermissionState>;
  presentLocal: (payload: LocalNotificationPayload) => Promise<void>;
  scheduleLocal: (payload: LocalNotificationPayload & { at: Date }) => Promise<string>;
  setBadgeCount: (count: number) => Promise<void>;
  /** Fires when the user taps a notification (warm or cold start). */
  onTap: (callback: (tap: NotificationTap) => void) => () => void;
  /** The tap that launched the app, if any (cold start only). */
  getInitialTap: () => Promise<NotificationTap | null>;
  /**
   * Consumes the cold-start tap so it cannot replay on a later launch —
   * the response persists in the SDK until explicitly cleared.
   */
  clearInitialTap: () => Promise<void>;
}

const supported = Platform.OS === 'ios' || Platform.OS === 'android';

/**
 * Whether reply notifications depend on the user exempting the app from
 * background limits (Android OEM battery savers). iOS has no such setting,
 * so the advice and the "Allow background running" row are hidden there.
 */
export const needsBackgroundExemption = Platform.OS === 'android';

function toState(status: string): NotificationPermissionState {
  if (status === 'granted') {
    return 'granted';
  }
  if (status === 'denied') {
    return 'denied';
  }
  return 'undetermined';
}

function tapDataOf(data: unknown): Record<string, unknown> {
  return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
}

function tapOf(response: ExpoNotifications.NotificationResponse): NotificationTap {
  const actionId = response.actionIdentifier;
  return {
    data: tapDataOf(response.notification.request.content.data),
    // A body tap reports the SDK's default identifier, not an action.
    ...(actionId && actionId !== ExpoNotifications.DEFAULT_ACTION_IDENTIFIER ? { actionId } : {}),
    notificationId: response.notification.request.identifier,
  };
}

const noopNotifications: LocalNotifications = {
  configure: () => undefined,
  registerApprovalCategory: () => undefined,
  dismiss: async () => undefined,
  requestPermission: async () => 'denied',
  getPermissionStatus: async () => 'denied',
  presentLocal: async () => undefined,
  scheduleLocal: async () => {
    throw new Error('notifications unsupported');
  },
  setBadgeCount: async () => undefined,
  onTap: () => () => undefined,
  getInitialTap: async () => null,
  clearInitialTap: async () => undefined,
};

const expoNotifications: LocalNotifications = {
  configure: () => {
    if (!supported) {
      return;
    }
    // iOS: present while the app is foregrounded — a proactive nudge that
    // arrives mid-session must still be visible (it is suppressed for the
    // on-screen thread before this is ever called).
    ExpoNotifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
    });
    if (Platform.OS === 'android') {
      // HIGH importance so a proactive nudge heads-up banners even while
      // the app is foregrounded — a silent shade-only post is invisible to
      // a user looking at the screen. A fresh channel id ('alerts') is used
      // because Android locks a channel's importance after first creation;
      // the legacy 'default' channel (DEFAULT importance) stays orphaned.
      void ExpoNotifications.setNotificationChannelAsync('alerts', {
        name: 'Assistant',
        importance: AndroidImportance.HIGH,
      }).catch(() => undefined);
    }
  },
  registerApprovalCategory: labels => {
    if (!supported) {
      return;
    }
    // iOS only delivers a shade action to a killed app when the action
    // opens it; a silent approve that never lands is worse than the app
    // coming forward to show the decision taking effect. Android delivers
    // in the background, so the shade stays up there.
    const opensAppToForeground = Platform.OS === 'ios';
    void ExpoNotifications.setNotificationCategoryAsync(APPROVAL_CATEGORY_ID, [
      {
        identifier: APPROVAL_ACTION_APPROVE,
        buttonTitle: labels.approve,
        options: { opensAppToForeground },
      },
      {
        identifier: APPROVAL_ACTION_REJECT,
        buttonTitle: labels.reject,
        options: { opensAppToForeground, isDestructive: true },
      },
    ]).catch(() => undefined);
  },
  dismiss: async notificationId => {
    if (!supported) {
      return;
    }
    try {
      await ExpoNotifications.dismissNotificationAsync(notificationId);
    } catch {
      // Best-effort; a handled approval lingering in the shade is cosmetic.
    }
  },
  requestPermission: async () => {
    if (!supported) {
      return 'denied';
    }
    try {
      return toState((await ExpoNotifications.requestPermissionsAsync()).status);
    } catch {
      return 'denied';
    }
  },
  getPermissionStatus: async () => {
    if (!supported) {
      return 'denied';
    }
    try {
      return toState((await ExpoNotifications.getPermissionsAsync()).status);
    } catch {
      return 'denied';
    }
  },
  presentLocal: async payload => {
    if (!supported) {
      return;
    }
    try {
      await ExpoNotifications.scheduleNotificationAsync({
        content: {
          title: payload.title,
          body: payload.body,
          data: payload.data ?? {},
          ...(payload.categoryId ? { categoryIdentifier: payload.categoryId } : {}),
        },
        // Android: the channel only travels on the trigger — `{ channelId }`
        // is the SDK's immediate-delivery trigger; `null` would drop the
        // notification into the SDK's fallback channel. iOS: null = now.
        trigger: Platform.OS === 'android' ? { channelId: 'alerts' } : null,
      });
    } catch {
      // Presentation is best-effort; the in-app signal already fired.
    }
  },
  scheduleLocal: async payload => {
    if (!supported) throw new Error('notifications unsupported');
    const perm = await ExpoNotifications.getPermissionsAsync();
    if (perm.status !== 'granted') throw new Error('notification permission not granted');
    return ExpoNotifications.scheduleNotificationAsync({
      content: { title: payload.title, body: payload.body, data: payload.data ?? {} },
      trigger: {
        type: ExpoNotifications.SchedulableTriggerInputTypes.DATE,
        date: payload.at,
        channelId: 'alerts',
      },
    });
  },
  setBadgeCount: async count => {
    if (!supported) {
      return;
    }
    try {
      await ExpoNotifications.setBadgeCountAsync(count);
    } catch {
      // Best-effort; Android launchers without badge support reject.
    }
  },
  onTap: callback => {
    if (!supported) {
      return () => undefined;
    }
    const subscription = ExpoNotifications.addNotificationResponseReceivedListener(response => {
      callback(tapOf(response));
    });
    return () => subscription.remove();
  },
  getInitialTap: async () => {
    if (!supported) {
      return null;
    }
    try {
      const response = await ExpoNotifications.getLastNotificationResponseAsync();
      if (!response) {
        return null;
      }
      return tapOf(response);
    } catch {
      return null;
    }
  },
  clearInitialTap: async () => {
    if (!supported) {
      return;
    }
    try {
      await ExpoNotifications.clearLastNotificationResponseAsync();
    } catch {
      // Best-effort; a stale response at worst replays one navigation.
    }
  },
};

export const localNotifications: LocalNotifications = supported
  ? expoNotifications
  : noopNotifications;
