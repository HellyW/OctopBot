import type { ChatTurn } from '../turn-reducer';
import { latestReply, voicePhase, voiceReply, voiceTranscript } from '../voice-turn';

const user = (id: string, text: string): ChatTurn => ({ kind: 'user', id, text });
const answer = (id: string, text: string): ChatTurn => ({ kind: 'assistant', id, text });

describe('voicePhase', () => {
  const none = { listening: false, transcribing: false, thinking: false, speaking: false };

  it('is idle with nothing going on', () => {
    expect(voicePhase(none)).toBe('idle');
  });

  it('puts listening first, then transcribing, speaking, thinking', () => {
    expect(voicePhase({ ...none, listening: true, transcribing: true })).toBe('listening');
    expect(voicePhase({ ...none, transcribing: true, thinking: true })).toBe('transcribing');
    expect(voicePhase({ ...none, speaking: true, thinking: true })).toBe('speaking');
    expect(voicePhase({ ...none, thinking: true })).toBe('thinking');
  });
});

describe('voiceReply', () => {
  it('waits while the turn is running', () => {
    expect(voiceReply([user('u1', 'hi')], 'hi', true)).toEqual({ status: 'waiting' });
  });

  it('waits until the sent turn is in the list', () => {
    expect(voiceReply([user('u0', 'earlier'), answer('a0', 'old')], 'hi', false)).toEqual({
      status: 'waiting',
    });
  });

  it('returns the answer to the latest matching user turn', () => {
    const turns = [
      user('u1', 'hi'),
      answer('a1', 'first answer'),
      user('u2', 'hi'),
      answer('a2', 'second answer'),
    ];
    expect(voiceReply(turns, 'hi', false)).toEqual({
      status: 'reply',
      id: 'a2',
      text: 'second answer',
    });
  });

  it('joins an answer split around a tool run', () => {
    const turns: ChatTurn[] = [
      user('u1', 'weather?'),
      answer('a1', 'Checking. '),
      answer('a2', ''),
      answer('a3', 'It is sunny.'),
    ];
    expect(voiceReply(turns, 'weather?', false)).toEqual({
      status: 'reply',
      id: 'a3',
      text: 'Checking.\n\nIt is sunny.',
    });
  });

  it('reports an error notice', () => {
    const turns: ChatTurn[] = [user('u1', 'hi'), { kind: 'error', id: 'e1', text: 'Failed' }];
    expect(voiceReply(turns, 'hi', false)).toEqual({ status: 'failed', text: 'Failed' });
  });

  it('is empty when the turn ended without text', () => {
    expect(voiceReply([user('u1', 'hi')], 'hi', false)).toEqual({ status: 'empty' });
  });
});

describe('voiceTranscript', () => {
  it('lists user and answer text since the session began', () => {
    const turns: ChatTurn[] = [
      user('u0', 'before'),
      answer('a0', 'old'),
      user('u1', ' hi '),
      answer('a1', ''),
      { kind: 'error', id: 'e1', text: 'oops' },
      answer('a2', 'hello'),
    ];
    expect(voiceTranscript(turns, 2)).toEqual([
      { id: 'u1', speaker: 'user', text: 'hi' },
      { id: 'a2', speaker: 'assistant', text: 'hello' },
    ]);
  });

  it('treats a negative start as the beginning', () => {
    expect(voiceTranscript([user('u1', 'hi')], -3)).toHaveLength(1);
  });
});

describe('latestReply', () => {
  it('joins the answers after the latest user turn and keeps the last id', () => {
    const turns = [
      user('u1', 'old'),
      answer('a1', 'earlier'),
      user('u2', 'new'),
      answer('a2', 'first part'),
      answer('a3', ' second part '),
    ];
    expect(latestReply(turns)).toEqual({ id: 'a3', text: 'first part\n\nsecond part' });
  });

  it('is null when the latest turn has no text to read', () => {
    expect(latestReply([user('u1', 'hi')])).toBeNull();
    expect(latestReply([user('u1', 'hi'), answer('a1', '  ')])).toBeNull();
    expect(latestReply([])).toBeNull();
  });
});
