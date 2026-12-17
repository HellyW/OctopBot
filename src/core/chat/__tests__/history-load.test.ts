import {
  HISTORY_RETRY_MAX_ATTEMPTS,
  historyRetryDelay,
  hitlFromHistory,
  hitlSyncNeeded,
  normalizeHistoryPage,
} from '../history-load';
import { emptyProcessCounts } from '../process-counts';
import { initialChatTurnState, reduceChatTurn, type ChatTurn } from '../turn-reducer';

const titles = { hitlTitle: 'Needs approval', hitlQuestionTitle: 'Needs an answer' };

describe('normalizeHistoryPage', () => {
  it('resolves a ready page', () => {
    const snapshot = normalizeHistoryPage({
      thread_id: 't-1',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      has_more: true,
      limit: 50,
      offset: 0,
      next_cursor: null,
      history_loading: false,
      history_retry_after_ms: 0,
      turn_active: true,
      hitl_pending: null,
    });
    expect(snapshot).toEqual({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      hasMore: true,
      limit: 50,
      loading: false,
      retryAfterMs: 1500,
      turnActive: true,
      hitlPending: null,
    });
  });

  it('reads a still-projecting page and its retry hint', () => {
    const snapshot = normalizeHistoryPage({
      thread_id: 't-1',
      messages: [],
      history_loading: true,
      history_retry_after_ms: 2000,
    });
    expect(snapshot.loading).toBe(true);
    expect(snapshot.retryAfterMs).toBe(2000);
    expect(snapshot.messages).toEqual([]);
    expect(snapshot.turnActive).toBe(false);
  });

  it('keeps an answerable pause and drops a legacy boolean flag', () => {
    const withPause = normalizeHistoryPage({
      hitl_pending: {
        pending_id: 'p-1',
        action_requests: [{ name: 'bash', args: { command: 'ls' } }],
        review_configs: [{ action_name: 'bash', allowed_decisions: ['approve', 'reject'] }],
      },
    });
    expect(withPause.hitlPending?.pending_id).toBe('p-1');
    expect(withPause.hitlPending?.action_requests).toHaveLength(1);

    const legacy = normalizeHistoryPage({ hitl_pending: true } as unknown as Parameters<
      typeof normalizeHistoryPage
    >[0]);
    expect(legacy.hitlPending).toBeNull();

    const noId = normalizeHistoryPage({
      hitl_pending: { pending_id: '' },
    });
    expect(noId.hitlPending).toBeNull();
  });
});

describe('historyRetryDelay', () => {
  const loading = normalizeHistoryPage({ history_loading: true, history_retry_after_ms: 1500 });

  it('stops once the page is ready', () => {
    expect(historyRetryDelay(normalizeHistoryPage({ history_loading: false }), 0)).toBeNull();
  });

  it('waits for the server hint while loading', () => {
    expect(historyRetryDelay(loading, 0)).toBe(1500);
  });

  it('clamps the hint', () => {
    expect(
      historyRetryDelay(
        normalizeHistoryPage({ history_loading: true, history_retry_after_ms: 10 }),
        0,
      ),
    ).toBe(500);
    expect(
      historyRetryDelay(
        normalizeHistoryPage({ history_loading: true, history_retry_after_ms: 60_000 }),
        0,
      ),
    ).toBe(5000);
  });

  it('gives up after the attempt budget', () => {
    expect(historyRetryDelay(loading, HISTORY_RETRY_MAX_ATTEMPTS - 1)).toBe(1500);
    expect(historyRetryDelay(loading, HISTORY_RETRY_MAX_ATTEMPTS)).toBeNull();
  });
});

describe('hitlFromHistory', () => {
  it('returns null without a pause', () => {
    expect(hitlFromHistory(null, titles)).toBeNull();
  });

  it('builds a question card from ask_user_question', () => {
    const hitl = hitlFromHistory(
      {
        pending_id: 'p-q',
        action_requests: [
          {
            name: 'ask_user_question',
            args: {
              questions: [{ question: 'Which city?', options: [{ label: 'Paris' }] }],
            },
          },
        ],
        review_configs: [{ action_name: 'ask_user_question', allowed_decisions: ['respond'] }],
      },
      titles,
    );
    expect(hitl).toMatchObject({
      pendingId: 'p-q',
      summary: 'Which city?',
      actionType: 'question',
      allowedDecisions: ['respond'],
      actions: [{ name: 'ask_user_question', allowedDecisions: ['respond'] }],
    });
    expect(hitl?.questions?.[0].options).toEqual([{ label: 'Paris' }]);
  });

  it('builds an approval card with one action per request', () => {
    const hitl = hitlFromHistory(
      {
        pending_id: 'p-a',
        action_requests: [{ name: 'bash' }, { name: 'write_file' }],
        review_configs: [],
      },
      titles,
    );
    expect(hitl).toMatchObject({
      pendingId: 'p-a',
      summary: 'Needs approval',
      actionType: 'approval',
    });
    expect(hitl?.actions?.map(a => a.name)).toEqual(['bash', 'write_file']);
  });
});

