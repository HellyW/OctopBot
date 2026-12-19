import { pickPreferredThread, type ThreadResumeCandidate } from '../preferred-thread';

function thread(
  overrides: Partial<ThreadResumeCandidate> & { thread_id: string },
): ThreadResumeCandidate {
  return {
    title: null,
    pinned: false,
    is_active: false,
    has_messages: false,
    last_active: 0,
    created_at: 0,
    ...overrides,
  };
}

describe('pickPreferredThread', () => {
  it('returns null when the expert has no threads', () => {
    expect(pickPreferredThread([])).toBeNull();
  });

  it('reopens the dashboard-bound thread even when a newer chat exists', () => {
    const picked = pickPreferredThread([
      thread({ thread_id: 'new', title: 'Later', has_messages: true, last_active: 200 }),
      thread({
        thread_id: 'bound',
        title: 'Earlier',
        is_active: true,
        has_messages: true,
        last_active: 100,
      }),
    ]);
    expect(picked?.thread_id).toBe('bound');
  });

  it('prefers a conversation with a real title over a blank new chat', () => {
    const picked = pickPreferredThread([
      thread({ thread_id: 'blank', title: 'New Chat', has_messages: true, last_active: 300 }),
      thread({ thread_id: 'real', title: 'Deploy notes', has_messages: true, last_active: 100 }),
    ]);
    expect(picked?.thread_id).toBe('real');
  });

  it('keeps a message-only thread ahead of an empty placeholder', () => {
    const picked = pickPreferredThread([
      thread({ thread_id: 'empty', created_at: 50 }),
      thread({ thread_id: 'spoke', has_messages: true, last_active: 20 }),
    ]);
    expect(picked?.thread_id).toBe('spoke');
  });

  it('uses pinned then recency when nothing is bound', () => {
    const picked = pickPreferredThread([
      thread({ thread_id: 'recent', title: 'Recent', has_messages: true, last_active: 500 }),
      thread({
        thread_id: 'pinned',
        title: 'Pinned',
        pinned: true,
        has_messages: true,
        last_active: 10,
      }),
    ]);
    expect(picked?.thread_id).toBe('pinned');
  });

  it('never resumes the main-chat or router machinery threads', () => {
    expect(
      pickPreferredThread([
        thread({ thread_id: 'main', title: '主聊', is_active: true, last_active: 900 }),
        thread({ thread_id: 'router', title: '主聊路由', last_active: 800 }),
      ]),
    ).toBeNull();
    const picked = pickPreferredThread([
      thread({ thread_id: 'main', title: '主聊', is_active: true, last_active: 900 }),
      thread({ thread_id: 'real', title: 'Deploy notes', has_messages: true, last_active: 100 }),
    ]);
    expect(picked?.thread_id).toBe('real');
  });

  it('falls back to the newest empty thread when every row is blank', () => {
    const picked = pickPreferredThread([
      thread({ thread_id: 'older', created_at: 10 }),
      thread({ thread_id: 'newer', created_at: 40 }),
    ]);
    expect(picked?.thread_id).toBe('newer');
  });
});
