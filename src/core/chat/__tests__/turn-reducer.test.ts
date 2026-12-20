import {
  endsStopWait,
  initialChatTurnState,
  mergeHistoryTurns,
  parseHitlRequest,
  reduceChatTurn,
  type ChatTurn,
} from '../turn-reducer';
import { hitlFromHistory } from '../history-load';

describe('reduceChatTurn', () => {
  it('ignores frames for a different thread_id', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'threadReady',
      threadId: 't-1',
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'token', content: 'hi', thread_id: 't-other' },
      defaults: { hitlTitle: 'HITL', sendFailed: 'failed' },
    });
    expect(state.streaming).toBe(false);
    expect(state.turns).toHaveLength(0);
  });

  it('accepts frames without thread_id or matching thread_id', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'threadReady',
      threadId: 't-1',
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'turn.started', turn_id: 'u1', seq: 1, phase: 'run', thread_id: 't-1' },
      defaults: { hitlTitle: 'HITL', sendFailed: 'failed' },
    });
    expect(state.streaming).toBe(true);
    expect(state.busy).toBe(true);
  });

  it('marks busy on userSend and clears on terminal done', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'userSend',
      text: 'hello',
    });
    expect(state.busy).toBe(true);
    expect(state.turns[0]).toMatchObject({ kind: 'user', text: 'hello' });
    state = reduceChatTurn(state, {
      type: 'flushTokens',
      delta: 'world',
    });
    expect(state.turns[1]).toMatchObject({ kind: 'assistant', text: 'world' });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'done' },
      defaults: { hitlTitle: 'HITL', sendFailed: 'failed' },
    });
    expect(state.busy).toBe(false);
    expect(state.streaming).toBe(false);
  });

  it('keeps busy after stopRequested until terminal frame', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'userSend',
      text: 'x',
    });
    state = reduceChatTurn(state, { type: 'stopRequested' });
    expect(state.busy).toBe(true);
    expect(state.stopRequested).toBe(true);
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'turn.ended', turn_id: 'u1', failed: null },
      defaults: { hitlTitle: 'HITL', sendFailed: 'failed' },
    });
    expect(state.busy).toBe(false);
    expect(state.stopRequested).toBe(false);
  });

  it('merges history without wiping live assistant text on same thread', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'threadReady',
      threadId: 't-1',
    });
    state = reduceChatTurn(state, {
      type: 'userSend',
      text: 'live',
    });
    state = reduceChatTurn(state, { type: 'flushTokens', delta: 'partial' });
    const history: ChatTurn[] = [
      { kind: 'user', id: 'h-u', text: 'older' },
      { kind: 'assistant', id: 'h-a', text: 'reply' },
    ];
    state = reduceChatTurn(state, {
      type: 'historyLoaded',
      threadId: 't-1',
      turns: history,
    });
    expect(
      state.turns.map(t => (t.kind === 'hitl' ? t.summary : 'text' in t ? t.text : '')),
    ).toEqual(['older', 'reply', 'live', 'partial']);
  });

  it('ignores stale history for another thread', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'threadReady',
      threadId: 't-1',
    });
    state = reduceChatTurn(state, {
      type: 'userSend',
      text: 'keep',
    });
    state = reduceChatTurn(state, {
      type: 'historyLoaded',
      threadId: 't-2',
      turns: [{ kind: 'user', id: 'x', text: 'other' }],
    });
    expect(state.turns).toHaveLength(1);
    expect(state.turns[0]).toMatchObject({ kind: 'user', text: 'keep' });
  });

  it('records HITL with pending_id and drops when missing', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'frame',
      frame: {
        type: 'hitl_required',
        request: { pending_id: 'p-1', message: 'Allow shell?', tool: 'bash' },
      },
      defaults: { hitlTitle: 'Confirm', sendFailed: 'failed' },
    });
    expect(state.hitl).toMatchObject({ pendingId: 'p-1', summary: 'Allow shell?' });
    expect(state.hitl?.calls).toEqual([{ name: 'bash', primary: [], extra: [] }]);
    expect(state.busy).toBe(true);

    state = reduceChatTurn(initialChatTurnState(), {
      type: 'frame',
      frame: {
        type: 'hitl_required',
        request: { pending_id: undefined as unknown as string },
      },
      defaults: { hitlTitle: 'Confirm', sendFailed: 'failed' },
    });
    expect(state.hitl).toBeNull();
  });

  it('honors turn_status.active', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'threadReady',
      threadId: 't-1',
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'turn_status', thread_id: 't-1', active: true },
      defaults: { hitlTitle: 'HITL', sendFailed: 'failed' },
    });
    expect(state.busy).toBe(true);
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'turn_status', thread_id: 't-1', active: false },
      defaults: { hitlTitle: 'HITL', sendFailed: 'failed' },
    });
    expect(state.busy).toBe(false);
  });
});

