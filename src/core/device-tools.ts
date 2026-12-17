/**
 * Device tools an expert may call, executed ON THE PHONE. Pure TypeScript:
 * specs + JSON input schemas + validation + a registry that binds handlers
 * supplied by `src/platform/device-tools.ts`. The chat layer registers these
 * on the agent WebSocket and answers `device_tool_call` frames; nothing here
 * touches React Native or the network.
 *
 * Reads run under the Connect capability consent; writes and outbound
 * actions carry `requiresConfirmation` so the thread shows an INLINE
 * approval card in the conversation (never a popup) before executing.
 */

export type DeviceToolName =
  | 'calendar.list_events'
  | 'calendar.create_event'
  | 'calendar.update_event'
  | 'calendar.delete_event'
  | 'contacts.search'
  | 'phone.dial'
  | 'phone.call'
  | 'sms.compose'
  | 'sms.read'
  | 'sms.send'
  | 'mail.compose'
  | 'reminders.list'
  | 'reminders.create'
  | 'reminders.complete'
  | 'notify.schedule'
  | 'clipboard.read'
  | 'clipboard.write'
  | 'app.open_url'
  | 'maps.navigate';

export interface ListEventsInput {
  /** Window length in days from now (1..30). Defaults to 7. */
  days?: number;
}

export interface CreateEventInput {
  title: string;
  /** ISO 8601 local or zoned start. */
  start: string;
  end?: string;
  allDay?: boolean;
  location?: string;
  notes?: string;
}

export interface UpdateEventInput {
  /** Event id from calendar.list_events. */
  id: string;
  title?: string;
  start?: string;
  end?: string;
  allDay?: boolean;
  location?: string;
  notes?: string;
}

export interface DeleteEventInput {
  id: string;
}

export interface ReadSmsInput {
  /** Case-insensitive substring of the sender number or message body. */
  query?: string;
  /** Newest-first cap, 1..100. Defaults to 20. */
  limit?: number;
}

export interface SendSmsInput {
  number: string;
  body: string;
}

export interface SearchContactsInput {
  query?: string;
  limit?: number;
}

export interface DialInput {
  number: string;
}

export interface ComposeSmsInput {
  number: string;
  body?: string;
}

export interface ComposeMailInput {
  to: string;
  subject?: string;
  body?: string;
}

export interface CreateReminderInput { title: string; due?: string; notes?: string }
export interface ScheduleNotifyInput { title: string; body?: string; at: string }
export interface DeviceReminder { id: string; title: string; due: number | null; completed: boolean }

export interface DeviceCalendarEvent {
  id: string;
  title: string;
  start: number;
  end: number;
  allDay: boolean;
  location: string | null;
}

export interface DeviceContact {
  id: string;
  name: string;
  phones: string[];
  emails: string[];
}

export interface DeviceSmsMessage {
  id: string;
  /** Sender (inbox) or recipient (sent) number. */
  address: string;
  body: string;
  /** Epoch milliseconds. */
  date: number;
  type: 'inbox' | 'sent';
}

/** OS hand-off result; dial/compose never execute silently. */
export interface DeviceActionResult {
  status: 'opened' | 'cancelled' | 'unsupported';
}

export interface DeviceToolHandlers {
  listEvents: (input: ListEventsInput) => Promise<DeviceCalendarEvent[]>;
  createEvent: (input: CreateEventInput) => Promise<{ id: string }>;
  searchContacts: (input: SearchContactsInput) => Promise<DeviceContact[]>;
  dial: (input: DialInput) => Promise<DeviceActionResult>;
  composeSms: (input: ComposeSmsInput) => Promise<DeviceActionResult>;
  composeMail: (input: ComposeMailInput) => Promise<DeviceActionResult>;
  /** Optional capabilities — a missing handler drops the tool from the registry. */
  updateEvent?: (input: UpdateEventInput) => Promise<{ id: string }>;
  deleteEvent?: (input: DeleteEventInput) => Promise<{ id: string }>;
  readSms?: (input: ReadSmsInput) => Promise<DeviceSmsMessage[]>;
  sendSms?: (input: SendSmsInput) => Promise<{ status: 'sent' }>;
  call?: (input: DialInput) => Promise<{ status: 'placed' }>;
  listReminders?: () => Promise<DeviceReminder[]>;
  createReminder?: (input: CreateReminderInput) => Promise<{ id: string }>;
  completeReminder?: (input: { id: string }) => Promise<{ id: string }>;
  scheduleNotify?: (input: ScheduleNotifyInput) => Promise<{ id: string }>;
  readClipboard?: () => Promise<{ text: string }>;
  writeClipboard?: (input: { text: string }) => Promise<{ status: 'copied' }>;
  openUrl?: (input: { url: string }) => Promise<DeviceActionResult>;
  navigate?: (input: { destination: string }) => Promise<DeviceActionResult>;
}

