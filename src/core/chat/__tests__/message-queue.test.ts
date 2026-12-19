import {
  initialMessageQueueState,
  MESSAGE_QUEUE_LIMIT,
  mergeQueuedMessages,
  nextQueuedMessage,
  parseMessageQueue,
  serializeMessageQueue,
  queueIsFull,
  reduceMessageQueue,
  shouldQueue,
  type MessageQueueAction,
  type MessageQueueState,
} from '../message-queue';

function run(actions: MessageQueueAction[], from = initialMessageQueueState()): MessageQueueState {
  return actions.reduce(reduceMessageQueue, from);
}

/** A thread whose socket is open. */
function connected(): MessageQueueState {
  return run([{ type: 'connection', status: 'open' }]);
}

describe('reduceMessageQueue', () => {
  it('appends in order and ignores empty messages', () => {
    const state = run([
      { type: 'enqueue', text: '  first  ' },
      { type: 'enqueue', text: '   ' },
      { type: 'enqueue', text: '', attachments: [] },
      { type: 'enqueue', text: 'second' },
    ]);
    expect(state.items.map(item => item.text)).toEqual(['first', 'second']);
    expect(new Set(state.items.map(item => item.id)).size).toBe(2);
  });

  it('keeps an attachment-only message', () => {
    const state = run([
      {
        type: 'enqueue',
        text: '',
        attachments: [{ type: 'image', workspace_path: 'inbound/a.png' }],
      },
    ]);
    expect(state.items).toHaveLength(1);
    expect(state.items[0].attachments).toHaveLength(1);
  });

  it('stops accepting drafts at the web cap', () => {
    let state = initialMessageQueueState();
    for (let i = 0; i < MESSAGE_QUEUE_LIMIT + 2; i += 1) {
      state = reduceMessageQueue(state, { type: 'enqueue', text: `m${i}` });
    }
    expect(state.items).toHaveLength(MESSAGE_QUEUE_LIMIT);
    expect(state.items[0].text).toBe('m0');
  });

  it('cancels one message and leaves the rest', () => {
    let state = run([
      { type: 'enqueue', text: 'a' },
      { type: 'enqueue', text: 'b' },
    ]);
    state = reduceMessageQueue(state, { type: 'cancel', id: state.items[0].id });
    expect(state.items.map(item => item.text)).toEqual(['b']);
    expect(reduceMessageQueue(state, { type: 'cancel', id: 'missing' })).toBe(state);
  });

  it('prepends a restored draft without lifting a hold', () => {
    let state = run([{ type: 'enqueue', text: 'a' }, { type: 'deliveryFailed' }], connected());
    state = reduceMessageQueue(state, { type: 'prepend', text: 'restored' });
    expect(state.items.map(item => item.text)).toEqual(['restored', 'a']);
    expect(state.held).toBe(true);
    expect(nextQueuedMessage(state, false)).toBeNull();
  });

  it('tracks the server turn from turn frames', () => {
    let state = run([
      { type: 'frame', frame: { type: 'turn.started', turn_id: 't', seq: 1, phase: 'run' } },
    ]);
    expect(state.turnOpen).toBe(true);
    state = reduceMessageQueue(state, {
      type: 'frame',
      frame: { type: 'turn.ended', turn_id: 't', failed: null },
    });
    expect(state.turnOpen).toBe(false);
    state = reduceMessageQueue(state, { type: 'frame', frame: { type: 'turn.resumed' } });
    expect(state.turnOpen).toBe(true);
    state = reduceMessageQueue(state, {
      type: 'frame',
      frame: { type: 'turn_status', thread_id: 'x', active: false },
    });
    expect(state.turnOpen).toBe(false);
  });

  it('keeps the queue parked across an approval pause', () => {
    const state = run([
      { type: 'frame', frame: { type: 'turn.started', turn_id: 't', seq: 1, phase: 'run' } },
      {
        type: 'frame',
        frame: { type: 'turn.ended', turn_id: 't', failed: null, hitl_paused: true },
      },
    ]);
    expect(state.turnOpen).toBe(true);
  });

  it('does not treat done as the end of the server turn', () => {
    const state = run([
      { type: 'frame', frame: { type: 'turn.started', turn_id: 't', seq: 1, phase: 'run' } },
      { type: 'frame', frame: { type: 'done' } },
    ]);
    expect(state.turnOpen).toBe(true);
  });

  it('releases a settled routed turn even when turn.ended never arrived', () => {
    // Main chat: done can land before turn.ended and the expert socket
    // closes on done, so that frame is lost. The settled exchange must
    // release the queue or every later message queues behind a finished
    // conversation.
    let state = run(
      [
        { type: 'frame', frame: { type: 'turn.started', turn_id: 't', seq: 1, phase: 'run' } },
        { type: 'frame', frame: { type: 'done' } },
        { type: 'enqueue', text: '下一条' },
      ],
      connected(),
    );
    expect(nextQueuedMessage(state, false, { ignoreLink: true })).toBeNull();
    state = reduceMessageQueue(state, { type: 'turnSettled' });
    expect(state.turnOpen).toBe(false);
    expect(nextQueuedMessage(state, false, { ignoreLink: true })?.text).toBe('下一条');
    expect(shouldQueue({ ...state, items: [] }, false)).toBe(false);
  });

  it('holds after a failed delivery until the connection opens again', () => {
    let state = run([{ type: 'enqueue', text: 'a' }, { type: 'deliveryFailed' }], connected());
    expect(nextQueuedMessage(state, false)).toBeNull();
    state = reduceMessageQueue(state, { type: 'connection', status: 'reconnecting' });
    expect(state.held).toBe(true);
    expect(nextQueuedMessage(state, false)).toBeNull();
    state = reduceMessageQueue(state, { type: 'connection', status: 'open' });
    expect(state.held).toBe(false);
    expect(nextQueuedMessage(state, false)?.text).toBe('a');
  });

  it('lifts the hold when the user sends or retries on an open socket', () => {
    let state = run(
      [{ type: 'enqueue', text: 'a' }, { type: 'sent', id: 'q-1' }, { type: 'deliveryFailed' }],
      connected(),
    );
    state = reduceMessageQueue(state, { type: 'enqueue', text: 'b' });
    expect(state.held).toBe(false);
    expect(nextQueuedMessage(state, false)?.text).toBe('b');
  });

  it('follows the socket status, not a connection label', () => {
    const state = run([
      { type: 'enqueue', text: 'a' },
      { type: 'connection', status: 'open' },
    ]);
    expect(state.link).toBe('open');
    expect(nextQueuedMessage(state, false)?.text).toBe('a');
    expect(reduceMessageQueue(state, { type: 'connection', status: 'open' })).toBe(state);
  });

  it('releases the hold when a turn starts', () => {
    const state = run([
      { type: 'deliveryFailed' },
      { type: 'frame', frame: { type: 'turn.started', turn_id: 't', seq: 1, phase: 'run' } },
    ]);
    expect(state.held).toBe(false);
  });

  it('keeps waiting for the server after an abandoned stop', () => {
    let state = run(
      [
        { type: 'enqueue', text: 'a' },
        { type: 'frame', frame: { type: 'turn.started', turn_id: 't', seq: 1, phase: 'run' } },
        { type: 'turnAbandoned' },
      ],
      connected(),
    );
    expect(state.turnOpen).toBe(true);
    expect(nextQueuedMessage(state, false)).toBeNull();
    state = reduceMessageQueue(state, {
      type: 'frame',
      frame: { type: 'turn_status', thread_id: 'x', active: true },
    });
    expect(nextQueuedMessage(state, false)).toBeNull();
    state = reduceMessageQueue(state, {
      type: 'frame',
      frame: { type: 'turn_status', thread_id: 'x', active: false },
    });
    expect(nextQueuedMessage(state, false)?.text).toBe('a');
  });

  it('waits for the server after an abandoned stop even without turn.started', () => {
    let state = run([{ type: 'enqueue', text: 'a' }, { type: 'turnAbandoned' }], connected());
    expect(nextQueuedMessage(state, false)).toBeNull();
    state = reduceMessageQueue(state, {
      type: 'frame',
      frame: { type: 'turn.ended', turn_id: 't', failed: null },
    });
    expect(nextQueuedMessage(state, false)?.text).toBe('a');
  });
});