describe('turn timestamps', () => {
  it('stamps a sent message and a reply with the time their action carried', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'userSend',
      text: 'hi',
      at: 1_000,
    });
    state = reduceChatTurn(state, { type: 'flushTokens', delta: 'Hel', at: 2_000 });
    // Later deltas grow the same reply; it keeps the time its first token came.
    state = reduceChatTurn(state, { type: 'flushTokens', delta: 'lo', at: 9_000 });
    expect(
      state.turns.map(t => (t.kind === 'user' || t.kind === 'assistant' ? t.at : null)),
    ).toEqual([1_000, 2_000]);
  });

  it('stamps a user message echoed by the server', () => {
    const state = reduceChatTurn(initialChatTurnState(), {
      type: 'frame',
      frame: { type: 'user', content: 'from another device' },
      defaults: { hitlTitle: 'HITL', sendFailed: 'failed' },
      at: 5_000,
    });
    expect(state.turns).toEqual([
      expect.objectContaining({ kind: 'user', text: 'from another device', at: 5_000 }),
    ]);
  });
});

describe('mergeHistoryTurns', () => {
  it('appends only unseen live turns', () => {
    const history: ChatTurn[] = [{ kind: 'user', id: '1', text: 'a' }];
    const live: ChatTurn[] = [
      { kind: 'user', id: '1b', text: 'a' },
      { kind: 'assistant', id: '2', text: 'b' },
    ];
    expect(
      mergeHistoryTurns(live, history).map(t =>
        t.kind === 'hitl' ? t.summary : 'text' in t ? t.text : '',
      ),
    ).toEqual(['a', 'b']);
  });

  it('reconciles live main-chat turns against snapshot entries by entry id', () => {
    const history: ChatTurn[] = [
      { kind: 'user', id: 'mc1-u', entryId: 'mc1', text: '问题' },
      {
        kind: 'route',
        id: 'mc1-r',
        entryId: 'mc1',
        agentId: 'coder',
        agentName: '代码专家',
        threadId: 'thr1',
        threadTitle: '修 bug',
        reused: false,
      },
      { kind: 'assistant', id: 'mc1-a', entryId: 'mc1', text: '完整回答' },
    ];
    const live: ChatTurn[] = [
      { kind: 'user', id: 'u9', entryId: 'mc1', text: '问题' },
      {
        kind: 'route',
        id: 'r9',
        entryId: 'mc1',
        agentId: 'coder',
        agentName: '代码专家',
        threadId: 'thr1',
        threadTitle: '修 bug',
        reused: false,
      },
      { kind: 'assistant', id: 'a9', text: '完整' },
    ];
    expect(mergeHistoryTurns(live, history).map(t => t.id)).toEqual(['mc1-u', 'mc1-r', 'mc1-a']);
  });

  it('never swallows a just-sent bubble whose text repeats an earlier one', () => {
    // Regression: sending "继续" a second time, then a historyLoaded
    // from the previous exchange settling, content-deduped the new
    // bubble away — the message vanished from the conversation.
    const history: ChatTurn[] = [
      { kind: 'user', id: 'mc1-u', entryId: 'mc1', text: '继续' },
      { kind: 'assistant', id: 'mc1-a', entryId: 'mc1', text: '好的' },
    ];
    const live: ChatTurn[] = [
      { kind: 'user', id: 'mc1-u', entryId: 'mc1', text: '继续' },
      { kind: 'assistant', id: 'mc1-a', entryId: 'mc1', text: '好的' },
      { kind: 'user', id: 'u10', entryId: 'mc2', text: '继续' },
    ];
    expect(mergeHistoryTurns(live, history).map(t => t.id)).toEqual(['mc1-u', 'mc1-a', 'u10']);
  });
});

describe('endsStopWait', () => {
  it('matches every frame type that clears stopRequested in the reducer', () => {
    const terminal: Record<string, unknown>[] = [
      { type: 'turn.started', thread_id: 't-1' },
      { type: 'turn.resumed', thread_id: 't-1' },
      { type: 'turn.ended', thread_id: 't-1' },
      { type: 'done', thread_id: 't-1' },
      { type: 'error', thread_id: 't-1' },
      { type: 'hitl_required', thread_id: 't-1' },
      { type: 'turn_status', thread_id: 't-1', active: false },
      { type: 'turn_status', thread_id: 't-1' },
    ];
    for (const frame of terminal) {
      expect(endsStopWait(frame as never)).toBe(true);
    }
  });

  it('does not match streaming or non-terminal frames', () => {
    const nonTerminal: Record<string, unknown>[] = [
      { type: 'turn_status', thread_id: 't-1', active: true },
      { type: 'token', thread_id: 't-1', content: 'x' },
      { type: 'reasoning', thread_id: 't-1', content: 'x' },
    ];
    for (const frame of nonTerminal) {
      expect(endsStopWait(frame as never)).toBe(false);
    }
  });
});

