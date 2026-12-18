import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { calendarReader, type DeviceCalendar } from '@/platform/calendar';
import { contactsReader, type ContactsPermissionState } from '@/platform/contacts';
import type { SecureStorage } from '@/platform/secure-storage';
import { telephony, type TelephonyPermissionState } from '@/platform/telephony';
import { locationReader, type LocationPermissionState } from '@/platform/location';
import { photosReader, type PhotosPermissionState } from '@/platform/photos';
import { healthReader, type HealthPermissionState } from '@/platform/health';

import {
  CalendarSyncContext,
  type CalendarSyncValue,
  type DeviceConsent,
} from '@/features/calendar-sync-context';

const CALENDAR_KEY = 'calendar.enabled';
const CONTACTS_KEY = 'contacts.enabled';
const ACTIONS_KEY = 'actions.enabled';
const SMS_KEY = 'sms.enabled';
const REMINDERS_KEY = 'reminders.enabled';
const NOTIFY_KEY = 'notify.enabled';
const CLIPBOARD_KEY = 'clipboard.enabled';
const LOCATION_KEY = 'location.enabled';
const PHOTOS_KEY = 'photos.enabled';
const HEALTH_KEY = 'health.enabled';

/**
 * Device-capability consent. The Connect switches decide which device tools
 * the app registers for an expert session; nothing is synced or uploaded.
 * Reads happen on demand when the expert calls a tool, writes/actions are
 * confirmed in conversation, and dial/compose hand off to the OS.
 */
