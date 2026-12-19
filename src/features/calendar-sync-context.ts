import { useMemo } from 'react';
import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import { calendarReader, type CalendarPermissionState } from '@/platform/calendar';
import { healthReader, type HealthPermissionState } from '@/platform/health';
import { localNotifications, type NotificationPermissionState } from '@/platform/notifications';
import { locationReader, type LocationPermissionState } from '@/platform/location';
import { photosReader, type PhotosPermissionState } from '@/platform/photos';
import type { SecureStorage } from '@/platform/secure-storage';
import {
  useCalendarSync as useCalendarSyncStoreHook,
  useCalendarSyncStore,
  type DeviceConsent as StoreDeviceConsent,
} from '@/store/calendar-sync-store';

/**
 * Consent and permissions live in the Zustand store
 * (`src/store/calendar-sync-store.ts`, upstream #105), which only knows the
 * upstream capabilities. The fork's 连接应用 expansion （提醒/通知/剪贴板/位置/
 * 照片/健康） rides in this extension store and `useCalendarSync` composes
 * both into the fork's original value shape. Fold the extension into
 * `src/store/calendar-sync-store.ts` when that file is next touched.
 */

/** Per-capability opt-in for exposing device tools to experts. */
export interface DeviceConsent extends StoreDeviceConsent {
  reminders: boolean;
  notify: boolean;
  clipboard: boolean;
  location: boolean;
  photos: boolean;
  health: boolean;
}

type ExtraConsent = Pick<
  DeviceConsent,
  'reminders' | 'notify' | 'clipboard' | 'location' | 'photos' | 'health'
>;

const EXTRA_KEYS = ['reminders', 'notify', 'clipboard', 'location', 'photos', 'health'] as const;

const STORAGE_KEYS: Record<keyof ExtraConsent, string> = {
  reminders: 'reminders.enabled',
  notify: 'notify.enabled',
  clipboard: 'clipboard.enabled',
  location: 'location.enabled',
  photos: 'photos.enabled',
  health: 'health.enabled',
};

interface CalendarSyncExtensionState {
  extraConsent: ExtraConsent;
  locationPermission: LocationPermissionState;
  photosPermission: PhotosPermissionState;
  healthPermission: HealthPermissionState;
  remindersPermission: CalendarPermissionState;
  notifyPermission: NotificationPermissionState;
}

export const useCalendarSyncExtensionStore = create<CalendarSyncExtensionState>(() => ({
  extraConsent: {
    reminders: false,
    notify: false,
    clipboard: false,
    location: false,
    photos: false,
    health: false,
  },
  locationPermission: 'undetermined',
  photosPermission: 'undetermined',
  healthPermission: 'undetermined',
  remindersPermission: 'undetermined',
  notifyPermission: 'undetermined',
}));

let storage: SecureStorage | null = null;

/** Bound by CalendarSyncBootstrap, mirroring `configureCalendarSyncStore`. */
export function configureCalendarSyncExtension(next: SecureStorage): void {
  storage = next;
}

/**
 * Device tools read consent straight from the upstream store
 * (`device-tools.tsx`), so the merged consent is written back into it: the
 * extra keys ride along on the consent object until the store's own
 * `DeviceConsent` type grows them. Callers of `useCalendarSync` never see
 * the split; only the store's type is narrower than the runtime object.
 */
export function syncConsentToStore(): void {
  const extra = useCalendarSyncExtensionStore.getState().extraConsent;
  const consent = useCalendarSyncStore.getState().consent as DeviceConsent;
  if (EXTRA_KEYS.every(key => consent[key] === extra[key])) {
    return;
  }
  useCalendarSyncStore.setState({ consent: { ...consent, ...extra } });
}

/** Fork extension: latest composed consent, readable outside React. */
export function currentDeviceConsent(): DeviceConsent {
  return {
    ...useCalendarSyncStore.getState().consent,
    ...useCalendarSyncExtensionStore.getState().extraConsent,
  };
}

export async function hydrateExtraConsent(): Promise<void> {
  if (!storage) {
    return;
  }
  try {
    const values = await Promise.all(EXTRA_KEYS.map(key => storage?.get(STORAGE_KEYS[key])));
    const extraConsent = { ...useCalendarSyncExtensionStore.getState().extraConsent };
    EXTRA_KEYS.forEach((key, index) => {
      extraConsent[key] = values[index] === 'true';
    });
    useCalendarSyncExtensionStore.setState({ extraConsent });
    syncConsentToStore();
  } catch {
    // Keep defaults when storage fails.
  }
}

function requestLocationPermissions(): Promise<LocationPermissionState> {
  return locationReader.requestPermissions().then(state => {
    useCalendarSyncExtensionStore.setState({ locationPermission: state });
    return state;
  });
}

function requestPhotosPermissions(): Promise<PhotosPermissionState> {
  return photosReader.requestPermissions().then(state => {
    useCalendarSyncExtensionStore.setState({ photosPermission: state });
    return state;
  });
}

function requestHealthPermissions(): Promise<HealthPermissionState> {
  return healthReader.requestPermissions().then(state => {
    useCalendarSyncExtensionStore.setState({ healthPermission: state });
    return state;
  });
}