describe('device tool approval turns', () => {
  it('renders an inline hitl card carrying the device call', () => {
    const state = reduceChatTurn(initialChatTurnState(), {
      type: 'deviceToolCall',
      callId: 'c-1',
      name: 'calendar.create_event',
      input: { title: 'X' },
      summary: 'Create event X',
    });
    expect(state.busy).toBe(true);
    expect(state.hitl?.deviceCall).toEqual({
      callId: 'c-1',
      name: 'calendar.create_event',
      input: { title: 'X' },
    });
    expect(state.turns.at(-1)).toMatchObject({ kind: 'hitl', pendingId: 'c-1' });
  });

  it('hitlDecide clears the inline card after the decision', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'deviceToolCall',
      callId: 'c-1',
      name: 'phone.dial',
      input: { number: '123' },
      summary: 'Dial 123',
    });
    state = reduceChatTurn(state, { type: 'hitlDecide' });
    expect(state.hitl).toBeNull();
    expect(state.turns.filter(t => t.kind === 'hitl')).toHaveLength(0);
  });
});

/** A pause that only asks a question — the `ask_user_question` action. */
const askPause = (questions: unknown, extra: Record<string, unknown> = {}) =>
  ({
    pending_id: 'p-1',
    action_requests: [{ name: 'ask_user_question', args: { questions } }],
    review_configs: [{ action_name: 'ask_user_question', allowed_decisions: ['respond'] }],
    ...extra,
  }) as never;

const askFrame = (questions: unknown) =>
  ({
    type: 'hitl_required',
    thread_id: 't-1',
    request: {
      pending_id: 'p-1',
      action_requests: [{ name: 'ask_user_question', args: { questions } }],
      review_configs: [{ action_name: 'ask_user_question', allowed_decisions: ['respond'] }],
    },
  }) as never;