describe('historyLoaded with server state', () => {
  const ready = () =>
    reduceChatTurn(initialChatTurnState(), { type: 'threadReady', threadId: 't' });

  it('restores the pending card and keeps the composer locked', () => {
    const hitl = hitlFromHistory(
      { pending_id: 'p-1', action_requests: [{ name: 'bash' }], review_configs: [] },
      titles,
    );
    const state = reduceChatTurn(ready(), {
      type: 'historyLoaded',
      threadId: 't',
      turns: [{ kind: 'user', id: 'hist-0', text: 'run it' }],
      hitl,
    });
    expect(state.hitl?.pendingId).toBe('p-1');
    expect(state.busy).toBe(true);
    expect(state.streaming).toBe(false);
    const last = state.turns[state.turns.length - 1];
    expect(last).toMatchObject({ kind: 'hitl', pendingId: 'p-1', actionType: 'approval' });
    // The restored card answers through the normal path.
    const decided = reduceChatTurn(state, { type: 'hitlDecide' });
    expect(decided.hitl).toBeNull();
    expect(decided.turns.some(t => t.kind === 'hitl')).toBe(false);
  });

  it('does not duplicate a card already drawn for the same pause', () => {
    const hitl = hitlFromHistory({ pending_id: 'p-1' }, titles);
    let state = reduceChatTurn(ready(), {
      type: 'historyLoaded',
      threadId: 't',
      turns: [],
      hitl,
    });
    state = reduceChatTurn(state, { type: 'historyLoaded', threadId: 't', turns: [], hitl });
    expect(state.turns.filter(t => t.kind === 'hitl')).toHaveLength(1);
  });

  it('shows a turn still running server-side as replying', () => {
    let state = reduceChatTurn(ready(), {
      type: 'historyLoaded',
      threadId: 't',
      turns: [{ kind: 'user', id: 'hist-0', text: 'long job' }],
      turnActive: true,
    });
    expect(state.streaming).toBe(true);
    expect(state.busy).toBe(true);
    // The subscribe reply says it already finished.
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'turn_status', thread_id: 't', active: false },
      defaults: { hitlTitle: 'HITL', sendFailed: 'failed' },
    });
    expect(state.streaming).toBe(false);
    expect(state.busy).toBe(false);
  });

  it('leaves an idle thread unlocked', () => {
    const state = reduceChatTurn(ready(), {
      type: 'historyLoaded',
      threadId: 't',
      turns: [{ kind: 'user', id: 'hist-0', text: 'done' }],
      turnActive: false,
      hitl: null,
    });
    expect(state.streaming).toBe(false);
    expect(state.busy).toBe(false);
  });
});

