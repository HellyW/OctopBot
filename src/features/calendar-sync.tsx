import { useEffect, type ReactNode } from 'react';
import { AppState } from 'react-native';

import {
  configureCalendarSyncExtension,
  hydrateExtraConsent,
  refreshCalendarPermissions,
  syncConsentToStore,
  useCalendarSync,
} from '@/features/calendar-sync-context';
import { calendarReader } from '@/platform/calendar';
import type { SecureStorage } from '@/platform/secure-storage';
import { configureCalendarSyncStore, useCalendarSyncStore } from '@/store/calendar-sync-store';

export { useCalendarSync };
export type { CalendarSyncValue, DeviceConsent } from '@/features/calendar-sync-context';

function CalendarListSync() {
  const permission = useCalendarSyncStore(s => s.permission);

  useEffect(() => {
    if (permission !== 'granted') {
      useCalendarSyncStore.getState().setCalendars([]);
      return;
    }
    let cancelled = false;
    void calendarReader
      .getReadableCalendars()
      .then(list => {
        if (!cancelled) {
          useCalendarSyncStore.getState().setCalendars(list);
        }
      })
      .catch(() => {
        if (!cancelled) {
          useCalendarSyncStore.getState().setCalendars([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [permission]);

  return null;
}

/**
 * Configures secure storage, hydrates consent, and keeps OS permissions
 * fresh. The fork's extra capabilities （提醒/通知/剪贴板/位置/照片/健康）
 * hydrate and refresh alongside the store's, and their consent is synced
 * back into the store object device tools read (see calendar-sync-context).
 */
export function CalendarSyncBootstrap({
  storage,
  children,
}: {
  storage: SecureStorage;
  children: ReactNode;
}) {
  useEffect(() => {
    configureCalendarSyncStore(storage);
    configureCalendarSyncExtension(storage);
    void useCalendarSyncStore.getState().hydrateConsent();
    void hydrateExtraConsent();
  }, [storage]);

  // The store's own hydrate/setConsent replace the consent object with the
  // upstream keys only; re-attach the fork keys whenever that happens.
  useEffect(() => {
    syncConsentToStore();
    return useCalendarSyncStore.subscribe(() => syncConsentToStore());
  }, []);

  useEffect(() => {
    const refresh = () => {
      void refreshCalendarPermissions();
    };
    refresh();
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        refresh();
      }
    });
    return () => subscription.remove();
  }, []);

  return (
    <>
      <CalendarListSync />
      {children}
    </>
  );
}

/** @deprecated Use CalendarSyncBootstrap — kept for import path stability during migration. */
export const CalendarSyncProvider = CalendarSyncBootstrap;