describe('interactive HITL question cards', () => {
  it('parses an ask_user_question pause into a question card', () => {
    const parsed = parseHitlRequest(
      askPause([
        {
          question: 'Which database?',
          header: 'Database',
          options: [{ label: 'Postgres', description: 'Relational' }, { label: 'SQLite' }],
        },
      ]),
      'Confirmation needed',
      'Response needed',
    );
    expect(parsed.actionType).toBe('question');
    expect(parsed.questions).toHaveLength(1);
    expect(parsed.questions?.[0]).toMatchObject({
      question: 'Which database?',
      header: 'Database',
      multiSelect: false,
    });
    expect(parsed.questions?.[0]?.options?.map(o => o.label)).toEqual(['Postgres', 'SQLite']);
    expect(parsed.allowedDecisions).toEqual(['respond']);
    expect(parsed.actions).toEqual([{ name: 'ask_user_question', allowedDecisions: ['respond'] }]);
  });

  it('parses questions the model emitted as a JSON string', () => {
    const parsed = parseHitlRequest(
      askPause(JSON.stringify([{ question: 'Ship it?', options: [{ label: 'Yes' }] }])),
      'Confirmation needed',
    );
    expect(parsed.actionType).toBe('question');
    expect(parsed.questions?.[0]?.question).toBe('Ship it?');
    expect(parsed.questions?.[0]?.options).toEqual([{ label: 'Yes' }]);
  });

  it('keeps every question of a multi-question call', () => {
    const parsed = parseHitlRequest(
      askPause([
        { question: 'First?', options: [{ label: 'a' }] },
        { question: 'Second?', options: [{ label: 'b' }], multi_select: true },
      ]),
      'Confirmation needed',
    );
    expect(parsed.questions).toHaveLength(2);
    expect(parsed.questions?.[0]?.multiSelect).toBe(false);
    expect(parsed.questions?.[1]).toMatchObject({ question: 'Second?', multiSelect: true });
  });

  it('falls back to an approval card for an ordinary tool', () => {
    const parsed = parseHitlRequest(
      {
        pending_id: 'p-2',
        action_requests: [{ name: 'write_file', args: { path: '/tmp/x' } }],
        review_configs: [{ action_name: 'write_file', allowed_decisions: ['approve', 'reject'] }],
        message: 'Write the file?',
      },
      'Confirmation needed',
    );
    expect(parsed.actionType).toBe('approval');
    expect(parsed.allowedDecisions).toEqual(['approve', 'reject']);
    expect(parsed.actions).toHaveLength(1);
    expect(parsed.summary).toBe('Write the file?');
    expect(parsed.calls).toEqual([
      {
        name: 'write_file',
        actionIndex: 0,
        primary: [{ key: 'path', value: '/tmp/x' }],
        extra: [],
      },
    ]);
  });

  it('never uses the machine args dump as the card headline', () => {
    const parsed = parseHitlRequest(
      {
        pending_id: 'p-4',
        description: 'Tool execution requires approval\n\nTool: execute\nArgs: {"command": "ls"}',
        action_requests: [
          {
            name: 'execute',
            args: { command: 'ls' },
            description:
              'Tool execution requires approval\n\nTool: execute\nArgs: {"command": "ls"}',
          },
        ],
      },
      'Confirmation needed',
    );
    expect(parsed.summary).toBe('Confirmation needed');
    expect(parsed.calls[0]).toMatchObject({ name: 'execute', description: undefined });
    expect(parsed.calls[0]?.primary).toEqual([{ key: 'command', value: 'ls' }]);
  });

  it('keeps one action spec per action request so every one gets a decision', () => {
    const parsed = parseHitlRequest(
      {
        pending_id: 'p-3',
        action_requests: [
          { name: 'execute', args: {} },
          {
            name: 'ask_user_question',
            args: { questions: [{ question: 'Q?', options: [{ label: 'a' }] }] },
          },
        ],
        review_configs: [
          { action_name: 'execute', allowed_decisions: ['approve', 'reject'] },
          { action_name: 'ask_user_question', allowed_decisions: ['respond'] },
        ],
      },
      'Confirmation needed',
    );
    expect(parsed.actions.map(a => a.name)).toEqual(['execute', 'ask_user_question']);
  });

  it('records the question card on the pending pause', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'threadReady',
      threadId: 't-1',
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: askFrame([{ question: 'Ship it?', options: [{ label: 'Yes' }] }]),
      defaults: {
        hitlTitle: 'Confirmation needed',
        hitlQuestionTitle: 'Response needed',
        sendFailed: 'failed',
      },
    });
    expect(state.hitl?.actionType).toBe('question');
    expect(state.hitl?.questions?.[0]?.question).toBe('Ship it?');
    expect(state.turns.at(-1)).toMatchObject({ kind: 'hitl', pendingId: 'p-1' });
  });

  it('adds the optimistic answer turn on hitlDecide', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'threadReady',
      threadId: 't-1',
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: askFrame([{ question: 'Ship it?', options: [{ label: 'Yes' }] }]),
      defaults: {
        hitlTitle: 'Confirmation needed',
        hitlQuestionTitle: 'Response needed',
        sendFailed: 'failed',
      },
    });
    state = reduceChatTurn(state, { type: 'hitlDecide', userMessage: 'Yes' });
    expect(state.hitl).toBeNull();
    expect(state.turns.at(-1)).toMatchObject({ kind: 'user', text: 'Yes' });
  });

  it('restores the pending, shows an error, and drops the answer when the resume fails', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'threadReady',
      threadId: 't-1',
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: askFrame([{ question: 'Ship it?', options: [{ label: 'Yes' }] }]),
      defaults: {
        hitlTitle: 'Confirmation needed',
        hitlQuestionTitle: 'Response needed',
        sendFailed: 'failed',
      },
    });
    const pending = state.hitl;
    state = reduceChatTurn(state, { type: 'hitlDecide', userMessage: 'Yes' });
    state = reduceChatTurn(state, {
      type: 'hitlFailed',
      message: 'network down',
      restore: pending,
    });
    expect(state.hitl?.pendingId).toBe('p-1');
    expect(state.busy).toBe(true);
    expect(state.turns.some(t => t.kind === 'user' && t.text === 'Yes')).toBe(false);
    expect(state.turns.filter(t => t.kind === 'error')).toHaveLength(1);
    expect(state.turns.at(-2)).toMatchObject({ kind: 'error', text: 'network down' });
    expect(state.turns.at(-1)).toMatchObject({
      kind: 'hitl',
      pendingId: 'p-1',
      actionType: 'question',
    });
  });

  it('clears the previous retry error and restored card when retrying hitlDecide', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'threadReady',
      threadId: 't-1',
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: askFrame([{ question: 'Ship it?', options: [{ label: 'Yes' }] }]),
      defaults: {
        hitlTitle: 'Confirmation needed',
        hitlQuestionTitle: 'Response needed',
        sendFailed: 'failed',
      },
    });
    const pending = state.hitl;
    state = reduceChatTurn(state, { type: 'hitlDecide', userMessage: 'Yes' });
    state = reduceChatTurn(state, {
      type: 'hitlFailed',
      message: 'network down',
      restore: pending,
    });
    state = reduceChatTurn(state, { type: 'hitlDecide', userMessage: 'Yes' });
    expect(state.hitl).toBeNull();
    expect(state.turns.filter(t => t.kind === 'hitl')).toHaveLength(0);
    expect(state.turns.filter(t => t.kind === 'error')).toHaveLength(0);
    expect(state.turns.at(-1)).toMatchObject({ kind: 'user', text: 'Yes' });
  });

  it('appends an error and clears busy when hitlFailed has no restore', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'threadReady',
      threadId: 't-1',
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: askFrame([{ question: 'Ship it?', options: [{ label: 'Yes' }] }]),
      defaults: {
        hitlTitle: 'Confirmation needed',
        hitlQuestionTitle: 'Response needed',
        sendFailed: 'failed',
      },
    });
    state = reduceChatTurn(state, { type: 'hitlDecide', userMessage: 'Yes' });
    state = reduceChatTurn(state, { type: 'hitlFailed', message: 'aborted' });
    expect(state.hitl).toBeNull();
    expect(state.busy).toBe(false);
    expect(state.turns.at(-1)).toMatchObject({ kind: 'error', text: 'aborted' });
  });

  it('clears optimisticUserId on terminal frames so later failures cannot drop committed answers', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'threadReady',
      threadId: 't-1',
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: askFrame([{ question: 'Ship it?', options: [{ label: 'Yes' }] }]),
      defaults: {
        hitlTitle: 'Confirmation needed',
        hitlQuestionTitle: 'Response needed',
        sendFailed: 'failed',
      },
    });
    state = reduceChatTurn(state, { type: 'hitlDecide', userMessage: 'Yes' });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'done', thread_id: 't-1' },
      defaults: {
        hitlTitle: 'Confirmation needed',
        hitlQuestionTitle: 'Response needed',
        sendFailed: 'failed',
      },
    });
    expect(state.optimisticUserId).toBeNull();
    state = reduceChatTurn(state, {
      type: 'hitlFailed',
      message: 'late error',
      restore: null,
    });
    expect(state.turns.some(t => t.kind === 'user' && t.text === 'Yes')).toBe(true);
  });

  it('attaches process summary to the assistant turn and resets counts on next userSend', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'threadReady',
      threadId: 't-1',
    });
    state = reduceChatTurn(state, { type: 'userSend', text: 'first' });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'reasoning', content: 'thinking 1', thread_id: 't-1' },
      defaults: { hitlTitle: 'HITL', sendFailed: 'failed' },
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'tool_call_chunk', name: 'search', index: 0, args: '', thread_id: 't-1' },
      defaults: { hitlTitle: 'HITL', sendFailed: 'failed' },
    });
    state = reduceChatTurn(state, { type: 'flushTokens', delta: 'hello ' });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'tool_call_chunk', name: 'read_file', index: 1, args: '', thread_id: 't-1' },
      defaults: { hitlTitle: 'HITL', sendFailed: 'failed' },
    });
    const firstAssistant = state.turns.at(-1);
    expect(firstAssistant).toMatchObject({
      kind: 'assistant',
      text: 'hello ',
      process: { tools: 2, thinking: 1 },
    });

    state = reduceChatTurn(state, { type: 'userSend', text: 'second' });
    expect(state.process.tools).toBe(0);
    expect(state.process.thinking).toBe(0);
    expect(state.turns[1]).toMatchObject({
      kind: 'assistant',
      process: { tools: 2, thinking: 1 },
    });
    state = reduceChatTurn(state, { type: 'flushTokens', delta: 'plain reply' });
    expect(state.turns.at(-1)).toMatchObject({
      kind: 'assistant',
      text: 'plain reply',
      process: undefined,
    });
  });

  it('attaches process summary onto a hitl turn when paused before assistant text', () => {
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'threadReady',
      threadId: 't-1',
    });
    state = reduceChatTurn(state, { type: 'userSend', text: 'ask me' });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'reasoning', content: 'deciding', thread_id: 't-1' },
      defaults: { hitlTitle: 'HITL', sendFailed: 'failed' },
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: {
        type: 'tool_call_chunk',
        name: 'ask_user_question',
        index: 0,
        args: '',
        thread_id: 't-1',
      },
      defaults: { hitlTitle: 'HITL', sendFailed: 'failed' },
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: askFrame([{ question: 'Ship it?', options: [{ label: 'Yes' }] }]),
      defaults: {
        hitlTitle: 'Confirmation needed',
        hitlQuestionTitle: 'Response needed',
        sendFailed: 'failed',
      },
    });
    expect(state.turns.at(-1)).toMatchObject({
      kind: 'hitl',
      pendingId: 'p-1',
      process: { tools: 1, thinking: 1 },
    });
    expect(state.hitl?.process).toMatchObject({ tools: 1, thinking: 1 });
  });
});

