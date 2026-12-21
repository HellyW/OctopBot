import {
  CAPTION_LIMIT,
  callClock,
  callPreflight,
  callStatus,
  cueHaptic,
  isKeyProblem,
  levelStep,
  upsertCaption,
} from '../policy';
import {
  buildInstructions,
  noteText,
  promptClock,
  recentLines,
  shortResult,
  taskArguments,
  taskTitle,
} from '../prompts';
import {
  cleanKey,
  cleanModel,
  cleanRealtimeUrl,
  DEFAULT_REALTIME_MODEL,
  DEFAULT_REALTIME_URL,
  eventError,
  handshakeStatus,
  keyHint,
  sessionConfig,
  statusError,
} from '../realtime';
import { CALL_VOICES, DEFAULT_VOICE, findVoice, knownVoice, voiceDetail } from '../voices';

describe('voices', () => {
  it('has unique ids and a default', () => {
    expect(new Set(CALL_VOICES.map(item => item.id)).size).toBe(CALL_VOICES.length);
    expect(findVoice(DEFAULT_VOICE)?.name.zh).toBe('安倩');
  });

  it('falls back to the default for an unknown id', () => {
    expect(knownVoice('gone_v1')).toBe(DEFAULT_VOICE);
    expect(knownVoice('Andy_v3.1')).toBe('Andy_v3.1');
  });

  it('describes a voice by style and gender', () => {
    const andy = findVoice('Andy_v3.1');
    expect(andy && voiceDetail(andy, 'en', gender => (gender === 'male' ? 'Male' : 'Female'))).toBe(
      'American English · Male',
    );
  });
});

describe('policy', () => {
  it('formats the call clock', () => {
    expect(callClock(0)).toBe('00:00');
    expect(callClock(187.9)).toBe('03:07');
    expect(callClock(-4)).toBe('00:00');
  });

  it('replaces captions by id and keeps the last ones', () => {
    let captions = upsertCaption([], { id: 'a', speaker: 'user', text: 'he', final: false });
    captions = upsertCaption(captions, { id: 'a', speaker: 'user', text: 'hello', final: true });
    expect(captions).toEqual([{ id: 'a', speaker: 'user', text: 'hello', final: true }]);
    expect(
      upsertCaption(captions, { id: 'b', speaker: 'bot', text: '', final: false }),
    ).toHaveLength(1);
    for (let index = 0; index < CAPTION_LIMIT + 5; index += 1) {
      captions = upsertCaption(captions, {
        id: `n${index}`,
        speaker: 'bot',
        text: 'x',
        final: true,
      });
    }
    expect(captions).toHaveLength(CAPTION_LIMIT);
    expect(captions.at(-1)?.id).toBe(`n${CAPTION_LIMIT + 4}`);
  });

  it('picks the status line in the call screen order', () => {
    const base = {
      phase: 'live' as const,
      state: 'listening' as const,
      muted: false,
      upstreamReconnecting: false,
      audioInterrupted: false,
    };
    expect(callStatus({ ...base, phase: 'connecting' })).toBe('connecting');
    expect(callStatus({ ...base, upstreamReconnecting: true })).toBe('reconnecting');
    expect(callStatus({ ...base, audioInterrupted: true })).toBe('paused');
    expect(callStatus({ ...base, muted: true })).toBe('muted');
    expect(callStatus({ ...base, muted: true, state: 'bot_speaking' })).toBe('speaking');
    expect(callStatus({ ...base, state: 'user_speaking' })).toBe('hearing');
  });

  it('decides what the call button does', () => {
    expect(callPreflight({ hasKey: false, microphone: 'granted', injectedMicrophone: false })).toBe(
      'keyRequired',
    );
    expect(
      callPreflight({ hasKey: true, microphone: 'undetermined', injectedMicrophone: false }),
    ).toBe('explainMicrophone');
    expect(callPreflight({ hasKey: true, microphone: 'denied', injectedMicrophone: false })).toBe(
      'microphoneDenied',
    );
    expect(callPreflight({ hasKey: true, microphone: 'denied', injectedMicrophone: true })).toBe(
      'dial',
    );
  });

  it('knows the key codes and cue haptics', () => {
    expect(isKeyProblem('VOICE_CALL_KEY_INVALID')).toBe(true);
    expect(isKeyProblem('NETWORK_ERROR')).toBe(false);
    expect(cueHaptic('connected')).toBe('success');
    expect(cueHaptic('failed')).toBe('error');
    expect(levelStep(0.123)).toBe(0.1);
    expect(levelStep(2)).toBe(1);
  });
});

