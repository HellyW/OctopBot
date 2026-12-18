import { createContext, useContext } from 'react';

import type { CalendarPermissionState, DeviceCalendar } from '@/platform/calendar';
import type { ContactsPermissionState } from '@/platform/contacts';
import type { TelephonyPermissionState } from '@/platform/telephony';
import type { LocationPermissionState } from '@/platform/location';
import type { PhotosPermissionState } from '@/platform/photos';
import type { HealthPermissionState } from '@/platform/health';

/**
 * Isolated from `calendar-sync.tsx` so Fast Refresh of provider logic does
 * not recreate the context object (which would make consumers see `null`).
 */

/** Per-capability opt-in for exposing device tools to experts. */
export interface DeviceConsent {
  calendar: boolean;
  contacts: boolean;
  actions: boolean;
  sms: boolean;
  reminders: boolean;
  notify: boolean;
  clipboard: boolean;
  location: boolean;
  photos: boolean;
  health: boolean;
}

export interface CalendarSyncValue {
  consent: DeviceConsent;
  setConsent: (patch: Partial<DeviceConsent>) => void;
  permission: CalendarPermissionState;
  contactsPermission: ContactsPermissionState;
  smsPermission: TelephonyPermissionState;
  locationPermission: LocationPermissionState;
  photosPermission: PhotosPermissionState;
  healthPermission: HealthPermissionState;
  refreshPermission: () => Promise<void>;
  requestCalendarPermissions: () => Promise<CalendarPermissionState>;
  requestContactsPermissions: () => Promise<ContactsPermissionState>;
  requestSmsPermissions: () => Promise<TelephonyPermissionState>;
  requestLocationPermissions: () => Promise<LocationPermissionState>;
  requestPhotosPermissions: () => Promise<PhotosPermissionState>;
  requestHealthPermissions: () => Promise<HealthPermissionState>;
  /** Device calendars holding events (loaded when permission is granted). */
  calendars: DeviceCalendar[];
}

export const CalendarSyncContext = createContext<CalendarSyncValue | null>(null);

export function useCalendarSync(): CalendarSyncValue {
  const value = useContext(CalendarSyncContext);
  if (!value) {
    throw new Error('useCalendarSync must be used inside CalendarSyncProvider');
  }
  return value;
}
