import {
  consentedDeviceTools,
  createDeviceToolRegistry,
  DEVICE_TOOL_SPECS,
  deviceToolRegisterPayload,
  dispatchDeviceTool,
  validateDeviceToolInput,
  type DeviceToolHandlers,
} from '../device-tools';

function handlers(overrides: Partial<DeviceToolHandlers> = {}): DeviceToolHandlers {
  return {
    listEvents: async () => [],
    createEvent: async () => ({ id: 'e1' }),
    searchContacts: async () => [],
    dial: async () => ({ status: 'opened' }),
    composeSms: async () => ({ status: 'opened' }),
    composeMail: async () => ({ status: 'opened' }),
    ...overrides,
  };
}

describe('device tool specs', () => {
  it('covers the full tool set with inline confirmation on writes/actions', () => {
    expect(DEVICE_TOOL_SPECS.map(spec => spec.name)).toEqual([
      'calendar.list_events',
      'calendar.create_event',
      'calendar.update_event',
      'calendar.delete_event',
      'contacts.search',
      'phone.dial',
      'phone.call',
      'sms.compose',
      'sms.read',
      'sms.send',
      'mail.compose',
      'reminders.list',
      'reminders.create',
      'reminders.complete',
      'notify.schedule',
      'clipboard.read',
      'clipboard.write',
      'app.open_url',
      'maps.navigate',
      'location.current',
      'photos.list',
      'health.summary',
    ]);
    const reads = new Set([
      'calendar.list_events',
      'contacts.search',
      'sms.read',
      'reminders.list',
    ]);
    for (const spec of DEVICE_TOOL_SPECS) {
      expect(spec.requiresConfirmation).toBe(!reads.has(spec.name));
    }
  });

  it('serializes a snake_case register payload', () => {
    const payload = deviceToolRegisterPayload(createDeviceToolRegistry(handlers()));
    expect(payload[0]).toMatchObject({
      name: 'calendar.list_events',
      requires_confirmation: false,
    });
    expect(payload[0].input_schema).toMatchObject({ type: 'object' });
  });

  it('drops optional tools whose platform handler is missing', () => {
    const tools = createDeviceToolRegistry(handlers());
    expect(tools.map(tool => tool.name)).toEqual([
      'calendar.list_events',
      'calendar.create_event',
      'contacts.search',
      'phone.dial',
      'sms.compose',
      'mail.compose',
    ]);
    const full = createDeviceToolRegistry(
      handlers({
        updateEvent: async () => ({ id: 'e1' }),
        deleteEvent: async () => ({ id: 'e1' }),
        readSms: async () => [],
        sendSms: async () => ({ status: 'sent' }),
        call: async () => ({ status: 'placed' }),
        listReminders: async () => [],
        createReminder: async () => ({ id: 'r1' }),
        completeReminder: async () => ({ id: 'r1' }),
        scheduleNotify: async () => ({ id: 'n1' }),
        readClipboard: async () => ({ text: '' }),
        writeClipboard: async () => ({ status: 'copied' as const }),
        openUrl: async () => ({ status: 'opened' as const }),
        navigate: async () => ({ status: 'opened' as const }),
        currentLocation: async () => ({
          latitude: 0,
          longitude: 0,
          accuracyMeters: null,
          altitudeMeters: null,
          timestamp: 0,
        }),
        listPhotos: async () => [],
        healthSummary: async () => ({
          days: [],
          sleepMinutes: null,
          weightKg: null,
          unavailable: [],
        }),
      }),
    );
    expect(full.map(tool => tool.name)).toEqual(DEVICE_TOOL_SPECS.map(spec => spec.name));
  });
});