export interface DeviceToolSpec {
  name: DeviceToolName;
  description: string;
  inputSchema: Record<string, unknown>;
  requiresConfirmation: boolean;
}

const STRING = { type: 'string' } as const;
const NUMBER = { type: 'number' } as const;
const BOOLEAN = { type: 'boolean' } as const;

function schema(
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false };
}

export const DEVICE_TOOL_SPECS: DeviceToolSpec[] = [
  {
    name: 'calendar.list_events',
    description:
      "Read the user's device calendar events within a window of days from now. Returns title, start/end epoch ms, all-day flag and location. Read-only.",
    inputSchema: schema({ days: { ...NUMBER, minimum: 1, maximum: 30 } }),
    requiresConfirmation: false,
  },
  {
    name: 'calendar.create_event',
    description:
      "Create an event on the user's device calendar. The thread shows an inline approval card before it runs.",
    inputSchema: schema(
      {
        title: STRING,
        start: STRING,
        end: STRING,
        allDay: BOOLEAN,
        location: STRING,
        notes: STRING,
      },
      ['title', 'start'],
    ),
    requiresConfirmation: true,
  },
  {
    name: 'calendar.update_event',
    description:
      "Update an existing event on the user's device calendar by the id returned from calendar.list_events. Only the provided fields change. The thread shows an inline approval card before it runs.",
    inputSchema: schema(
      {
        id: STRING,
        title: STRING,
        start: STRING,
        end: STRING,
        allDay: BOOLEAN,
        location: STRING,
        notes: STRING,
      },
      ['id'],
    ),
    requiresConfirmation: true,
  },
  {
    name: 'calendar.delete_event',
    description:
      "Delete an event from the user's device calendar by the id returned from calendar.list_events. The thread shows an inline approval card before it runs.",
    inputSchema: schema({ id: STRING }, ['id']),
    requiresConfirmation: true,
  },
  {
    name: 'contacts.search',
    description:
      "Search the user's device address book by name substring; returns name, phone numbers and emails. Read-only.",
    inputSchema: schema({
      query: STRING,
      limit: { ...NUMBER, minimum: 1, maximum: 50 },
    }),
    requiresConfirmation: false,
  },
  {
    name: 'phone.dial',
    description:
      'Open the OS dialer pre-filled with a number; the user places the call. Never dials silently. Inline approval card first.',
    inputSchema: schema({ number: STRING }, ['number']),
    requiresConfirmation: true,
  },
  {
    name: 'phone.call',
    description:
      "Place a phone call directly from the user's device (Android only). The thread shows an inline approval card with the number before the call is placed.",
    inputSchema: schema({ number: STRING }, ['number']),
    requiresConfirmation: true,
  },
  {
    name: 'sms.compose',
    description:
      'Open the OS messaging composer pre-filled with a number and optional body; the user sends it. Inline approval card first.',
    inputSchema: schema({ number: STRING, body: STRING }, ['number']),
    requiresConfirmation: true,
  },
  {
    name: 'sms.read',
    description:
      "Read recent SMS messages on the user's device (Android only), newest first, across inbox and sent. Optional query filters by sender number or body substring. Returns address, body, epoch-ms date and inbox/sent type. Read-only.",
    inputSchema: schema({
      query: STRING,
      limit: { ...NUMBER, minimum: 1, maximum: 100 },
    }),
    requiresConfirmation: false,
  },
  {
    name: 'sms.send',
    description:
      "Send an SMS directly from the user's device (Android only). The thread shows an inline approval card with the number and full body before it is sent.",
    inputSchema: schema({ number: STRING, body: STRING }, ['number', 'body']),
    requiresConfirmation: true,
  },
  {
    name: 'mail.compose',
    description:
      'Open the OS mail composer pre-filled with recipient, subject and body; the user sends it. Inline approval card first.',
    inputSchema: schema({ to: STRING, subject: STRING, body: STRING }, ['to']),
    requiresConfirmation: true,
  },
  { name: 'reminders.list', description: "List the user's incomplete device reminders. Read-only.", inputSchema: schema({}), requiresConfirmation: false },
  { name: 'reminders.create', description: "Create a device reminder. Inline approval card first.", inputSchema: schema({ title: STRING, due: STRING, notes: STRING }, ['title']), requiresConfirmation: true },
  { name: 'reminders.complete', description: "Mark a device reminder complete by id. Inline approval card first.", inputSchema: schema({ id: STRING }, ['id']), requiresConfirmation: true },
  { name: 'notify.schedule', description: "Schedule a local notification on the user's phone at an ISO time. Inline approval card first.", inputSchema: schema({ title: STRING, body: STRING, at: STRING }, ['title', 'at']), requiresConfirmation: true },
  { name: 'clipboard.read', description: "Read the current clipboard text. Inline approval card first.", inputSchema: schema({}), requiresConfirmation: true },
  { name: 'clipboard.write', description: "Copy text to the clipboard. Inline approval card first.", inputSchema: schema({ text: STRING }, ['text']), requiresConfirmation: true },
  { name: 'app.open_url', description: "Open an https URL or app deep link on the phone. Inline approval card first.", inputSchema: schema({ url: STRING }, ['url']), requiresConfirmation: true },
  { name: 'maps.navigate', description: "Open maps navigation to a destination. Inline approval card first.", inputSchema: schema({ destination: STRING }, ['destination']), requiresConfirmation: true },
];

