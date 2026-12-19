/**
 * Which conversation to reopen, matching the web console's
 * `pickPreferredSession` (`dashboard/src/pages/Chat/hooks/useSessions.ts`).
 *
 * The list is ordered the way `GET /api/agents/{id}/threads` returns it:
 * pinned first, then recency (empty threads use `created_at`), then id.
 * The bound dashboard thread (`is_active`) wins even when it is empty.
 * Otherwise a conversation with content beats a blank "New Chat".
 */

import {
  MAIN_CHAT_DATA_THREAD_TITLE,
  MAIN_CHAT_ROUTER_THREAD_TITLE,
  MAIN_CHAT_THREAD_TITLE,
} from '../main-chat';

const BLANK_TITLE = 'New Chat';

export interface ThreadResumeCandidate {
  thread_id: string;
  title?: string | null;
  pinned?: boolean;
  /** True when this user's dashboard session is bound to the thread. */
  is_active?: boolean;
  has_messages?: boolean;
  last_active?: string | number | null;
  created_at?: string | number | null;
}

function epoch(value: string | number | null | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 0 ? value : 0;
  }
  if (typeof value !== 'string') {
    return 0;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return 0;
  }
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && String(numeric) === trimmed) {
    return numeric > 0 ? numeric : 0;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed / 1000 : 0;
}

/** Display title. An empty title is the web client's "New Chat" placeholder. */
function displayTitle(title: string | null | undefined): string {
  const text = (title ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text || BLANK_TITLE;
}

function hasActivity(thread: ThreadResumeCandidate): boolean {
  if (thread.has_messages) {
    return true;
  }
  if (displayTitle(thread.title) !== BLANK_TITLE) {
    return true;
  }
  return epoch(thread.last_active) > 0;
}

function recency(thread: ThreadResumeCandidate): number {
  const last = epoch(thread.last_active);
  return last > 0 ? last : epoch(thread.created_at);
}

/** Server list order, so the last-resort pick is the same row the web client uses. */
export function sortThreadsForResume<T extends ThreadResumeCandidate>(threads: readonly T[]): T[] {
  return [...threads].sort((a, b) => {
    const pinA = Boolean(a.pinned);
    const pinB = Boolean(b.pinned);
    if (pinA !== pinB) {
      return pinA ? -1 : 1;
    }
    const recent = recency(b) - recency(a);
    if (recent !== 0) {
      return recent;
    }
    return b.thread_id.localeCompare(a.thread_id);
  });
}

/** The thread to open, or null when this expert has no conversations at all. */
export function pickPreferredThread<T extends ThreadResumeCandidate>(
  threads: readonly T[],
): T | null {
  // The main-chat and router threads are machinery, not conversations to
  // resume: with the main chat off they must not hijack the expert's entry
  // (an empty thread titled 主聊), and with it on the main chat is entered
  // through its own path, never through resume.
  const resumable = threads.filter(thread => {
    const title = displayTitle(thread.title);
    return (
      title !== MAIN_CHAT_THREAD_TITLE &&
      title !== MAIN_CHAT_ROUTER_THREAD_TITLE &&
      title !== MAIN_CHAT_DATA_THREAD_TITLE
    );
  });
  if (resumable.length === 0) {
    return null;
  }
  const ordered = sortThreadsForResume(resumable);
  return (
    ordered.find(thread => thread.is_active) ??
    ordered.find(thread => hasActivity(thread) && displayTitle(thread.title) !== BLANK_TITLE) ??
    ordered.find(thread => hasActivity(thread)) ??
    ordered.find(thread => displayTitle(thread.title) !== BLANK_TITLE) ??
    ordered[0] ??
    null
  );
}
