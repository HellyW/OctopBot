import { MAIN_CHAT_DATA_THREAD_TITLE, MAIN_CHAT_ROUTER_THREAD_TITLE } from '@/core/main-chat';

/** Structural slice of the drawer's task groups — keeps the count pure. */
interface UnreadGroup {
  items: { unreadCount: number; title?: string }[];
}

/**
 * Number of threads carrying unread replies, across all expert groups.
 * The main chat's internal data/router threads are machinery, not
 * conversations: their unread counters (snapshot backups, classification
 * turns) must never badge. The main-chat thread itself counts — that is
 * the main chat's unread.
 */
export function countUnreadThreads(groups: UnreadGroup[]): number {
  return groups.reduce(
    (sum, group) =>
      sum +
      group.items.filter(
        item =>
          item.unreadCount > 0 &&
          item.title?.trim() !== MAIN_CHAT_DATA_THREAD_TITLE &&
          item.title?.trim() !== MAIN_CHAT_ROUTER_THREAD_TITLE,
      ).length,
    0,
  );
}