describe('hitlFromHistory', () => {
  const askRequest = {
    pending_id: 'p-1',
    action_requests: [
      {
        name: 'ask_user_question',
        args: { questions: [{ question: 'Which part first?', options: [{ label: 'Overview' }] }] },
      },
    ],
    review_configs: [{ action_name: 'ask_user_question', allowed_decisions: ['respond'] }],
  };

  it('returns null without a pending id', () => {
    expect(hitlFromHistory(null, { hitlTitle: 'HITL', hitlQuestionTitle: 'HITL' })).toBeNull();
    expect(hitlFromHistory(null, { hitlTitle: 'HITL', hitlQuestionTitle: 'HITL' })).toBeNull();
    expect(hitlFromHistory(null, { hitlTitle: 'HITL', hitlQuestionTitle: 'HITL' })).toBeNull();
  });

  it('parses an open question pause', () => {
    const pending = hitlFromHistory(askRequest, { hitlTitle: 'HITL', hitlQuestionTitle: 'Answer' });
    expect(pending?.pendingId).toBe('p-1');
    expect(pending?.actionType).toBe('question');
    expect(pending?.questions?.[0]?.question).toBe('Which part first?');
    expect(pending?.actions).toEqual([
      { name: 'ask_user_question', allowedDecisions: ['respond'] },
    ]);
  });

  it('puts the card back when history reports an open pause', () => {
    const hitl = hitlFromHistory(askRequest, { hitlTitle: 'HITL', hitlQuestionTitle: 'Answer' });
    const state = reduceChatTurn(initialChatTurnState(), {
      type: 'historyLoaded',
      threadId: 't-1',
      turns: [{ kind: 'user', id: 'hist-0', text: 'go' }],
      hitl,
    });
    expect(state.hitl?.pendingId).toBe('p-1');
    expect(state.busy).toBe(true);
    const card = state.turns[state.turns.length - 1];
    expect(card.kind).toBe('hitl');
    expect(card.kind === 'hitl' && card.pendingId).toBe('p-1');
    expect(state.turns.filter(t => t.kind === 'hitl')).toHaveLength(1);
  });

  it('keeps the card through the hitl_paused subscribe baseline', () => {
    const hitl = hitlFromHistory(askRequest, { hitlTitle: 'HITL', hitlQuestionTitle: 'Answer' });
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'historyLoaded',
      threadId: 't-1',
      turns: [{ kind: 'user', id: 'hist-0', text: 'go' }],
      hitl,
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: {
        type: 'turn.resumed',
        turn_id: 'u1',
        seq: 3,
        phase: 'hitl_paused',
        thread_id: 't-1',
      },
      defaults: { hitlTitle: 'HITL', sendFailed: 'failed' },
    });
    expect(state.streaming).toBe(false);
    expect(state.busy).toBe(true);
    expect(state.hitl?.pendingId).toBe('p-1');
    expect(state.turns[state.turns.length - 1]?.kind).toBe('hitl');
  });

  it('still clears the card when the turn really resumes', () => {
    const hitl = hitlFromHistory(askRequest, { hitlTitle: 'HITL', hitlQuestionTitle: 'Answer' });
    let state = reduceChatTurn(initialChatTurnState(), {
      type: 'historyLoaded',
      threadId: 't-1',
      turns: [{ kind: 'user', id: 'hist-0', text: 'go' }],
      hitl,
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'turn.resumed', phase: 'between_model_steps', thread_id: 't-1' },
      defaults: { hitlTitle: 'HITL', sendFailed: 'failed' },
    });
    expect(state.streaming).toBe(true);
    expect(state.hitl).toBeNull();
    expect(state.turns.some(t => t.kind === 'hitl')).toBe(false);
  });

  it('adds no card when history has no pause', () => {
    const state = reduceChatTurn(initialChatTurnState(), {
      type: 'historyLoaded',
      threadId: 't-1',
      turns: [{ kind: 'user', id: 'hist-0', text: 'go' }],
      hitl: null,
    });
    expect(state.turns.some(t => t.kind === 'hitl')).toBe(false);
    expect(state.busy).toBe(false);
  });
});

