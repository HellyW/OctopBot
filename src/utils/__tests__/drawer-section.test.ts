import { chatSwipeKind, drawerSection } from '../drawer-section';

describe('drawerSection', () => {
  it('names the section of a screen inside the tab group', () => {
    expect(drawerSection(['(tabs)', 'experts'])).toBe('experts');
    expect(drawerSection(['(tabs)', 'chat', '[threadId]'])).toBe('chat');
    expect(drawerSection(['(tabs)', 'me'])).toBe('me');
  });

  it('has no section for screens pushed over the group', () => {
    expect(drawerSection(['settings'])).toBeNull();
    expect(drawerSection(['knowledge', '[id]'])).toBeNull();
    expect(drawerSection([])).toBeNull();
  });

  it('ignores unknown routes inside the group', () => {
    expect(drawerSection(['(tabs)', 'elsewhere'])).toBeNull();
  });
});

describe('chatSwipeKind', () => {
  it('counts the landing routes as the chat home so the swipe mounts enabled', () => {
    // Cold start: segments are empty until the first navigation state,
    // then the landing route redirects to the chat home. The gesture
    // must be enabled from its first mount, not flip on after the
    // redirect settles.
    expect(chatSwipeKind([])).toBe('home');
    expect(chatSwipeKind(['index'])).toBe('home');
    expect(chatSwipeKind(['+not-found'])).toBe('home');
    expect(chatSwipeKind(['dev-session'])).toBe('home');
  });

  it('names the chat home and thread surfaces', () => {
    expect(chatSwipeKind(['(tabs)', 'chat'])).toBe('home');
    expect(chatSwipeKind(['(tabs)', 'chat', 'index'])).toBe('home');
    expect(chatSwipeKind(['(tabs)', 'chat', '[threadId]'])).toBe('thread');
  });

  it('leaves pushed screens and other sections to their own gestures', () => {
    expect(chatSwipeKind(['settings'])).toBeNull();
    expect(chatSwipeKind(['knowledge', '[id]'])).toBeNull();
    expect(chatSwipeKind(['(tabs)', 'experts'])).toBeNull();
    expect(chatSwipeKind(['(tabs)', 'me'])).toBeNull();
  });
});
