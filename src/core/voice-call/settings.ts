/**
 * Voice-call settings kept on this device. Pure: the provider owns storage,
 * this module owns the shape, the defaults and tolerant parsing.
 *
 * The API key is stored on its own (secure storage) and never appears in
 * these preferences; the endpoint (base URL and model) is stored next to it.
 */

import { DEFAULT_CALL_SENSITIVITY, type CallSensitivity } from './mic-gate';
import {
  cleanModel,
  cleanRealtimeUrl,
  DEFAULT_REALTIME_MODEL,
  DEFAULT_REALTIME_URL,
} from './realtime';
import { DEFAULT_VOICE, knownVoice } from './voices';

/** Storage keys; the key and the endpoint live in secure storage. */
export const CALL_KEY_STORAGE = 'voiceCall.apiKey';
export const CALL_ENDPOINT_STORAGE = 'voiceCall.endpoint';
export const CALL_PREFS_STORAGE = 'voiceCall.preferences';

export interface CallPrefs {
  /** The default voice; an expert without its own voice uses it. */
  voice: string;
  /** The expert speaks first when the call connects. */
  greeting: boolean;
  /** Calls start on the speaker (else the earpiece). */
  speaker: boolean;
  /** An expert's own voice, by agent id. */
  agentVoices: Readonly<Record<string, string>>;
  /** The call screen shows every caption line, not the last two. */
  captionsExpanded: boolean;
  /** The one-time "headphones work best" tip was shown. */
  headphoneTipShown: boolean;
  /** Microphone pickup sensitivity (uplink gate + turn-detection threshold). */
  sensitivity: CallSensitivity;
  /**
   * `quality`: the realtime model speaks (audio output, the expensive part).
   * `saver`: the model replies in text only and this device reads it aloud
   * with the system voice — same understanding, no audio-output billing.
   */
  costMode: CallCostMode;
}

export type CallCostMode = 'quality' | 'saver';

export const DEFAULT_CALL_PREFS: CallPrefs = {
  voice: DEFAULT_VOICE,
  greeting: true,
  speaker: true,
  agentVoices: {},
  captionsExpanded: false,
  headphoneTipShown: false,
  sensitivity: DEFAULT_CALL_SENSITIVITY,
  costMode: 'quality',
};

function record(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) {
    return null;
  }
  try {
    const data: unknown = JSON.parse(raw);
    return typeof data === 'object' && data !== null && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function sensitivityValue(value: unknown): CallSensitivity {
  return value === 'low' || value === 'medium' || value === 'high'
    ? value
    : DEFAULT_CALL_SENSITIVITY;
}

/** Reads stored preferences field by field; unknown voices fall back. */
export function parseCallPrefs(raw: string | null | undefined): CallPrefs {
  const stored = record(raw);
  if (!stored) {
    return DEFAULT_CALL_PREFS;
  }
  const agentVoices: Record<string, string> = {};
  const voices = stored.agentVoices;
  if (typeof voices === 'object' && voices !== null && !Array.isArray(voices)) {
    for (const [agent, voice] of Object.entries(voices as Record<string, unknown>)) {
      if (typeof voice === 'string' && knownVoice(voice) === voice) {
        agentVoices[agent] = voice;
      }
    }
  }
  return {
    voice: typeof stored.voice === 'string' ? knownVoice(stored.voice) : DEFAULT_VOICE,
    greeting: flag(stored.greeting, DEFAULT_CALL_PREFS.greeting),
    speaker: flag(stored.speaker, DEFAULT_CALL_PREFS.speaker),
    agentVoices,
    captionsExpanded: flag(stored.captionsExpanded, DEFAULT_CALL_PREFS.captionsExpanded),
    headphoneTipShown: flag(stored.headphoneTipShown, DEFAULT_CALL_PREFS.headphoneTipShown),
    sensitivity: sensitivityValue(stored.sensitivity),
    costMode: stored.costMode === 'saver' ? 'saver' : 'quality',
  };
}

export function serializeCallPrefs(prefs: CallPrefs): string {
  return JSON.stringify(prefs);
}

/** The voice a call with this expert uses. */
export function voiceFor(prefs: CallPrefs, agentId: string): string {
  return prefs.agentVoices[agentId] ?? prefs.voice;
}

/** Whether this expert has a voice of its own (not the default). */
export function hasOwnVoice(prefs: CallPrefs, agentId: string): boolean {
  return agentId in prefs.agentVoices;
}

/** Gives an expert its own voice, or (null) lets it follow the default. */
export function withAgentVoice(prefs: CallPrefs, agentId: string, voice: string | null): CallPrefs {
  const agentVoices = { ...prefs.agentVoices };
  if (voice === null) {
    delete agentVoices[agentId];
  } else {
    agentVoices[agentId] = knownVoice(voice);
  }
  return { ...prefs, agentVoices };
}

/** Where calls connect: a realtime WebSocket base URL and a model. */
export interface CallEndpoint {
  url: string;
  model: string;
}

export const DEFAULT_CALL_ENDPOINT: CallEndpoint = {
  url: DEFAULT_REALTIME_URL,
  model: DEFAULT_REALTIME_MODEL,
};

export function parseCallEndpoint(raw: string | null | undefined): CallEndpoint {
  const stored = record(raw);
  if (!stored) {
    return DEFAULT_CALL_ENDPOINT;
  }
  const url = typeof stored.url === 'string' ? cleanRealtimeUrl(stored.url) : null;
  const model = typeof stored.model === 'string' ? cleanModel(stored.model) : null;
  return { url: url ?? DEFAULT_REALTIME_URL, model: model ?? DEFAULT_REALTIME_MODEL };
}

export function serializeCallEndpoint(endpoint: CallEndpoint): string {
  return JSON.stringify(endpoint);
}

/** Whether the endpoint is the built-in one (the advanced fields are empty). */
export function isDefaultEndpoint(endpoint: CallEndpoint): boolean {
  return endpoint.url === DEFAULT_REALTIME_URL && endpoint.model === DEFAULT_REALTIME_MODEL;
}
