import type { MainChatEntry } from '../main-chat';
import {
  advanceExpertTurnWatch,
  chooseCompleteReply,
  createExpertTurnWatch,
  deriveMainTaskFlags,
  extractStoredAnswer,
  frameBelongsToThread,
  type ExpertTurnWatchState,
} from '../main-chat-task-state';

function entry(status: MainChatEntry['status'], threadId = 't1'): MainChatEntry {
  return {
    id: `e-${status}-${threadId}`,
    at: 1,
    userText: '查一下',
    agentId: threadId ? 'a1' : '',
    agentName: '专家',
    threadId,
    threadTitle: '会话',
    reused: true,
    assistantText: '',
    status,
  };
}

describe('deriveMainTaskFlags (entry status is the only fact)', () => {
  it('idle when every task settled', () => {
    expect(deriveMainTaskFlags([entry('done'), entry('failed')])).toEqual({
      routing: false,
      executing: false,
    });
  });

  it('waiting without a thread is routing, never executing', () => {
    expect(deriveMainTaskFlags([entry('waiting', '')])).toEqual({
      routing: true,
      executing: false,
    });
  });

  it('running and lock-waiting are executing', () => {
    expect(deriveMainTaskFlags([entry('running')]).executing).toBe(true);
    expect(deriveMainTaskFlags([entry('waiting')]).executing).toBe(true);
  });

  it('parallel routing behind a running task reports both', () => {
    expect(deriveMainTaskFlags([entry('running'), entry('waiting', '')])).toEqual({
      routing: true,
      executing: true,
    });
  });
});

const routed = { awaitTurnEnd: true, send: true };

function feed(
  frames: { type: string; [key: string]: unknown }[],
  options = routed,
): { state: ExpertTurnWatchState; actions: string[] } {
  let state = createExpertTurnWatch();
  const actions: string[] = [];
  for (const frame of frames) {
    const next = advanceExpertTurnWatch(state, frame, options);
    state = next.state;
    actions.push(next.action.kind);
  }
  return { state, actions };
}

describe('advanceExpertTurnWatch (done alone never settles a routed turn)', () => {
  it('done is pending until turn.ended releases the turn', () => {
    const { actions } = feed([{ type: 'token' }, { type: 'done' }, { type: 'turn.ended' }]);
    expect(actions).toEqual(['continue', 'pending', 'finish']);
  });

  it('done with team_member_continuing keeps watching for the real reply', () => {
    const { actions } = feed([
      { type: 'done', team_member_continuing: true },
      { type: 'token' },
      { type: 'done' },
      { type: 'turn.ended' },
    ]);
    expect(actions).toEqual(['pending', 'resumed', 'pending', 'finish']);
  });

  it('activity after done resumes: that done was a sub-turn boundary', () => {
    const { actions } = feed([
      { type: 'done' },
      { type: 'tool_call_chunk' },
      { type: 'token' },
      { type: 'done' },
      { type: 'turn.ended' },
    ]);
    expect(actions).toEqual(['pending', 'resumed', 'continue', 'pending', 'finish']);
  });

  it('turn_status probe: active keeps waiting, inactive settles pending', () => {
    const { actions } = feed([
      { type: 'done' },
      { type: 'turn_status', active: true },
      { type: 'turn_status', active: true },
      { type: 'turn_status', active: false },
    ]);
    expect(actions).toEqual(['pending', 'continue', 'continue', 'finish']);
  });

  it('error then done keeps the failure through the pending outcome', () => {
    let state = createExpertTurnWatch();
    state = advanceExpertTurnWatch(state, { type: 'error', message: 'boom' }, routed).state;
    const done = advanceExpertTurnWatch(state, { type: 'done' }, routed);
    expect(done.action).toEqual({
      kind: 'pending',
      outcome: { hitlPaused: false, failed: true, errorMessage: 'boom' },
    });
    const ended = advanceExpertTurnWatch(done.state, { type: 'turn.ended' }, routed);
    expect(ended.action).toEqual({
      kind: 'finish',
      outcome: { hitlPaused: false, failed: true, errorMessage: 'boom' },
    });
  });

  it('hitl pause settles at once, done hitl_paused too', () => {
    expect(feed([{ type: 'hitl_required' }]).actions).toEqual(['finish']);
    expect(feed([{ type: 'done', hitl_paused: true }]).actions).toEqual(['finish']);
  });

  it('router turns (no awaitTurnEnd) still settle on done immediately', () => {
    const { actions } = feed([{ type: 'token' }, { type: 'done' }], {
      awaitTurnEnd: false,
      send: true,
    });
    expect(actions).toEqual(['continue', 'finish']);
  });

  it('watch mode: inactive with nothing pending means already finished', () => {
    const next = advanceExpertTurnWatch(
      createExpertTurnWatch(),
      { type: 'turn_status', active: false },
      { awaitTurnEnd: true, send: false },
    );
    expect(next.action).toEqual({
      kind: 'finish',
      outcome: {
        hitlPaused: false,
        failed: false,
        inactive: true,
        probedInactive: true,
        errorMessage: null,
      },
    });
  });

  it('send mode ignores the initial subscribe turn_status', () => {
    const { actions } = feed([{ type: 'turn_status', active: false }, { type: 'token' }]);
    expect(actions).toEqual(['continue', 'continue']);
  });
});

describe('alpha.78 terminal guarantee', () => {
  it('team continuing settles on inactive probe, never hangs', () => {
    const { actions } = feed([
      { type: 'token' },
      { type: 'done', team_member_continuing: true },
      { type: 'turn_status', active: true },
      { type: 'turn_status', active: false },
    ]);
    expect(actions).toEqual(['continue', 'pending', 'continue', 'finish']);
  });

  it('inactive probe after activity finishes even without done', () => {
    let state = createExpertTurnWatch();
    state = advanceExpertTurnWatch(state, { type: 'token' }, routed).state;
    const next = advanceExpertTurnWatch(state, { type: 'turn_status', active: false }, routed);
    expect(next.action).toEqual({
      kind: 'finish',
      outcome: {
        hitlPaused: false,
        failed: false,
        inactive: false,
        probedInactive: true,
        errorMessage: null,
      },
    });
  });

  it('foreign thread frames are rejected, absent thread_id passes', () => {
    expect(frameBelongsToThread({ thread_id: 'other' }, 't1')).toBe(false);
    expect(frameBelongsToThread({ thread_id: 't1' }, 't1')).toBe(true);
    expect(frameBelongsToThread({}, 't1')).toBe(true);
  });

  it('complete reply: stored longer wins, streamed longer wins', () => {
    expect(chooseCompleteReply('部分', '完整回复全文')).toBe('完整回复全文');
    expect(chooseCompleteReply('完整回复全文', '部分')).toBe('完整回复全文');
    expect(chooseCompleteReply('部分', '')).toBe('部分');
    expect(chooseCompleteReply('', '存储回复')).toBe('存储回复');
  });

  it('stored answer stops at the next user row', () => {
    const row = (role: string, text: string) => ({
      role,
      content: [{ type: 'text', text }],
    });
    const messages = [
      row('user', '查一下'),
      row('assistant', '第一段'),
      row('assistant', '第二段'),
      row('user', '另一个问题'),
      row('assistant', '不该串进来'),
    ];
    expect(extractStoredAnswer(messages, '查一下')).toEqual({
      found: true,
      text: '第一段\n第二段',
      failed: false,
    });
    expect(extractStoredAnswer(messages, '不存在').found).toBe(false);
  });
});