describe('knowledge citations', () => {
  const defaults = { hitlTitle: 'HITL', sendFailed: 'failed' };
  const search = (rows: unknown[]) => ({
    type: 'tool_result',
    node: 'tools',
    messages: [
      {
        type: 'tool',
        name: 'search_knowledge',
        tool_call_id: 'c1',
        content: `passages\n\n<!--octop-kb-citations:${JSON.stringify(rows)}-->`,
      },
    ],
  });
  const docA = { kb_id: 'kb1', kb_name: 'KB', doc_id: 'd1', filename: 'a.md' };
  const docB = { kb_id: 'kb1', kb_name: 'KB', doc_id: 'd2', filename: 'b.md' };

  it('carries citations from tool results onto the answer that follows', () => {
    let state = reduceChatTurn(initialChatTurnState(), { type: 'userSend', text: 'q' });
    state = reduceChatTurn(state, { type: 'frame', frame: search([docA]), defaults });
    state = reduceChatTurn(state, { type: 'frame', frame: search([docA, docB]), defaults });
    state = reduceChatTurn(state, { type: 'flushTokens', delta: 'answer' });
    const answer = state.turns[1];
    expect(answer.kind === 'assistant' && answer.citations?.map(c => c.docId)).toEqual([
      'd1',
      'd2',
    ]);
  });

  it('adds citations to an answer already on screen', () => {
    let state = reduceChatTurn(initialChatTurnState(), { type: 'userSend', text: 'q' });
    state = reduceChatTurn(state, { type: 'flushTokens', delta: 'Searching. ' });
    const before = state.turns;
    state = reduceChatTurn(state, { type: 'frame', frame: search([docA]), defaults });
    expect(state.turns).not.toBe(before);
    const answer = state.turns[1];
    expect(answer.kind === 'assistant' && answer.citations?.map(c => c.docId)).toEqual(['d1']);
    // A repeat of the same document leaves the rows untouched.
    const settled = state.turns;
    state = reduceChatTurn(state, { type: 'frame', frame: search([docA]), defaults });
    expect(state.turns).toBe(settled);
  });

  it('starts each turn without the previous turn’s citations', () => {
    let state = reduceChatTurn(initialChatTurnState(), { type: 'userSend', text: 'q1' });
    state = reduceChatTurn(state, { type: 'frame', frame: search([docA]), defaults });
    state = reduceChatTurn(state, { type: 'flushTokens', delta: 'a1' });
    state = reduceChatTurn(state, { type: 'frame', frame: { type: 'done' }, defaults });
    state = reduceChatTurn(state, { type: 'userSend', text: 'q2' });
    expect(state.citations).toEqual([]);
    state = reduceChatTurn(state, { type: 'flushTokens', delta: 'a2' });
    const second = state.turns[3];
    expect(second.kind === 'assistant' && second.citations).toBeUndefined();
    const first = state.turns[1];
    expect(first.kind === 'assistant' && first.citations?.length).toBe(1);
  });

  it('ignores tool results without a marker', () => {
    const state = reduceChatTurn(initialChatTurnState(), { type: 'userSend', text: 'q' });
    const next = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'tool_result', name: 'shell', id: 'c', output: 'ok' },
      defaults,
    });
    expect(next.turns).toBe(state.turns);
    expect(next.citations).toBe(state.citations);
  });
});

