import {
  DEFAULT_CHAT_PREFERENCES,
  chatTextScale,
  createChatPreferencesState,
  parseChatPreferences,
  serializeChatPreferences,
  speechRate,
} from '../chat-preferences';

describe('parseChatPreferences', () => {
  it('defaults to haptics on, thinking folded, standard text, no auto read', () => {
    expect(DEFAULT_CHAT_PREFERENCES).toEqual({
      replyHaptics: true,
      expandThinking: false,
      textSize: 'standard',
      readRepliesAloud: false,
      speechSpeed: 'normal',
      mainChatEnabled: true,
      mainChatExpertId: null,
      mainChatClassifierExpertId: null,
      mainChatSpaceExpertId: null,
      mainChatAvatar: { kind: 'default' },
    });
    expect(parseChatPreferences(null)).toEqual(DEFAULT_CHAT_PREFERENCES);
    expect(parseChatPreferences('')).toEqual(DEFAULT_CHAT_PREFERENCES);
  });

  it('round-trips what it serializes', () => {
    const prefs = {
      replyHaptics: false,
      expandThinking: true,
      textSize: 'larger' as const,
      readRepliesAloud: true,
      speechSpeed: 'fast' as const,
      mainChatEnabled: false,
      mainChatExpertId: 'coder',
      mainChatClassifierExpertId: 'classifier',
      mainChatSpaceExpertId: null,
      mainChatAvatar: { kind: 'photo', uri: 'file:///docs/avatar.jpg' } as const,
    };
    expect(parseChatPreferences(serializeChatPreferences(prefs))).toEqual(prefs);
  });

  it('falls back to the defaults for malformed data', () => {
    expect(parseChatPreferences('{not json')).toEqual(DEFAULT_CHAT_PREFERENCES);
    expect(parseChatPreferences('null')).toEqual(DEFAULT_CHAT_PREFERENCES);
    expect(parseChatPreferences('42')).toEqual(DEFAULT_CHAT_PREFERENCES);
  });

  it('keeps the fields it understands and defaults the rest', () => {
    expect(
      parseChatPreferences(
        JSON.stringify({ replyHaptics: 'no', expandThinking: true, textSize: 'huge', extra: 1 }),
      ),
    ).toEqual({ ...DEFAULT_CHAT_PREFERENCES, expandThinking: true });
    expect(
      parseChatPreferences(JSON.stringify({ readRepliesAloud: 1, speechSpeed: 'warp' })),
    ).toEqual(DEFAULT_CHAT_PREFERENCES);
    expect(parseChatPreferences(JSON.stringify({ textSize: 'large' }))).toEqual({
      ...DEFAULT_CHAT_PREFERENCES,
      textSize: 'large',
    });
  });
});

describe('mainChatAvatar parsing', () => {
  it('keeps expert and photo choices', () => {
    expect(
      parseChatPreferences(JSON.stringify({ mainChatAvatar: { kind: 'expert', expertId: 'a1' } }))
        .mainChatAvatar,
    ).toEqual({ kind: 'expert', expertId: 'a1' });
    expect(
      parseChatPreferences(
        JSON.stringify({ mainChatAvatar: { kind: 'photo', uri: 'file:///x.jpg' } }),
      ).mainChatAvatar,
    ).toEqual({ kind: 'photo', uri: 'file:///x.jpg' });
  });

  it('falls back to default for malformed choices', () => {
    for (const bad of [
      { kind: 'expert' },
      { kind: 'expert', expertId: '' },
      { kind: 'photo', uri: 3 },
      { kind: 'nope' },
      'photo',
      null,
    ]) {
      expect(parseChatPreferences(JSON.stringify({ mainChatAvatar: bad })).mainChatAvatar).toEqual({
        kind: 'default',
      });
    }
  });
});

describe('chatTextScale', () => {
  it('grows with each size and leaves standard untouched', () => {
    expect(chatTextScale('standard')).toBe(1);
    expect(chatTextScale('large')).toBeGreaterThan(1);
    expect(chatTextScale('larger')).toBeGreaterThan(chatTextScale('large'));
  });
});

describe('speechRate', () => {
  it('stays inside the range the server accepts, with normal at 1', () => {
    expect(speechRate('normal')).toBe(1);
    expect(speechRate('slow')).toBeLessThan(1);
    expect(speechRate('fast')).toBeGreaterThan(1);
    for (const speed of ['slow', 'normal', 'fast'] as const) {
      expect(speechRate(speed)).toBeGreaterThanOrEqual(0.5);
      expect(speechRate(speed)).toBeLessThanOrEqual(2);
    }
  });
});

describe('createChatPreferencesState', () => {
  const stored = {
    ...DEFAULT_CHAT_PREFERENCES,
    replyHaptics: false,
    expandThinking: true,
    textSize: 'larger' as const,
  };
  const saved = serializeChatPreferences(stored);

  it('shows the stored values without writing them back', () => {
    const state = createChatPreferencesState();
    expect(state.load(saved)).toEqual({
      value: stored,
      persist: null,
    });
  });

  it('queues a change made before the stored values arrive and lays it over them', () => {
    const state = createChatPreferencesState();
    // Shown at once, not written yet: the other fields are still defaults.
    expect(state.update({ textSize: 'large' })).toEqual({
      value: { ...DEFAULT_CHAT_PREFERENCES, textSize: 'large' },
      persist: null,
    });
    expect(state.update({ replyHaptics: true })).toEqual({
      value: { ...DEFAULT_CHAT_PREFERENCES, textSize: 'large', replyHaptics: true },
      persist: null,
    });
    const merged = { ...stored, replyHaptics: true, textSize: 'large' };
    expect(state.load(saved)).toEqual({ value: merged, persist: merged });
  });

  it('writes every change once the stored values are in', () => {
    const state = createChatPreferencesState();
    state.load(saved);
    const next = { ...stored, expandThinking: false };
    expect(state.update({ expandThinking: false })).toEqual({ value: next, persist: next });
  });

  it('keeps queued changes over defaults when the read fails', () => {
    const state = createChatPreferencesState();
    state.update({ expandThinking: true });
    const next = { ...DEFAULT_CHAT_PREFERENCES, expandThinking: true };
    expect(state.load(null)).toEqual({ value: next, persist: next });
  });

  it('ignores a second load', () => {
    const state = createChatPreferencesState();
    state.load(saved);
    state.update({ textSize: 'standard' });
    expect(state.load(null).value.textSize).toBe('standard');
  });
});
