/* eslint-disable react-hooks/refs -- handlersRef is only read inside async/event callbacks (start/stop/listeners), never during render; the compiler lint cannot prove that deferral */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';

import { isVoiceSttSupported, VoiceApi } from '@/core/api/voice';
import type { HttpClient } from '@/core/api/http';
import type { ActiveVoice } from '@/core/api/types';
import { useAuth } from '@/features/auth';
import { onReadAloudStart, stopReadAloud } from '@/features/read-aloud';
import { useI18n } from '@/i18n/I18nProvider';
import {
  AudioRecorderError,
  createAudioRecorder,
  type AudioRecorderHandle,
} from '@/platform/audio-recorder';
import { openAppSettings } from '@/platform/linking';
import { localFilePart } from '@/platform/multipart';
import { hasSeparateSpeechRecognitionPermission, speech } from '@/platform/speech';
import { speechLocaleFromUi } from '@/utils/speech-locale';
import { sttErrorMessage } from '@/utils/stt-error';

const BROWSER_STT = 'browser';

export { speechLocaleFromUi };

export interface VoiceInputHandlers {
  /** ASR biasing terms for system recognition (expert names, jargon). */
  hotwords?: string[];
  /** Fired when a capture session begins (before any transcript). */
  onStart?: () => void;
  /** Partial transcript while the system recognizer is still refining. */
  onInterim?: (text: string) => void;
  /** Final transcript for the session. */
  onText: (text: string) => void;
  /** Surface a user-visible failure (permission, network, empty). */
  onError?: (message: string) => void;
}

/**
 * Hybrid STT matching the Octop dashboard:
 * - `active.stt === "browser"` → system speech recognition
 * - otherwise → record audio and `POST /api/voice/stt`
 *
 * Realtime WebSocket STT is deferred; when `stt_realtime` is set we still
 * use the one-shot upload path.
 */