describe('nextQueuedMessage', () => {
  const queued = run(
    [
      { type: 'enqueue', text: 'a' },
      { type: 'enqueue', text: 'b' },
    ],
    connected(),
  );

  it('returns the oldest message when idle and connected', () => {
    expect(nextQueuedMessage(queued, false)?.text).toBe('a');
  });

  it('waits while the reply runs, the server turn is open, or the link is down', () => {
    expect(nextQueuedMessage(queued, true)).toBeNull();
    for (const status of ['idle', 'connecting', 'reconnecting', 'closed'] as const) {
      const down = reduceMessageQueue(queued, { type: 'connection', status });
      expect(nextQueuedMessage(down, false)).toBeNull();
    }
    const open = reduceMessageQueue(queued, {
      type: 'frame',
      frame: { type: 'turn.started', turn_id: 't', seq: 1, phase: 'run' },
    });
    expect(nextQueuedMessage(open, false)).toBeNull();
  });

  it('sends one message per idle edge, in order', () => {
    let state = queued;
    const sent: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const next = nextQueuedMessage(state, false);
      if (!next) {
        break;
      }
      sent.push(next.text);
      state = run(
        [
          { type: 'sent', id: next.id },
          {
            type: 'frame',
            frame: { type: 'turn.started', turn_id: `t${i}`, seq: 1, phase: 'run' },
          },
        ],
        state,
      );
      expect(nextQueuedMessage(state, false)).toBeNull();
      state = reduceMessageQueue(state, {
        type: 'frame',
        frame: { type: 'turn.ended', turn_id: `t${i}`, failed: i === 0 ? true : null },
      });
    }
    expect(sent).toEqual(['a', 'b']);
    expect(state.items).toHaveLength(0);
  });

  it('returns null for an empty queue', () => {
    expect(nextQueuedMessage(connected(), false)).toBeNull();
  });
});

