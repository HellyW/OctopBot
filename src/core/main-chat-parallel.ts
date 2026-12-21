/**
 * Main-chat parallel dispatch (alpha.45).
 *
 * The main chat is not a single-line queue: every message routes on its
 * own (context logic in routing/) and runs in the background on its
 * expert conversation. Tasks on different conversations run in
 * parallel; tasks landing on the SAME conversation serialize on that
 * conversation's turn lock (the server runs one turn per thread), in
 * dispatch order. Results return to the main chat as they finish.
 */

import type { MainChatEntry, MainChatEntryStatus } from './main-chat';

/** Lock key for one expert conversation. */
export function threadTurnKey(agentId: string, threadId: string): string {
  return `${agentId}:${threadId}`;
}

interface Waiter {
  id: string;
  resolve: (acquired: boolean) => void;
}

/**
 * Per-conversation turn locks. `acquire` resolves true when the caller
 * owns the conversation's next turn; `cancelWait` (per-task cancel of a
 * task still waiting for its conversation) resolves it false so the
 * task settles as cancelled without ever sending. Different keys never
 * block each other — that is the parallel dispatch.
 */
export class ThreadTurnLocks {
  private holders = new Map<string, string>();
  private waiters = new Map<string, Waiter[]>();

  acquire(key: string, taskId: string): Promise<boolean> {
    if (!this.holders.has(key)) {
      this.holders.set(key, taskId);
      return Promise.resolve(true);
    }
    if (this.holders.get(key) === taskId) return Promise.resolve(true);
    return new Promise(resolve => {
      const queue = this.waiters.get(key) ?? [];
      queue.push({ id: taskId, resolve });
      this.waiters.set(key, queue);
    });
  }

  /** True when any task owns the conversation turn. */
  isHeld(key: string): boolean {
    return this.holders.has(key);
  }

  /** True when this task currently owns the conversation turn. */
  holds(key: string, taskId: string): boolean {
    return this.holders.get(key) === taskId;
  }

  /** Number of tasks waiting behind the holder of one conversation. */
  waitingCount(key: string): number {
    return this.waiters.get(key)?.length ?? 0;
  }

  /** Release the turn; the oldest waiter on this conversation takes it. */
  release(key: string, taskId: string): void {
    if (this.holders.get(key) !== taskId) return;
    const queue = this.waiters.get(key) ?? [];
    const next = queue.shift();
    if (next) {
      this.holders.set(key, next.id);
      next.resolve(true);
    } else {
      this.holders.delete(key);
    }
    if (queue.length === 0) this.waiters.delete(key);
    else this.waiters.set(key, queue);
  }

  /** Cancel one waiting task; resolves its acquire with false. */
  cancelWait(taskId: string): boolean {
    for (const [key, queue] of this.waiters) {
      const index = queue.findIndex(waiter => waiter.id === taskId);
      if (index >= 0) {
        const [waiter] = queue.splice(index, 1);
        if (queue.length === 0) this.waiters.delete(key);
        waiter.resolve(false);
        return true;
      }
    }
    return false;
  }
}

export interface ParallelTaskView {
  entryId: string;
  agentId: string;
  threadId: string;
  agentName: string;
  threadTitle: string;
  status: 'routing' | 'waiting' | 'running';
  userText: string;
}

export interface ParallelTaskSummary {
  total: number;
  routing: number;
  waiting: number;
  running: number;
  tasks: ParallelTaskView[];
}

/** In-flight main-chat tasks for the capsule / task list, oldest first. */
export function parallelTaskSummary(entries: readonly MainChatEntry[]): ParallelTaskSummary {
  const tasks: ParallelTaskView[] = [];
  let routing = 0;
  let waiting = 0;
  let running = 0;
  for (const entry of entries) {
    if (entry.status !== 'routing' && entry.status !== 'waiting' && entry.status !== 'running') {
      continue;
    }
    if (entry.status === 'routing') routing += 1;
    else if (entry.status === 'waiting') waiting += 1;
    else running += 1;
    tasks.push({
      entryId: entry.id,
      agentId: entry.agentId,
      threadId: entry.threadId,
      agentName: entry.agentName,
      threadTitle: entry.threadTitle,
      status: entry.status,
      userText: entry.userText,
    });
  }
  return { total: tasks.length, routing, waiting, running, tasks };
}

/**
 * Main-chat sends dispatch immediately — a running task never parks a
 * new message in the serial queue. The queue remains for ordinary
 * threads (one conversation, one turn) and for restored drafts.
 */
export function mainChatDispatchesImmediately(mainChat: boolean): boolean {
  return mainChat;
}

/** One row of the avatar task list: in-flight and finished alike. */
export interface TaskBoardRow extends Omit<ParallelTaskView, 'status'> {
  status: MainChatEntryStatus;
  at: number;
  completedAt: number | null;
  /**
   * Alpha.65 queue visibility: for a task waiting on its conversation
   * lock, its 1-based place among that conversation's waiters (send
   * order). Null when not lock-queued. A supplement sent while the
   * expert runs used to show a bare 等待同会话 with no sense of how
   * many turns sat ahead of it.
   */
  queuePosition: number | null;
  /** The message corrected / supplemented the previous one. */
  correction: boolean;
}

/**
 * Every main-chat task for the avatar task list (Wilson, alpha.49):
 * in-flight first (oldest first, dispatch order), then finished
 * newest first. The capsule itself stays minimal — no task counts.
 */
export function taskBoardRows(entries: readonly MainChatEntry[]): TaskBoardRow[] {
  // Per-conversation waiter order = send order (entries are append
  // order; sort defensively by send stamp).
  const waiterCounts = new Map<string, number>();
  const queuePositions = new Map<string, number>();
  for (const entry of [...entries].sort((a, b) => a.at - b.at)) {
    if (entry.status !== 'waiting' || !entry.agentId || !entry.threadId) continue;
    const key = threadTurnKey(entry.agentId, entry.threadId);
    const position = (waiterCounts.get(key) ?? 0) + 1;
    waiterCounts.set(key, position);
    queuePositions.set(entry.id, position);
  }
  const rows = entries.map(entry => ({
    entryId: entry.id,
    agentId: entry.agentId,
    threadId: entry.threadId,
    agentName: entry.agentName,
    threadTitle: entry.threadTitle,
    status: entry.status,
    userText: entry.userText,
    at: entry.at,
    completedAt: entry.completedAt ?? null,
    queuePosition: queuePositions.get(entry.id) ?? null,
    correction: entry.correction === true,
  }));
  const inFlight = rows
    .filter(row => row.status === 'routing' || row.status === 'waiting' || row.status === 'running')
    .sort((a, b) => a.at - b.at);
  const finished = rows
    .filter(row => row.status === 'done' || row.status === 'failed')
    .sort((a, b) => (b.completedAt ?? b.at) - (a.completedAt ?? a.at));
  return [...inFlight, ...finished];
}
