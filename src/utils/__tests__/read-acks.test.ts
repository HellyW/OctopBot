import { ackRead, applyReadAcks, routedReadTargets } from '../read-acks';

const group = (agentId: string, items: { threadId: string; unreadCount: number }[]) => ({
  agentId,
  items,
});

describe('read ack baselines', () => {
  it('keeps a main-chat reply from re-badging on drawer refresh', () => {
    // Reply settled in the main chat before any drawer row existed.
    const baselines = ackRead(new Map(), 'nas', 'thr_1', 0, 1);
    const { groups } = applyReadAcks(
      [group('nas', [{ threadId: 'thr_1', unreadCount: 1 }])],
      baselines,
    );
    expect(groups[0].items[0].unreadCount).toBe(0);
  });

  it('badges again when a genuinely new reply arrives on the thread', () => {
    const baselines = ackRead(new Map(), 'nas', 'thr_1', 1);
    const { groups } = applyReadAcks(
      [group('nas', [{ threadId: 'thr_1', unreadCount: 2 }])],
      baselines,
    );
    expect(groups[0].items[0].unreadCount).toBe(1);
  });

  it('drops the baseline once the server confirms zero', () => {
    const baselines = ackRead(new Map(), 'nas', 'thr_1', 1);
    const confirmed = applyReadAcks(
      [group('nas', [{ threadId: 'thr_1', unreadCount: 0 }])],
      baselines,
    );
    expect(confirmed.baselines.size).toBe(0);
    const later = applyReadAcks(
      [group('nas', [{ threadId: 'thr_1', unreadCount: 1 }])],
      confirmed.baselines,
    );
    expect(later.groups[0].items[0].unreadCount).toBe(1);
  });

  it('acks each settled routed reply on a thread without a row yet', () => {
    let baselines = ackRead(new Map(), 'nas', 'thr_1', 0, 1);
    baselines = ackRead(baselines, 'nas', 'thr_1', 0, 1);
    const { groups } = applyReadAcks(
      [group('nas', [{ threadId: 'thr_1', unreadCount: 2 }])],
      baselines,
    );
    expect(groups[0].items[0].unreadCount).toBe(0);
  });

  it('leaves other experts and threads untouched', () => {
    const baselines = ackRead(new Map(), 'nas', 'thr_1', 3);
    const { groups } = applyReadAcks(
      [
        group('nas', [{ threadId: 'thr_2', unreadCount: 2 }]),
        group('money', [{ threadId: 'thr_1', unreadCount: 2 }]),
      ],
      baselines,
    );
    expect(groups[0].items[0].unreadCount).toBe(2);
    expect(groups[1].items[0].unreadCount).toBe(2);
  });
});

describe('routedReadTargets', () => {
  it('acks every settled routed thread once, never the main thread', () => {
    const entries = [
      { agentId: 'nas', threadId: 'thr_1', status: 'done', assistantText: 'a' },
      { agentId: 'money', threadId: 'thr_2', status: 'done', assistantText: 'b' },
      { agentId: 'nas', threadId: 'thr_1', status: 'done', assistantText: 'c' },
      { agentId: 'main', threadId: 'thr_main', status: 'done', assistantText: 'd' },
      { agentId: 'nas', threadId: 'thr_3', status: 'running', assistantText: '' },
      { agentId: 'nas', threadId: 'thr_4', status: 'waiting', assistantText: 'e' },
      { agentId: 'nas', threadId: 'thr_5', status: 'failed', assistantText: '' },
      { agentId: 'nas', threadId: 'thr_6', status: 'failed', assistantText: 'partial' },
    ];
    expect(routedReadTargets(entries, 'thr_main')).toEqual([
      { agentId: 'nas', threadId: 'thr_1' },
      { agentId: 'money', threadId: 'thr_2' },
      { agentId: 'nas', threadId: 'thr_6' },
    ]);
  });
});