describe('shouldQueue', () => {
  it('queues while busy or while the server turn is still open', () => {
    const idle = initialMessageQueueState();
    expect(shouldQueue(idle, false)).toBe(false);
    expect(shouldQueue(idle, true)).toBe(true);
    expect(shouldQueue({ ...idle, turnOpen: true }, false)).toBe(true);
  });

  it('never lets a new message jump ahead of waiting ones', () => {
    const waiting = run([{ type: 'enqueue', text: 'a' }, { type: 'deliveryFailed' }]);
    expect(shouldQueue(waiting, false)).toBe(true);
  });
});

describe('queue persistence', () => {
  it('round-trips text and attachments', () => {
    const items = [
      { id: 'q-1', text: 'hello' },
      {
        id: 'q-2',
        text: '',
        attachments: [{ type: 'image' as const, workspace_path: 'inbound/a.png' }],
      },
    ];
    const parsed = parseMessageQueue(serializeMessageQueue(items));
    expect(parsed.map(i => i.text)).toEqual(['hello', '']);
    expect(parsed[1]?.attachments?.[0]?.workspace_path).toBe('inbound/a.png');
    expect(new Set(parsed.map(i => i.id)).size).toBe(2);
  });
  it('drops garbage', () => {
    expect(parseMessageQueue(null)).toEqual([]);
    expect(parseMessageQueue('nope')).toEqual([]);
    expect(parseMessageQueue('[{"text":""},{"x":1},42]')).toEqual([]);
  });
});

describe('main-chat correction queueing', () => {
  const pin = { agentId: 'coder', agentName: '代码专家', threadId: 'thr1', threadTitle: '修 bug' };
  it('a correction of the running turn jumps ahead of unrelated topics', () => {
    const state = run([
      { type: 'enqueue', text: '新话题 B' },
      { type: 'enqueue', text: '不对，改成 X', correction: true, pinned: pin },
      { type: 'enqueue', text: '再补充 Y', correction: true, pinned: pin },
      { type: 'enqueue', text: '新话题 C' },
    ]);
    expect(state.items.map(i => i.text)).toEqual([
      '不对，改成 X',
      '再补充 Y',
      '新话题 B',
      '新话题 C',
    ]);
  });
  it('a correction of a queued message sits right behind it and inherits its pin', () => {
    let state = run([
      { type: 'enqueue', text: '任务 A' },
      { type: 'enqueue', text: '新话题 B' },
    ]);
    const aId = state.items[0].id;
    state = reduceMessageQueue(state, {
      type: 'enqueue',
      text: '改一下 A',
      correction: true,
      correctsId: aId,
    });
    expect(state.items.map(i => i.text)).toEqual(['任务 A', '改一下 A', '新话题 B']);
    state = reduceMessageQueue(state, { type: 'sent', id: aId });
    state = reduceMessageQueue(state, { type: 'pinCorrections', correctsId: aId, pinned: pin });
    expect(state.items[0].pinned).toEqual(pin);
  });
  it('cancelling the original releases its correction to route normally', () => {
    let state = run([{ type: 'enqueue', text: '任务 A' }]);
    const aId = state.items[0].id;
    state = reduceMessageQueue(state, {
      type: 'enqueue',
      text: '改一下 A',
      correction: true,
      correctsId: aId,
      pinned: pin,
    });
    state = reduceMessageQueue(state, { type: 'cancel', id: aId });
    expect(state.items).toHaveLength(1);
    expect(state.items[0].pinned).toBeNull();
    expect(state.items[0].correctsId).toBeNull();
    expect(state.items[0].correction).toBe(true);
  });
  it('persists correction pin and timestamp across a restart', () => {
    const state = run([
      { type: 'enqueue', text: '不对，改成 X', correction: true, pinned: pin, at: 123 },
    ]);
    const restored = parseMessageQueue(serializeMessageQueue(state.items));
    expect(restored[0].correction).toBe(true);
    expect(restored[0].pinned).toEqual(pin);
    expect(restored[0].at).toBe(123);
  });
  it('preserves ids and correction links, and restore does not reorder', () => {
    const state = run([
      { type: 'enqueue', text: '任务 A' },
      { type: 'enqueue', text: '新话题 B' },
    ]);
    const aId = state.items[0].id;
    const withCorrection = reduceMessageQueue(state, {
      type: 'enqueue',
      text: '改一下 A',
      correction: true,
      correctsId: aId,
    });
    const restored = parseMessageQueue(serializeMessageQueue(withCorrection.items));
    expect(restored.map(i => i.id)).toEqual(withCorrection.items.map(i => i.id));
    expect(restored[1].correctsId).toBe(aId);
    const revived = reduceMessageQueue(initialMessageQueueState(), {
      type: 'restore',
      items: restored,
    });
    expect(revived.items.map(i => i.text)).toEqual(['任务 A', '改一下 A', '新话题 B']);
  });
  it('main-chat drain ignores the main link but still serializes on busy/turnOpen', () => {
    const state = run([{ type: 'enqueue', text: 'a' }]);
    expect(nextQueuedMessage(state, false)).toBeNull(); // link idle
    expect(nextQueuedMessage(state, false, { ignoreLink: true })?.text).toBe('a');
    expect(nextQueuedMessage(state, true, { ignoreLink: true })).toBeNull();
  });
});

