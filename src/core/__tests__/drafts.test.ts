import {
  MAX_DRAFTS,
  MAX_DRAFT_CHARS,
  MAX_PERSISTED_CHARS,
  SAVE_DEBOUNCE_MS,
  createDraftStore,
  draftKey,
  homeDraftKey,
  parseDrafts,
  resolveDraftSwitch,
  serializeDrafts,
} from '../drafts';

const SERVER = 'https://octop.example.com';

function memoryPersistence(initial: string | null = null) {
  const state = { raw: initial, saves: 0 };
  return {
    state,
    persistence: {
      load: () => Promise.resolve(state.raw),
      save: (raw: string) => {
        state.raw = raw;
        state.saves += 1;
        return Promise.resolve();
      },
    },
  };
}

describe('draft keys', () => {
  it('scopes by server, user, expert and thread', () => {
    const base = { server: SERVER, userId: 'u1', agentId: 'main', threadId: 'thr_1' };
    const key = draftKey(base);
    expect(draftKey({ ...base, server: 'https://other.example.com' })).not.toBe(key);
    expect(draftKey({ ...base, userId: 'u2' })).not.toBe(key);
    expect(draftKey({ ...base, agentId: 'writer' })).not.toBe(key);
    expect(draftKey({ ...base, threadId: 'thr_2' })).not.toBe(key);
    expect(draftKey({ ...base })).toBe(key);
  });

  it('keeps the home composer apart from threads', () => {
    expect(homeDraftKey(SERVER, 'u1')).not.toBe(
      draftKey({ server: SERVER, userId: 'u1', agentId: 'main', threadId: 'thr_1' }),
    );
    expect(homeDraftKey(SERVER, 'u1')).not.toBe(homeDraftKey(SERVER, 'u2'));
  });
});

describe('resolveDraftSwitch', () => {
  it('swaps to the new conversation draft on a thread switch', () => {
    expect(resolveDraftSwitch('a', 'b', 'draft for a', 'draft for b')).toEqual({
      kind: 'swap',
      text: 'draft for b',
    });
    expect(resolveDraftSwitch('a', 'b', 'draft for a', '')).toEqual({ kind: 'swap', text: '' });
  });

  it('keeps and files a seed that arrived before the thread had an id', () => {
    expect(resolveDraftSwitch(undefined, 'b', 'seeded text', 'older draft')).toEqual({
      kind: 'keep-and-file',
      text: 'seeded text',
    });
  });

  it('swaps in the stored draft when the field was empty', () => {
    expect(resolveDraftSwitch(undefined, 'b', '  ', 'stored')).toEqual({
      kind: 'swap',
      text: 'stored',
    });
  });

  it('leaves the field alone without a new key', () => {
    expect(resolveDraftSwitch('a', 'a', 'text', 'stored')).toEqual({ kind: 'keep' });
    expect(resolveDraftSwitch('a', undefined, 'text', '')).toEqual({ kind: 'keep' });
  });
});

describe('parse / serialize', () => {
  it('ignores garbage', () => {
    expect(parseDrafts(null).size).toBe(0);
    expect(parseDrafts('not json').size).toBe(0);
    expect(parseDrafts('[]').size).toBe(0);
    expect(parseDrafts('{"a":{"text":1,"updatedAt":2}}').size).toBe(0);
    expect(parseDrafts('{"a":{"text":"hi","updatedAt":2},"b":"x"}').size).toBe(1);
  });

  it('round-trips and drops blank drafts', () => {
    const map = new Map([
      ['a', { text: 'hello', updatedAt: 1 }],
      ['b', { text: '   ', updatedAt: 2 }],
    ]);
    const parsed = parseDrafts(serializeDrafts(map));
    expect([...parsed.keys()]).toEqual(['a']);
    expect(parsed.get('a')?.text).toBe('hello');
  });

  it('drops the oldest drafts until the snapshot fits the budget', () => {
    const map = new Map<string, { text: string; updatedAt: number }>();
    for (let i = 0; i < MAX_DRAFTS; i++) {
      map.set(`k${i}`, { text: 'x'.repeat(MAX_DRAFT_CHARS), updatedAt: i });
    }
    const raw = serializeDrafts(map);
    expect(raw.length).toBeLessThanOrEqual(MAX_PERSISTED_CHARS);
    const kept = parseDrafts(raw);
    expect(kept.size).toBeGreaterThan(0);
    // Newest survive.
    expect(kept.has(`k${MAX_DRAFTS - 1}`)).toBe(true);
    expect(kept.has('k0')).toBe(false);
  });
});

