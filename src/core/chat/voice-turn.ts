/**
 * Voice conversation bookkeeping over the thread's turn list. Pure TypeScript.
 *
 * Voice mode sends a transcript as an ordinary user turn and then waits for
 * the thread to finish answering it; these helpers read that answer (or its
 * failure) and the exchange to show, from the same turns the thread renders.
 */
import type { ChatTurn } from './turn-reducer';

export type VoicePhase = 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking';

/** The one state voice mode shows, from the flags that drive it. */
export function voicePhase(flags: {
  listening: boolean;
  transcribing: boolean;
  /** A sent transcript is waiting for its answer, or the thread is mid-turn. */
  thinking: boolean;
  /** The answer is being synthesized or played. */
  speaking: boolean;
}): VoicePhase {
  if (flags.listening) {
    return 'listening';
  }
  if (flags.transcribing) {
    return 'transcribing';
  }
  if (flags.speaking) {
    return 'speaking';
  }
  if (flags.thinking) {
    return 'thinking';
  }
  return 'idle';
}

export type VoiceReply =
  /** The turn is still running (or the sent turn is not in the list yet). */
  | { status: 'waiting' }
  /** The answer to speak; `id` is the last answer turn's id. */
  | { status: 'reply'; id: string; text: string }
  /** The turn ended in an error notice. */
  | { status: 'failed'; text: string }
  /** The turn ended with nothing to say (stopped before any text). */
  | { status: 'empty' };

/**
 * The answer to the latest user turn whose text is `sent`. Answers split
 * across several turns (text, a tool run, more text) are read as one.
 */
export function voiceReply(turns: readonly ChatTurn[], sent: string, busy: boolean): VoiceReply {
  if (busy) {
    return { status: 'waiting' };
  }
  let start = -1;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (turn.kind === 'user' && turn.text === sent) {
      start = index;
      break;
    }
  }
  if (start === -1) {
    return { status: 'waiting' };
  }
  const after = turns.slice(start + 1);
  const answers = after.filter(
    (turn): turn is Extract<ChatTurn, { kind: 'assistant' }> =>
      turn.kind === 'assistant' && turn.text.trim().length > 0,
  );
  if (answers.length > 0) {
    return {
      status: 'reply',
      id: answers[answers.length - 1].id,
      text: answers.map(turn => turn.text.trim()).join('\n\n'),
    };
  }
  const error = after.find(turn => turn.kind === 'error');
  if (error) {
    return { status: 'failed', text: error.text };
  }
  return { status: 'empty' };
}

/**
 * The answer after the latest user turn, for reading a finished reply aloud.
 * Answers split across several turns are read as one; null when there is
 * nothing to say.
 */
export function latestReply(turns: readonly ChatTurn[]): { id: string; text: string } | null {
  let start = -1;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    if (turns[index].kind === 'user') {
      start = index;
      break;
    }
  }
  const answers = turns
    .slice(start + 1)
    .filter(
      (turn): turn is Extract<ChatTurn, { kind: 'assistant' }> =>
        turn.kind === 'assistant' && turn.text.trim().length > 0,
    );
  if (answers.length === 0) {
    return null;
  }
  return {
    id: answers[answers.length - 1].id,
    text: answers.map(turn => turn.text.trim()).join('\n\n'),
  };
}

export interface VoiceLine {
  id: string;
  speaker: 'user' | 'assistant';
  text: string;
}

/** The spoken exchange since voice mode opened: what was said and answered. */
export function voiceTranscript(turns: readonly ChatTurn[], fromIndex: number): VoiceLine[] {
  return turns.slice(Math.max(0, fromIndex)).flatMap((turn): VoiceLine[] => {
    if ((turn.kind === 'user' || turn.kind === 'assistant') && turn.text.trim()) {
      return [{ id: turn.id, speaker: turn.kind, text: turn.text.trim() }];
    }
    return [];
  });
}
