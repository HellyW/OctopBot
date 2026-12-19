/**
 * Waiting device-tool approvals. Pure TypeScript: the provider keeps the
 * queue in state, thread screens pick their own request, and the app banner
 * shows the first one whose thread is not on screen.
 *
 * Requests are never replaced by a newer one; each leaves the queue only
 * when it is approved, denied, or times out.
 */

/**
 * How long a call may wait for the user before it is answered as denied.
 * Kept under the server's own 300 s wait so the expert hears the answer
 * from the phone rather than a bare timeout.
 */
export const DEVICE_APPROVAL_TIMEOUT_MS = 290_000;

export interface QueuedApproval {
  callId: string;
  /** Owning conversation, when the server sent one. */
  threadId: string | null;
}

/** Appends a request; a repeated call id keeps the original entry. */
export function enqueueApproval<T extends QueuedApproval>(queue: readonly T[], request: T): T[] {
  if (queue.some(item => item.callId === request.callId)) {
    return [...queue];
  }
  return [...queue, request];
}

export function removeApproval<T extends QueuedApproval>(queue: readonly T[], callId: string): T[] {
  return queue.filter(item => item.callId !== callId);
}

/** The oldest request that belongs to `threadId`; never matches a missing id. */
export function approvalForThread<T extends QueuedApproval>(
  queue: readonly T[],
  threadId: string | readonly (string | null)[] | null,
): T | null {
  const ids = (Array.isArray(threadId) ? threadId : [threadId]).filter(
    (id): id is string => typeof id === 'string' && id.length > 0,
  );
  if (ids.length === 0) {
    return null;
  }
  return queue.find(item => item.threadId !== null && ids.includes(item.threadId)) ?? null;
}

/**
 * Requests whose thread is not on screen — the banner surfaces these.
 * `presentedThreads` holds the ids of focused thread screens; every request
 * for such a thread waits for that screen's inline card, even when an older
 * request (or a server approval) occupies the card right now.
 */
export function unpresentedApprovals<T extends QueuedApproval>(
  queue: readonly T[],
  presentedThreads: Pick<ReadonlySet<string>, 'has'>,
): T[] {
  return queue.filter(item => item.threadId === null || !presentedThreads.has(item.threadId));
}
