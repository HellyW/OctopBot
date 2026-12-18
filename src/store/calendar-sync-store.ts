import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import {
  calendarReader,
  type CalendarPermissionState,
  type DeviceCalendar,
} from '@/platform/calendar';
import { contactsReader, type ContactsPermissionState } from '@/platform/contacts';
import type { SecureStorage } from '@/platform/secure-storage';
import { telephony, type TelephonyPermissionState } from '@/platform/telephony';

/** Per-capability opt-in for exposing device tools to experts. */
export interface DeviceConsent {
  calendar: boolean;
  contacts: boolean;
  actions: boolean;
  sms: boolean;
}

const CALENDAR_KEY = 'calendar.enabled';
const CONTACTS_KEY = 'contacts.enabled';
const ACTIONS_KEY = 'actions.enabled';
const SMS_KEY = 'sms.enabled';

export interface CalendarSyncStoreState {
  consent: DeviceConsent;
  permission: CalendarPermissionState;
  contactsPermission: ContactsPermissionState;
  smsPermission: TelephonyPermissionState;
  calendars: DeviceCalendar[];
  setConsent: (patch: Partial<DeviceConsent>) => void;
  refreshPermission: () => Promise<void>;
  requestCalendarPermissions: () => Promise<CalendarPermissionState>;
  requestContactsPermissions: () => Promise<ContactsPermissionState>;
  requestSmsPermissions: () => Promise<TelephonyPermissionState>;
  hydrateConsent: () => Promise<void>;
  setCalendars: (calendars: DeviceCalendar[]) => void;
}

let storage: SecureStorage | null = null;

export function configureCalendarSyncStore(next: SecureStorage): void {
  storage = next;
}

export const useCalendarSyncStore = create<CalendarSyncStoreState>((set, get) => ({
  consent: { calendar: false, contacts: false, actions: false, sms: false },
  permission: 'undetermined',
  contactsPermission: 'undetermined',
  smsPermission: 'undetermined',
  calendars: [],
  setCalendars: calendars => set({ calendars }),
  refreshPermission: async () => {
    const [calendarState, contactsState, smsState] = await Promise.all([
      calendarReader.getPermissionStatus(),
      contactsReader.getPermissionStatus(),
      telephony.getPermissionStatus('sms'),
    ]);
    set({
      permission: calendarState,
      contactsPermission: contactsState,
      smsPermission: smsState,
    });
  },
  requestCalendarPermissions: () =>
    calendarReader.requestPermissions().then(state => {
      set({ permission: state });
      return state;
    }),
  requestContactsPermissions: () =>
    contactsReader.requestPermissions().then(state => {
      set({ contactsPermission: state });
      return state;
    }),
  requestSmsPermissions: () =>
    telephony.requestPermissions('sms').then(state => {
      set({ smsPermission: state });
      return state;
    }),
  setConsent: (patch: Partial<DeviceConsent>) => {
    const prev = get().consent;
    const next = { ...prev, ...patch };
    set({ consent: next });
    if (storage) {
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
    }
    if (patch.calendar === true) {
      void get().requestCalendarPermissions();
    }
    if (patch.contacts === true) {
      void get().requestContactsPermissions();
    }
    if (patch.sms === true) {
      void get().requestSmsPermissions();
    }
  },
  hydrateConsent: async () => {
    if (!storage) {
      return;
    }
    try {
      const [calendarValue, contactsValue, actionsValue, smsValue] = await Promise.all([
        storage.get(CALENDAR_KEY),
        storage.get(CONTACTS_KEY),
        storage.get(ACTIONS_KEY),
        storage.get(SMS_KEY),
      ]);
      set({
        consent: {
          calendar: calendarValue === 'true',
          contacts: contactsValue === 'true',
          actions: actionsValue === 'true',
          sms: smsValue === 'true',
        },
      });
    } catch {
      // Keep defaults when storage fails.
    }
  },
}));

/** Compatibility hook: full calendar-sync object (same shape as the old Context). */
export function useCalendarSync(): Omit<CalendarSyncStoreState, 'hydrateConsent' | 'setCalendars'> {
  return useCalendarSyncStore(
    useShallow(s => ({
      consent: s.consent,
      permission: s.permission,
      contactsPermission: s.contactsPermission,
      smsPermission: s.smsPermission,
      calendars: s.calendars,
      setConsent: s.setConsent,
      refreshPermission: s.refreshPermission,
      requestCalendarPermissions: s.requestCalendarPermissions,
      requestContactsPermissions: s.requestContactsPermissions,
      requestSmsPermissions: s.requestSmsPermissions,
    })),
  );
}
