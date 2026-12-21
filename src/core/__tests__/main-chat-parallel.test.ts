import {
  ThreadTurnLocks,
  mainChatDispatchesImmediately,
  parallelTaskSummary,
  taskBoardRows,
  threadTurnKey,
} from '../main-chat-parallel';
import type { MainChatEntry } from '../main-chat';

const entry = (partial: Partial<MainChatEntry>): MainChatEntry => ({
  id: 'e1',
  at: 1,
  userText: '任务',
  agentId: 'a1',
  agentName: '专家甲',
  threadId: 't1',
  threadTitle: '会话一',
  reused: true,
  assistantText: '',
  status: 'running',
  ...partial,
});

describe('ThreadTurnLocks', () => {
  it('different conversations run in parallel', async () => {
    const locks = new ThreadTurnLocks();
    await expect(locks.acquire(threadTurnKey('a', 't1'), 'task-1')).resolves.toBe(true);
    await expect(locks.acquire(threadTurnKey('b', 't2'), 'task-2')).resolves.toBe(true);
    expect(locks.holds(threadTurnKey('a', 't1'), 'task-1')).toBe(true);
    expect(locks.holds(threadTurnKey('b', 't2'), 'task-2')).toBe(true);
  });

  it('same conversation serializes in dispatch order', async () => {
    const locks = new ThreadTurnLocks();
    const key = threadTurnKey('a', 't1');
    await locks.acquire(key, 'task-1');
    const order: string[] = [];
    const second = locks.acquire(key, 'task-2').then(() => order.push('task-2'));
    const third = locks.acquire(key, 'task-3').then(() => order.push('task-3'));
    expect(locks.waitingCount(key)).toBe(2);
    locks.release(key, 'task-1');
    await second;
    expect(order).toEqual(['task-2']);
    locks.release(key, 'task-2');
    await third;
    expect(order).toEqual(['task-2', 'task-3']);
  });

  it('per-task cancel removes only that waiter', async () => {
    const locks = new ThreadTurnLocks();
    const key = threadTurnKey('a', 't1');
    await locks.acquire(key, 'task-1');
    const cancelled = locks.acquire(key, 'task-2');
    const survivor = locks.acquire(key, 'task-3');
    expect(locks.cancelWait('task-2')).toBe(true);
    await expect(cancelled).resolves.toBe(false);
    locks.release(key, 'task-1');
    await expect(survivor).resolves.toBe(true);
    expect(locks.cancelWait('missing')).toBe(false);
  });

  it('release by a non-holder is a no-op', async () => {
    const locks = new ThreadTurnLocks();
    const key = threadTurnKey('a', 't1');
    await locks.acquire(key, 'task-1');
    locks.release(key, 'task-2');
    expect(locks.holds(key, 'task-1')).toBe(true);
  });
});

describe('parallelTaskSummary', () => {
  it('counts in-flight tasks by phase and labels the expert', () => {
    const summary = parallelTaskSummary([
      entry({ id: 'e1', status: 'running' }),
      entry({ id: 'e2', status: 'waiting', agentName: '专家乙' }),
      entry({ id: 'e3', status: 'routing', agentId: '', agentName: '', threadId: '' }),
      entry({ id: 'e4', status: 'done' }),
      entry({ id: 'e5', status: 'failed' }),
    ]);
    expect(summary.total).toBe(3);
    expect(summary.running).toBe(1);
    expect(summary.waiting).toBe(1);
    expect(summary.routing).toBe(1);
    expect(summary.tasks[1].agentName).toBe('专家乙');
  });
});

describe('mainChatDispatchesImmediately', () => {
  it('main chat never parks behind a running task; ordinary threads queue', () => {
    expect(mainChatDispatchesImmediately(true)).toBe(true);
    expect(mainChatDispatchesImmediately(false)).toBe(false);
  });
});

describe('taskBoardRows (avatar task list)', () => {
  it('in-flight first in dispatch order, then finished newest first', () => {
    const rows = taskBoardRows([
      entry({ id: 'done-old', status: 'done', at: 1, completedAt: 10 }),
      entry({ id: 'run-2', status: 'running', at: 5 }),
      entry({ id: 'done-new', status: 'failed', at: 2, completedAt: 20 }),
      entry({ id: 'run-1', status: 'routing', at: 3 }),
    ]);
    expect(rows.map(row => row.entryId)).toEqual(['run-1', 'run-2', 'done-new', 'done-old']);
  });

  it('waiting rows carry per-conversation queue position and supplement tag', () => {
    const rows = taskBoardRows([
      entry({ id: 'run', status: 'running', at: 1 }),
      entry({ id: 'wait-2', status: 'waiting', at: 3, correction: true }),
      entry({ id: 'wait-1', status: 'waiting', at: 2 }),
      entry({ id: 'other', status: 'waiting', at: 4, agentId: 'a2', threadId: 't2' }),
      entry({ id: 'routing', status: 'routing', at: 5, agentId: '', threadId: '' }),
    ]);
    const byId = new Map(rows.map(row => [row.entryId, row]));
    expect(byId.get('wait-1')?.queuePosition).toBe(1);
    expect(byId.get('wait-2')?.queuePosition).toBe(2);
    expect(byId.get('wait-2')?.correction).toBe(true);
    expect(byId.get('other')?.queuePosition).toBe(1);
    expect(byId.get('run')?.queuePosition).toBeNull();
    expect(byId.get('routing')?.queuePosition).toBeNull();
  });
});