describe('reopening a thread while a reply is running', () => {
  const defaults = { hitlTitle: 'HITL', sendFailed: 'failed' };
  const previous: ChatTurn[] = [
    { kind: 'user', id: 'hist-0', text: 'first question' },
    { kind: 'assistant', id: 'hist-1', text: 'first answer' },
  ];
  const reopened = () =>
    reduceChatTurn(reduceChatTurn(initialChatTurnState(), { type: 'threadReady', threadId: 't' }), {
      type: 'historyLoaded',
      threadId: 't',
      turns: previous,
      trace: [{ kind: 'thinking', text: 'old trace' }],
      process: { ...emptyProcessCounts(), tools: 3, thinking: 1 },
      turnActive: true,
    });

  it('streams the running reply into its own turn, not the previous answer', () => {
    let state = reopened();
    const last = state.turns[state.turns.length - 1];
    expect(last).toMatchObject({ kind: 'assistant', text: '' });
    expect(state.resumed).toEqual({ turnId: last.id, ended: false });
    expect(state.trace).toEqual([]);
    state = reduceChatTurn(state, { type: 'flushTokens', delta: 'second answer' });
    expect(state.turns).toHaveLength(3);
    expect(state.turns[1]).toEqual(previous[1]);
    expect(state.turns[2]).toMatchObject({ id: last.id, text: 'second answer' });
  });

  it('attaches the running reply trace to its own turn', () => {
    const state = reduceChatTurn(reopened(), {
      type: 'frame',
      frame: { type: 'reasoning', thread_id: 't', content: 'thinking' },
      defaults,
    });
    expect(state.turns[1]).toEqual(previous[1]);
    const last = state.turns[2];
    expect(last.kind === 'assistant' ? last.process?.thinking : undefined).toBe(1);
  });

  it('marks the resumed reply ended and swaps in the reloaded history', () => {
    let state = reduceChatTurn(reopened(), { type: 'flushTokens', delta: 'second answer' });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'turn.ended', thread_id: 't' },
      defaults,
    });
    expect(state.resumed?.ended).toBe(true);
    expect(state.busy).toBe(false);
    const reloaded: ChatTurn[] = [
      ...previous,
      { kind: 'user', id: 'hist-2', text: 'second question' },
      { kind: 'assistant', id: 'hist-3', text: 'second answer, stored' },
    ];
    state = reduceChatTurn(state, {
      type: 'historyLoaded',
      threadId: 't',
      turns: reloaded,
      turnActive: false,
    });
    expect(state.turns).toEqual(reloaded);
    expect(state.resumed).toBeNull();
  });

  it('treats a subscribe reply of "inactive" as the end of the resumed reply', () => {
    const state = reduceChatTurn(reopened(), {
      type: 'frame',
      frame: { type: 'turn_status', thread_id: 't', active: false },
      defaults,
    });
    expect(state.resumed?.ended).toBe(true);
    expect(state.streaming).toBe(false);
  });

  it('keeps the placeholder and its text when history is read again mid-reply', () => {
    let state = reduceChatTurn(reopened(), { type: 'flushTokens', delta: 'partial' });
    const { resumed } = state;
    state = reduceChatTurn(state, {
      type: 'historyLoaded',
      threadId: 't',
      turns: previous,
      turnActive: true,
    });
    expect(state.turns).toHaveLength(3);
    expect(state.turns[2]).toMatchObject({ kind: 'assistant', text: 'partial' });
    expect(state.resumed).toEqual(resumed);
    expect(state.streaming).toBe(true);
  });

  it('adds no placeholder for a paused turn or an idle thread', () => {
    const ready = reduceChatTurn(initialChatTurnState(), { type: 'threadReady', threadId: 't' });
    const paused = reduceChatTurn(ready, {
      type: 'historyLoaded',
      threadId: 't',
      turns: previous,
      hitl: hitlFromHistory({ pending_id: 'p-1' }, titles),
      turnActive: true,
    });
    expect(paused.resumed).toBeNull();
    expect(paused.turns.filter(t => t.kind === 'assistant')).toHaveLength(1);
    const idle = reduceChatTurn(ready, { type: 'historyLoaded', threadId: 't', turns: previous });
    expect(idle.turns).toEqual(previous);
    expect(idle.resumed).toBeNull();
  });

  it('adds no placeholder while a turn sent from this screen is streaming', () => {
    let state = reduceChatTurn(initialChatTurnState(), { type: 'threadReady', threadId: 't' });
    state = reduceChatTurn(state, { type: 'userSend', text: 'go' });
    state = reduceChatTurn(state, {
      type: 'historyLoaded',
      threadId: 't',
      turns: previous,
      turnActive: true,
    });
    expect(state.resumed).toBeNull();
    expect(state.turns[state.turns.length - 1]).toMatchObject({ kind: 'user', text: 'go' });
  });
});

describe('hitlSyncNeeded', () => {
  it('asks for a history re-read when a pause is reported without a card', () => {
    // The subscribe baseline after a reconnect that missed `hitl_required`.
    expect(hitlSyncNeeded({ type: 'turn.resumed', phase: 'hitl_paused' }, false)).toBe(true);
    expect(hitlSyncNeeded({ type: 'done', hitl_paused: true }, false)).toBe(true);
    expect(hitlSyncNeeded({ type: 'turn.ended', hitl_paused: true }, false)).toBe(true);
  });

  it('stays quiet when the card is already on screen', () => {
    expect(hitlSyncNeeded({ type: 'turn.resumed', phase: 'hitl_paused' }, true)).toBe(false);
    expect(hitlSyncNeeded({ type: 'done', hitl_paused: true }, true)).toBe(false);
  });

  it('ignores frames that do not report a pause', () => {
    expect(hitlSyncNeeded({ type: 'turn.resumed', phase: 'streaming' }, false)).toBe(false);
    expect(hitlSyncNeeded({ type: 'done' }, false)).toBe(false);
    expect(hitlSyncNeeded({ type: 'done', hitl_paused: false }, false)).toBe(false);
    expect(hitlSyncNeeded({ type: 'token', content: 'hi' }, false)).toBe(false);
    expect(hitlSyncNeeded(null, false)).toBe(false);
    expect(hitlSyncNeeded('hitl_paused', false)).toBe(false);
  });
});