export function CalendarSyncProvider({
  storage,
  children,
}: {
  storage: SecureStorage;
  children: ReactNode;
}) {
  const [consent, setConsentState] = useState<DeviceConsent>({
    calendar: false,
    contacts: false,
    actions: false,
    sms: false,
    reminders: false,
    notify: false,
    clipboard: false,
    location: false,
    photos: false,
    health: false,
  });
  const [permission, setPermission] = useState<'granted' | 'denied' | 'undetermined'>(
    'undetermined',
  );
  const [contactsPermission, setContactsPermission] =
    useState<ContactsPermissionState>('undetermined');
  const [smsPermission, setSmsPermission] = useState<TelephonyPermissionState>('undetermined');
  const [locationPermission, setLocationPermission] =
    useState<LocationPermissionState>('undetermined');
  const [photosPermission, setPhotosPermission] = useState<PhotosPermissionState>('undetermined');
  const [healthPermission, setHealthPermission] = useState<HealthPermissionState>('undetermined');
  const [calendars, setCalendars] = useState<DeviceCalendar[]>([]);

  // Hydrate persisted consent once per mount. Every capability is opt-in:
  // only a stored 'true' turns one on, so a value the user never set reads
  // as off (Phone & email used to default on).
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      storage.get(CALENDAR_KEY),
      storage.get(CONTACTS_KEY),
      storage.get(ACTIONS_KEY),
      storage.get(SMS_KEY),
      storage.get(REMINDERS_KEY),
      storage.get(NOTIFY_KEY),
      storage.get(CLIPBOARD_KEY),
      storage.get(LOCATION_KEY),
      storage.get(PHOTOS_KEY),
      storage.get(HEALTH_KEY),
    ])
      .then(
        ([
          calendarValue,
          contactsValue,
          actionsValue,
          smsValue,
          remindersValue,
          notifyValue,
          clipboardValue,
          locationValue,
          photosValue,
          healthValue,
        ]) => {
          if (cancelled) {
            return;
          }
          setConsentState({
            calendar: calendarValue === 'true',
            contacts: contactsValue === 'true',
            actions: actionsValue === 'true',
            sms: smsValue === 'true',
            reminders: remindersValue === 'true',
            notify: notifyValue === 'true',
            clipboard: clipboardValue === 'true',
            location: locationValue === 'true',
            photos: photosValue === 'true',
            health: healthValue === 'true',
          });
        },
      )
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [storage]);

  const refreshPermission = useCallback(async () => {
    const [calendarState, contactsState, smsState, locationState, photosState, healthState] =
      await Promise.all([
        calendarReader.getPermissionStatus(),
        contactsReader.getPermissionStatus(),
        telephony.getPermissionStatus('sms'),
        locationReader.getPermissionStatus(),
        photosReader.getPermissionStatus(),
        healthReader.getPermissionStatus(),
      ]);
    setPermission(calendarState);
    setContactsPermission(contactsState);
    setSmsPermission(smsState);
    setLocationPermission(locationState);
    setPhotosPermission(photosState);
    setHealthPermission(healthState);
  }, []);

  const requestCalendarPermissions = useCallback(
    () =>
      calendarReader.requestPermissions().then(state => {
        setPermission(state);
        return state;
      }),
    [],
  );

  const requestContactsPermissions = useCallback(
    () =>
      contactsReader.requestPermissions().then(state => {
        setContactsPermission(state);
        return state;
      }),
    [],
  );

  const requestSmsPermissions = useCallback(
    () =>
      telephony.requestPermissions('sms').then(state => {
        setSmsPermission(state);
        return state;
      }),
    [],
  );

  const requestLocationPermissions = useCallback(
    () =>
      locationReader.requestPermissions().then(state => {
        setLocationPermission(state);
        return state;
      }),
    [],
  );

  const requestPhotosPermissions = useCallback(
    () =>
      photosReader.requestPermissions().then(state => {
        setPhotosPermission(state);
        return state;
      }),
    [],
  );

  const requestHealthPermissions = useCallback(
    () =>
      healthReader.requestPermissions().then(state => {
        setHealthPermission(state);
        return state;
      }),
    [],
  );

  // Load the device calendar list whenever permission becomes granted.
  useEffect(() => {
    if (permission !== 'granted') {
      let cancelled = false;
      void Promise.resolve().then(() => {
        if (!cancelled) {
          setCalendars([]);
        }
      });
      return () => {
        cancelled = true;
      };
    }
    let cancelled = false;
    void calendarReader
      .getReadableCalendars()
      .then(list => {
        if (!cancelled) {
          setCalendars(list);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCalendars([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [permission]);

  const setConsent = useCallback(
    (patch: Partial<DeviceConsent>) => {
      setConsentState(prev => {
        const next = { ...prev, ...patch };
        if (patch.calendar !== undefined) {
          void storage.set(CALENDAR_KEY, String(next.calendar)).catch(() => undefined);
        }
        if (patch.contacts !== undefined) {
          void storage.set(CONTACTS_KEY, String(next.contacts)).catch(() => undefined);
        }
        if (patch.actions !== undefined) {
          void storage.set(ACTIONS_KEY, String(next.actions)).catch(() => undefined);
        }
        if (patch.sms !== undefined) {
          void storage.set(SMS_KEY, String(next.sms)).catch(() => undefined);
        }
        if (patch.reminders !== undefined)
          void storage.set(REMINDERS_KEY, String(next.reminders)).catch(() => undefined);
        if (patch.notify !== undefined)
          void storage.set(NOTIFY_KEY, String(next.notify)).catch(() => undefined);
        if (patch.clipboard !== undefined)
          void storage.set(CLIPBOARD_KEY, String(next.clipboard)).catch(() => undefined);
        if (patch.location !== undefined)
          void storage.set(LOCATION_KEY, String(next.location)).catch(() => undefined);
        if (patch.photos !== undefined)
          void storage.set(PHOTOS_KEY, String(next.photos)).catch(() => undefined);
        if (patch.health !== undefined)
          void storage.set(HEALTH_KEY, String(next.health)).catch(() => undefined);
        return next;
      });
      if (patch.calendar === true) {
        void requestCalendarPermissions();
      }
      if (patch.contacts === true) {
        void requestContactsPermissions();
      }
      if (patch.sms === true) {
        void requestSmsPermissions();
      }
      if (patch.location === true) {
        void requestLocationPermissions();
      }
      if (patch.photos === true) {
        void requestPhotosPermissions();
      }
      if (patch.health === true) {
        void requestHealthPermissions();
      }
    },
    [
      storage,
      requestCalendarPermissions,
      requestContactsPermissions,
      requestSmsPermissions,
      requestLocationPermissions,
      requestPhotosPermissions,
      requestHealthPermissions,
    ],
  );

  // App resume: permissions can change in OS Settings while we're backgrounded.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        void refreshPermission();
      }
    });
    return () => subscription.remove();
  }, [refreshPermission]);

  useEffect(() => {
    void Promise.resolve().then(() => refreshPermission());
  }, [refreshPermission]);

  const value = useMemo<CalendarSyncValue>(
    () => ({
      consent,
      setConsent,
      permission,
      contactsPermission,
      smsPermission,
      locationPermission,
      photosPermission,
      healthPermission,
      refreshPermission,
      requestCalendarPermissions,
      requestContactsPermissions,
      requestSmsPermissions,
      requestLocationPermissions,
      requestPhotosPermissions,
      requestHealthPermissions,
      calendars,
    }),
    [
      consent,
      setConsent,
      permission,
      contactsPermission,
      smsPermission,
      locationPermission,
      photosPermission,
      healthPermission,
      refreshPermission,
      requestCalendarPermissions,
      requestContactsPermissions,
      requestSmsPermissions,
      requestLocationPermissions,
      requestPhotosPermissions,
      requestHealthPermissions,
      calendars,
    ],
  );

  return <CalendarSyncContext.Provider value={value}>{children}</CalendarSyncContext.Provider>;
}