function requestRemindersPermissions(): Promise<CalendarPermissionState> {
  return calendarReader.requestRemindersPermissions().then(state => {
    useCalendarSyncExtensionStore.setState({ remindersPermission: state });
    return state;
  });
}

function requestNotifyPermissions(): Promise<NotificationPermissionState> {
  return localNotifications.requestPermission().then(state => {
    useCalendarSyncExtensionStore.setState({ notifyPermission: state });
    return state;
  });
}

async function refreshExtraPermissions(): Promise<void> {
  const [locationPermission, photosPermission, healthPermission, remindersPermission, notifyPermission] =
    await Promise.all([
      locationReader.getPermissionStatus(),
      photosReader.getPermissionStatus(),
      healthReader.getPermissionStatus(),
      calendarReader.getRemindersPermissionStatus(),
      localNotifications.getPermissionStatus(),
    ]);
  useCalendarSyncExtensionStore.setState({
    locationPermission,
    photosPermission,
    healthPermission,
    remindersPermission,
    notifyPermission,
  });
}

/** Re-reads every OS permission (upstream store + extension) in parallel. */
export async function refreshCalendarPermissions(): Promise<void> {
  await Promise.all([
    useCalendarSyncStore.getState().refreshPermission(),
    refreshExtraPermissions(),
  ]);
}

function setConsent(patch: Partial<DeviceConsent>): void {
  const storePatch: Partial<StoreDeviceConsent> = {};
  const extraPatch: Partial<ExtraConsent> = {};
  for (const key of EXTRA_KEYS) {
    if (patch[key] !== undefined) {
      extraPatch[key] = patch[key];
    }
  }
  if (patch.calendar !== undefined) storePatch.calendar = patch.calendar;
  if (patch.contacts !== undefined) storePatch.contacts = patch.contacts;
  if (patch.actions !== undefined) storePatch.actions = patch.actions;
  if (patch.sms !== undefined) storePatch.sms = patch.sms;

  if (Object.keys(storePatch).length > 0) {
    // Persists and requests OS permission for calendar/contacts/sms.
    useCalendarSyncStore.getState().setConsent(storePatch);
  }
  if (Object.keys(extraPatch).length > 0) {
    const next = { ...useCalendarSyncExtensionStore.getState().extraConsent, ...extraPatch };
    useCalendarSyncExtensionStore.setState({ extraConsent: next });
    if (storage) {
      for (const key of EXTRA_KEYS) {
        if (extraPatch[key] !== undefined) {
          void storage.set(STORAGE_KEYS[key], String(next[key])).catch(() => undefined);
        }
      }
    }
    if (extraPatch.location === true) {
      void requestLocationPermissions();
    }
    if (extraPatch.photos === true) {
      void requestPhotosPermissions();
    }
    if (extraPatch.health === true) {
      void requestHealthPermissions();
    }
    if (extraPatch.reminders === true) {
      void requestRemindersPermissions();
    }
    if (extraPatch.notify === true) {
      void requestNotifyPermissions();
    }
  }
  syncConsentToStore();
}

export type CalendarSyncValue = Omit<
  ReturnType<typeof useCalendarSyncStoreHook>,
  'consent' | 'setConsent' | 'refreshPermission'
> & {
  consent: DeviceConsent;
  setConsent: (patch: Partial<DeviceConsent>) => void;
  locationPermission: LocationPermissionState;
  photosPermission: PhotosPermissionState;
  healthPermission: HealthPermissionState;
  remindersPermission: CalendarPermissionState;
  notifyPermission: NotificationPermissionState;
  refreshPermission: () => Promise<void>;
  requestLocationPermissions: () => Promise<LocationPermissionState>;
  requestPhotosPermissions: () => Promise<PhotosPermissionState>;
  requestHealthPermissions: () => Promise<HealthPermissionState>;
};

/**
 * Compatibility hook: the upstream store value plus the fork extension,
 * in the shape fork callers already destructure.
 */
export function useCalendarSync(): CalendarSyncValue {
  const sync = useCalendarSyncStoreHook();
  const extension = useCalendarSyncExtensionStore(
    useShallow(s => ({
      extraConsent: s.extraConsent,
      locationPermission: s.locationPermission,
      photosPermission: s.photosPermission,
      healthPermission: s.healthPermission,
      remindersPermission: s.remindersPermission,
      notifyPermission: s.notifyPermission,
    })),
  );
  const consent = useMemo<DeviceConsent>(
    () => ({ ...sync.consent, ...extension.extraConsent }),
    [sync.consent, extension.extraConsent],
  );
  return {
    ...sync,
    consent,
    setConsent,
    locationPermission: extension.locationPermission,
    photosPermission: extension.photosPermission,
    healthPermission: extension.healthPermission,
    remindersPermission: extension.remindersPermission,
    notifyPermission: extension.notifyPermission,
    refreshPermission: refreshCalendarPermissions,
    requestLocationPermissions,
    requestPhotosPermissions,
    requestHealthPermissions,
  };
}
