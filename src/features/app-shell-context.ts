import { createContext, useContext } from 'react';

import type { DrawerRoute, DrawerTaskGroup, DrawerThread } from '@/components/AppDrawer';
import type { AgentSummary } from '@/core/api/types';
import type { ThreadActivity } from '@/core/chat/thread-activity';

/**
 * Isolated from `app-shell.tsx` so Fast Refresh of provider logic does not
 * recreate the context object (which would make consumers see `null`).
 */

/** The conversation currently on screen (non-reactive ref reads). */
export type ActiveChat = { agentId: string; threadId: string };

export interface AppShellValue {
  /** Requested drawer state — the drawer animates toward it. */
  drawerOpen: boolean;
  /**
   * True from the moment the drawer opens until its close animation has
   * finished. Chrome that must not overlap the drawer keys on this.
   */
  drawerPresented: boolean;
  openDrawer: () => void;
  /** Edge drag began: mount the drawer (still closed) so it can follow. */
  beginDrawerDrag: () => void;
  closeDrawer: () => void;
  /** Called by the drawer once its close animation completes. */
  finishDrawerClose: () => void;
  /** Requested expert-panel state — the panel animates toward it. */
  expertOpen: boolean;
  /** True while the expert panel is mounted (open or animating shut). */
  expertPresented: boolean;
  openExpert: () => void;
  /** Chat swipe locked leftward: mount the panel so it can follow. */
  beginExpertDrag: () => void;
  closeExpert: () => void;
  /** Called by the panel once its close animation completes. */
  finishExpertClose: () => void;
  /** The on-screen conversation's expert summary, when known. */
  activeAgent: AgentSummary | null;
  /** Opens the active expert's detail/settings screen. */
  openActiveExpertDetail: () => void;
  drawerGroups: DrawerTaskGroup[];
  /** The conversation on screen when the drawer opened, if any. */
  drawerActiveChat: ActiveChat | null;
  /** Refetches the drawer tree (agents + threads) from the server. */
  reload: () => void;
  /** The conversation currently on screen, if any. */
  getActiveChat: () => ActiveChat | null;
  navigate: (route: DrawerRoute) => void;
  /** Loads an expert's threads into the drawer tree (first expand). */
  loadGroupThreads: (group: DrawerTaskGroup) => void;
  /** Opens an existing conversation thread. */
  openThread: (group: DrawerTaskGroup, thread: { threadId: string; title: string }) => void;
  /**
   * Opens a conversation from anywhere (drawer, notification tap) without
   * stacking a second conversation screen.
   */
  openConversation: (agentId: string, threadId: string, title?: string) => void;
  /** Chat screens register the conversation currently on screen. */
  setActiveChat: (chat: ActiveChat | null) => void;
  /** Clear only if `chat` is still the registered active conversation. */
  clearActiveChatIf: (chat: ActiveChat) => void;
  /** Zeroes a thread's local unread badge after the server confirm arrives. */
  markThreadRead: (agentId: string, threadId: string) => void;
  /**
   * The conversation on screen reports a reply starting or ending, or an
   * approval appearing, so its drawer row changes without a refetch.
   */
  reportThreadActivity: (agentId: string, threadId: string, activity: ThreadActivity) => void;
  pinThread: (group: DrawerTaskGroup, thread: DrawerThread) => void;
  /** Optimistic rename; rolls back and alerts when the server refuses. */
  renameThread: (group: DrawerTaskGroup, thread: DrawerThread, title: string) => void;
  deleteThread: (group: DrawerTaskGroup, thread: DrawerThread) => void;
}

export const AppShellContext = createContext<AppShellValue | null>(null);

export function useAppShell(): AppShellValue {
  const value = useContext(AppShellContext);
  if (!value) {
    throw new Error('useAppShell must be used inside AppShellProvider');
  }
  return value;
}
