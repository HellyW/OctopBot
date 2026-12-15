/**
 * Microphone capture for cloud STT uploads (`POST /api/voice/stt`).
 *
 * The ONLY place expo-audio recording APIs are imported (AGENTS.md wrapper
 * hygiene). Native modules are required lazily so a stale native binary
 * (missing ExpoAudio after a JS-only upgrade) cannot redbox the whole app
 * at ChatInput import time — cloud STT simply reports unavailable.
 *
 * Every server STT provider accepts 16 kHz mono 16-bit PCM WAV — the same
 * format the Octop web dashboard converts its recordings to. Tencent ASR
 * runs a `16k_*` engine and Xiaomi MiMo takes only WAV or MP3, so the
 * compressed AAC/M4A recorded before is rejected by both. Each platform
 * writes that WAV natively, so no transcoding happens in JS:
 *
 * - iOS: `AudioRecorder` (AVAudioRecorder) with linear PCM settings. The
 *   `AudioStream` engine tap is avoided on purpose: when the input route has
 *   no usable format (no microphone, input taken by another app) AVFoundation
 *   raises an Objective-C exception that aborts the app instead of failing
 *   the call, while AVAudioRecorder simply refuses to start.
 * - Android: `AudioStream` (AudioRecord), because MediaRecorder behind
 *   `AudioRecorder` cannot write WAV.
 */

import { Platform } from 'react-native';

export interface RecordedAudio {
  /** Local file URI; wrap with `localFilePart` before FormData upload. */
  uri: string;
  /** MIME type for the multipart part. */
  mimeType: string;
  /** Suggested filename for the multipart part. */
  filename: string;
}

export interface AudioRecorderHandle {
  /** Request mic permission and begin recording. */
  start: () => Promise<void>;
  /** Stop and return the captured file, or null if nothing was recorded. */
  stop: () => Promise<RecordedAudio | null>;
  /** Discard an in-flight recording without uploading. */
  cancel: () => Promise<void>;
}

export type AudioRecorderErrorCode =
  /** ExpoAudio (or its PCM stream) is not linked in this binary. */
  | 'unavailable'
  /** The user denied microphone access. */
  | 'mic_denied'
  /** Permission is granted but the microphone could not start (busy, no input). */
  | 'start_failed'
  /** `cancel()` ran while `start()` was still in flight. */
  | 'cancelled';

export class AudioRecorderError extends Error {
  constructor(
    readonly code: AudioRecorderErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AudioRecorderError';
  }
}

/** Upload format shared with the web dashboard: 16 kHz, mono, 16-bit PCM WAV. */
export const STT_SAMPLE_RATE = 16_000;
export const STT_MIME_TYPE = 'audio/wav';
export const STT_FILENAME = 'recording.wav';
/** A WAV file with nothing after its 44-byte header holds no audio. */
const WAV_HEADER_BYTES = 44;

type ExpoAudioModule = typeof import('expo-audio');
type ExpoAudioNativeModule = typeof import('expo-audio/build/AudioModule').default;
type RecordingOptions = import('expo-audio').RecordingOptions;

interface LoadedAudio {
  audio: ExpoAudioModule;
  native: ExpoAudioNativeModule;
}

let cached: LoadedAudio | null | undefined;

/** iOS writes the WAV through AVAudioRecorder; everything else streams PCM. */
const usesFileRecorder = Platform.OS === 'ios';

function loadAudio(): LoadedAudio | null {
  if (cached !== undefined) {
    return cached;
  }
  try {
    // Lazy: ExpoAudio is only linked after a native rebuild with the plugin.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const audio = require('expo-audio') as ExpoAudioModule;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const native = require('expo-audio/build/AudioModule').default as ExpoAudioNativeModule;
    // `typeof` guards a binary whose ExpoAudio predates the PCM stream class.
    const capable = usesFileRecorder
      ? typeof native.AudioRecorder === 'function'
      : typeof native.AudioStream === 'function';
    cached = capable ? { audio, native } : null;
    return cached;
  } catch {
    cached = null;
    return null;
  }
}

/** True when the native ExpoAudio module is linked in this binary. */
export function isAudioRecorderAvailable(): boolean {
  return loadAudio() !== null;
}

/**
 * Android reports stream files as `file:/data/…` (java.net.URL); expo-file-system
 * and fetch expect the `file:///…` form iOS already returns.
 */
export function normalizeFileUri(uri: string): string {
  return uri.replace(/^file:\/(?!\/)/, 'file:///');
}

