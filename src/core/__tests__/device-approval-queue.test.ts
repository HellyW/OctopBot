import {
  approvalForThread,
  enqueueApproval,
  removeApproval,
  unpresentedApprovals,
  type QueuedApproval,
} from '../device-approval-queue';

const a: QueuedApproval = { callId: 'c1', threadId: 'thr_a' };
const b: QueuedApproval = { callId: 'c2', threadId: 'thr_b' };
const a2: QueuedApproval = { callId: 'c3', threadId: 'thr_a' };
const orphan: QueuedApproval = { callId: 'c4', threadId: null };

describe('device approval queue', () => {
  it('keeps earlier requests when a new one arrives', () => {
    const queue = enqueueApproval(enqueueApproval([], a), b);
    expect(queue.map(item => item.callId)).toEqual(['c1', 'c2']);
  });

  it('ignores a repeated call id', () => {
    const queue = enqueueApproval([a], { ...a, threadId: 'thr_other' });
    expect(queue).toEqual([a]);
  });

  it('removes only the answered call', () => {
    expect(removeApproval([a, b, a2], 'c2')).toEqual([a, a2]);
    expect(removeApproval([a], 'missing')).toEqual([a]);
  });

  it('picks the oldest request for a thread', () => {
    expect(approvalForThread([b, a, a2], 'thr_a')).toBe(a);
    expect(approvalForThread([b], 'thr_a')).toBeNull();
  });

  it('matches any of several threads (main chat + routed expert thread)', () => {
    expect(approvalForThread([b, a], ['thr_main', 'thr_b'])).toBe(b);
    expect(approvalForThread([orphan], ['thr_main', null])).toBeNull();
    expect(approvalForThread([a], [])).toBeNull();
  });

  it('never matches a request without a thread to a screen without one', () => {
    expect(approvalForThread([orphan], null)).toBeNull();
  });

  it('lists requests whose thread is not on screen', () => {
    expect(unpresentedApprovals([a, b, orphan], new Set(['thr_a']))).toEqual([b, orphan]);
  });

  it('holds back every request of a thread on screen, not only the one in its card', () => {
    expect(unpresentedApprovals([a, a2, b], new Set(['thr_a']))).toEqual([b]);
  });
});
