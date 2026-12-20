/**
 * Classification-result cache — pure logic (alpha.33).
 *
 * The same kind of question should not pay a classifier round-trip
 * every time: when a message's normalised keyword fingerprint and the
 * expert roster both match a recent, confident classification, that
 * decision is reused. The key is deliberately exact — same distinctive
 * keyword set (filler, word order and case normalised away by
 * `distinctiveTokens`) AND same roster fingerprint (expert ids, names
 * and descriptions; any remit edit invalidates every entry). A merely
 * similar message misses and classifies normally: a false hit would
 * silently misroute （宁可兜底不要错分）, a miss only costs the call
 * that would have happened anyway.
 *
 * Only confident non-default decisions are cached
 * (confidence >= {@link ROUTING_CACHE_CONFIDENCE_MIN}, the router gate):
 * a default fallback is the absence of a signal, not a signal, and a
 * `suggestedExpert` proposal must never be replayed from cache — it
 * waits for the user's explicit tap every time. Thread reuse is not
 * cached either: entries store the expert choice with `threadId: null`,
 * so reusing a conversation still has to earn its own gate (context /
 * thread confidence) at hit time.
 *
 * Entries live {@link ROUTING_CACHE_TTL_MS} (7 days from classification;
 * a hit refreshes LRU position, never the TTL) and the set is capped
 * at {@link ROUTING_CACHE_LIMIT} with least-recently-used eviction.
 * All functions are pure: callers own persistence via
 * {@link serializeRoutingCache} / {@link parseRoutingCache}.
 */

import {
  distinctiveTokens,
  isFollowUpMessage,
  ROUTER_CONFIDENCE_MIN,
  type MainChatRouteDecision,
} from './main-chat';
import { isContinuationMessage } from './routing-context';
import { stripRoutingFillerPhrases } from './routing-corrections';

/** Entries kept; beyond this the least recently used evict. */
export const ROUTING_CACHE_LIMIT = 100;
/** Entry lifetime from classification time (hits do not extend it). */
export const ROUTING_CACHE_TTL_MS = 7 * 24 * 3_600_000;
/**
 * Minimum decision confidence worth caching — the same bar a
 * non-default expert must clear to be trusted at all.
 */
export const ROUTING_CACHE_CONFIDENCE_MIN = ROUTER_CONFIDENCE_MIN;
/** Keywords stored per entry (diagnostics / explainability only). */
export const ROUTING_CACHE_KEYWORD_LIMIT = 24;

/** The roster facts a cached decision depends on. */
export interface RoutingCacheRosterEntry {
  agentId: string;
  name?: string;
  description?: string | null;
}

/** One cached classification. */
export interface RoutingCacheEntry {
  /** `routingCacheKey(message, roster)` at store time. */
  key: string;
  /** Normalised message keywords the key was derived from. */
  keywords: string[];
  /** Sanitised decision: expert choice only, never a thread/suggestion. */
  decision: MainChatRouteDecision;
  /** Epoch ms the classification was made (TTL runs from here). */
  at: number;
  /** Epoch ms of the last hit or store (LRU order runs from here). */
  lastUsedAt: number;
}

/** FNV-1a, same family as the corrections / data-cache hashes. */
function hashText(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Normalised keywords of a message, sorted: request scaffolding is
 * stripped first （帮我看看/怎么处理/请问… — otherwise its boundary
 * bigrams 我看/看这 would change the fingerprint), then distinctive
 * tokens only, so filler, case and word order do not change the
 * fingerprint, while every topic word does.
 */
export function messageKeywords(message: string): string[] {
  return [...distinctiveTokens(stripRoutingFillerPhrases(message))].sort();
}

/**
 * Fingerprint of the expert roster a decision was made against:
 * order-insensitive over expert id + name + description, so adding,
 * removing or re-describing an expert invalidates cached decisions,
 * while merely reordering the roster does not.
 */
export function rosterFingerprint(roster: readonly RoutingCacheRosterEntry[]): string {
  const rows = roster
    .filter(row => row.agentId.trim())
    .map(
      row => `${row.agentId.trim()}\n${(row.name ?? '').trim()}\n${(row.description ?? '').trim()}`,
    )
    .sort();
  return hashText(rows.join('\n\n'));
}

