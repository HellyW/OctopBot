import { finalizeWavHeader } from '../speech/wav';
import { OctopApiError } from './errors';
import type { HttpClient } from './http';
import type { ActiveVoice, VoiceProvider, VoiceTranscribeResult } from './types';

/**
 * Whether voice dictation is usable for the current server + device.
 * Returns false before the server answers `/api/voice/active`, when STT is
 * disabled (`none` / `disabled`), or when `browser` is configured on a device
 * with no speech recognizer.
 */
export function isVoiceSttSupported(
  active: ActiveVoice | null | undefined,
  deviceSpeechAvailable: boolean,
): boolean {
  if (!active) {
    return false;
  }
  const stt = typeof active.stt === 'string' ? active.stt.trim() : '';
  if (!stt || stt === 'none' || stt === 'disabled') {
    return false;
  }
  if (stt === 'browser') {
    return deviceSpeechAvailable;
  }
  return true;
}

/** How replies are synthesized on this server; null when there is no TTS. */
export interface TtsRoute {
  /** Provider to name in `POST /api/voice/tts`; omitted uses the server's active one. */
  provider?: string;
  /**
   * True when the server leaves speech to the client (`tts: "browser"`) and
   * the app borrows the built-in keyless Edge voice instead, as the web
   * dashboard does on phones. A failure then means the server cannot reach
   * it, so the control hides rather than failing on every tap.
   */
  borrowed: boolean;
}

/** Built-in server preset that needs no key (`edge-tts`). */
const BORROWED_TTS_PROVIDER = 'edge';

/** Server-side TTS for the active voice configuration, or null when there is none. */
export function ttsRouteFor(active: ActiveVoice | null | undefined): TtsRoute | null {
  const tts = typeof active?.tts === 'string' ? active.tts.trim() : '';
  if (!tts || tts === 'none' || tts === 'disabled') {
    return null;
  }
  if (tts === 'browser') {
    return { provider: BORROWED_TTS_PROVIDER, borrowed: true };
  }
  return { borrowed: false };
}

/** Longest text `POST /api/voice/tts` accepts. */
export const TTS_MAX_CHARS = 8000;

export interface SynthesizedSpeech {
  audio: Uint8Array;
  /** Response media type: `audio/mpeg` for most providers, `audio/wav` for MiMo. */
  mimeType: string;
}

/**
 * Voice STT/TTS configuration and transcription (docs/api-contract.md).
 * Provider admin CRUD stays out of scope; the mobile client only reads
 * providers, picks the active STT, and uploads audio for cloud STT.
 */
export class VoiceApi {
  constructor(private readonly http: HttpClient) {}

  getActive(): Promise<ActiveVoice> {
    return this.http.get('/api/voice/active');
  }

  setActive(body: { stt?: string; tts?: string }): Promise<ActiveVoice> {
    return this.http.put('/api/voice/active', body);
  }

  listProviders(): Promise<VoiceProvider[]> {
    return this.http.get('/api/voice/providers');
  }

  /**
   * Cloud STT upload. Pass a Blob from `localFilePart` — Expo fetch rejects
   * React Native `{ uri, name, type }` FormData descriptors.
   */
  transcribe(audio: Blob, language: string, provider?: string): Promise<VoiceTranscribeResult> {
    const form = new FormData();
    form.append('audio', audio);
    form.append('language', language);
    if (provider) {
      form.append('provider', provider);
    }
    return this.http.postForm('/api/voice/stt', form);
  }

  /**
   * Synthesizes `text` (at most `TTS_MAX_CHARS`) into one audio file. The
   * server streams the body; it is read whole because playback is file-based.
   * A server whose provider fails mid-stream ends the body early or sends
   * nothing, so an empty or broken body is an error here.
   */
  async synthesize(
    text: string,
    options: { provider?: string; voiceId?: string; speed?: number; signal?: AbortSignal } = {},
  ): Promise<SynthesizedSpeech> {
    const response = await this.http.requestRaw('/api/voice/tts', {
      method: 'POST',
      body: {
        text,
        ...(options.provider ? { provider: options.provider } : {}),
        ...(options.voiceId ? { voice_id: options.voiceId } : {}),
        // The server default is 1; leave it out so older servers see the same body.
        ...(options.speed !== undefined && options.speed !== 1 ? { speed: options.speed } : {}),
      },
      signal: options.signal,
    });
    let audio: Uint8Array;
    try {
      audio = new Uint8Array(await response.arrayBuffer());
    } catch {
      if (options.signal?.aborted) {
        throw new OctopApiError(0, 'ABORTED', 'request aborted');
      }
      throw new OctopApiError(response.status, 'TTS_STREAM_FAILED', 'speech stream ended early');
    }
    if (audio.length === 0) {
      throw new OctopApiError(response.status, 'TTS_EMPTY', 'speech response was empty');
    }
    const mimeType = (response.headers.get('Content-Type') ?? 'audio/mpeg').split(';')[0].trim();
    return {
      audio: /wav|wave/i.test(mimeType) ? finalizeWavHeader(audio) : audio,
      mimeType,
    };
  }
}
