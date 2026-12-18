/** The app's main sections, reached from the drawer (there is no tab bar). */
export const DRAWER_SECTIONS = ['chat', 'experts', 'automation', 'me'] as const;

export type DrawerSection = (typeof DRAWER_SECTIONS)[number];

/**
 * The section on screen, from the router's segments: a screen inside the tab
 * group (`(tabs)/experts/…`) belongs to that section; a screen pushed over the
 * group (settings, knowledge, …) belongs to none.
 */
export function drawerSection(segments: readonly string[]): DrawerSection | null {
  if (segments[0] !== '(tabs)') {
    return null;
  }
  const name = segments[1];
  return DRAWER_SECTIONS.find(section => section === name) ?? null;
}

/** Which conversation surface the full-width panel swipe belongs to. */
export type ChatSwipeKind = 'home' | 'thread';

/**
 * The conversation surface on screen, from the router's segments. The
 * landing routes (`/`, unknown paths, the dev session link) redirect to
 * the chat home, and segments are empty until the first navigation state
 * lands — both count as the chat home, so the swipe gesture mounts
 * enabled on cold start instead of flipping disabled → enabled when the
 * redirect settles (a first swipe before any menu tap must already work).
 * Pushed screens and other sections get no full-width swipe: they keep
 * the system back gesture and the drawer's edge strip.
 */
export function chatSwipeKind(segments: readonly string[]): ChatSwipeKind | null {
  if (segments.length === 0) {
    return 'home';
  }
  if (segments[0] === 'index' || segments[0] === '+not-found' || segments[0] === 'dev-session') {
    return 'home';
  }
  if (segments[0] !== '(tabs)' || segments[1] !== 'chat') {
    return null;
  }
  return segments.length >= 3 && segments[2] !== 'index' ? 'thread' : 'home';
}
