import { OctopApiError } from '../errors';
import { isVoiceSttSupported, ttsRouteFor, VoiceApi } from '../voice';
import type { HttpClient } from '../http';

function mockHttp(overrides: Partial<HttpClient> = {}): HttpClient {
  return {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    patch: jest.fn(),
    delete: jest.fn(),
    postForm: jest.fn(),
    requestRaw: jest.fn(),
    ...overrides,
  } as unknown as HttpClient;
}

describe('VoiceApi', () => {
  it('reads the active STT/TTS pair', async () => {
    const http = mockHttp({
      get: jest.fn().mockResolvedValue({ stt: 'browser', tts: 'browser', stt_realtime: false }),
    });
    await expect(new VoiceApi(http).getActive()).resolves.toEqual({
      stt: 'browser',
      tts: 'browser',
      stt_realtime: false,
    });
    expect(http.get).toHaveBeenCalledWith('/api/voice/active');
  });

  it('updates the active STT provider', async () => {
    const http = mockHttp({
      put: jest.fn().mockResolvedValue({ stt: 'openai', tts: 'browser' }),
    });
    await new VoiceApi(http).setActive({ stt: 'openai' });
    expect(http.put).toHaveBeenCalledWith('/api/voice/active', { stt: 'openai' });
  });

  it('lists voice providers', async () => {
    const http = mockHttp({
      get: jest
        .fn()
        .mockResolvedValue([
          { id: 1, name: 'openai', kind: 'openai', capability: 'stt', enabled: true },
        ]),
    });
    const rows = await new VoiceApi(http).listProviders();
    expect(rows).toHaveLength(1);
    expect(http.get).toHaveBeenCalledWith('/api/voice/providers');
  });

  it('uploads audio via multipart form', async () => {
    const postForm = jest.fn().mockResolvedValue({ text: '你好', confidence: 0.9 });
    const http = mockHttp({ postForm });
    const result = await new VoiceApi(http).transcribe(
      new Blob(['fake'], { type: 'audio/mp4' }),
      'zh-CN',
      'openai',
    );
    expect(result.text).toBe('你好');
    expect(postForm).toHaveBeenCalledWith('/api/voice/stt', expect.any(FormData));
    const form = postForm.mock.calls[0][1] as FormData;
    expect(form).toBeInstanceOf(FormData);
  });
});

describe('isVoiceSttSupported', () => {
  it('returns false when server voice config is absent or disabled', () => {
    expect(isVoiceSttSupported(null, true)).toBe(false);
    expect(isVoiceSttSupported(undefined, true)).toBe(false);
    expect(isVoiceSttSupported({ stt: '', tts: 'browser' }, true)).toBe(false);
    expect(isVoiceSttSupported({ stt: 'none', tts: 'browser' }, true)).toBe(false);
    expect(isVoiceSttSupported({ stt: 'disabled', tts: 'browser' }, true)).toBe(false);
  });

  it('requires on-device recognition when active.stt is browser', () => {
    expect(isVoiceSttSupported({ stt: 'browser', tts: 'browser' }, true)).toBe(true);
    expect(isVoiceSttSupported({ stt: 'browser', tts: 'browser' }, false)).toBe(false);
  });

  it('returns true for cloud STT providers regardless of device speech availability', () => {
    expect(isVoiceSttSupported({ stt: 'openai', tts: 'browser' }, false)).toBe(true);
  });
});

function audioResponse(bytes: Uint8Array, contentType = 'audio/mpeg'): Response {
  return {
    status: 200,
    headers: { get: (name: string) => (name === 'Content-Type' ? contentType : null) },
    arrayBuffer: () => Promise.resolve(bytes.slice().buffer),
  } as unknown as Response;
}

