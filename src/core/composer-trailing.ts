/**
 * Which trailing controls the composer shows.
 *
 * Fork rule (alpha.68): while a task is running, stop must not evict voice
 * dictation or send — continuous conversation means the user can dictate a
 * supplement and send it without first stopping the running task. Stop,
 * mic and send coexist; the voice-mode disc is the only control that
 * yields while streaming (a call would fight the running turn for audio).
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
  const mic = state.voiceSupported;
  return {
    // Stop stays reachable in every streaming state, dictation included.
    stop: state.streaming,
    mic,
    // Send appears once there is something to send; during dictation the
    // mic itself is the active control and send waits for the transcript.
    send: state.composing && !state.voiceBusy,
    voiceMode: state.hasVoiceMode && !state.streaming && !state.composing && !state.voiceBusy,
  };
}