describe('draft store', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps, replaces and clears a draft in memory', () => {
    const store = createDraftStore();
    expect(store.get('a')).toBe('');
    store.set('a', 'hello');
    expect(store.get('a')).toBe('hello');
    store.set('a', '  ');
    expect(store.get('a')).toBe('');
    store.set('a', 'again');
    store.clear('a');
    expect(store.get('a')).toBe('');
  });

  it('caps length and count, dropping the least recently edited', () => {
    let clock = 0;
    const store = createDraftStore(() => ++clock);
    store.set('long', 'y'.repeat(MAX_DRAFT_CHARS + 50));
    expect(store.get('long')).toHaveLength(MAX_DRAFT_CHARS);
    for (let i = 0; i < MAX_DRAFTS; i++) {
      store.set(`k${i}`, `draft ${i}`);
    }
    expect(store.get('long')).toBe('');
    expect(store.get('k0')).toBe('draft 0');
    expect(store.get(`k${MAX_DRAFTS - 1}`)).toBe(`draft ${MAX_DRAFTS - 1}`);
  });

  it('restores stored drafts and writes edits after a pause', async () => {
    const stored = serializeDrafts(new Map([['a', { text: 'from disk', updatedAt: 1 }]]));
    const { state, persistence } = memoryPersistence(stored);
    const store = createDraftStore(() => 10);
    await store.attach(persistence);
    expect(store.hydrated()).toBe(true);
    expect(store.get('a')).toBe('from disk');

    store.set('b', 'typed');
    expect(state.saves).toBe(0);
    jest.advanceTimersByTime(SAVE_DEBOUNCE_MS);
    await Promise.resolve();
    expect(state.saves).toBe(1);
    expect(parseDrafts(state.raw).get('b')?.text).toBe('typed');

    store.clear('a');
    await store.flush();
    expect(parseDrafts(state.raw).has('a')).toBe(false);
  });

  it('lets edits made before hydration win over the stored copy', async () => {
    const stored = serializeDrafts(
      new Map([
        ['typed', { text: 'old', updatedAt: 1 }],
        ['cleared', { text: 'sent already', updatedAt: 1 }],
        ['kept', { text: 'untouched', updatedAt: 1 }],
      ]),
    );
    const { state, persistence } = memoryPersistence(stored);
    const store = createDraftStore(() => 5);
    store.set('typed', 'new');
    store.clear('cleared');
    await store.attach(persistence);
    expect(store.get('typed')).toBe('new');
    expect(store.get('cleared')).toBe('');
    expect(store.get('kept')).toBe('untouched');
    // The merged state is written back straight away.
    await Promise.resolve();
    expect(parseDrafts(state.raw).get('typed')?.text).toBe('new');
    expect(parseDrafts(state.raw).has('cleared')).toBe(false);
  });

  it('survives unreadable and unwritable storage', async () => {
    const store = createDraftStore();
    await store.attach({
      load: () => Promise.reject(new Error('locked')),
      save: () => Promise.reject(new Error('locked')),
    });
    store.set('a', 'still here');
    await store.flush();
    expect(store.get('a')).toBe('still here');
  });

  it('attaches storage only once', async () => {
    const first = memoryPersistence(null);
    const second = memoryPersistence(
      serializeDrafts(new Map([['a', { text: 'other', updatedAt: 1 }]])),
    );
    const store = createDraftStore();
    await store.attach(first.persistence);
    await store.attach(second.persistence);
    expect(store.get('a')).toBe('');
  });
});