describe('queue merge / hold hardening', () => {
  it('restore merges by id instead of overwriting local drafts', () => {
    let state = run([{ type: 'enqueue', text: '本地未同步' }], connected());
    state = reduceMessageQueue(state, {
      type: 'restore',
      items: [{ id: 'q-remote', text: '另一台的' }],
    });
    expect(state.items.map(item => item.text)).toEqual(['本地未同步', '另一台的']);
  });

  it('restore tombstones remove sent/cancelled rows and block resurrection', () => {
    let state = run([
      { type: 'enqueue', text: 'a' },
      { type: 'enqueue', text: 'b' },
    ]);
    const aId = state.items[0].id;
    state = reduceMessageQueue(state, {
      type: 'restore',
      items: [{ id: aId, text: 'a' }],
      tombstones: [aId],
    });
    expect(state.items.map(item => item.text)).toEqual(['b']);
  });

  it('mergeQueuedMessages keeps every local row at the cap', () => {
    const local = Array.from({ length: MESSAGE_QUEUE_LIMIT }, (_, i) => ({
      id: `l${i}`,
      text: `l${i}`,
    }));
    const merged = mergeQueuedMessages(local, [{ id: 'r1', text: 'remote' }]);
    expect(merged).toHaveLength(MESSAGE_QUEUE_LIMIT);
    expect(merged.map(item => item.id)).toEqual(local.map(item => item.id));
  });

  it('a failed delivery holds the rest until resume', () => {
    let state = run(
      [
        { type: 'enqueue', text: 'a' },
        { type: 'enqueue', text: 'b' },
      ],
      connected(),
    );
    state = reduceMessageQueue(state, { type: 'sent', id: state.items[0].id });
    state = reduceMessageQueue(state, { type: 'deliveryFailed' });
    expect(nextQueuedMessage(state, false, { ignoreLink: true })).toBeNull();
    state = reduceMessageQueue(state, { type: 'resume' });
    expect(nextQueuedMessage(state, false, { ignoreLink: true })?.text).toBe('b');
  });

  it('promote moves a draft to the head and lifts the hold', () => {
    let state = run(
      [{ type: 'enqueue', text: 'a' }, { type: 'enqueue', text: 'b' }, { type: 'deliveryFailed' }],
      connected(),
    );
    state = reduceMessageQueue(state, { type: 'promote', id: state.items[1].id });
    expect(state.items.map(item => item.text)).toEqual(['b', 'a']);
    expect(state.held).toBe(false);
  });

  it('prepend (a returning failed message) is never refused at the cap', () => {
    let state = initialMessageQueueState();
    for (let i = 0; i < MESSAGE_QUEUE_LIMIT; i += 1) {
      state = reduceMessageQueue(state, { type: 'enqueue', text: `m${i}` });
    }
    expect(queueIsFull(state)).toBe(true);
    state = reduceMessageQueue(state, { type: 'prepend', text: '回来的' });
    expect(state.items[0].text).toBe('回来的');
    expect(state.items).toHaveLength(MESSAGE_QUEUE_LIMIT + 1);
  });
});
