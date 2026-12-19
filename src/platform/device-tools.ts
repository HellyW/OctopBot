import {
  createDeviceToolRegistry,
  type DeviceActionResult,
  type DeviceTool,
  type DeviceToolHandlers,
} from '@/core/device-tools';
import { mailtoUrl } from '@/utils/safe-url';

import { calendarReader } from './calendar';
import { contactsReader } from './contacts';
import { openAppAction, openExternalUrl } from './linking';
import { telephony } from './telephony';
import { copyText, readClipboardText } from './clipboard';
import { healthReader } from './health';
import { locationReader } from './location';
import { localNotifications } from './notifications';
import { photosReader } from './photos';

/**
 * Concrete device-tool handlers — the ONLY place the device-tool registry
 * meets platform capabilities (AGENTS.md wrapper hygiene). Reads check the
 * OS permission at call time so a revoked grant fails the tool instead of
 * silently returning empty. Writes/actions run only after the
 * in-conversation approval card; dial/compose then hand off to the OS
 * composer or dialer without a second dialog, and the direct SMS/call tools
 * exist only where the telephony wrapper supports them.
 */
export function buildDeviceTools(): DeviceTool[] {
  const requireCalendar = async () => {
    const state = await calendarReader.getPermissionStatus();
    if (state !== 'granted') {
      throw new Error('calendar permission not granted on the device');
    }
  };
  const requireContacts = async () => {
    const state = await contactsReader.getPermissionStatus();
    if (state !== 'granted') {
      throw new Error('contacts permission not granted on the device');
    }
  };
  const requireTelephony = async (kind: 'sms' | 'call') => {
    let state = await telephony.getPermissionStatus(kind);
    if (state === 'undetermined') {
      state = await telephony.requestPermissions(kind);
    }
    if (state !== 'granted') {
      throw new Error(`${kind} permission not granted on the device`);
    }
  };
  const action = (url: string): Promise<DeviceActionResult> =>
    openAppAction(url).then(status => ({ status }));

  const handlers: DeviceToolHandlers = {
    listEvents: async ({ days }) => {
      await requireCalendar();
      const now = new Date();
      const end = new Date(now.getTime() + (days ?? 7) * 86_400_000);
      const calendars = await calendarReader.getReadableCalendars();
      return calendarReader.listEvents(
        calendars.map(calendar => calendar.id),
        now,
        end,
      );
    },
    createEvent: async input => {
      await requireCalendar();
      return calendarReader.createEvent(input);
    },
    updateEvent: async input => {
      await requireCalendar();
      return calendarReader.updateEvent(input);
    },
    deleteEvent: async ({ id }) => {
      await requireCalendar();
      return calendarReader.deleteEvent(id);
    },
    searchContacts: async ({ query, limit }) => {
      await requireContacts();
      const cards = await contactsReader.listContacts();
      const needle = (query ?? '').trim().toLowerCase();
      const matched = needle
        ? cards.filter(card => card.name.toLowerCase().includes(needle))
        : cards;
      return matched.slice(0, limit ?? 20);
    },
    dial: ({ number }) => action(`tel:${encodeURIComponent(number)}`),
    // phone.call must be advertised everywhere the user consented to
    // actions: without it the expert truthfully reports it cannot call
    // (iOS only had phone.dial, whose description reads as "user dials").
    // Where direct telephony is unavailable, tel: hands off to the
    // system call-confirmation prompt — still a placed call flow.
    ...(telephony.supported
      ? {}
      : {
          call: ({ number }: { number: string }) => action(`tel:${encodeURIComponent(number)}`),
        }),
    composeSms: ({ number, body }) =>
      action(`sms:${encodeURIComponent(number)}${body ? `?body=${encodeURIComponent(body)}` : ''}`),
    composeMail: input => action(mailtoUrl(input)),
    listReminders: async () => {
      if ((await calendarReader.getRemindersPermissionStatus()) !== 'granted')
        throw new Error('reminders permission not granted on the device');
      return calendarReader.listReminders();
    },
    createReminder: async input => {
      if ((await calendarReader.getRemindersPermissionStatus()) !== 'granted')
        throw new Error('reminders permission not granted on the device');
      return calendarReader.createReminder(input);
    },
    completeReminder: async ({ id }) => {
      if ((await calendarReader.getRemindersPermissionStatus()) !== 'granted')
        throw new Error('reminders permission not granted on the device');
      return calendarReader.completeReminder(id);
    },
    scheduleNotify: async input => {
      const at = new Date(input.at);
      if (at.getTime() <= Date.now()) throw new Error('notification time must be in the future');
      const id = await localNotifications.scheduleLocal({
        title: input.title,
        body: input.body ?? '',
        at,
      });
      return { id };
    },
    readClipboard: async () => ({ text: await readClipboardText() }),
    writeClipboard: async ({ text }) => {
      if (!(await copyText(text))) throw new Error('clipboard write failed');
      return { status: 'copied' as const };
    },
    openUrl: ({ url }) => openExternalUrl(url).then(status => ({ status })),
    navigate: ({ destination }) =>
      openExternalUrl(`https://maps.apple.com/?daddr=${encodeURIComponent(destination)}`).then(
        status => ({ status }),
      ),
    ...(locationReader.supported
      ? {
          currentLocation: async (input: { accuracy?: 'balanced' | 'high' }) => {
            if ((await locationReader.getPermissionStatus()) !== 'granted') {
              throw new Error('location permission not granted on the device');
            }
            return locationReader.currentLocation(input);
          },
        }
      : {}),
    ...(photosReader.supported
      ? {
          listPhotos: async (input: {
            limit?: number;
            mediaType?: 'photo' | 'video' | 'all';
            sinceDays?: number;
          }) => {
            if ((await photosReader.getPermissionStatus()) !== 'granted') {
              throw new Error('photos permission not granted on the device');
            }
            return photosReader.listPhotos(input);
          },
        }
      : {}),
    ...(healthReader.supported
      ? {
          healthSummary: async (input: { days?: number }) => {
            if ((await healthReader.getPermissionStatus()) !== 'granted') {
              throw new Error('health permission not granted on the device');
            }
            return healthReader.healthSummary(input);
          },
        }
      : {}),
    ...(telephony.supported
      ? {
          readSms: async (input: { query?: string; limit?: number }) => {
            await requireTelephony('sms');
            return telephony.readSms(input);
          },
          sendSms: async (input: { number: string; body: string }) => {
            await requireTelephony('sms');
            return telephony.sendSms(input);
          },
          call: async (input: { number: string }) => {
            await requireTelephony('call');
            return telephony.call(input);
          },
        }
      : {}),
  };
  return createDeviceToolRegistry(handlers);
}
