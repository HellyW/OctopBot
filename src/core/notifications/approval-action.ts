/**
 * Approval actions on the local notification: the shade offers Approve /
 * Reject only when one tap can answer the whole pause — every action
 * request allows both decisions and none of them is a question, which
 * needs words the shade cannot collect. Anything else keeps the plain
 * tap-to-open notification and the in-thread card.
 *
 * Pure logic: the platform wrapper owns the category, the provider owns
 * delivery, the thread screen owns the live decision.
 */

import type { HitlActionSpec } from '../chat/turn-reducer';

/** Category identifier registered with the OS for approval notifications. */
export const APPROVAL_CATEGORY_ID = 'approval';
export const APPROVAL_ACTION_APPROVE = 'approve';
export const APPROVAL_ACTION_REJECT = 'reject';

export type ApprovalDecision = 'approve' | 'reject';

export interface ApprovalNotificationTarget {
  agentId: string;
  threadId: string;
  pendingId: string;
  /** Action requests the one decision answers; the server counts them. */
  actionCount: number;
  title: string;
}

/**
 * Whether the pause can be answered from the notification shade, and how
 * many decisions the answer carries. `null` = tap-to-open only.
 */
export function approvalActionCount(
  actionType: 'question' | 'approval' | undefined,
  actions: readonly HitlActionSpec[] | undefined,
): number | null {
  if (actionType === 'question') {
    return null;
  }
  const list = actions ?? [];
  // A question tool among the actions needs a written answer even when the
  // pause as a whole reads as an approval.
  if (list.some(action => action.name === 'ask_user_question')) {
    return null;
  }
  const answerable = list.every(
    action =>
      action.allowedDecisions.includes('approve') && action.allowedDecisions.includes('reject'),
  );
  if (!answerable) {
    return null;
  }
  // No action requests: the plain pause takes exactly one decision.
  return Math.max(1, list.length);
}

/** Notification `data` for an actionable approval (flat strings only). */
export function approvalNotificationData(
  target: ApprovalNotificationTarget,
): Record<string, string> {
  return {
    kind: 'approval',
    agentId: target.agentId,
    threadId: target.threadId,
    pendingId: target.pendingId,
    actionCount: String(target.actionCount),
    title: target.title,
  };
}

export interface ApprovalActionTap {
  target: ApprovalNotificationTarget;
  decision: ApprovalDecision;
}

/**
 * Reads a notification response back: the action identifier plus the data
 * the notification was posted with. A plain tap, a foreign notification or
 * a malformed payload is `null` — never a guessed decision.
 */
export function parseApprovalActionTap(
  actionId: string | undefined,
  data: Record<string, unknown>,
): ApprovalActionTap | null {
  if (actionId !== APPROVAL_ACTION_APPROVE && actionId !== APPROVAL_ACTION_REJECT) {
    return null;
  }
  if (data.kind !== 'approval') {
    return null;
  }
  const agentId = typeof data.agentId === 'string' ? data.agentId : '';
  const threadId = typeof data.threadId === 'string' ? data.threadId : '';
  const pendingId = typeof data.pendingId === 'string' ? data.pendingId : '';
  if (!agentId || !threadId || !pendingId) {
    return null;
  }
  const rawCount =
    typeof data.actionCount === 'string' ? Number.parseInt(data.actionCount, 10) : NaN;
  const actionCount = Number.isFinite(rawCount) && rawCount >= 1 ? Math.floor(rawCount) : 1;
  return {
    target: {
      agentId,
      threadId,
      pendingId,
      actionCount,
      title: typeof data.title === 'string' ? data.title : '',
    },
    decision: actionId,
  };
}

/** One decision per action request, all the same — the shade's answer. */
export function approvalDecisions(
  decision: ApprovalDecision,
  actionCount: number,
): { type: ApprovalDecision }[] {
  return Array.from({ length: Math.max(1, actionCount) }, () => ({ type: decision }));
}

/**
 * Dedupe key for one shade answer: the warm listener and the cold-start
 * response can both report the same tap, and a decision must land once.
 */
export function approvalActionKey(tap: ApprovalActionTap): string {
  return `${tap.target.agentId}\n${tap.target.threadId}\n${tap.target.pendingId}\n${tap.decision}`;
}