export function useVoiceInput(handlers: VoiceInputHandlers) {
  const { httpClient } = useAuth();
  const { locale, t: strings } = useI18n();
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [voiceConfig, setVoiceConfig] = useState<{
    client: HttpClient;
    active: ActiveVoice | null;
  }>({ client: httpClient, active: null });
  const active = voiceConfig.client === httpClient ? voiceConfig.active : null;

  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const recorderRef = useRef<AudioRecorderHandle | null>(null);
  // Set from the tap until capture is running, so a second tap while the
  // permission prompt is up cannot open a second recorder / recognizer.
  const startingRef = useRef(false);
  const language = speechLocaleFromUi(locale);

  useEffect(() => {
    let cancelled = false;
    void new VoiceApi(httpClient)
      .getActive()
      .then(next => {
        if (!cancelled) {
          setVoiceConfig({ client: httpClient, active: next });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setVoiceConfig({ client: httpClient, active: null });
        }
      });
    return () => {
      cancelled = true;
      void recorderRef.current?.cancel();
      speech.abort();
    };
  }, [httpClient]);

  // Reading a reply aloud takes the audio session: end dictation quietly
  // rather than leave a recorder that no longer captures anything.
  const recordingRef = useRef(false);
  useEffect(() => {
    recordingRef.current = recording;
  }, [recording]);
  useEffect(
    () =>
      onReadAloudStart(() => {
        const recorder = recorderRef.current;
        if (recorder) {
          recorderRef.current = null;
          void recorder.cancel();
        } else if (recordingRef.current) {
          speech.abort();
        } else {
          return;
        }
        setRecording(false);
        setTranscribing(false);
      }),
    [],
  );

  const reportError = useCallback(
    (message: string) => {
      handlersRef.current.onError?.(message);
      if (!handlersRef.current.onError) {
        Alert.alert(strings.voice.errorTitle, message);
      }
    },
    [strings.voice.errorTitle],
  );

  const stopCloud = useCallback(async () => {
    const recorder = recorderRef.current;
    recorderRef.current = null;
    setRecording(false);
    if (!recorder) {
      return;
    }
    setTranscribing(true);
    try {
      const file = await recorder.stop();
      if (!file) {
        reportError(strings.voice.sttEmpty);
        return;
      }
      const result = await new VoiceApi(httpClient).transcribe(
        localFilePart({ uri: file.uri, name: file.filename, type: file.mimeType }),
        language,
      );
      const text = result.text?.trim() ?? '';
      if (text) {
        handlersRef.current.onText(text);
      } else {
        reportError(strings.voice.sttEmpty);
      }
    } catch (cause) {
      reportError(sttErrorMessage(cause, strings.voice));
    } finally {
      setTranscribing(false);
    }
  }, [httpClient, language, reportError, strings.voice]);

  const promptMicPermission = useCallback(() => {
    // Always offer Settings — once the OS suppresses the prompt there is
    // no other way for the user to grant access from inside the app.
    // Android has no separate Speech Recognition toggle in App permissions.
    const message = hasSeparateSpeechRecognitionPermission()
      ? strings.voice.micDeniedSettings
      : strings.voice.micDeniedSettingsAndroid;
    Alert.alert(strings.voice.errorTitle, message, [
      { text: strings.common.cancel, style: 'cancel' },
      { text: strings.voice.openSettings, onPress: () => openAppSettings() },
    ]);
  }, [
    strings.common.cancel,
    strings.voice.errorTitle,
    strings.voice.micDeniedSettings,
    strings.voice.micDeniedSettingsAndroid,
    strings.voice.openSettings,
  ]);

  const startSystem = useCallback(async () => {
    if (!speech.isAvailable()) {
      reportError(strings.voice.micNotAvailable);
      return;
    }
    // Ask every tap so the first undetermined state still shows the OS
    // dialog; a permanent denial surfaces Settings instead of a dead end.
    const permission = await speech.requestPermission();
    if (permission.state !== 'granted') {
      promptMicPermission();
      return;
    }

    setTranscribing(true);
    handlersRef.current.onStart?.();
    speech.start({
      lang: language,
      hotwords: handlersRef.current.hotwords,
      onResult: ({ transcript, isFinal }) => {
        if (isFinal) {
          handlersRef.current.onText(transcript);
        } else {
          handlersRef.current.onInterim?.(transcript);
        }
      },
      onError: code => {
        setTranscribing(false);
        // Silence is not a failure the user needs told: the session simply
        // ended without speech. Everything else names what actually broke.
        if (code === 'network') {
          reportError(strings.voice.sttNetworkFailed);
        } else if (code === 'not-allowed') {
          reportError(strings.voice.micDenied);
        } else if (code === 'service-not-allowed') {
          reportError(strings.voice.micNotAvailable);
        } else if (code === 'audio-capture') {
          // The recognizer started but no input arrived — a muted, busy or
          // missing device, not a retryable hiccup.
          reportError(strings.voice.micUnavailable);
        } else if (code !== 'aborted' && code !== 'no-speech' && code !== 'speech-timeout') {
          reportError(strings.voice.sttFailed);
        }
      },
      onEnd: () => {
        setTranscribing(false);
        setRecording(false);
      },
    });
    setRecording(true);
  }, [
    language,
    promptMicPermission,
    reportError,
    strings.voice.micDenied,
    strings.voice.micNotAvailable,
    strings.voice.micUnavailable,
    strings.voice.sttFailed,
    strings.voice.sttNetworkFailed,
  ]);

  const startCloud = useCallback(async () => {
    const recorder = createAudioRecorder();
    recorderRef.current = recorder;
    handlersRef.current.onStart?.();
    try {
      await recorder.start();
      setRecording(true);
    } catch (cause) {
      if (recorderRef.current === recorder) {
        recorderRef.current = null;
      }
      const code = cause instanceof AudioRecorderError ? cause.code : 'start_failed';
      if (code === 'mic_denied') {
        promptMicPermission();
      } else if (code === 'unavailable') {
        reportError(strings.voice.micNotAvailable);
      } else if (code !== 'cancelled') {
        reportError(strings.voice.recordFailed);
      }
    }
  }, [promptMicPermission, reportError, strings.voice.micNotAvailable, strings.voice.recordFailed]);

  const supported = isVoiceSttSupported(active, speech.isAvailable());

  const start = useCallback(async () => {
    if (!supported || recording || transcribing || startingRef.current || recorderRef.current) {
      return;
    }
    startingRef.current = true;
    // A reply being read aloud would talk over (and into) the microphone.
    stopReadAloud();
    // Branch on the cached active provider so the mic starts immediately;
    // refresh in the background for the next tap.
    const stt = active?.stt || BROWSER_STT;
    void new VoiceApi(httpClient)
      .getActive()
      .then(next => setVoiceConfig({ client: httpClient, active: next }))
      .catch(() => undefined);
    try {
      if (stt === BROWSER_STT) {
        await startSystem();
      } else {
        await startCloud();
      }
    } finally {
      startingRef.current = false;
    }
  }, [active?.stt, httpClient, recording, startCloud, startSystem, supported, transcribing]);

  const stop = useCallback(async () => {
    if (recorderRef.current) {
      await stopCloud();
      return;
    }
    if (recording) {
      speech.stop();
      // Don't rely solely on the native `end` event — stop() may clear
      // listeners without emitting, which would brick the composer.
      setRecording(false);
      setTranscribing(false);
    }
  }, [recording, stopCloud]);

  const toggle = useCallback(() => {
    if (transcribing && !recording) {
      return;
    }
    if (recording) {
      void stop();
    } else {
      void start();
    }
  }, [recording, start, stop, transcribing]);

  return {
    supported,
    recording,
    transcribing,
    busy: recording || transcribing,
    activeStt: active?.stt || BROWSER_STT,
    start,
    stop,
    toggle,
  };
}