describe('VoiceApi.synthesize', () => {
  it('posts the text with the provider and voice, returning the audio bytes', async () => {
    const requestRaw = jest.fn().mockResolvedValue(audioResponse(Uint8Array.from([1, 2, 3])));
    const result = await new VoiceApi(mockHttp({ requestRaw })).synthesize('Hello', {
      provider: 'edge',
      voiceId: 'en-US-AriaNeural',
    });
    expect(requestRaw).toHaveBeenCalledWith('/api/voice/tts', {
      method: 'POST',
      body: { text: 'Hello', provider: 'edge', voice_id: 'en-US-AriaNeural' },
      signal: undefined,
    });
    expect(Array.from(result.audio)).toEqual([1, 2, 3]);
    expect(result.mimeType).toBe('audio/mpeg');
  });

  it('omits the provider so the server uses its active one', async () => {
    const requestRaw = jest.fn().mockResolvedValue(audioResponse(Uint8Array.from([1])));
    await new VoiceApi(mockHttp({ requestRaw })).synthesize('Hi');
    expect(requestRaw).toHaveBeenCalledWith('/api/voice/tts', {
      method: 'POST',
      body: { text: 'Hi' },
      signal: undefined,
    });
  });

  it('sends a speed other than normal, and leaves normal out', async () => {
    const requestRaw = jest.fn().mockResolvedValue(audioResponse(Uint8Array.from([1])));
    const api = new VoiceApi(mockHttp({ requestRaw }));
    await api.synthesize('Hi', { speed: 1.2 });
    await api.synthesize('Hi', { speed: 1 });
    expect(requestRaw).toHaveBeenNthCalledWith(1, '/api/voice/tts', {
      method: 'POST',
      body: { text: 'Hi', speed: 1.2 },
      signal: undefined,
    });
    expect(requestRaw).toHaveBeenNthCalledWith(2, '/api/voice/tts', {
      method: 'POST',
      body: { text: 'Hi' },
      signal: undefined,
    });
  });

  it('repairs a streamed WAV header', async () => {
    const wav = new Uint8Array(54);
    wav.set(
      Array.from('RIFF', c => c.charCodeAt(0)),
      0,
    );
    wav.set([0xff, 0xff, 0xff, 0xff], 4);
    wav.set(
      Array.from('WAVEfmt ', c => c.charCodeAt(0)),
      8,
    );
    wav.set([16, 0, 0, 0], 16);
    wav.set(
      Array.from('data', c => c.charCodeAt(0)),
      36,
    );
    wav.set([0xff, 0xff, 0xff, 0xff], 40);
    const requestRaw = jest.fn().mockResolvedValue(audioResponse(wav, 'audio/wav'));
    const result = await new VoiceApi(mockHttp({ requestRaw })).synthesize('Hi');
    expect(result.mimeType).toBe('audio/wav');
    expect(new DataView(result.audio.buffer).getUint32(40, true)).toBe(10);
  });

  it('treats an empty body as a failure', async () => {
    const requestRaw = jest.fn().mockResolvedValue(audioResponse(new Uint8Array(0)));
    await expect(new VoiceApi(mockHttp({ requestRaw })).synthesize('Hi')).rejects.toMatchObject({
      code: 'TTS_EMPTY',
    });
  });

  it('treats a body that breaks off as a failure', async () => {
    const response = {
      ...audioResponse(Uint8Array.from([1])),
      arrayBuffer: () => Promise.reject(new Error('connection reset')),
    } as unknown as Response;
    const requestRaw = jest.fn().mockResolvedValue(response);
    const error: unknown = await new VoiceApi(mockHttp({ requestRaw }))
      .synthesize('Hi')
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(OctopApiError);
    expect((error as OctopApiError).code).toBe('TTS_STREAM_FAILED');
  });
});

describe('ttsRouteFor', () => {
  it('has no route before the server answers or when TTS is off', () => {
    expect(ttsRouteFor(null)).toBeNull();
    expect(ttsRouteFor(undefined)).toBeNull();
    expect(ttsRouteFor({ stt: 'browser', tts: '' })).toBeNull();
    expect(ttsRouteFor({ stt: 'browser', tts: 'none' })).toBeNull();
    expect(ttsRouteFor({ stt: 'browser', tts: 'disabled' })).toBeNull();
  });

  it('borrows the built-in Edge voice when the server leaves speech to the client', () => {
    expect(ttsRouteFor({ stt: 'browser', tts: 'browser' })).toEqual({
      provider: 'edge',
      borrowed: true,
    });
  });

  it('uses the active provider when one is configured', () => {
    expect(ttsRouteFor({ stt: 'browser', tts: 'openai' })).toEqual({ borrowed: false });
    expect(ttsRouteFor({ stt: 'browser', tts: 'edge' })).toEqual({ borrowed: false });
  });
});
