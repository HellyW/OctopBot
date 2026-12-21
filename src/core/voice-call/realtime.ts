/**
 * The realtime model's side of a call: where to connect, the session
 * settings, and how its refusals map to the codes the call screen explains.
 * Pure TypeScript.
 *
 * The phone talks to Alibaba Cloud Model Studio (DashScope) directly with
 * the user's own API key; nothing goes through the Octop server or any
 * relay. The wire is the model's own event protocol (`session.update`,
 * `input_audio_buffer.append`, `response.audio.delta`, …).
 */

export const DEFAULT_REALTIME_URL = 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime';
export const DEFAULT_REALTIME_MODEL = 'qwen-audio-3.1-realtime-flash';
/** Where a Qwen key is created: the Model Studio console's API-key page (Beijing, as the default endpoint). */
export const QWEN_KEY_CONSOLE_URL =
  'https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key';

export const INPUT_RATE = 16_000;
export const OUTPUT_RATE = 24_000;
export const MAX_KEY_LENGTH = 256;
export const DEFAULT_VAD_THRESHOLD = 0.7;

export interface RealtimeEndpoint {
  apiKey: string;
  /** `wss://…/realtime`; the model goes in the query. */
  url: string;
  model: string;
}

/** The key as pasted, trimmed; null when it cannot be a key. */
export function cleanKey(raw: string): string | null {
  const key = raw.trim();
  if (!key || key.length > MAX_KEY_LENGTH || /\s/.test(key)) {
    return null;
  }
  return key;
}

/** "****ab12": enough to tell keys apart, never the key. */
export function keyHint(key: string): string {
  return key.length > 8 ? `****${key.slice(-4)}` : '****';
}

/** A `wss://` (or `ws://` for a local test) realtime URL; null for anything else. */
export function cleanRealtimeUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) {
    return DEFAULT_REALTIME_URL;
  }
  if (!/^wss?:\/\/[^\s/?#]+[^\s]*$/i.test(value)) {
    return null;
  }
  return value.replace(/[?#].*$/, '').replace(/\/+$/, '');
}

export function cleanModel(raw: string): string | null {
  const value = raw.trim();
  if (!value) {
    return DEFAULT_REALTIME_MODEL;
  }
  return /^[\w.:-]{1,80}$/.test(value) ? value : null;
}

export function realtimeUrl(endpoint: RealtimeEndpoint): string {
  return `${endpoint.url}?model=${encodeURIComponent(endpoint.model)}`;
}

export function realtimeHeaders(endpoint: RealtimeEndpoint): Record<string, string> {
  return { Authorization: `Bearer ${endpoint.apiKey}` };
}

/**
 * The `session.update` body: semantic turns, built-in transcription, web
 * search on, and the task functions when the call may hand work over.
 *
 * `smart_turn_v2` keeps side conversations and filler out of the user's turn
 * (they arrive as ambient transcripts, which the engine ignores). `threshold`
 * above the server default of 0.5 asks for nearer, clearer speech before a
 * turn starts. `silence_duration_ms` applies only to acoustic `server_vad`.
 */
export function sessionConfig(input: {
  instructions: string;
  voice: string;
  tools?: Record<string, unknown>[] | null;
  vadThreshold?: number;
  /** Saver mode: text-only replies (billed as text), read aloud on device. */
  textOnly?: boolean;
}): Record<string, unknown> {
  const config: Record<string, unknown> = {
    modalities: input.textOnly ? ['text'] : ['text', 'audio'],
    voice: input.voice,
    instructions: input.instructions,
    turn_detection: {
      type: 'smart_turn_v2',
      threshold: input.vadThreshold ?? DEFAULT_VAD_THRESHOLD,
    },
    // History is re-read (and re-billed) every turn; saver keeps less of it.
    max_history_turns: input.textOnly ? 8 : 20,
    enable_search: true,
  };
  if (input.tools && input.tools.length > 0) {
    config.tools = input.tools;
  }
  return config;
}

/** Fatal call codes; the call screen explains each (`strings.voiceCall.codes`). */
export type CallErrorCode =
  | 'VOICE_CALL_KEY_REQUIRED'
  | 'VOICE_CALL_KEY_INVALID'
  | 'VOICE_CALL_KEY_NO_BALANCE'
  | 'VOICE_CALL_UNAVAILABLE'
  | 'VOICE_CALL_BUSY'
  | 'NETWORK_ERROR'
  | 'MIC_DENIED'
  | 'MIC_UNAVAILABLE';

export class CallError extends Error {
  constructor(readonly code: CallErrorCode) {
    super(code);
    this.name = 'CallError';
  }
}

/** A refused handshake, by its HTTP status. */
export function statusError(status: number): CallError {
  if (status === 401 || status === 403) {
    return new CallError('VOICE_CALL_KEY_INVALID');
  }
  if (status === 402) {
    return new CallError('VOICE_CALL_KEY_NO_BALANCE');
  }
  if (status === 429) {
    return new CallError('VOICE_CALL_BUSY');
  }
  if (status === 404 || status === 501 || status === 503) {
    return new CallError('VOICE_CALL_UNAVAILABLE');
  }
  return new CallError('NETWORK_ERROR');
}

/**
 * React Native reports a refused WebSocket upgrade only as text ("Expected
 * HTTP 101 response but was '401 Unauthorized'", "Received bad response
 * code from server: 401."); read the status out of it.
 */
export function handshakeStatus(message: string | null | undefined): number | null {
  if (!message) {
    return null;
  }
  const match = /(?:response(?: code)?(?: from server)?|but was)\D{0,6}([1-5]\d\d)\b/i.exec(
    message,
  );
  return match ? Number(match[1]) : null;
}

/** DashScope's error codes for a key it refuses, and for an account in arrears. */
const KEY_INVALID = new Set(['invalidapikey', 'invalid_api_key', 'accessdenied', 'unauthorized']);
const NO_BALANCE = new Set(['arrearage', 'insufficient_quota', 'accessdenied.unpurchased']);

/** An `error` event while the session starts. */
export function eventError(error: unknown): CallError {
  if (error !== null && typeof error === 'object') {
    const code = (error as { code?: unknown }).code;
    const normalized = (typeof code === 'string' ? code : '').toLowerCase();
    if (KEY_INVALID.has(normalized)) {
      return new CallError('VOICE_CALL_KEY_INVALID');
    }
    if (NO_BALANCE.has(normalized)) {
      return new CallError('VOICE_CALL_KEY_NO_BALANCE');
    }
  }
  return new CallError('VOICE_CALL_UNAVAILABLE');
}

/** The model closes a session after a few silent minutes; reconnect without a banner. */
export function isIdleClose(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    (error as { code?: unknown }).code === 'response_idle_timeout'
  );
}

/** Parses one text frame; anything but a JSON object is ignored. */
export function parseEvent(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string') {
    return null;
  }
  try {
    const value: unknown = JSON.parse(raw);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
