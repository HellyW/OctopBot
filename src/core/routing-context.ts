/**
 * Fork extension (alpha.31): context-aware routing.
 *
 * Wilson's rule (2026-12-20): a message often only makes sense against
 * the previous exchange, so the fallback expert is the PREVIOUS expert,
 * not the configured default. The default expert is the fallback only
 * when there is no usable previous exchange.
 *
 * Expert-first still holds: context is an input to expert matching, not
 * a hijack. A decision that confidently names another expert (clear new
 * domain) stands; context only replaces a would-be default fallback,
 * and pins pure follow-ups / anaphoric continuations to the previous
 * expert's thread.
 */

import {
  distinctiveTokens,
  isFollowUpMessage,
  matchedDistinctiveTokens,
  type MainChatEntry,
  type MainChatRouteDecision,
} from './main-chat';

/** The previous routed exchange, as routing context. */
export interface PreviousRouteContext {
  agentId: string;
  agentName: string;
  threadId: string;
  threadTitle: string;
  userText: string;
  assistantText: string;
  at: number;
}

/** Context older than a day is stale: yesterday's expert must not claim
 * today's first message. */
export const ROUTING_CONTEXT_MAX_AGE_MS = 24 * 3_600_000;

/** How many recent exchanges routing considers as context segments. A
 * message may continue any of them, not just the latest (Wilson
 * 2026-12-20): the related segment's expert + thread is where it goes
 * back to. */
export const ROUTING_CONTEXT_SEGMENTS = 8;

/** Recent routed exchanges within the freshness window, newest first. */
export function recentRouteContexts(
  entries: readonly MainChatEntry[],
  now: number = Date.now(),
  limit: number = ROUTING_CONTEXT_SEGMENTS,
): PreviousRouteContext[] {
  const contexts: PreviousRouteContext[] = [];
  for (let i = entries.length - 1; i >= 0 && contexts.length < limit; i -= 1) {
    const entry = entries[i];
    if (!entry.agentId || !entry.threadId) continue;
    if (now - entry.at >= ROUTING_CONTEXT_MAX_AGE_MS) break;
    contexts.push({
      agentId: entry.agentId,
      agentName: entry.agentName,
      threadId: entry.threadId,
      threadTitle: entry.threadTitle,
      userText: entry.userText,
      assistantText: entry.assistantText,
      at: entry.at,
    });
  }
  return contexts;
}

/** Last routed exchange within the freshness window, or null. */
export function previousRouteContext(
  entries: readonly MainChatEntry[],
  now: number = Date.now(),
): PreviousRouteContext | null {
  return recentRouteContexts(entries, now, 1)[0] ?? null;
}

// Anaphoric leads: the message points at the previous exchange instead
// of naming its own topic （那这个呢 / 刚才那个 / 它为什么…).
const ANAPHORIC_LEAD =
  /^(那|那么|这个|那个|这些|那些|它|他|她|他们|刚才|刚刚|上面|前面|上文|之前说的|你说的|你刚才|按你说的|照你说的|所以|也就是说|换句话说)/;
// 「那…呢」 / trailing 呢 on a short question: elliptical follow-up.
const ELLIPTICAL_NE = /^那[^，。；]{0,24}呢[。？?！! ]*$/;
const TRAILING_NE = /呢[。？?！! ]*$/;

/**
 * How a message relates to the previous exchange:
 * - `followup`: no topic of its own (pure continuation / anaphora /
 *   ellipsis) — pin to the previous expert + thread, never classify.
 * - `related`: carries its own words but strongly overlaps the previous
 *   exchange's topic — the previous expert is the preferred owner and
 *   the fallback if no other expert clearly wins.
 * - `new`: independent topic — route on its own merits.
 */
export type ContextRelation = 'followup' | 'related' | 'new';

