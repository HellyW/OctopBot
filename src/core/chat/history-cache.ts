/**
 * Cached newest history page for a reopened thread: what is kept on disk,
 * how it is read back, and how the refreshed page joins it. Only the rows
 * (plus the paging facts) are cached — the open pause, the streaming state,
 * the approval policy and the conversation mode are live server state and
 * are never restored from disk, so a stale card can never be answered.
 */

import type { HistoryMessage } from '../api/types';
import type { HistorySnapshot } from './history-load';
import { joinHistoryRows } from './history-paging';
import type { ChatTurn } from './turn-reducer';

/** The newest page as stored: rows oldest-first, as the server sent them. */
export interface CachedHistoryPage {
  messages: HistoryMessage[];
  hasMore: boolean;
  /** Effective page size the server applied, when it said. */
  limit: number | null;
}

/** Data-cache key for one thread of one expert (the scope isolates the account). */
export function historyCacheKey(agentId: string, threadId: string): string {
  return `thread-history:${agentId}:${threadId}`;
}

/** The part of a fresh page worth keeping for the next open. */
export function cachedHistoryPage(page: HistorySnapshot): CachedHistoryPage {
  return { messages: page.messages, hasMore: page.hasMore, limit: page.limit };
}

/**
 * Validate a value read back from disk; null for anything this module did
 * not write (corrupt, foreign, or from an older shape), so the screen
 * falls back to the plain loading path instead of replaying junk rows.
 */
export function parseCachedHistoryPage(raw: unknown): CachedHistoryPage | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const candidate = raw as Partial<CachedHistoryPage>;
  if (!Array.isArray(candidate.messages) || typeof candidate.hasMore !== 'boolean') {
    return null;
  }
  if (candidate.limit !== null && typeof candidate.limit !== 'number') {
    return null;
  }
  for (const row of candidate.messages) {
    if (typeof row !== 'object' || row === null) {
      return null;
    }
    const message = row as Partial<HistoryMessage>;
    if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'tool') {
      return null;
    }
    if (!Array.isArray(message.content)) {
      return null;
    }
  }
  return {
    messages: candidate.messages,
    hasMore: candidate.hasMore,
    limit: candidate.limit ?? null,
  };
}

/**
 * The cached page as a snapshot to render while the refresh is in flight:
 * no pause, nothing streaming — those are only ever taken from the server.
 */
export function historySnapshotFromCache(cached: CachedHistoryPage): HistorySnapshot {
  return {
    messages: cached.messages,
    hasMore: cached.hasMore,
    limit: cached.limit,
    loading: false,
    retryAfterMs: 0,
    turnActive: false,
    hitlPending: null,
  };
}

/**
 * Rows to show once the refreshed newest page lands. While the screen still
 * holds exactly the cached rows (`held` is that very array), the fresh page
 * replaces them outright, so a row deleted or edited on the server does not
 * linger; once older pages were joined in front, they stay and the fresh
 * page joins over them, newest copy winning.
 */
export function refreshedHistoryRows(
  held: HistoryMessage[],
  cachedRows: HistoryMessage[] | null,
  fresh: HistoryMessage[],
): HistoryMessage[] {
  return held === cachedRows ? fresh : joinHistoryRows(held, fresh);
}

/**
 * True when dispatching `replay` would redraw exactly the turns already on
 * screen — the refresh came back identical to the cache, so the screen can
 * keep the current turn objects and nothing re-renders or moves.
 */
export function historyTurnsUnchanged(current: ChatTurn[], replay: ChatTurn[]): boolean {
  if (current.length !== replay.length) {
    return false;
  }
  return current.every((turn, index) => {
    const next = replay[index];
    if (turn.id !== next.id || turn.kind !== next.kind) {
      return false;
    }
    if (
      turn.kind === 'hitl' ||
      next.kind === 'hitl' ||
      turn.kind === 'route' ||
      next.kind === 'route'
    ) {
      // Same id and kind: the same card. A replay never carries one, so in
      // practice this only holds when both lists are the live transcript.
      return true;
    }
    if (turn.text !== next.text) {
      return false;
    }
    if (turn.kind === 'assistant' && next.kind === 'assistant') {
      return (
        turn.process?.tools === next.process?.tools &&
        turn.process?.thinking === next.process?.thinking &&
        turn.process?.steps.length === next.process?.steps.length
      );
    }
    if (turn.kind === 'user' && next.kind === 'user') {
      const held = turn.attachments ?? [];
      const fresh = next.attachments ?? [];
      return (
        held.length === fresh.length &&
        held.every((attachment, i) => attachment.workspace_path === fresh[i].workspace_path)
      );
    }
    return true;
  });
}