describe('tool call details', () => {
  const defaults = { hitlTitle: 'HITL', sendFailed: 'failed' };
  const chunk = (fields: Record<string, unknown>) => ({
    type: 'tool_call_chunk',
    index: 0,
    name: '',
    args: '',
    ...fields,
  });
  const result = (id: string, content: string) => ({
    type: 'tool_result',
    node: 'tools',
    messages: [{ type: 'tool', name: 'shell', tool_call_id: id, content, status: 'success' }],
  });

  it('records arguments, output and duration of a live call', () => {
    let state = reduceChatTurn(initialChatTurnState(), { type: 'userSend', text: 'q' });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: chunk({ id: 'c1', name: 'shell', display_name: 'Shell', args: '{"command"' }),
      defaults,
      receivedAt: 1000,
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: chunk({ args: ':"ls"}' }),
      defaults,
      receivedAt: 1010,
    });
    expect(state.trace[0]).toMatchObject({ input: '{"command":"ls"}', status: 'running' });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: result('c1', 'a\nb'),
      defaults,
      receivedAt: 1600,
    });
    expect(state.trace[0]).toMatchObject({
      name: 'Shell',
      output: 'a\nb',
      status: 'done',
      durationMs: 600,
    });
    state = reduceChatTurn(state, { type: 'flushTokens', delta: 'answer' });
    const answer = state.turns[1];
    expect(answer.kind === 'assistant' && answer.process?.steps[0]).toMatchObject({
      status: 'done',
    });
  });

  it('updates the answer already on screen when a result lands', () => {
    let state = reduceChatTurn(initialChatTurnState(), { type: 'userSend', text: 'q' });
    state = reduceChatTurn(state, { type: 'flushTokens', delta: 'Checking. ' });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: chunk({ id: 'c1', name: 'shell' }),
      defaults,
    });
    state = reduceChatTurn(state, { type: 'frame', frame: result('c1', 'ok'), defaults });
    const answer = state.turns[1];
    expect(answer.kind === 'assistant' && answer.process?.steps[0]).toMatchObject({
      output: 'ok',
      status: 'done',
    });
  });

  it('marks unanswered calls stopped when the turn ends', () => {
    let state = reduceChatTurn(initialChatTurnState(), { type: 'userSend', text: 'q' });
    state = reduceChatTurn(state, { type: 'flushTokens', delta: 'Checking. ' });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: chunk({ id: 'c1', name: 'shell' }),
      defaults,
    });
    state = reduceChatTurn(state, { type: 'frame', frame: { type: 'done' }, defaults });
    expect(state.trace[0]).toMatchObject({ status: 'stopped' });
    const answer = state.turns[1];
    expect(answer.kind === 'assistant' && answer.process?.steps[0]).toMatchObject({
      status: 'stopped',
    });
  });

  it('keeps a call waiting for approval running', () => {
    let state = reduceChatTurn(initialChatTurnState(), { type: 'userSend', text: 'q' });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: chunk({ id: 'c1', name: 'shell' }),
      defaults,
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'done', hitl_paused: true },
      defaults,
    });
    expect(state.trace[0]).toMatchObject({ status: 'running' });
  });

  it('settles running calls before appending an error row', () => {
    let state = reduceChatTurn(initialChatTurnState(), { type: 'userSend', text: 'q' });
    state = reduceChatTurn(state, { type: 'flushTokens', delta: 'Checking. ' });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: chunk({ id: 'c1', name: 'shell' }),
      defaults,
    });
    state = reduceChatTurn(state, {
      type: 'frame',
      frame: { type: 'error', message: 'boom' },
      defaults,
    });
    const answer = state.turns[1];
    expect(answer.kind === 'assistant' && answer.process?.steps[0]).toMatchObject({
      status: 'stopped',
    });
    expect(state.turns[2]).toMatchObject({ kind: 'error', text: 'boom' });
  });
});

