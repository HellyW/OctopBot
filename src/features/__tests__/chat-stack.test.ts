import { planThreadOpen, readChatStack, type NavStateLike } from '../chat-stack';

/** Root state with the tab group focused; the router wraps it in its own slot. */
function rootWith(tabs: NavStateLike): NavStateLike {
  return {
    index: 0,
    routes: [{ name: '__root', state: { index: 0, routes: [{ name: '(tabs)', state: tabs }] } }],
  };
}

function tabsWith(focused: string, chatRoutes: string[] | null): NavStateLike {
  const names = ['chat', 'experts', 'automation', 'me'];
  return {
    index: names.indexOf(focused),
    routes: names.map(name =>
      name === 'chat' && chatRoutes
        ? {
            name,
            state: { index: chatRoutes.length - 1, routes: chatRoutes.map(n => ({ name: n })) },
          }
        : { name },
    ),
  };
}

describe('readChatStack', () => {
  it('sees a conversation on top of the focused chat tab', () => {
    expect(readChatStack(rootWith(tabsWith('chat', ['index', '[threadId]'])))).toEqual({
      chatFocused: true,
      threadOnTop: true,
    });
  });

  it('sees the chat home on top', () => {
    expect(readChatStack(rootWith(tabsWith('chat', ['index'])))).toEqual({
      chatFocused: true,
      threadOnTop: false,
    });
  });

  it('sees a conversation left open behind another tab', () => {
    expect(readChatStack(rootWith(tabsWith('me', ['index', '[threadId]'])))).toEqual({
      chatFocused: false,
      threadOnTop: true,
    });
  });

  it('treats a chat tab that was never opened as having no conversation', () => {
    expect(readChatStack(rootWith(tabsWith('experts', null)))).toEqual({
      chatFocused: false,
      threadOnTop: false,
    });
  });

  it('defaults the focused route to the last one when the index is missing', () => {
    const chat = { routes: [{ name: 'index' }, { name: '[threadId]' }] };
    const root = {
      routes: [{ name: '(tabs)', state: { routes: [{ name: 'chat', state: chat }] } }],
    };
    expect(readChatStack(root)).toEqual({ chatFocused: true, threadOnTop: true });
  });

  it('reports the chat stack key so it can be popped from another tab', () => {
    const tabs = tabsWith('me', ['index', '[threadId]']);
    const routes = tabs.routes.map(r =>
      r.name === 'chat' && r.state ? { ...r, state: { ...r.state, key: 'stack-chat' } } : r,
    );
    expect(readChatStack(rootWith({ ...tabs, routes }))?.chatStackKey).toBe('stack-chat');
  });

  it('returns null when the tabs are not on screen', () => {
    const root = {
      index: 1,
      routes: [{ name: '(tabs)', state: tabsWith('chat', ['index']) }, { name: 'settings' }],
    };
    expect(readChatStack(root)).toBeNull();
    expect(readChatStack(undefined)).toBeNull();
    expect(readChatStack({ routes: [] })).toBeNull();
  });
});

describe('planThreadOpen', () => {
  it('only closes the drawer for the conversation already open', () => {
    expect(planThreadOpen({ chatFocused: true, threadOnTop: true }, true)).toBe('close');
  });

  it('focuses the chat tab when the open conversation is behind another tab', () => {
    expect(planThreadOpen({ chatFocused: false, threadOnTop: true }, true)).toBe('focus');
  });

  it('swaps out another conversation on screen', () => {
    expect(planThreadOpen({ chatFocused: true, threadOnTop: true }, false)).toBe('replace');
  });

  it('goes back to the chat home first when a conversation is left behind another tab', () => {
    expect(planThreadOpen({ chatFocused: false, threadOnTop: true }, false)).toBe('rebase');
  });

  it('pushes over the chat home', () => {
    expect(planThreadOpen({ chatFocused: true, threadOnTop: false }, false)).toBe('push');
    expect(planThreadOpen({ chatFocused: false, threadOnTop: false }, false)).toBe('push');
    expect(planThreadOpen(null, false)).toBe('push');
  });
});
