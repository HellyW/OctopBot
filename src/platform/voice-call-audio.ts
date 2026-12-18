/**
 * Voice-call audio — the ONLY place the OctopVoiceCall native module is
 * touched (AGENTS.md wrapper hygiene). iOS and Android run the same
 * contract: echo-cancelled microphone frames out, the model's voice in,
 * speaker / earpiece / headset routing and the call's cue sounds.
 *
 * Audio crosses the bridge as base64 PCM16LE. The call drops quiet uplink
 * frames before they reach the socket (`MicGate`); 24 kHz playback goes
 * straight to `play`. A binary without the module
 * (Expo Go, web, an old dev client) reports `supported: false` and the call
 * button stays hidden.
 *
 * The call goes on with the app in the background or the screen locked: iOS
 * through the `audio` background mode, Android through a microphone foreground
 * service whose ongoing notification shows `notice`.
 *
 * HarmonyOS shim: an ohos audio capturer/renderer pair with the same events.
 */
import { requireOptionalNativeModule } from 'expo-modules-core';

import type { CallCue, CallRoute } from '@/core/voice-call/policy';

export type MicPermission = 'granted' | 'denied' | 'undetermined';

export interface VoiceCallAudioEvents {
  /** One 40 ms uplink frame (zeros while muted or a cue sounds) and its loudness 0…1. */
  onFrame: (pcm: string, level: number) => void;
  /** Loudness 0…1 of the model's voice as it plays. */
  onBotLevel: (level: number) => void;
  /** Another app (a phone call, an alarm) holds the audio; `micFailed` when the mic died. */
  onInterrupted: (on: boolean, micFailed: boolean) => void;
  /** The output changed; null when nothing plays. */
  onRoute: (route: CallRoute | null) => void;
}

interface Subscription {
  remove: () => void;
}

/** The ongoing-call notification Android shows while the call runs in the background. */
export interface CallNotice {
  title: string;
  text: string;
  /** The notification channel's name in system settings. */
  channel: string;
}

interface NativeModule {
  start: (speaker: boolean) => Promise<void>;
  stop: () => void;
  /** Android only: the background call keeps a foreground service with this notification. */
  setNotice?: (title: string, text: string, channel: string) => void;
  play: (base64: string) => void;
  flush: () => void;
  setMuted: (muted: boolean) => void;
  setSpeaker: (on: boolean) => void;
  holdMicrophone: (seconds: number) => void;
  playCue: (name: string) => number;
  startDialing: () => void;
  stopDialing: () => void;
  hasExternalOutput: () => boolean;
  usesInjectedMicrophone: () => boolean;
  addListener: (
    event: string,
    listener: (payload: Record<string, unknown>) => void,
  ) => Subscription;
}

const native = requireOptionalNativeModule<NativeModule>('OctopVoiceCall');

/** True when this binary can place a voice call. */
export const voiceCallAudioSupported = native !== null;

function requireNative(): NativeModule {
  if (!native) {
    throw new Error('OctopVoiceCall native module is not linked');
  }
  return native;
}

function toRoute(payload: Record<string, unknown>): CallRoute | null {
  const kind = payload.kind;
  if (typeof kind !== 'string') {
    return null;
  }
  return {
    kind: kind as CallRoute['kind'],
    name: typeof payload.name === 'string' ? payload.name : '',
    external: payload.external === true,
  };
}

