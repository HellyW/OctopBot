/**
 * On-device speech synthesis (AVSpeechSynthesizer on iOS, the system TTS on
 * Android) — the saver-mode voice for calls. Free and offline; the voice is
 * the system's, not the realtime model's.
 *
 * The ONLY place expo-speech is imported (AGENTS.md wrapper hygiene).
 * Required lazily so a stale binary cannot redbox at import time.
 */

type SpeechModule = typeof import('expo-speech');

let cached: SpeechModule | null | undefined;

function load(): SpeechModule | null {
  if (cached !== undefined) {
    return cached;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cached = require('expo-speech') as SpeechModule;
  } catch {
    cached = null;
  }
  return cached;
}

export interface LocalSpeech {
  isAvailable: () => boolean;
  /** Queues one sentence after anything already speaking. */
  speak: (text: string, language: string) => void;
  /** Stops now and drops the queue (barge-in, hangup). */
  stop: () => void;
}

export const localSpeech: LocalSpeech = {
  isAvailable: () => load() !== null,
  speak: (text, language) => {
    const mod = load();
    if (!mod || !text.trim()) {
      return;
    }
    try {
      mod.speak(text, { language, rate: 1.0 });
    } catch {
      // A missing system voice must never break the call; captions remain.
    }
  },
  stop: () => {
    try {
      void load()?.stop();
    } catch {
      // ignore
    }
  },
};