export function contextRelation(
  message: string,
  previous: PreviousRouteContext | null,
): ContextRelation {
  const trimmed = message.trim();
  if (!trimmed || !previous) return 'new';
  if (isFollowUpMessage(trimmed)) return 'followup';
  const previousText = `${previous.userText} ${previous.assistantText.slice(0, 2000)}`;
  const matched = matchedDistinctiveTokens(trimmed, previousText);
  const messageTokens = distinctiveTokens(trimmed);
  const overlap = messageTokens.size > 0 ? matched.length / messageTokens.size : 0;
  // Short + anaphoric/elliptical: the referent can only be the previous
  // exchange, even when a couple of topic words ride along.
  if (
    trimmed.length <= 40 &&
    (ANAPHORIC_LEAD.test(trimmed) || ELLIPTICAL_NE.test(trimmed)) &&
    (matched.length >= 1 || trimmed.length <= 16)
  ) {
    return 'followup';
  }
  if (trimmed.length <= 24 && TRAILING_NE.test(trimmed) && matched.length >= 1) {
    return 'followup';
  }
  // Strong topical overlap with the previous exchange. Two distinctive
  // shared tokens, or most of a short message's tokens, means the user
  // is still on the same matter even without an explicit referent.
  if (matched.length >= 2 && overlap >= 0.34) return 'related';
  if (matched.length >= 3) return 'related';
  return 'new';
}

/**
 * The context segment a message most strongly continues, or null.
 * Every recent segment is scored on distinctive-token overlap with its
 * question + reply; the best segment wins only on a clear related
 * signal (same bar as {@link contextRelation}), with recency breaking
 * near-ties. Pure follow-ups are excluded here — anaphora refers to
 * the latest exchange and is pinned before classification.
 */
export function bestRelatedContext(
  message: string,
  contexts: readonly PreviousRouteContext[],
): PreviousRouteContext | null {
  const trimmed = message.trim();
  if (!trimmed || contexts.length === 0) return null;
  const messageTokens = distinctiveTokens(trimmed);
  if (messageTokens.size === 0) return null;
  let best: { context: PreviousRouteContext; matched: number; overlap: number } | null = null;
  for (const context of contexts) {
    const text = `${context.userText} ${context.assistantText.slice(0, 2000)}`;
    const matched = matchedDistinctiveTokens(trimmed, text).length;
    const overlap = matched / messageTokens.size;
    if (!((matched >= 2 && overlap >= 0.34) || matched >= 3)) continue;
    // Newest-first input: only a strictly stronger older segment
    // displaces a newer one, so near-ties stay with the recent topic.
    if (!best || matched > best.matched + 1 || (matched === best.matched + 1 && overlap > best.overlap)) {
      best = { context, matched, overlap };
    }
  }
  return best?.context ?? null;
}

/**
 * The context segment whose expert is most similar to the message —
 * the fallback when no expert fits and no new expert is created
 * (Wilson's rule 3, 2026-12-20): the most similar context expert
 * answers, not the default expert; default only with no context.
 * Unlike {@link bestRelatedContext} there is no relevance bar: some
 * context expert is always closer than a context-free default. Ties
 * go to the newest segment.
 */
export function mostSimilarContext(
  message: string,
  contexts: readonly PreviousRouteContext[],
  defaultAgentId: string,
): PreviousRouteContext | null {
  const usable = contexts.filter(row => row.agentId !== defaultAgentId);
  if (usable.length === 0) return null;
  const trimmed = message.trim();
  let best = usable[0];
  let bestMatched = -1;
  for (const context of usable) {
    const matched = matchedDistinctiveTokens(
      trimmed,
      `${context.userText} ${context.assistantText.slice(0, 2000)}`,
    ).length;
    if (matched > bestMatched) {
      best = context;
      bestMatched = matched;
    }
  }
  return best;
}

/**
 * Applies the context fallback to a routing decision: when the decision
 * would park the message on the default expert (no expert clearly won)
 * but the message continues an earlier exchange, that segment's expert
 * answers in its original thread instead. A decision naming another
 * expert is never overridden — a clear new domain beats context.
 * Without a related segment the decision stands (default fallback).
 */
export function applyContextFallback(
  decision: MainChatRouteDecision,
  message: string,
  previous: PreviousRouteContext | readonly PreviousRouteContext[] | null,
  defaultAgentId: string,
): MainChatRouteDecision {
  if (decision.agentId !== defaultAgentId) return decision;
  const contexts = previous === null ? [] : Array.isArray(previous) ? previous : [previous];
  if (contexts.length === 0) return decision;
  const latest = contexts[0];
  const target =
    contextRelation(message, latest) === 'followup'
      ? latest
      : bestRelatedContext(message, contexts);
  if (!target || target.agentId === defaultAgentId) return decision;
  return {
    agentId: target.agentId,
    threadId: target.threadId,
    reason: `延续上文，交给${target.agentName}`,
    suggestedExpert: null,
    confidence: decision.confidence ?? null,
    threadConfidence: null,
    evidence: decision.evidence ?? null,
    source: 'followup',
  };
}