/** Starts the microphone and the player; rejects when the microphone cannot open. */
export async function startCallAudio(
  speaker: boolean,
  events: VoiceCallAudioEvents,
  notice: CallNotice,
): Promise<() => void> {
  const module = requireNative();
  module.setNotice?.(notice.title, notice.text, notice.channel);
  const subscriptions = [
    module.addListener('onFrame', payload => {
      events.onFrame(String(payload.pcm ?? ''), Number(payload.level ?? 0));
    }),
    module.addListener('onBotLevel', payload => {
      events.onBotLevel(Number(payload.level ?? 0));
    }),
    module.addListener('onInterrupted', payload => {
      events.onInterrupted(payload.on === true, payload.micFailed === true);
    }),
    module.addListener('onRoute', payload => {
      events.onRoute(toRoute(payload));
    }),
  ];
  const release = () => {
    for (const subscription of subscriptions) {
      subscription.remove();
    }
    module.stop();
  };
  try {
    await module.start(speaker);
  } catch (error) {
    release();
    throw error;
  }
  return release;
}

export const callAudio = {
  play: (base64: string) => native?.play(base64),
  flush: () => native?.flush(),
  setMuted: (muted: boolean) => native?.setMuted(muted),
  setSpeaker: (on: boolean) => native?.setSpeaker(on),
  /** Send silence for `seconds` (one of our cues is sounding). */
  holdMicrophone: (seconds: number) => native?.holdMicrophone(seconds),
  /** Plays a cue unless the ringer switch / Do Not Disturb says no; returns its length in seconds. */
  playCue: (cue: Exclude<CallCue, 'dialing'>): number => native?.playCue(cue) ?? 0,
  startDialing: () => native?.startDialing(),
  stopDialing: () => native?.stopDialing(),
  /** A headset, Bluetooth device or car is connected (the system picks the output then). */
  hasExternalOutput: (): boolean => native?.hasExternalOutput() ?? false,
  /** DEBUG builds: a file stands in for the microphone (simulator tests). */
  usesInjectedMicrophone: (): boolean => native?.usesInjectedMicrophone() ?? false,
};

type ExpoAudioModule = typeof import('expo-audio');

function loadExpoAudio(): ExpoAudioModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-audio') as ExpoAudioModule;
  } catch {
    return null;
  }
}

function toPermission(response: { granted: boolean; canAskAgain?: boolean }): MicPermission {
  if (response.granted) {
    return 'granted';
  }
  return response.canAskAgain === false ? 'denied' : 'undetermined';
}

/** Where the microphone permission stands, without asking. */
export async function getMicPermission(): Promise<MicPermission> {
  const audio = loadExpoAudio();
  if (!audio) {
    return 'denied';
  }
  return toPermission(await audio.getRecordingPermissionsAsync());
}

/** Asks for the microphone (the system prompt shows at most once). */
export async function requestMicPermission(): Promise<MicPermission> {
  const audio = loadExpoAudio();
  if (!audio) {
    return 'denied';
  }
  return toPermission(await audio.requestRecordingPermissionsAsync());
}

/** A voice sample that is playing; `ended` settles when it stops for any reason. */
export interface PlayingSample {
  ended: Promise<void>;
  stop: () => void;
}

/**
 * Plays a bundled voice sample (`require('….m4a')`) through the speaker,
 * with the ring/silent switch on: the user asked to hear it.
 */
export async function playVoiceSample(asset: number): Promise<PlayingSample> {
  const audio = loadExpoAudio();
  if (!audio) {
    throw new Error('ExpoAudio native module is not linked');
  }
  await audio.setAudioModeAsync({
    playsInSilentMode: true,
    interruptionMode: 'duckOthers',
    shouldPlayInBackground: false,
    allowsRecording: false,
  });
  let player: import('expo-audio').AudioPlayer | null = audio.createAudioPlayer(asset);
  let settle: (() => void) | null = null;
  const ended = new Promise<void>(resolve => {
    settle = resolve;
  });
  const stop = () => {
    const current = player;
    player = null;
    subscription.remove();
    if (current) {
      try {
        current.pause();
      } catch {
        // already torn down
      }
      current.remove();
    }
    const done = settle;
    settle = null;
    done?.();
  };
  const subscription = player.addListener('playbackStatusUpdate', status => {
    if (status.didJustFinish || status.error) {
      stop();
    }
  });
  player.play();
  return { ended, stop };
}