/**
 * Cache key for a message under a roster, or null when the message
 * carries no distinctive keywords (pure filler) or is a pure
 * follow-up （继续/好的…): such messages have no topic of their own —
 * their owner is whatever the previous exchange was — so caching one
 * would pin every later follow-up to a stale expert.
 */
export function routingCacheKey(
  message: string,
  roster: readonly RoutingCacheRosterEntry[],
): string | null {
  // Follow-ups and continuation actions （把文件发我） belong to whoever
  // handled the previous exchange; caching one would replay a stale
  // expert over the live context (alpha.40).
  if (isFollowUpMessage(message) || isContinuationMessage(message)) return null;
  const keywords = messageKeywords(message);
  if (keywords.length === 0) return null;
  return `${rosterFingerprint(roster)}:${hashText(keywords.join('\n'))}`;
}

/**
 * Whether a decision may enter the cache: a confident pick of a
 * non-default expert, with no suggested-expert proposal attached.
 */
export function isCacheableDecision(
  decision: MainChatRouteDecision,
  defaultAgentId: string,
): boolean {
  return (
    !!decision.agentId &&
    decision.agentId !== defaultAgentId &&
    !decision.suggestedExpert &&
    (decision.confidence ?? 0) >= ROUTING_CACHE_CONFIDENCE_MIN
  );
}

/** Expert-choice-only copy of a decision, safe to store and replay. */
function sanitiseDecision(decision: MainChatRouteDecision): MainChatRouteDecision {
  return {
    agentId: decision.agentId,
    threadId: null,
    reason: decision.reason ? decision.reason.slice(0, 200) : null,
    suggestedExpert: null,
    confidence: Math.min(1, Math.max(0, decision.confidence ?? 0)),
    threadConfidence: null,
    evidence: decision.evidence ? decision.evidence.slice(0, 200) : null,
    source: decision.source,
  };
}

function isExpired(entry: RoutingCacheEntry, now: number): boolean {
  return now - entry.at > ROUTING_CACHE_TTL_MS;
}

/**
 * Canonical form: unexpired, de-duplicated by key (most recently used
 * wins), most-recently-used first, capped at {@link ROUTING_CACHE_LIMIT}
 * (the tail is the LRU eviction). Shared by get/put/parse/serialize.
 */
function canonicalize(entries: readonly RoutingCacheEntry[], now: number): RoutingCacheEntry[] {
  const byKey = new Map<string, RoutingCacheEntry>();
  for (const entry of entries) {
    if (isExpired(entry, now)) continue;
    const known = byKey.get(entry.key);
    if (!known || entry.lastUsedAt >= known.lastUsedAt) {
      byKey.set(entry.key, entry);
    }
  }
  return [...byKey.values()]
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt || b.at - a.at)
    .slice(0, ROUTING_CACHE_LIMIT);
}

/**
 * Looks a message up in the cache. On a hit, returns the cached
 * decision plus the entry set with the hit's LRU position refreshed
 * (and expired entries pruned) for the caller to persist. A miss —
 * unknown key, expired entry, roster changed, cached expert since
 * become the default or left the roster — returns null and the caller
 * classifies normally.
 */
export function getCachedDecision(
  entries: readonly RoutingCacheEntry[],
  message: string,
  roster: readonly RoutingCacheRosterEntry[],
  defaultAgentId: string,
  now: number = Date.now(),
): { decision: MainChatRouteDecision; entries: RoutingCacheEntry[] } | null {
  const key = routingCacheKey(message, roster);
  if (!key) return null;
  const live = canonicalize(entries, now);
  const hit = live.find(entry => entry.key === key);
  if (!hit) return null;
  if (
    hit.decision.agentId === defaultAgentId ||
    !roster.some(row => row.agentId === hit.decision.agentId)
  ) {
    return null;
  }
  const touched: RoutingCacheEntry = { ...hit, lastUsedAt: now };
  return {
    decision: { ...touched.decision },
    entries: canonicalize(
      live.map(entry => (entry.key === key ? touched : entry)),
      now,
    ),
  };
}