describe('validateDeviceToolInput', () => {
  it('rejects non-object input', () => {
    expect(validateDeviceToolInput('phone.dial', 'x')).not.toBeNull();
  });

  it('requires title and a parseable start for create_event', () => {
    expect(
      validateDeviceToolInput('calendar.create_event', { start: '2026-11-23T09:00' }),
    ).not.toBeNull();
    expect(
      validateDeviceToolInput('calendar.create_event', { title: 'X', start: 'not-a-date' }),
    ).not.toBeNull();
    expect(
      validateDeviceToolInput('calendar.create_event', { title: 'X', start: '2026-11-23T09:00' }),
    ).toBeNull();
  });

  it('bounds days and limit', () => {
    expect(validateDeviceToolInput('calendar.list_events', { days: 0 })).not.toBeNull();
    expect(validateDeviceToolInput('calendar.list_events', { days: 7 })).toBeNull();
    expect(validateDeviceToolInput('contacts.search', { limit: 99 })).not.toBeNull();
  });

  it('requires number / to for actions', () => {
    expect(validateDeviceToolInput('phone.dial', {})).not.toBeNull();
    expect(validateDeviceToolInput('sms.compose', { number: '123' })).toBeNull();
    expect(validateDeviceToolInput('mail.compose', { to: 'a@b.c' })).toBeNull();
  });

  it('requires an id and parseable dates for update_event', () => {
    expect(validateDeviceToolInput('calendar.update_event', {})).not.toBeNull();
    expect(validateDeviceToolInput('calendar.update_event', { id: 'e1' })).toBeNull();
    expect(
      validateDeviceToolInput('calendar.update_event', { id: 'e1', start: 'not-a-date' }),
    ).not.toBeNull();
    expect(
      validateDeviceToolInput('calendar.update_event', { id: 'e1', end: '2026-11-23T10:00' }),
    ).toBeNull();
  });

  it('requires an id for delete_event', () => {
    expect(validateDeviceToolInput('calendar.delete_event', {})).not.toBeNull();
    expect(validateDeviceToolInput('calendar.delete_event', { id: 'e1' })).toBeNull();
  });

  it('bounds sms.read limit and requires number + body for sms.send', () => {
    expect(validateDeviceToolInput('sms.read', {})).toBeNull();
    expect(validateDeviceToolInput('sms.read', { limit: 101 })).not.toBeNull();
    expect(validateDeviceToolInput('sms.read', { limit: 50, query: 'bank' })).toBeNull();
    expect(validateDeviceToolInput('sms.send', { number: '123' })).not.toBeNull();
    expect(validateDeviceToolInput('sms.send', { body: 'hi' })).not.toBeNull();
    expect(validateDeviceToolInput('sms.send', { number: '123', body: 'hi' })).toBeNull();
    expect(validateDeviceToolInput('phone.call', {})).not.toBeNull();
    expect(validateDeviceToolInput('phone.call', { number: '123' })).toBeNull();
  });
});

describe('dispatchDeviceTool', () => {
  it('routes to the matching handler with normalized input', async () => {
    const seen: unknown[] = [];
    const tools = createDeviceToolRegistry(
      handlers({
        listEvents: async input => {
          seen.push(input);
          return [];
        },
      }),
    );
    const result = await dispatchDeviceTool(tools, 'calendar.list_events', { days: 3 });
    expect(result).toEqual({ ok: true, output: [] });
    expect(seen).toEqual([{ days: 3 }]);
  });

  it('returns an error result for unknown tools', async () => {
    const tools = createDeviceToolRegistry(handlers());
    const result = await dispatchDeviceTool(tools, 'nope', {});
    expect(result.ok).toBe(false);
  });

  it('returns an error result for invalid input without calling the handler', async () => {
    let called = false;
    const tools = createDeviceToolRegistry(
      handlers({
        createEvent: async () => {
          called = true;
          return { id: 'e1' };
        },
      }),
    );
    const result = await dispatchDeviceTool(tools, 'calendar.create_event', {});
    expect(result.ok).toBe(false);
    expect(called).toBe(false);
  });

  it('converts handler throws into error results', async () => {
    const tools = createDeviceToolRegistry(
      handlers({
        dial: async () => {
          throw new Error('no dialer');
        },
      }),
    );
    const result = await dispatchDeviceTool(tools, 'phone.dial', { number: '123' });
    expect(result).toEqual({ ok: false, error: 'no dialer' });
  });

  it('routes the direct telephony and calendar write tools', async () => {
    const seen: Record<string, unknown> = {};
    const tools = createDeviceToolRegistry(
      handlers({
        updateEvent: async input => {
          seen.update = input;
          return { id: input.id };
        },
        deleteEvent: async input => {
          seen.delete = input;
          return { id: input.id };
        },
        readSms: async input => {
          seen.read = input;
          return [];
        },
        sendSms: async input => {
          seen.send = input;
          return { status: 'sent' };
        },
        call: async input => {
          seen.call = input;
          return { status: 'placed' };
        },
      }),
    );
    expect(
      await dispatchDeviceTool(tools, 'calendar.update_event', {
        id: 'e1',
        title: 'Moved',
        start: '2026-11-24T09:00',
        allDay: false,
      }),
    ).toEqual({ ok: true, output: { id: 'e1' } });
    expect(seen.update).toEqual({
      id: 'e1',
      title: 'Moved',
      start: '2026-11-24T09:00',
      end: undefined,
      allDay: false,
      location: undefined,
      notes: undefined,
    });
    expect(await dispatchDeviceTool(tools, 'calendar.delete_event', { id: 'e1' })).toEqual({
      ok: true,
      output: { id: 'e1' },
    });
    expect(await dispatchDeviceTool(tools, 'sms.read', { limit: 5 })).toEqual({
      ok: true,
      output: [],
    });
    expect(seen.read).toEqual({ query: undefined, limit: 5 });
    expect(await dispatchDeviceTool(tools, 'sms.send', { number: '123', body: 'hi' })).toEqual({
      ok: true,
      output: { status: 'sent' },
    });
    expect(await dispatchDeviceTool(tools, 'phone.call', { number: '123' })).toEqual({
      ok: true,
      output: { status: 'placed' },
    });
  });
});

