import { countUnreadThreads } from '../count-unread';

describe('countUnreadThreads', () => {
  it('counts threads with unread replies, not messages', () => {
    const groups = [
      { items: [{ unreadCount: 3 }, { unreadCount: 0 }, { unreadCount: 1 }] },
      { items: [{ unreadCount: 0 }] },
    ];
    expect(countUnreadThreads(groups)).toBe(2);
  });

  it('returns zero for empty or all-read groups', () => {
    expect(countUnreadThreads([])).toBe(0);
    expect(countUnreadThreads([{ items: [] }, { items: [{ unreadCount: 0 }] }])).toBe(0);
  });
});

describe('main-chat internal threads', () => {
  it('never badges the data/router threads, but counts the main chat', () => {
    const groups = [
      {
        items: [
          { unreadCount: 5, title: '主聊数据' },
          { unreadCount: 2, title: '主聊路由' },
          { unreadCount: 1, title: '主聊' },
          { unreadCount: 1, title: '普通对话' },
        ],
      },
    ];
    expect(countUnreadThreads(groups)).toBe(2);
  });
});
