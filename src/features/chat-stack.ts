/**
 * Reads the chat tab's stack out of the navigation state, so the drawer can
 * open a conversation without piling thread screens on top of each other.
 *
 * Pure: the state is passed in, nothing here imports the router.
 */

/** The parts of a navigation state this module looks at. */
export interface NavStateLike {
  key?: string;
  index?: number;
  routes: readonly NavRouteLike[];
}

export interface NavRouteLike {
  name: string;
  state?: NavStateLike;
}

/** Route names, as they appear in the navigation state. */
const TABS_ROUTE = '(tabs)';
const CHAT_TAB = 'chat';
const THREAD_ROUTE = '[threadId]';

function focusedRoute(state: NavStateLike): NavRouteLike | undefined {
  return state.routes[state.index ?? state.routes.length - 1];
}

export interface ChatStackInfo {
  /** The chat tab is the tab on screen. */
  chatFocused: boolean;
  /** A conversation screen is on top of the chat stack (visible or not). */
  threadOnTop: boolean;
  /** The chat stack's state key, to address it while another tab is on screen. */
  chatStackKey?: string;
}

/**
 * Follows the focused routes down to the tab group and reports what the chat
 * stack holds. Null when the tab group is not on screen.
 */
export function readChatStack(root: NavStateLike | undefined): ChatStackInfo | null {
  let state = root;
  while (state) {
    const route = focusedRoute(state);
    if (!route) {
      return null;
    }
    if (route.name === TABS_ROUTE) {
      const tabs = route.state;
      if (!tabs) {
        return null;
      }
      const chatState = tabs.routes.find(r => r.name === CHAT_TAB)?.state;
      const top = chatState ? focusedRoute(chatState) : undefined;
      return {
        chatFocused: focusedRoute(tabs)?.name === CHAT_TAB,
        threadOnTop: top?.name === THREAD_ROUTE,
        chatStackKey: chatState?.key,
      };
    }
    state = route.state;
  }
  return null;
}

/**
 * How the drawer opens a conversation:
 * - `close`: it is the conversation already on screen — only the drawer goes.
 * - `focus`: it is already on top of the chat stack, but another tab is on
 *   screen — switch back to the chat tab to reveal it.
 * - `replace`: another conversation is on screen — swap it out.
 * - `rebase`: a conversation sits on top of the chat stack behind another
 *   tab — go back to the chat home first, then open the new one.
 * - `push`: the chat home is on top — open the conversation over it.
 */
export type ThreadOpenPlan = 'close' | 'focus' | 'replace' | 'rebase' | 'push';

export function planThreadOpen(stack: ChatStackInfo | null, alreadyOpen: boolean): ThreadOpenPlan {
  if (alreadyOpen) {
    return stack && !stack.chatFocused ? 'focus' : 'close';
  }
  if (!stack?.threadOnTop) {
    return 'push';
  }
  return stack.chatFocused ? 'replace' : 'rebase';
}
