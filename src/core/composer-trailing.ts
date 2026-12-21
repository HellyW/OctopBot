/**
 * Which trailing controls the composer shows.
 *
 * Fork rules: the composer always carries BOTH voice entries — dictation
 * (mic, left) and voice mode / call (right) — and neither yields to the
 * other or to stop/send. While a task is running, stop must not evict
 * dictation or send either: continuous conversation means the user can
 * dictate a supplement and send it without first stopping the running
 * task. (alpha.69 hid the voice-mode disc while streaming / composing,
 * losing one of the two voice entries; it now stays in every state.)
 */
export interface ComposerTrailingState {
  /** A reply/task is running. */
  streaming: boolean;
  /** The field holds sendable text or attachment chips. */
  composing: boolean;
  /** Dictation is recording or transcribing. */
  voiceBusy: boolean;
  /** Dictation is available on this device. */
  voiceSupported: boolean;
  /** A hands-free voice-mode entry exists. */
  hasVoiceMode: boolean;
}

export interface ComposerTrailingControls {
  stop: boolean;
  mic: boolean;
  send: boolean;
  voiceMode: boolean;
}

export function composerTrailingControls(state: ComposerTrailingState): ComposerTrailingControls {
  return {
    // Stop stays reachable in every streaming state, dictation included.
    stop: state.streaming,
    // Left voice entry: dictation, whenever the device supports it.
    mic: state.voiceSupported,
    // Send appears once there is something to send; during dictation the
    // mic itself is the active control and send waits for the transcript.
    send: state.composing && !state.voiceBusy,
    // Right voice entry: voice mode / call. Never yields — not to
    // streaming, composing or dictation.
    voiceMode: state.hasVoiceMode,
  };
}