export interface DeviceTool extends DeviceToolSpec {
  execute: (input: unknown) => Promise<unknown>;
}

function asRecord(input: unknown): Record<string, unknown> | null {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function num(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value
    : null;
}

/** Returns an error message for malformed agent input, or null when valid. */
export function validateDeviceToolInput(name: DeviceToolName, input: unknown): string | null {
  const rec = asRecord(input);
  if (!rec) {
    return 'input must be an object';
  }
  switch (name) {
    case 'calendar.list_events':
      if (rec.days !== undefined && num(rec.days, 1, 30) === null) {
        return 'days must be a number in 1..30';
      }
      return null;
    case 'calendar.create_event': {
      if (!str(rec.title)) {
        return 'title is required';
      }
      const start = str(rec.start);
      if (!start || Number.isNaN(Date.parse(start))) {
        return 'start must be a parseable ISO date';
      }
      if (rec.end !== undefined) {
        const end = str(rec.end);
        if (!end || Number.isNaN(Date.parse(end))) {
          return 'end must be a parseable ISO date';
        }
      }
      return null;
    }
    case 'calendar.update_event': {
      if (!str(rec.id)) {
        return 'id is required';
      }
      if (rec.start !== undefined) {
        const start = str(rec.start);
        if (!start || Number.isNaN(Date.parse(start))) {
          return 'start must be a parseable ISO date';
        }
      }
      if (rec.end !== undefined) {
        const end = str(rec.end);
        if (!end || Number.isNaN(Date.parse(end))) {
          return 'end must be a parseable ISO date';
        }
      }
      return null;
    }
    case 'calendar.delete_event':
      if (!str(rec.id)) {
        return 'id is required';
      }
      return null;
    case 'contacts.search':
      if (rec.limit !== undefined && num(rec.limit, 1, 50) === null) {
        return 'limit must be a number in 1..50';
      }
      return null;
    case 'sms.read':
      if (rec.limit !== undefined && num(rec.limit, 1, 100) === null) {
        return 'limit must be a number in 1..100';
      }
      return null;
    case 'sms.send':
      if (!str(rec.number)) {
        return 'number is required';
      }
      if (!str(rec.body)) {
        return 'body is required';
      }
      return null;
    case 'phone.call':
    case 'phone.dial':
    case 'sms.compose':
      if (!str(rec.number)) {
        return 'number is required';
      }
      return null;
    case 'mail.compose':
      if (!str(rec.to)) return 'to is required';
      return null;
    case 'reminders.list':
    case 'clipboard.read':
      return null;
    case 'reminders.create':
      if (!str(rec.title)) return 'title is required';
      if (rec.due !== undefined && Number.isNaN(Date.parse(str(rec.due) ?? ''))) return 'due must be a parseable ISO date';
      return null;
    case 'reminders.complete':
      return str(rec.id) ? null : 'id is required';
    case 'notify.schedule': {
      if (!str(rec.title)) return 'title is required';
      const at = str(rec.at);
      if (!at || Number.isNaN(Date.parse(at))) return 'at must be a parseable ISO date';
      return null;
    }
    case 'clipboard.write':
      return str(rec.text) ? null : 'text is required';
    case 'app.open_url': {
      const url = str(rec.url);
      if (!url || !/^(https?:|[a-z][a-z0-9+.-]*:)/i.test(url)) return 'url must be an absolute URL';
      return null;
    }
    case 'maps.navigate':
      return str(rec.destination) ? null : 'destination is required';
  }
}

/** Binds platform handlers to the specs, validating input before execution. */
export function createDeviceToolRegistry(handlers: DeviceToolHandlers): DeviceTool[] {
  const run = (name: DeviceToolName, input: unknown): Promise<unknown> => {
    const rec = asRecord(input) ?? {};
    switch (name) {
      case 'calendar.list_events':
        return handlers.listEvents({ days: num(rec.days, 1, 30) ?? undefined });
      case 'calendar.create_event':
        return handlers.createEvent({
          title: str(rec.title) ?? '',
          start: str(rec.start) ?? '',
          end: str(rec.end) ?? undefined,
          allDay: rec.allDay === true,
          location: str(rec.location) ?? undefined,
          notes: str(rec.notes) ?? undefined,
        });
      case 'calendar.update_event': {
        const handler = handlers.updateEvent;
        if (!handler) {
          throw new Error('calendar.update_event unsupported on this platform');
        }
        return handler({
          id: str(rec.id) ?? '',
          title: str(rec.title) ?? undefined,
          start: str(rec.start) ?? undefined,
          end: str(rec.end) ?? undefined,
          allDay: rec.allDay === undefined ? undefined : rec.allDay === true,
          location: str(rec.location) ?? undefined,
          notes: str(rec.notes) ?? undefined,
        });
      }
      case 'calendar.delete_event': {
        const handler = handlers.deleteEvent;
        if (!handler) {
          throw new Error('calendar.delete_event unsupported on this platform');
        }
        return handler({ id: str(rec.id) ?? '' });
      }
      case 'contacts.search':
        return handlers.searchContacts({
          query: str(rec.query) ?? undefined,
          limit: num(rec.limit, 1, 50) ?? undefined,
        });
      case 'phone.dial':
        return handlers.dial({ number: str(rec.number) ?? '' });
      case 'phone.call': {
        const handler = handlers.call;
        if (!handler) {
          throw new Error('phone.call unsupported on this platform');
        }
        return handler({ number: str(rec.number) ?? '' });
      }
      case 'sms.compose':
        return handlers.composeSms({
          number: str(rec.number) ?? '',
          body: str(rec.body) ?? undefined,
        });
      case 'sms.read': {
        const handler = handlers.readSms;
        if (!handler) {
          throw new Error('sms.read unsupported on this platform');
        }
        return handler({
          query: str(rec.query) ?? undefined,
          limit: num(rec.limit, 1, 100) ?? undefined,
        });
      }
      case 'sms.send': {
        const handler = handlers.sendSms;
        if (!handler) {
          throw new Error('sms.send unsupported on this platform');
        }
        return handler({ number: str(rec.number) ?? '', body: str(rec.body) ?? '' });
      }
      case 'mail.compose':
        return handlers.composeMail({
          to: str(rec.to) ?? '',
          subject: str(rec.subject) ?? undefined,
          body: str(rec.body) ?? undefined,
        });
      case 'reminders.list':
        if (!handlers.listReminders) throw new Error('reminders.list unsupported on this platform');
        return handlers.listReminders();
      case 'reminders.create':
        if (!handlers.createReminder) throw new Error('reminders.create unsupported on this platform');
        return handlers.createReminder({ title: str(rec.title) ?? '', due: str(rec.due) ?? undefined, notes: str(rec.notes) ?? undefined });
      case 'reminders.complete':
        if (!handlers.completeReminder) throw new Error('reminders.complete unsupported on this platform');
        return handlers.completeReminder({ id: str(rec.id) ?? '' });
      case 'notify.schedule':
        if (!handlers.scheduleNotify) throw new Error('notify.schedule unsupported on this platform');
        return handlers.scheduleNotify({ title: str(rec.title) ?? '', body: str(rec.body) ?? undefined, at: str(rec.at) ?? '' });
      case 'clipboard.read':
        if (!handlers.readClipboard) throw new Error('clipboard.read unsupported on this platform');
        return handlers.readClipboard();
      case 'clipboard.write':
        if (!handlers.writeClipboard) throw new Error('clipboard.write unsupported on this platform');
        return handlers.writeClipboard({ text: str(rec.text) ?? '' });
      case 'app.open_url':
        if (!handlers.openUrl) throw new Error('app.open_url unsupported on this platform');
        return handlers.openUrl({ url: str(rec.url) ?? '' });
      case 'maps.navigate':
        if (!handlers.navigate) throw new Error('maps.navigate unsupported on this platform');
        return handlers.navigate({ destination: str(rec.destination) ?? '' });
    }
  };
  const hasHandler = (name: DeviceToolName): boolean => {
    switch (name) {
      case 'calendar.update_event':
        return handlers.updateEvent !== undefined;
      case 'calendar.delete_event':
        return handlers.deleteEvent !== undefined;
      case 'sms.read':
        return handlers.readSms !== undefined;
      case 'sms.send':
        return handlers.sendSms !== undefined;
      case 'phone.call':
        return handlers.call !== undefined;
      case 'reminders.list': return handlers.listReminders !== undefined;
      case 'reminders.create': return handlers.createReminder !== undefined;
      case 'reminders.complete': return handlers.completeReminder !== undefined;
      case 'notify.schedule': return handlers.scheduleNotify !== undefined;
      case 'clipboard.read': return handlers.readClipboard !== undefined;
      case 'clipboard.write': return handlers.writeClipboard !== undefined;
      case 'app.open_url': return handlers.openUrl !== undefined;
      case 'maps.navigate': return handlers.navigate !== undefined;
      default:
        return true;
    }
  };
  return DEVICE_TOOL_SPECS.filter(spec => hasHandler(spec.name)).map(spec => ({
    ...spec,
    execute: async (input: unknown) => {
      const error = validateDeviceToolInput(spec.name, input);
      if (error) {
        throw new Error(error);
      }
      return run(spec.name, input);
    },
  }));
}

export type DeviceToolDispatch = { ok: true; output: unknown } | { ok: false; error: string };

/** Routes a `device_tool_call` to its tool; failures become error results. */
export async function dispatchDeviceTool(
  tools: DeviceTool[],
  name: string,
  input: unknown,
): Promise<DeviceToolDispatch> {
  const tool = tools.find(candidate => candidate.name === name);
  if (!tool) {
    return { ok: false, error: `unknown device tool: ${name}` };
  }
  try {
    return { ok: true, output: await tool.execute(input) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Wire payload for the `device_tools.register` client frame. */
export function deviceToolRegisterPayload(tools: DeviceTool[]): {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  requires_confirmation: boolean;
}[] {
  return tools.map(tool => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
    requires_confirmation: tool.requiresConfirmation,
  }));
}

/** Per-capability opt-in from the Connect apps screen. All default to off. */
export interface DeviceToolConsent {
  calendar: boolean;
  contacts: boolean;
  sms: boolean;
  /** Phone & email: dial, call, SMS compose and mail compose. */
  actions: boolean;
  reminders: boolean;
  notify: boolean;
  clipboard: boolean;
}

/** The tools the user has consented to advertise to their experts. */
export function consentedDeviceTools<T extends { name: string }>(
  tools: readonly T[],
  consent: DeviceToolConsent,
): T[] {
  return tools.filter(tool => {
    if (tool.name.startsWith('calendar.')) {
      return consent.calendar;
    }
    if (tool.name === 'contacts.search') {
      return consent.contacts;
    }
    if (tool.name === 'sms.read' || tool.name === 'sms.send') {
      return consent.sms;
    }
    if (tool.name.startsWith('reminders.')) return consent.reminders;
    if (tool.name.startsWith('notify.')) return consent.notify;
    if (tool.name.startsWith('clipboard.')) return consent.clipboard;
    return consent.actions;
  });
}