describe('parallel routed tasks (alpha.45)', () => {
  it('streams each task into its own labelled bubble without interleaving', () => {
    let state = initialChatTurnState();
    state = reduceChatTurn(state, { type: 'userSend', entryId: 'e1', text: '任务一', at: 1 });
    state = reduceChatTurn(state, { type: 'userSend', entryId: 'e2', text: '任务二', at: 2 });
    state = reduceChatTurn(state, {
      type: 'routedToken', entryId: 'e2', agentName: '专家乙', delta: '乙先', at: 3,
    });
    state = reduceChatTurn(state, {
      type: 'routedToken', entryId: 'e1', agentName: '专家甲', delta: '甲后', at: 4,
    });
    state = reduceChatTurn(state, {
      type: 'routedToken', entryId: 'e2', agentName: '专家乙', delta: '完成', at: 5,
    });
    const answers = state.turns.filter(turn => turn.kind === 'assistant');
    expect(answers).toHaveLength(2);
    expect(answers[0]).toMatchObject({ entryId: 'e2', agentName: '专家乙', text: '乙先完成' });
    expect(answers[1]).toMatchObject({ entryId: 'e1', agentName: '专家甲', text: '甲后' });
    expect(state.busy).toBe(true);
  });

  it('one task settling or failing keeps the others busy', () => {
    let state = initialChatTurnState();
    state = reduceChatTurn(state, { type: 'userSend', entryId: 'e1', text: '一', at: 1 });
    state = reduceChatTurn(state, {
      type: 'routedSettled', entryId: 'e1', stillBusy: true,
    });
    expect(state.busy).toBe(true);
    state = reduceChatTurn(state, {
      type: 'sendFailed', entryId: 'e2', message: '失败', retryText: '二', stillBusy: true,
    });
    expect(state.busy).toBe(true);
    state = reduceChatTurn(state, {
      type: 'routedSettled', entryId: 'e2', stillBusy: false,
    });
    expect(state.busy).toBe(false);
  });
});
