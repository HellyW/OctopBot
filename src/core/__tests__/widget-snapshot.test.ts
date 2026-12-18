import { buildWidgetSnapshot } from '../widget-snapshot';

describe('buildWidgetSnapshot', () => {
  it('counts approvals, sorts recent, builds deep links', () => {
    const snapshot = buildWidgetSnapshot(
      [
        {
          agentId: 'main',
          items: [
            { threadId: 'thr_1', title: 'Old', lastActive: 10, activity: 'idle' },
            { threadId: 'thr_2', title: 'Waiting', lastActive: 30, activity: 'needsAnswer' },
            { threadId: 'thr_3', title: '  ', lastActive: 40, activity: 'needsAnswer' },
          ],
        },
        {
          agentId: 'coder',
          items: [{ threadId: 'thr_4', title: 'Newest', lastActive: 50, activity: 'replying' }],
        },
      ],
      99,
    );
    expect(snapshot.pendingApprovals).toBe(2);
    expect(snapshot.recent.map(r => r.threadId)).toEqual(['thr_4', 'thr_2', 'thr_1']);
    expect(snapshot.recent[0].url).toBe('octopbot://chat/thr_4?agent=coder&title=Newest');
    expect(snapshot.newChatUrl).toBe('octopbot://chat/new');
    expect(snapshot.approvalsUrl).toContain('thr_2');
    expect(snapshot.updatedAt).toBe(99);
  });

  it('falls back to chat home with nothing waiting', () => {
    expect(buildWidgetSnapshot([]).approvalsUrl).toBe('octopbot://chat');
  });
});