/** AVAudioRecorder settings for 16 kHz mono 16-bit little-endian PCM in a WAV file. */
export function iosWavRecordingOptions(audio: ExpoAudioModule): RecordingOptions {
  const preset = audio.RecordingPresets.HIGH_QUALITY;
  return {
    ...preset,
    extension: '.wav',
    sampleRate: STT_SAMPLE_RATE,
    numberOfChannels: 1,
    bitRate: STT_SAMPLE_RATE * 16,
    ios: {
      ...preset.ios,
      extension: '.wav',
      outputFormat: audio.IOSOutputFormat.LINEARPCM,
      linearPCMBitDepth: 16,
      linearPCMIsBigEndian: false,
      linearPCMIsFloat: false,
    },
  };
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** One running capture: either platform backend behind the same two calls. */
interface Capture {
  /** Stop and return the file URI, or null when nothing usable was written. */
  finish: () => Promise<string | null>;
  /** Stop and drop whatever was captured. */
  discard: () => Promise<void>;
}

/** Hands the audio session back so playback (and other apps' audio) resumes. */
async function resetAudioMode(audio: ExpoAudioModule): Promise<void> {
  await audio.setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
}

async function startFileRecorder({ audio, native }: LoadedAudio): Promise<Capture> {
  await audio.setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
  const recorder = new native.AudioRecorder(iosWavRecordingOptions(audio));
  const release = async () => {
    recorder.release();
    await resetAudioMode(audio);
  };
  try {
    await recorder.prepareToRecordAsync();
    recorder.record();
  } catch (cause) {
    await release();
    throw new AudioRecorderError('start_failed', describe(cause));
  }
  return {
    finish: async () => {
      try {
        await recorder.stop();
        return recorder.uri ?? null;
      } finally {
        await release();
      }
    },
    discard: async () => {
      await recorder.stop().catch(() => undefined);
      await release();
    },
  };
}

/** Encodes collected 16-bit PCM chunks into a standard 44-byte-header WAV byte array. */
function encodePcmWav(chunks: Uint8Array[], sampleRate: number, channels: number): Uint8Array {
  let dataBytes = 0;
  for (const chunk of chunks) {
    dataBytes += chunk.byteLength;
  }
  const out = new Uint8Array(WAV_HEADER_BYTES + dataBytes);
  const view = new DataView(out.buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      out[offset + i] = text.charCodeAt(i);
    }
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true); // 16-bit
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = WAV_HEADER_BYTES;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function startStream({ audio, native }: LoadedAudio): Promise<Capture> {
  const stream = new native.AudioStream({
    sampleRate: STT_SAMPLE_RATE,
    channels: 1,
    encoding: 'int16',
  });
  const chunks: Uint8Array[] = [];
  let recordedSampleRate = STT_SAMPLE_RATE;
  let recordedChannels = 1;
  const subscription = stream.addListener('audioStreamBuffer', buffer => {
    recordedSampleRate = buffer.sampleRate || STT_SAMPLE_RATE;
    recordedChannels = buffer.channels || 1;
    chunks.push(new Uint8Array(buffer.data));
  });
  const release = async () => {
    subscription.remove();
    try {
      stream.stop();
    } catch {
      // Already stopped.
    }
    stream.release();
    await resetAudioMode(audio);
  };
  try {
    await stream.start();
  } catch (cause) {
    await release();
    throw new AudioRecorderError('start_failed', describe(cause));
  }
  return {
    finish: async () => {
      try {
        stream.stop();
        if (chunks.length === 0) {
          return null;
        }
        const wav = encodePcmWav(chunks, recordedSampleRate, recordedChannels);
        if (wav.byteLength <= WAV_HEADER_BYTES) {
          return null;
        }
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy: avoid loading FileSystem at import time
        const { File, Paths } = require('expo-file-system') as typeof import('expo-file-system');
        const target = new File(Paths.cache, `stt-${Date.now()}.wav`);
        target.create({ overwrite: true });
        target.write(wav);
        return normalizeFileUri(target.uri);
      } finally {
        await release();
      }
    },
    discard: async () => {
      await release();
    },
  };
}

/**
 * Imperative recorder factory — keeps recording out of React trees so the
 * composer can start/stop without mounting a dedicated recorder component.
 */
export function createAudioRecorder(): AudioRecorderHandle {
  let capture: Capture | null = null;
  let cancelled = false;

  return {
    start: async () => {
      const loaded = loadAudio();
      if (!loaded) {
        throw new AudioRecorderError('unavailable', 'ExpoAudio recording is not linked');
      }
      const permission = await loaded.audio.requestRecordingPermissionsAsync();
      if (cancelled) {
        throw new AudioRecorderError('cancelled', 'recording cancelled before it started');
      }
      if (!permission.granted) {
        throw new AudioRecorderError('mic_denied', 'microphone permission denied');
      }
      const next = usesFileRecorder ? await startFileRecorder(loaded) : await startStream(loaded);
      if (cancelled) {
        await next.discard();
        throw new AudioRecorderError('cancelled', 'recording cancelled before it started');
      }
      capture = next;
    },

    stop: async () => {
      const current = capture;
      capture = null;
      if (!current) {
        return null;
      }
      const uri = await current.finish();
      return uri ? { uri, mimeType: STT_MIME_TYPE, filename: STT_FILENAME } : null;
    },

    cancel: async () => {
      cancelled = true;
      const current = capture;
      capture = null;
      await current?.discard();
    },
  };
}