/**
 * Stores a classification, returning the new entry set. Non-cacheable
 * decisions (default expert, low confidence, suggested expert, or a
 * keyword-less message) store nothing; the returned set is still
 * canonicalised so persisting it prunes expired entries. Re-storing
 * the same key replaces the entry and restarts its TTL.
 */
export function putCachedDecision(
  entries: readonly RoutingCacheEntry[],
  message: string,
  roster: readonly RoutingCacheRosterEntry[],
  decision: MainChatRouteDecision,
  defaultAgentId: string,
  now: number = Date.now(),
): RoutingCacheEntry[] {
  const key = routingCacheKey(message, roster);
  if (!key || !isCacheableDecision(decision, defaultAgentId)) {
    return canonicalize(entries, now);
  }
  const entry: RoutingCacheEntry = {
    key,
    keywords: messageKeywords(message).slice(0, ROUTING_CACHE_KEYWORD_LIMIT),
    decision: sanitiseDecision(decision),
    at: now,
    lastUsedAt: now,
  };
  return canonicalize([...entries.filter(row => row.key !== key), entry], now);
}

/** Serialises the canonical (unexpired, capped) set for the data cache. */
export function serializeRoutingCache(
  entries: readonly RoutingCacheEntry[],
  now: number = Date.now(),
): string {
  return JSON.stringify(canonicalize(entries, now));
}

function parseCacheRow(value: unknown): RoutingCacheEntry | null {
  if (typeof value !== 'object' || value === null) return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.key !== 'string' ||
    !row.key.trim() ||
    typeof row.at !== 'number' ||
    !Number.isFinite(row.at) ||
    row.at <= 0 ||
    typeof row.decision !== 'object' ||
    row.decision === null
  ) {
    return null;
  }
  const raw = row.decision as Record<string, unknown>;
  if (
    typeof raw.agentId !== 'string' ||
    !raw.agentId.trim() ||
    typeof raw.confidence !== 'number' ||
    !Number.isFinite(raw.confidence) ||
    raw.confidence < ROUTING_CACHE_CONFIDENCE_MIN
  ) {
    return null;
  }
  const keywords = Array.isArray(row.keywords)
    ? [
        ...new Set(
          row.keywords
            .filter((keyword): keyword is string => typeof keyword === 'string')
            .map(keyword => keyword.trim().toLowerCase().slice(0, 40))
            .filter(keyword => keyword.length > 0),
        ),
      ].slice(0, ROUTING_CACHE_KEYWORD_LIMIT)
    : [];
  const lastUsedAt =
    typeof row.lastUsedAt === 'number' && Number.isFinite(row.lastUsedAt) && row.lastUsedAt > 0
      ? row.lastUsedAt
      : row.at;
  return {
    key: row.key.trim().slice(0, 120),
    keywords,
    // Re-sanitised on read: a hand-edited payload cannot smuggle a
    // thread reuse or a suggested expert back in.
    decision: sanitiseDecision({
      agentId: raw.agentId.trim().slice(0, 120),
      threadId: null,
      reason: typeof raw.reason === 'string' ? raw.reason : null,
      suggestedExpert: null,
      confidence: raw.confidence,
      threadConfidence: null,
      evidence: typeof raw.evidence === 'string' ? raw.evidence : null,
      source:
        raw.source === 'router' ||
        raw.source === 'heuristic' ||
        raw.source === 'default' ||
        raw.source === 'followup' ||
        raw.source === 'pinned'
          ? raw.source
          : undefined,
    }),
    at: row.at,
    lastUsedAt,
  };
}

/**
 * Tolerant read of stored entries: accepts the serialised string or an
 * already-parsed value. Malformed rows, sub-gate confidences and
 * expired entries drop out one by one; a wholly unusable value reads
 * as an empty cache rather than failing routing.
 */
export function parseRoutingCache(raw: unknown, now: number = Date.now()): RoutingCacheEntry[] {
  let value = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return [];
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const rows = value.map(parseCacheRow).filter((row): row is RoutingCacheEntry => row !== null);
  return canonicalize(rows, now);
}
