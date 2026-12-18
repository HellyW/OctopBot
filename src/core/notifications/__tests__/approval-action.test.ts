import {
  approvalActionCount,
  approvalActionKey,
  approvalDecisions,
  approvalNotificationData,
  parseApprovalActionTap,
} from '../approval-action';

const both = ['approve', 'reject'] as const;

describe('approvalActionCount', () => {
  it('answers a plain pause with one decision', () => {
    expect(approvalActionCount('approval', [])).toBe(1);
    expect(approvalActionCount(undefined, undefined)).toBe(1);
  });

  it('counts every action request when all allow both decisions', () => {
    expect(
      approvalActionCount('approval', [
        { name: 'shell', allowedDecisions: [...both] },
        { name: 'write_file', allowedDecisions: [...both, 'edit'] },
      ]),
    ).toBe(2);
  });

  it('refuses questions — they need words, not a tap', () => {
    expect(
      approvalActionCount('question', [
        { name: 'ask_user_question', allowedDecisions: ['respond'] },
      ]),
    ).toBeNull();
    expect(
      approvalActionCount('approval', [
        { name: 'shell', allowedDecisions: [...both] },
        { name: 'ask_user_question', allowedDecisions: [...both] },
      ]),
    ).toBeNull();
  });

  it('refuses a pause where any action lacks approve or reject', () => {
    expect(
      approvalActionCount('approval', [{ name: 'shell', allowedDecisions: ['approve'] }]),
    ).toBeNull();
    expect(
      approvalActionCount('approval', [{ name: 'shell', allowedDecisions: ['respond'] }]),
    ).toBeNull();
  });
});

describe('parseApprovalActionTap', () => {
  const data = approvalNotificationData({
    agentId: 'main',
    threadId: 'thr_1',
    pendingId: 'pend_1',
    actionCount: 2,
    title: 'Chat',
  });

  it('reads an approve tap back into its target', () => {
    expect(parseApprovalActionTap('approve', data)).toEqual({
      target: {
        agentId: 'main',
        threadId: 'thr_1',
        pendingId: 'pend_1',
        actionCount: 2,
        title: 'Chat',
      },
      decision: 'approve',
    });
    expect(parseApprovalActionTap('reject', data)?.decision).toBe('reject');
  });

  it('a plain tap is not a decision', () => {
    expect(parseApprovalActionTap(undefined, data)).toBeNull();
    expect(parseApprovalActionTap('expo.modules.notifications.actions.DEFAULT', data)).toBeNull();
  });

  it('rejects foreign or malformed payloads', () => {
    expect(parseApprovalActionTap('approve', { agentId: 'main', threadId: 'thr_1' })).toBeNull();
    expect(parseApprovalActionTap('approve', { ...data, pendingId: '' })).toBeNull();
    expect(parseApprovalActionTap('approve', { ...data, kind: 'reply' })).toBeNull();
  });

  it('defaults a garbled action count to one decision', () => {
    expect(
      parseApprovalActionTap('approve', { ...data, actionCount: 'many' })?.target.actionCount,
    ).toBe(1);
    expect(
      parseApprovalActionTap('approve', { ...data, actionCount: '0' })?.target.actionCount,
    ).toBe(1);
  });
});

describe('approvalDecisions / approvalActionKey', () => {
  it('builds one decision per action request', () => {
    expect(approvalDecisions('reject', 3)).toEqual([
      { type: 'reject' },
      { type: 'reject' },
      { type: 'reject' },
    ]);
    expect(approvalDecisions('approve', 0)).toEqual([{ type: 'approve' }]);
  });

  it('keys dedupe on the pause and the decision', () => {
    const tap = parseApprovalActionTap(
      'approve',
      approvalNotificationData({
        agentId: 'main',
        threadId: 'thr_1',
        pendingId: 'pend_1',
        actionCount: 1,
        title: '',
      }),
    );
    expect(tap).not.toBeNull();
    if (tap) {
      expect(approvalActionKey(tap)).toBe(approvalActionKey({ ...tap }));
      expect(approvalActionKey(tap)).not.toBe(approvalActionKey({ ...tap, decision: 'reject' }));
    }
  });
});
