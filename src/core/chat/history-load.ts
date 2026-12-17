/**
 * Reading a thread's history page when the thread is reopened: what the
 * server said, whether to ask again, and the open pause to restore.
 */

import type { HistoryMessage, HistoryPage, HitlPendingPayload } from '../api/types';
import { parseHitlRequest, type HitlPending } from './turn-reducer';

/** Polls of a still-projecting history before the screen offers Retry (~30s). */
export const HISTORY_RETRY_MAX_ATTEMPTS = 20;
const HISTORY_RETRY_DEFAULT_MS = 1500;
const HISTORY_RETRY_MIN_MS = 500;
const HISTORY_RETRY_MAX_MS = 5000;

/** A history page with every optional field resolved. */
export interface HistorySnapshot {
  messages: HistoryMessage[];
  hasMore: boolean;
  /** Effective page size the server applied, when it said. */
  limit: number | null;
  /** The server is still projecting the thread; `messages` is not the history yet. */
  loading: boolean;
  /** Server hint for the next attempt while `loading`. */
  retryAfterMs: number;
  /** A turn is still streaming on the server. */
  turnActive: boolean;
  /** The open pause, when it carries a pending id the client can answer. */
  hitlPending: HitlPendingPayload | null;
  hitl_policy?: HistoryPage['hitl_policy'];
  conversation_mode?: HistoryPage['conversation_mode'];
  pending_plan_path?: HistoryPage['pending_plan_path'];
}

/**
 * Resolves a history response. Older servers sent `hitl_pending` as a bare
 * boolean; without a pending id there is nothing to answer, so it reads as
 * no pause.
 */
export function normalizeHistoryPage(page: Partial<HistoryPage>): HistorySnapshot {
  const raw: unknown = page.hitl_pending;
  let hitlPending: HitlPendingPayload | null = null;
  if (typeof raw === 'object' && raw !== null) {
    const candidate = raw as Partial<HitlPendingPayload>;
    if (typeof candidate.pending_id === 'string' && candidate.pending_id.length > 0) {
      hitlPending = {
        pending_id: candidate.pending_id,
        action_requests: Array.isArray(candidate.action_requests) ? candidate.action_requests : [],
        review_configs: Array.isArray(candidate.review_configs) ? candidate.review_configs : [],
      };
    }
  }
  const retry = page.history_retry_after_ms;
  return {
    messages: Array.isArray(page.messages) ? page.messages : [],
    hasMore: page.has_more === true,
    limit: typeof page.limit === 'number' && page.limit > 0 ? page.limit : null,
    loading: page.history_loading === true,
    retryAfterMs:
      typeof retry === 'number' && Number.isFinite(retry) && retry > 0
        ? retry
        : HISTORY_RETRY_DEFAULT_MS,
    turnActive: page.turn_active === true,
    hitlPending,
    hitl_policy: page.hitl_policy,
    conversation_mode: page.conversation_mode,
    pending_plan_path: page.pending_plan_path,
  };
}

/**
 * How long to wait before asking for the history again, or null to stop:
 * the page is ready, or `attempt` (0-based count of retries already made)
 * used up the budget. The server hint is clamped so a bad value can neither
 * spin nor stall the screen.
 */
export function historyRetryDelay(snapshot: HistorySnapshot, attempt: number): number | null {
  if (!snapshot.loading || attempt >= HISTORY_RETRY_MAX_ATTEMPTS) {
    return null;
  }
  return Math.max(HISTORY_RETRY_MIN_MS, Math.min(snapshot.retryAfterMs, HISTORY_RETRY_MAX_MS));
}

/** The card state for a pause reported by history, ready for `historyLoaded`. */
export function hitlFromHistory(
  pending: HitlPendingPayload | null,
  titles: { hitlTitle: string; hitlQuestionTitle: string },
): HitlPending | null {
  if (!pending) {
    return null;
  }
  const parsed = parseHitlRequest(
    {
      pending_id: pending.pending_id,
      action_requests: pending.action_requests,
      review_configs: pending.review_configs,
    },
    titles.hitlTitle,
    titles.hitlQuestionTitle,
  );
  return {
    pendingId: pending.pending_id,
    summary: parsed.summary,
    actionType: parsed.actionType,
    questions: parsed.questions,
    allowedDecisions: parsed.allowedDecisions,
    actions: parsed.actions,
    calls: parsed.calls,
  };
}

/**
 * True when a live frame says the turn paused for the user but this screen
 * holds no approval card to answer it with — the `hitl_required` frame was
 * missed (socket down or app backgrounded while the pause happened) and the
 * pause must be re-read from history (`hitl_pending`) to sync the card.
 * With a card already on screen there is nothing to sync.
 */
export function hitlSyncNeeded(frame: unknown, hasPendingCard: boolean): boolean {
  if (hasPendingCard || typeof frame !== 'object' || frame === null) {
    return false;
  }
  const fields = frame as { type?: unknown; phase?: unknown; hitl_paused?: unknown };
  if (fields.type === 'turn.resumed') {
    return fields.phase === 'hitl_paused';
  }
  if (fields.type === 'done' || fields.type === 'turn.ended') {
    return fields.hitl_paused === true;
  }
  return false;
}