describe('realtime', () => {
  it('cleans keys, URLs and models', () => {
    expect(cleanKey('  sk-abc  ')).toBe('sk-abc');
    expect(cleanKey('sk a')).toBeNull();
    expect(cleanKey('')).toBeNull();
    expect(keyHint('sk-1234567890')).toBe('****7890');
    expect(keyHint('short')).toBe('****');
    expect(cleanRealtimeUrl('')).toBe(DEFAULT_REALTIME_URL);
    expect(cleanRealtimeUrl('wss://example.test/api-ws/v1/realtime/?model=x')).toBe(
      'wss://example.test/api-ws/v1/realtime',
    );
    expect(cleanRealtimeUrl('https://example.test')).toBeNull();
    expect(cleanModel(' ')).toBe(DEFAULT_REALTIME_MODEL);
    expect(cleanModel('bad model')).toBeNull();
  });

  it('reads the HTTP status out of a refused upgrade', () => {
    expect(handshakeStatus("Expected HTTP 101 response but was '401 Unauthorized'")).toBe(401);
    expect(handshakeStatus('Received bad response code from server: 403.')).toBe(403);
    expect(handshakeStatus('The Internet connection appears to be offline.')).toBeNull();
    expect(statusError(402).code).toBe('VOICE_CALL_KEY_NO_BALANCE');
    expect(statusError(429).code).toBe('VOICE_CALL_BUSY');
    expect(statusError(500).code).toBe('NETWORK_ERROR');
  });

  it('maps session errors', () => {
    expect(eventError({ code: 'InvalidApiKey' }).code).toBe('VOICE_CALL_KEY_INVALID');
    expect(eventError({ code: 'invalid_value' }).code).toBe('VOICE_CALL_UNAVAILABLE');
    expect(eventError(null).code).toBe('VOICE_CALL_UNAVAILABLE');
  });

  it('builds the session settings', () => {
    expect(sessionConfig({ instructions: 'x', voice: 'v' })).toEqual({
      modalities: ['text', 'audio'],
      voice: 'v',
      instructions: 'x',
      turn_detection: { type: 'smart_turn_v2', threshold: 0.7 },
      max_history_turns: 20,
      enable_search: true,
    });
    const saver = sessionConfig({ instructions: 'x', voice: 'v', textOnly: true });
    expect(saver.modalities).toEqual(['text']);
    expect(saver.max_history_turns).toBe(8);
    expect(sessionConfig({ instructions: 'x', voice: 'v', vadThreshold: 0.8 })).toEqual({
      modalities: ['text', 'audio'],
      voice: 'v',
      instructions: 'x',
      turn_detection: { type: 'smart_turn_v2', threshold: 0.8 },
      max_history_turns: 20,
      enable_search: true,
    });
  });
});

describe('prompts', () => {
  const base = {
    name: '小章',
    locale: 'zh' as const,
    now: new Date(Date.UTC(2026, 11, 9, 6, 5)),
    timezone: 'Asia/Shanghai',
    persona: {},
    recent: [],
    tasks: false,
    greeting: false,
  };

  it('writes the rules, persona, recent chat and tool line', () => {
    const text = buildInstructions({
      ...base,
      persona: { 'SOUL.md': '温柔', 'MEMORY.md': 'x'.repeat(4000) },
      recent: [
        { role: 'user', text: '在吗' },
        { role: 'assistant', text: '在' },
      ],
      greeting: true,
    });
    expect(text).toContain('你是「小章」');
    expect(text).toContain('现在是 2026-12-09 14:05（Asia/Shanghai）');
    expect(text).toContain('（SOUL.md）：\n温柔');
    expect(text).toContain('x'.repeat(3000) + '…');
    expect(text).toContain('对方: 在吗\n你: 在');
    expect(text).toContain('你在电话里不能操作文件');
    expect(text).toContain('先用一句简短、自然的话');
    expect(buildInstructions({ ...base, tasks: true })).toContain('run_bot_task');
  });

  it('formats the clock in the given zone', () => {
    expect(promptClock(base.now, 'UTC')).toBe('2026-12-09 06:05');
  });

  it('keeps the last dozen typed lines', () => {
    const lines = Array.from({ length: 20 }, (_, index) => ({
      role: 'user' as const,
      text: `m${index}`,
    }));
    expect(recentLines([...lines, { role: 'user', text: ' ' }]).map(line => line.text)).toEqual(
      lines.slice(8).map(line => line.text),
    );
  });

  it('writes system notes and task helpers', () => {
    expect(noteText({ kind: 'done', result: 'ok' }, 'en')).toBe(
      '[System message, not said by the user] The task is done. Result: ok\nGive the user the gist in a sentence or two and say the full answer is in the chat.',
    );
    expect(taskTitle('a  b\nc')).toBe('a b c');
    expect(taskTitle('x'.repeat(50))).toHaveLength(40);
    expect(shortResult('y'.repeat(1300))).toHaveLength(1200);
    expect(taskArguments('{"task":"t"}')).toEqual({ task: 't' });
    expect(taskArguments('nope')).toEqual({});
    expect(taskArguments(['x'])).toEqual({});
  });
});