describe('device tool descriptions', () => {
  it('carry Chinese trigger words so Chinese requests map to tools', () => {
    for (const spec of DEVICE_TOOL_SPECS) {
      expect(spec.description).toMatch(/[\u4e00-\u9fff]/);
    }
  });
});

describe('consentedDeviceTools', () => {
  const none = {
    calendar: false,
    contacts: false,
    sms: false,
    actions: false,
    reminders: false,
    notify: false,
    clipboard: false,
    location: false,
    photos: false,
    health: false,
  };

  it('advertises nothing when every capability is off', () => {
    expect(consentedDeviceTools(DEVICE_TOOL_SPECS, none)).toEqual([]);
  });

  it('keeps phone and mail tools behind the Phone & email switch', () => {
    const names = consentedDeviceTools(DEVICE_TOOL_SPECS, { ...none, actions: true }).map(
      tool => tool.name,
    );
    expect(names).toEqual([
      'phone.dial',
      'phone.call',
      'sms.compose',
      'mail.compose',
      'app.open_url',
      'maps.navigate',
    ]);
  });

  it('maps each other switch to its own tools', () => {
    const names = (consent: typeof none) =>
      consentedDeviceTools(DEVICE_TOOL_SPECS, consent).map(tool => tool.name);
    expect(names({ ...none, calendar: true })).toEqual([
      'calendar.list_events',
      'calendar.create_event',
      'calendar.update_event',
      'calendar.delete_event',
    ]);
    expect(names({ ...none, contacts: true })).toEqual(['contacts.search']);
    expect(names({ ...none, sms: true })).toEqual(['sms.read', 'sms.send']);
    expect(names({ ...none, reminders: true })).toEqual([
      'reminders.list',
      'reminders.create',
      'reminders.complete',
    ]);
    expect(names({ ...none, notify: true })).toEqual(['notify.schedule']);
    expect(names({ ...none, clipboard: true })).toEqual(['clipboard.read', 'clipboard.write']);
    expect(names({ ...none, location: true })).toEqual(['location.current']);
    expect(names({ ...none, photos: true })).toEqual(['photos.list']);
    expect(names({ ...none, health: true })).toEqual(['health.summary']);
  });
});

describe('location / photos / health tools', () => {
  it('validates their inputs', () => {
    expect(validateDeviceToolInput('location.current', {})).toBeNull();
    expect(validateDeviceToolInput('location.current', { accuracy: 'high' })).toBeNull();
    expect(validateDeviceToolInput('location.current', { accuracy: 'gps' })).toMatch(/accuracy/);
    expect(validateDeviceToolInput('photos.list', { limit: 10, mediaType: 'video' })).toBeNull();
    expect(validateDeviceToolInput('photos.list', { limit: 0 })).toMatch(/limit/);
    expect(validateDeviceToolInput('photos.list', { mediaType: 'audio' })).toMatch(/mediaType/);
    expect(validateDeviceToolInput('photos.list', { sinceDays: 99999 })).toMatch(/sinceDays/);
    expect(validateDeviceToolInput('health.summary', { days: 7 })).toBeNull();
    expect(validateDeviceToolInput('health.summary', { days: 90 })).toMatch(/days/);
  });

  it('requires confirmation for these sensitive reads', () => {
    for (const name of ['location.current', 'photos.list', 'health.summary']) {
      expect(DEVICE_TOOL_SPECS.find(spec => spec.name === name)?.requiresConfirmation).toBe(true);
    }
  });

  it('dispatches to handlers with normalized input', async () => {
    const seen: Record<string, unknown> = {};
    const tools = createDeviceToolRegistry(
      handlers({
        currentLocation: async input => {
          seen.location = input;
          return {
            latitude: 1,
            longitude: 2,
            accuracyMeters: 5,
            altitudeMeters: null,
            timestamp: 3,
          };
        },
        listPhotos: async input => {
          seen.photos = input;
          return [];
        },
        healthSummary: async input => {
          seen.health = input;
          return { days: [], sleepMinutes: null, weightKg: null, unavailable: ['sleep', 'weight'] };
        },
      }),
    );
    expect((await dispatchDeviceTool(tools, 'location.current', {})).ok).toBe(true);
    expect(seen.location).toEqual({ accuracy: 'balanced' });
    expect((await dispatchDeviceTool(tools, 'photos.list', { limit: 5 })).ok).toBe(true);
    expect(seen.photos).toEqual({ limit: 5, mediaType: 'photo', sinceDays: undefined });
    expect((await dispatchDeviceTool(tools, 'health.summary', {})).ok).toBe(true);
    expect(seen.health).toEqual({ days: undefined });
  });

  it('drops the tools when the platform has no handler', () => {
    const names = createDeviceToolRegistry(handlers()).map(tool => tool.name);
    expect(names).not.toContain('location.current');
    expect(names).not.toContain('photos.list');
    expect(names).not.toContain('health.summary');
  });
});
