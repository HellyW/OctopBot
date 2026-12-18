/**
 * Human-readable approval-card copy for device tool calls. The card must
 * read like a sentence ("Send SMS to 10086" + the full message), never a
 * JSON dump of the tool input. Pure TypeScript; i18n templates come from
 * `strings.deviceTools.card`.
 */

import type { DeviceToolName } from './device-tools';

export interface DeviceToolCardCopy {
  call: string;
  dial: string;
  smsSend: string;
  smsCompose: string;
  mail: string;
  createEvent: string;
  updateEvent: string;
  deleteEvent: string;
  readCalendar: string;
  searchContacts: string;
  readSms: string;
  body: string;
  subject: string;
  time: string;
  location: string;
  notes: string;
  changes: string;
  query: string;
  days: string;
  limit: string;
  allDay: string;
  listReminders: string;
  createReminder: string;
  completeReminder: string;
  scheduleNotify: string;
  readClipboard: string;
  writeClipboard: string;
  openUrl: string;
  navigate: string;
  currentLocation: string;
  listPhotos: string;
  healthSummary: string;
  photosLimit: string;
  healthDays: string;
}

export interface DeviceToolCardText {
  summary: string;
  detail?: string;
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => values[key] ?? '');
}

function asRecord(input: unknown): Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

function str(rec: Record<string, unknown>, key: string): string | null {
  const value = rec[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function num(rec: Record<string, unknown>, key: string): number | null {
  const value = rec[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** Local wall-clock rendering; no Intl dependency (Hermes-safe). */
function localParts(iso: string): { date: string; clock: string } | null {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return {
    date: `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`,
    clock: `${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`,
  };
}

function timeRange(rec: Record<string, unknown>): string | null {
  const start = str(rec, 'start');
  if (!start) {
    return null;
  }
  const from = localParts(start);
  if (!from) {
    return null;
  }
  if (rec.allDay === true) {
    return from.date;
  }
  const end = str(rec, 'end');
  const to = end ? localParts(end) : null;
  if (!to) {
    return `${from.date} ${from.clock}`;
  }
  return to.date === from.date
    ? `${from.date} ${from.clock}–${to.clock}`
    : `${from.date} ${from.clock} → ${to.date} ${to.clock}`;
}

export function formatDeviceToolCall(
  name: DeviceToolName,
  input: unknown,
  copy: DeviceToolCardCopy,
): DeviceToolCardText {
  const rec = asRecord(input);
  const lines: string[] = [];
  const number = str(rec, 'number') ?? '';
  let summary: string;

  switch (name) {
    case 'phone.call':
      summary = fill(copy.call, { number });
      break;
    case 'phone.dial':
      summary = fill(copy.dial, { number });
      break;
    case 'sms.send':
    case 'sms.compose': {
      summary = fill(name === 'sms.send' ? copy.smsSend : copy.smsCompose, { number });
      const body = str(rec, 'body');
      if (body) {
        lines.push(fill(copy.body, { body }));
      }
      break;
    }
    case 'mail.compose': {
      summary = fill(copy.mail, { to: str(rec, 'to') ?? '' });
      const subject = str(rec, 'subject');
      if (subject) {
        lines.push(fill(copy.subject, { subject }));
      }
      const body = str(rec, 'body');
      if (body) {
        lines.push(fill(copy.body, { body }));
      }
      break;
    }
    case 'calendar.create_event': {
      summary = fill(copy.createEvent, { title: str(rec, 'title') ?? '' });
      const range = timeRange(rec);
      if (range) {
        lines.push(
          fill(copy.time, { range: rec.allDay === true ? `${range} (${copy.allDay})` : range }),
        );
      }
      const location = str(rec, 'location');
      if (location) {
        lines.push(fill(copy.location, { location }));
      }
      const notes = str(rec, 'notes');
      if (notes) {
        lines.push(fill(copy.notes, { notes }));
      }
      break;
    }
    case 'calendar.update_event': {
      summary = fill(copy.updateEvent, { id: str(rec, 'id') ?? '' });
      const changes: string[] = [];
      const title = str(rec, 'title');
      if (title) {
        changes.push(title);
      }
      const range = timeRange(rec);
      if (range) {
        changes.push(range);
      }
      const location = str(rec, 'location');
      if (location) {
        changes.push(fill(copy.location, { location }));
      }
      const notes = str(rec, 'notes');
      if (notes) {
        changes.push(fill(copy.notes, { notes }));
      }
      if (changes.length > 0) {
        lines.push(fill(copy.changes, { changes: changes.join(' · ') }));
      }
      break;
    }
    case 'calendar.delete_event':
      summary = fill(copy.deleteEvent, { id: str(rec, 'id') ?? '' });
      break;
    case 'calendar.list_events':
      summary = copy.readCalendar;
      lines.push(fill(copy.days, { days: String(num(rec, 'days') ?? 7) }));
      break;
    case 'contacts.search': {
      summary = copy.searchContacts;
      const query = str(rec, 'query');
      if (query) {
        lines.push(fill(copy.query, { query }));
      }
      break;
    }
    case 'reminders.list':
      summary = copy.listReminders;
      break;
    case 'reminders.create': {
      summary = fill(copy.createReminder, { title: str(rec, 'title') ?? '' });
      const due = str(rec, 'due');
      const parts = due ? localParts(due) : null;
      if (parts) lines.push(fill(copy.time, { range: `${parts.date} ${parts.clock}` }));
      break;
    }
    case 'reminders.complete':
      summary = fill(copy.completeReminder, { id: str(rec, 'id') ?? '' });
      break;
    case 'notify.schedule': {
      summary = fill(copy.scheduleNotify, { title: str(rec, 'title') ?? '' });
      const at = str(rec, 'at');
      const parts = at ? localParts(at) : null;
      if (parts) lines.push(fill(copy.time, { range: `${parts.date} ${parts.clock}` }));
      const body = str(rec, 'body');
      if (body) lines.push(fill(copy.body, { body }));
      break;
    }
    case 'clipboard.read':
      summary = copy.readClipboard;
      break;
    case 'clipboard.write': {
      summary = copy.writeClipboard;
      const text = str(rec, 'text');
      if (text) lines.push(fill(copy.body, { body: text }));
      break;
    }
    case 'app.open_url':
      summary = fill(copy.openUrl, { url: str(rec, 'url') ?? '' });
      break;
    case 'maps.navigate':
      summary = fill(copy.navigate, { destination: str(rec, 'destination') ?? '' });
      break;
    case 'location.current':
      summary = copy.currentLocation;
      break;
    case 'photos.list':
      summary = copy.listPhotos;
      lines.push(fill(copy.photosLimit, { limit: String(num(rec, 'limit') ?? 20) }));
      break;
    case 'health.summary':
      summary = copy.healthSummary;
      lines.push(fill(copy.healthDays, { days: String(num(rec, 'days') ?? 7) }));
      break;
    case 'sms.read': {
      summary = copy.readSms;
      const query = str(rec, 'query');
      if (query) {
        lines.push(fill(copy.query, { query }));
      }
      lines.push(fill(copy.limit, { limit: String(num(rec, 'limit') ?? 20) }));
      break;
    }
  }

  return { summary, detail: lines.length > 0 ? lines.join('\n') : undefined };
}
