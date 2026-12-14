import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { Alert, AppState } from 'react-native';

import { OctopApiError } from '@/core/api/errors';
import type { HttpClient } from '@/core/api/http';
import { ttsRouteFor, VoiceApi, type SynthesizedSpeech, type TtsRoute } from '@/core/api/voice';
import { speakChunks } from '@/core/speech/speak-queue';
import { chunkSpeech, speakableText, speechLanguage } from '@/core/speech/speakable-text';
import { speechRate } from '@/core/chat-preferences';
import { useAuth } from '@/features/auth';
import { useChatPreferences } from '@/features/chat-preferences-context';
import { useI18n } from '@/i18n/I18nProvider';
import { isAudioPlayerAvailable, playAudioClip } from '@/platform/audio-player';
import { haptics } from '@/platform/haptics';

/**
 * Read a reply aloud with the server's TTS (`POST /api/voice/tts`).
 *
 * One reply plays at a time, app-wide: starting another stops the first.
 * Whether the server can speak is probed once per signed-in client and
 * cached; until it answers, and on servers without TTS, the control stays
 * hidden.
 */

/** The borrowed Edge voice defaults to Chinese; English replies get an English one. */
const BORROWED_ENGLISH_VOICE = 'en-US-AriaNeural';
/** One synthesis request is abandoned after this long. */
const SYNTH_TIMEOUT_MS = 60_000;

export type ReadAloudPhase = 'loading' | 'playing';

interface Playback {
  id: string | null;
  phase: ReadAloudPhase | null;
}

const IDLE: Playback = { id: null, phase: null };

const listeners = new Set<() => void>();
const startListeners = new Set<() => void>();
const routes = new WeakMap<HttpClient, TtsRoute | null>();
const probing = new WeakSet<HttpClient>();
let playback: Playback = IDLE;
let session: AbortController | null = null;

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setPlayback(next: Playback): void {
  playback = next;
  emit();
}

function probe(http: HttpClient): void {
  if (routes.has(http) || probing.has(http)) {
    return;
  }
  probing.add(http);
  void new VoiceApi(http)
    .getActive()
    .then(
      active => {
        routes.set(http, ttsRouteFor(active));
      },
      (error: unknown) => {
        // A server without the voice API has no TTS. Anything else may be
        // transient: leave it unknown so the next thread asks again.
        if (isMissingEndpoint(error)) {
          routes.set(http, null);
        }
      },
    )
    .finally(() => {
      probing.delete(http);
      emit();
    });
}

function isMissingEndpoint(error: unknown): boolean {
  return error instanceof OctopApiError && (error.status === 404 || error.status === 405);
}

/**
 * Whether a failed read means the server cannot speak at all (hide the
 * control) rather than this attempt failing (offer it again).
 */
function meansNoTts(error: unknown, route: TtsRoute): boolean {
  if (isMissingEndpoint(error)) {
    return true;
  }
  if (!route.borrowed || !(error instanceof OctopApiError)) {
    return false;
  }
  // The borrowed voice failed on the server side (it cannot reach the voice
  // service, or the preset is missing) — not the phone losing the network.
  return error.code !== 'NETWORK_ERROR' && error.code !== 'ABORTED';
}

/**
 * Runs `listener` whenever a reply starts being read aloud. Dictation uses it
 * to let go of the microphone: playback reconfigures the audio session.
 */
export function onReadAloudStart(listener: () => void): () => void {
  startListeners.add(listener);
  return () => startListeners.delete(listener);
}

/** Stops whatever reply is being read. Safe to call when nothing plays. */
export function stopReadAloud(): void {
  session?.abort();
  session = null;
  if (playback.id !== null) {
    setPlayback(IDLE);
  }
}

function synthesizeWithTimeout(
  api: VoiceApi,
  chunk: string,
  options: { provider?: string; voiceId?: string; speed?: number },
  signal: AbortSignal,
): Promise<SynthesizedSpeech> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, SYNTH_TIMEOUT_MS);
  signal.addEventListener('abort', abort, { once: true });
  return api.synthesize(chunk, { ...options, signal: controller.signal }).finally(() => {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  });
}

async function read(
  id: string,
  markdown: string,
  http: HttpClient,
  route: TtsRoute,
  speed: number,
  report: (reason: 'failed' | 'unavailable') => void,
): Promise<void> {
  stopReadAloud();
  const text = speakableText(markdown);
  if (!text) {
    return;
  }
  for (const listener of startListeners) {
    listener();
  }
  const controller = new AbortController();
  session = controller;
  setPlayback({ id, phase: 'loading' });

  const api = new VoiceApi(http);
  const options = {
    provider: route.provider,
    voiceId: route.borrowed && speechLanguage(text) === 'en' ? BORROWED_ENGLISH_VOICE : undefined,
    speed,
  };
  // Playback does not continue in the background: stop rather than leave a
  // half-read reply that resumes unexpectedly.
  const appState = AppState.addEventListener('change', state => {
    if (state === 'background' && session === controller) {
      stopReadAloud();
    }
  });

  try {
    await speakChunks(
      chunkSpeech(text),
      {
        synthesize: (chunk, signal) => synthesizeWithTimeout(api, chunk, options, signal),
        play: speech => playAudioClip(speech.audio, speech.mimeType),
        onPlaying: () => {
          if (session === controller) {
            setPlayback({ id, phase: 'playing' });
          }
        },
      },
      controller.signal,
    );
  } catch (error) {
    if (!controller.signal.aborted) {
      const unavailable = meansNoTts(error, route);
      if (unavailable) {
        routes.set(http, null);
      }
      report(unavailable ? 'unavailable' : 'failed');
    }
  } finally {
    appState.remove();
    if (session === controller) {
      session = null;
      setPlayback(IDLE);
    }
  }
}

/**
 * Read-aloud state and controls. Failures surface as an alert unless
 * `onError` takes the localized message (voice mode shows it inline).
 */
export function useReadAloud(options: { onError?: (message: string) => void } = {}) {
  const { httpClient } = useAuth();
  const { t: strings } = useI18n();
  const { speechSpeed } = useChatPreferences();
  const { onError } = options;

  useEffect(() => {
    probe(httpClient);
  }, [httpClient]);

  const route = useSyncExternalStore(subscribe, () => routes.get(httpClient));
  const current = useSyncExternalStore(subscribe, () => playback);

  /** Starts reading `markdown` (stopping anything else); no-op without TTS. */
  const speak = useCallback(
    (id: string, markdown: string) => {
      if (!route) {
        return;
      }
      void read(id, markdown, httpClient, route, speechRate(speechSpeed), reason => {
        const message =
          reason === 'unavailable' ? strings.readAloud.unavailable : strings.readAloud.failed;
        if (onError) {
          onError(message);
        } else {
          Alert.alert(strings.readAloud.errorTitle, message);
        }
      });
    },
    [httpClient, onError, route, speechSpeed, strings.readAloud],
  );

  /** The reply's speaker button: reads it, or stops it when it is the one playing. */
  const toggle = useCallback(
    (id: string, markdown: string) => {
      haptics.selection();
      if (playback.id === id) {
        stopReadAloud();
        return;
      }
      speak(id, markdown);
    },
    [speak],
  );

  return {
    /** False until the server is known to speak, and on binaries without audio. */
    available: route != null && isAudioPlayerAvailable(),
    activeId: current.id,
    phase: current.phase,
    speak,
    toggle,
  };
}
