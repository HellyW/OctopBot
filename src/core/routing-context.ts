/**
 * Fork extension (alpha.31, priority strengthened alpha.40):
 * context-aware routing.
 *
 * Wilson's rule (2026-12-20, restated after real-device misses): the
 * highest routing priority is the previous / recent context experts,
 * NOT the default expert and not a fresh domain guess. A short
 * follow-up, an anaphoric reference, or a continuation action on the
 * previous exchange's output （先生成文件，再「把文件发我」) stays with
 * that expert + thread. Only strong explicit new-topic evidence — a
 * long, self-contained message another expert owns with very high
 * confidence, or an explicit topic-change marker — breaks the pin.
 * The default expert is the fallback only with no usable context.
 */

import {
  distinctiveTokens,
  isFollowUpMessage,
  isStrongToken,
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
  /**
   * Session topic fingerprint (alpha.41): ranked distinctive tokens
   * distilled from the whole conversation (title + user turns + the
   * assistant's reply vocabulary), strongest first. Follow-ups match
   * the fingerprint, not just the last exchange's surface words — a
   * user echoing a term the assistant introduced （补仓线） still lands
   * back in this conversation.
   */
  fingerprint?: string[];
  /** One-line topic summary of the conversation (alpha.41). */
  topicSummary?: string;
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

/**
 * A long-lived topic segment (alpha.33): one thread's exchanges merged
 * into a bounded summary. Unlike {@link PreviousRouteContext} it is
 * NOT limited to the 24h freshness window — a topic from last month
 * can still claim a message that clearly returns to it — but the set
 * is bounded ({@link TOPIC_SEGMENT_LIMIT} segments, capped keywords
 * and text), so keeping it costs nothing measurable.
 *
 * Structurally a superset of {@link PreviousRouteContext}: it can be
 * passed straight to {@link bestRelatedContext} /
 * {@link mostSimilarContext} / {@link applyContextFallback} (all
 * generic over the context shape), and {@link topicSegmentToContext}
 * strips it back to the plain shape when a caller wants exactly that.
 */
export interface TopicSegment extends PreviousRouteContext {
  /** Distinctive topic tokens of the thread, strongest first. */
  keywords: string[];
  /** Topic fingerprint incl. assistant reply vocabulary, ranked. */
  fingerprint: string[];
  /** One-line topic summary distilled from the conversation. */
  summary: string;
  /** Routed exchanges merged into this segment. */
  exchanges: number;
}

/** Topic segments kept, most recently active threads first. */
export const TOPIC_SEGMENT_LIMIT = 20;
/** Topic keywords stored per segment. */
export const TOPIC_SEGMENT_KEYWORD_LIMIT = 12;
/**
 * Newest routed entries scanned when building segments. The transcript
 * itself is capped well below this; the bound only guards against a
 * pathological caller handing over an unbounded history.
 */
export const TOPIC_SEGMENT_SCAN_LIMIT = 400;

const TOPIC_SEGMENT_USER_TEXT_MAX = 800;
const TOPIC_SEGMENT_ASSISTANT_TEXT_MAX = 1200;
const TOPIC_SEGMENT_USER_TEXTS_KEPT = 3;

interface TopicSegmentDraft {
  agentId: string;
  agentName: string;
  threadId: string;
  threadTitle: string;
  userTexts: string[];
  assistantText: string;
  at: number;
  exchanges: number;
  keywordCounts: Map<string, number>;
  /** Fingerprint counts: keywords plus assistant reply vocabulary. */
  fingerprintCounts: Map<string, number>;
}

function countInto(counts: Map<string, number>, text: string, weight: number): void {
  for (const token of distinctiveTokens(text)) {
    if (/^\d+$/.test(token)) continue;
    counts.set(token, (counts.get(token) ?? 0) + weight);
  }
}

function countTopicTokens(draft: TopicSegmentDraft, text: string, weight: number): void {
  countInto(draft.keywordCounts, text, weight);
  countInto(draft.fingerprintCounts, text, weight);
}

function rankedTokens(counts: Map<string, number>, limit: number): string[] {
  return [...counts.entries()]
    .sort(
      (a, b) =>
        b[1] - a[1] ||
        Number(isStrongToken(b[0])) - Number(isStrongToken(a[0])) ||
        b[0].length - a[0].length ||
        (a[0] < b[0] ? -1 : 1),
    )
    .slice(0, limit)
    .map(([token]) => token);
}

/** Fingerprint tokens kept per segment (alpha.41). */
export const TOPIC_FINGERPRINT_LIMIT = 16;

/**
 * Bounded topic segments distilled from the transcript, most recently
 * active thread first. Entries of one thread merge into one segment
 * (expert / title / time from its most recent exchange, keywords and
 * a few recent user texts aggregated across the thread). No freshness
 * window applies — age alone never drops a segment; only the
 * `limit` cap (default {@link TOPIC_SEGMENT_LIMIT}) and the scan bound
 * keep the set small. `now` anchors recency: entries timestamped in
 * the future (clock skew) count as happening now instead of sorting
 * ahead of everything forever.
 */
export function topicSegments(
  entries: readonly MainChatEntry[],
  now: number = Date.now(),
  limit: number = TOPIC_SEGMENT_LIMIT,
): TopicSegment[] {
  if (limit <= 0) return [];
  const byThread = new Map<string, TopicSegmentDraft>();
  let scanned = 0;
  for (let i = entries.length - 1; i >= 0 && scanned < TOPIC_SEGMENT_SCAN_LIMIT; i -= 1) {
    const entry = entries[i];
    if (!entry.agentId || !entry.threadId || !Number.isFinite(entry.at)) continue;
    scanned += 1;
    const at = Math.min(entry.at, now);
    let draft = byThread.get(entry.threadId);
    if (!draft) {
      // First sighting scanning newest-first is the thread's most
      // recent exchange: it names the segment's expert and title.
      draft = {
        agentId: entry.agentId,
        agentName: entry.agentName,
        threadId: entry.threadId,
        threadTitle: entry.threadTitle,
        userTexts: [],
        assistantText: '',
        at,
        exchanges: 0,
        keywordCounts: new Map(),
        fingerprintCounts: new Map(),
      };
      byThread.set(entry.threadId, draft);
      if (entry.threadTitle) countTopicTokens(draft, entry.threadTitle, 2);
      // The latest reply's vocabulary joins the fingerprint (alpha.41):
      // follow-ups echo terms the assistant introduced, which never
      // appear in the user's own words or the title.
      if (entry.assistantText) {
        countInto(draft.fingerprintCounts, entry.assistantText.slice(0, 600), 2);
      }
    }
    draft.exchanges += 1;
    if (entry.userText && draft.userTexts.length < TOPIC_SEGMENT_USER_TEXTS_KEPT) {
      draft.userTexts.push(entry.userText);
    }
    if (!draft.assistantText && entry.assistantText) {
      draft.assistantText = entry.assistantText.slice(0, TOPIC_SEGMENT_ASSISTANT_TEXT_MAX);
    }
    if (entry.userText) countTopicTokens(draft, entry.userText, 1);
  }
  return [...byThread.values()]
    .sort((a, b) => b.at - a.at)
    .slice(0, limit)
    .map(draft => {
      const fingerprint = rankedTokens(draft.fingerprintCounts, TOPIC_FINGERPRINT_LIMIT);
      const gist = (value: string, max: number) => value.replace(/\s+/g, ' ').trim().slice(0, max);
      // One-line topic summary: title + latest ask + reply gist.
      const summary = [
        draft.threadTitle,
        draft.userTexts[0] ? gist(draft.userTexts[0], 60) : '',
        draft.assistantText ? gist(draft.assistantText, 80) : '',
      ]
        .filter(Boolean)
        .join('：')
        .slice(0, 180);
      return {
        agentId: draft.agentId,
        agentName: draft.agentName,
        threadId: draft.threadId,
        threadTitle: draft.threadTitle,
        keywords: rankedTokens(draft.keywordCounts, TOPIC_SEGMENT_KEYWORD_LIMIT),
        fingerprint,
        summary,
        topicSummary: summary,
        exchanges: draft.exchanges,
        // Newest first while scanning; restore chronological order.
        userText: draft.userTexts.reverse().join(' ').slice(0, TOPIC_SEGMENT_USER_TEXT_MAX),
        assistantText: draft.assistantText,
        at: draft.at,
      };
    });
}

/** Plain {@link PreviousRouteContext} view of a topic segment. */
export function topicSegmentToContext(segment: TopicSegment): PreviousRouteContext {
  return {
    agentId: segment.agentId,
    agentName: segment.agentName,
    threadId: segment.threadId,
    threadTitle: segment.threadTitle,
    userText: segment.userText,
    assistantText: segment.assistantText,
    at: segment.at,
    fingerprint: segment.fingerprint,
    topicSummary: segment.summary,
  };
}

/** Matchable text of a context: exchange text plus segment keywords. */
function contextMatchText(context: PreviousRouteContext): string {
  const keywords = (context as Partial<TopicSegment>).keywords;
  const keywordText = Array.isArray(keywords) ? ` ${keywords.join(' ')}` : '';
  const fingerprintText = context.fingerprint?.length ? ` ${context.fingerprint.join(' ')}` : '';
  return `${context.userText} ${context.assistantText.slice(0, 2000)}${keywordText}${fingerprintText}`;
}

/**
 * Weighted fingerprint match (alpha.41): how strongly a message hits
 * a conversation's topic fingerprint. Strong tokens count double;
 * head-of-fingerprint tokens (the conversation's core topic) count
 * more than tail tokens. Two strong head hits ≈ 4 — a clear return
 * to that conversation even when surface overlap with the last
 * exchange is thin.
 */
export function fingerprintMatchScore(message: string, context: PreviousRouteContext): number {
  const fingerprint = context.fingerprint;
  if (!fingerprint?.length) return 0;
  const tokens = distinctiveTokens(message);
  let score = 0;
  fingerprint.forEach((token, rank) => {
    if (!tokens.has(token)) return;
    const rankWeight = rank < 4 ? 1 : rank < 8 ? 0.75 : 0.5;
    score += (isStrongToken(token) ? 2 : 1) * rankWeight;
  });
  return score;
}

/** Fingerprint score that alone marks a message as related. */
export const FINGERPRINT_RELATED_SCORE = 3.5;

// Anaphoric leads: the message points at the previous exchange instead
// of naming its own topic （那这个呢 / 刚才那个 / 它为什么…).
const ANAPHORIC_LEAD =
  /^(那|那么|这个|那个|这些|那些|它|他|她|他们|刚才|刚刚|上面|前面|上文|之前说的|你说的|你刚才|按你说的|照你说的|所以|也就是说|换句话说)/;
// 「那…呢」 / trailing 呢 on a short question: elliptical follow-up.
const ELLIPTICAL_NE = /^那[^，。；]{0,24}呢[。？?！! ]*$/;
const TRAILING_NE = /呢[。？?！! ]*$/;

// alpha.40 continuation actions: the message operates on the previous
// exchange's output instead of naming a new task. The real-device miss
// was 「先让专家生成文件，再让他把文件发我」 switching experts at the
// hand-off: 「把文件发我」 has no anaphoric lead and shares at most one
// token with the previous exchange, so every layer treated it as a
// fresh task and a keyword/classifier pick elsewhere won.
const HANDOFF_ACTION =
  /(发给我|发我|发出来|发过来|发到这里|贴出来|给我看看|给我看一下|再发一遍|重新发|send (it|that|the file) (to me|here))/i;
const ARTIFACT_REFERENCE =
  /(刚才|刚刚|上面|前面|之前|上一步|生成|做好的|写好的|那个|这个|这份|那份|该).{0,12}(文件|报告|文档|结果|表格|图片|压缩包|链接|代码|方案|内容)/;
const REFERENT_ACTION = /^(把|将).{0,24}(发|给|传|贴|导出|下载|打开|改|删|保存|整理)/;
const NEXT_STEP_ACTION =
  /^(继续|接着|然后|下一步|改一下|调整一下|优化一下|完善一下|补充一下|检查一下|验证一下|确认一下|导出一下|保存下来|整理一下|再(改|调|优化|完善|补充|检查|生成|发|试|做一遍|看看))/;
// Status ellipsis: asks about the previous task's state, names nothing.
const STATUS_ELLIPSIS =
  /^(好了吗|好了没|弄好了吗|处理完了吗|完成了吗|结果呢|结果怎么样|怎么样了|还没好吗|进度呢|到哪一步了)[。？?！! ]*$/;
const ANAPHORIC_ANYWHERE =
  /(刚才|刚刚|上面|前面|上文|之前说的|你说的|你刚才|那个|这个|这些|那些|它)/;
// Explicit topic change: the user says this is a new matter, so the
// context pin must not claim it even when it is short.
const NEW_TOPIC_MARKER =
  /(换个话题|换个问题|换一件事|新问题|另外问|顺便问|问个别的|问个其他|与上文无关|先放一边|先不管|放一边| unrelated)/i;

/** True when the user explicitly marks a topic change. */
export function hasExplicitNewTopicMarker(message: string): boolean {
  return NEW_TOPIC_MARKER.test(message.trim());
}

/**
 * True when a short message continues the previous exchange: an
 * anaphoric reference, a hand-off of its output （把文件发我）, or a
 * next-step action on it （再改一下格式）. Such messages carry no
 * standalone topic — their owner is the context expert, and fresh
 * classification only invents a wrong one. Length-capped so a long
 * self-contained task that merely mentions 「这个」 still routes on
 * its own merits; an explicit topic-change marker always wins.
 */
export function isContinuationMessage(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > 60) return false;
  if (hasExplicitNewTopicMarker(trimmed)) return false;
  if (isFollowUpMessage(trimmed)) return true;
  if (HANDOFF_ACTION.test(trimmed) && trimmed.length <= 40) return true;
  if (ARTIFACT_REFERENCE.test(trimmed)) return true;
  if (REFERENT_ACTION.test(trimmed) && trimmed.length <= 40) return true;
  if (NEXT_STEP_ACTION.test(trimmed) && trimmed.length <= 40) return true;
  if (STATUS_ELLIPSIS.test(trimmed)) return true;
  if (trimmed.length <= 40 && ANAPHORIC_ANYWHERE.test(trimmed)) return true;
  return false;
}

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

/**
 * Bounded context text for joint local scoring (alpha.52): the recent
 * segments' titles, user asks, topic summaries and fingerprints.
 * Local candidate/thread scoring judges context + new message
 * together, never the new message alone.
 */
export function contextTextForScoring(
  segments: readonly PreviousRouteContext[],
  limit = 4,
): string {
  return segments
    .slice(0, limit)
    .flatMap(segment => [
      segment.threadTitle,
      segment.topicSummary ?? '',
      segment.userText.slice(0, 160),
      ...(segment.fingerprint ?? []).slice(0, 8),
    ])
    .filter(Boolean)
    .join(' ')
    .slice(0, 1200);
}

export function contextRelation(
  message: string,
  previous: PreviousRouteContext | null,
): ContextRelation {
  const trimmed = message.trim();
  if (!trimmed || !previous) return 'new';
  if (hasExplicitNewTopicMarker(trimmed)) return 'new';
  // Continuation actions （把文件发我 / 再改一下） pin exactly like pure
  // follow-ups: they operate on the previous exchange's output.
  if (isContinuationMessage(trimmed)) return 'followup';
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
  // Topic fingerprint (alpha.41): hitting the conversation's core
  // tokens is related even when last-exchange surface overlap is thin.
  if (fingerprintMatchScore(trimmed, previous) >= FINGERPRINT_RELATED_SCORE) return 'related';
  return 'new';
}

/**
 * The context segment a message most strongly continues, or null.
 * Every segment is scored on distinctive-token overlap with its
 * question + reply (plus its topic keywords, for {@link TopicSegment}
 * input — so a long-retained segment can claim a message returning
 * to its topic long after the 24h window); the best segment wins only
 * on a clear related signal (same bar as {@link contextRelation}),
 * with recency breaking near-ties. Pure follow-ups are excluded here
 * — anaphora refers to the latest exchange and is pinned before
 * classification. Generic over the context shape: topic segments in,
 * topic segment out.
 */
export function bestRelatedContext<T extends PreviousRouteContext>(
  message: string,
  contexts: readonly T[],
): T | null {
  const trimmed = message.trim();
  if (!trimmed || contexts.length === 0) return null;
  const messageTokens = distinctiveTokens(trimmed);
  if (messageTokens.size === 0) return null;
  let best: { context: T; matched: number; overlap: number; effective: number } | null = null;
  for (const context of contexts) {
    const text = contextMatchText(context);
    const matched = matchedDistinctiveTokens(trimmed, text).length;
    const overlap = matched / messageTokens.size;
    const fingerprint = fingerprintMatchScore(trimmed, context);
    if (!(
      (matched >= 2 && overlap >= 0.34) ||
      matched >= 3 ||
      fingerprint >= FINGERPRINT_RELATED_SCORE
    )) {
      continue;
    }
    // Fingerprint strength breaks comparisons between segments: the
    // conversation whose core topic the message hits wins over one
    // sharing more incidental words.
    const effective = matched + fingerprint * 0.5;
    // Newest-first input: only a strictly stronger older segment
    // displaces a newer one, so near-ties stay with the recent topic.
    if (
      !best ||
      effective > best.effective + 1 ||
      (effective > best.effective && overlap > best.overlap)
    ) {
      best = { context, matched, overlap, effective };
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
export function mostSimilarContext<T extends PreviousRouteContext>(
  message: string,
  contexts: readonly T[],
  defaultAgentId: string,
): T | null {
  const usable = contexts.filter(row => row.agentId !== defaultAgentId);
  if (usable.length === 0) return null;
  const trimmed = message.trim();
  let best = usable[0];
  let bestMatched = -1;
  for (const context of usable) {
    const matched =
      matchedDistinctiveTokens(trimmed, contextMatchText(context)).length +
      fingerprintMatchScore(trimmed, context) * 0.5;
    if (matched > bestMatched) {
      best = context;
      bestMatched = matched;
    }
  }
  return best;
}

/**
 * The context segment that claims a message under context priority
 * (alpha.40), or null when the message stands on its own:
 * - follow-up / continuation → the latest segment (anaphora and
 *   hand-offs refer to the most recent exchange);
 * - related → the best related segment, which may be an older one.
 */
export function contextPriorityTarget<T extends PreviousRouteContext>(
  message: string,
  contexts: readonly T[],
): { context: T; relation: 'followup' | 'related' } | null {
  if (contexts.length === 0 || hasExplicitNewTopicMarker(message)) return null;
  const latest = contexts[0];
  const relation = contextRelation(message, latest);
  if (relation === 'followup') {
    // Anaphora with topic words （那积存金补仓线呢） may point at an
    // older segment, not the latest: when an older segment matches
    // the message's topic tokens clearly better than the latest, the
    // message returns there (Wilson: 和哪段相关回哪个专家）.
    const related = bestRelatedContext(message, contexts);
    if (related && related !== latest) {
      const olderMatched = matchedDistinctiveTokens(
        message.trim(),
        contextMatchText(related),
      ).length;
      const latestMatched = matchedDistinctiveTokens(
        message.trim(),
        contextMatchText(latest),
      ).length;
      if (olderMatched >= 2 && olderMatched > latestMatched + 1) {
        return { context: related, relation: 'followup' };
      }
    }
    return { context: latest, relation };
  }
  const related = bestRelatedContext(message, contexts);
  if (related) return { context: related, relation: 'related' };
  if (relation === 'related') return { context: latest, relation };
  return null;
}

/** Confidence a rival expert needs, on a long self-contained message,
 * to break a merely-related context claim (alpha.40). Follow-ups and
 * continuations are never broken this way. */
export const CONTEXT_BREAK_CONFIDENCE = 0.92;

/**
 * Applies context priority to a routing decision (alpha.40, Wilson:
 * 上一个/上几个专家优先级最高，而不是默认专家）. When the message
 * continues an earlier exchange, that segment's expert answers in its
 * original thread — overriding not only a default parking but also a
 * keyword/semantic/classifier pick of another expert, which is how
 * 「把文件发我」 used to switch experts mid-task. The only escape is
 * strong explicit new-topic evidence: a long (>40 chars),
 * self-contained message a rival expert owns at
 * >= {@link CONTEXT_BREAK_CONFIDENCE}, and even then only against a
 * merely-related claim, never a follow-up/continuation pin. A
 * correction-sample decision (`pinned`) is the user's own word and
 * also stands.
 */
export function applyContextPriority<T extends PreviousRouteContext>(
  decision: MainChatRouteDecision,
  message: string,
  previous: T | readonly T[] | null,
  defaultAgentId: string,
): MainChatRouteDecision {
  const contexts: readonly T[] =
    previous === null ? [] : Array.isArray(previous) ? previous : [previous];
  if (contexts.length === 0) return decision;
  const claim = contextPriorityTarget(message, contexts);
  if (!claim) return decision;
  const { context: target, relation } = claim;
  if (decision.agentId === target.agentId) {
    // Same expert: keep the decision, but a follow-up belongs in the
    // original thread even if the classifier opened a fresh one.
    if (relation === 'followup' && decision.threadId !== target.threadId) {
      return { ...decision, threadId: target.threadId, source: 'followup' };
    }
    return decision;
  }
  if (decision.source === 'pinned') return decision;
  if (
    relation === 'related' &&
    decision.agentId !== defaultAgentId &&
    message.trim().length > 40 &&
    (decision.confidence ?? 0) >= CONTEXT_BREAK_CONFIDENCE
  ) {
    return decision;
  }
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

/** Back-compat name: the fallback is now full context priority. */
export const applyContextFallback = applyContextPriority;

// ---------------------------------------------------------------------------
// Pre-assignment self-check (alpha.41): leaving the context must be
// justified, or the decision pins back.
// ---------------------------------------------------------------------------

/** Confidence a justified leave needs on top of its stated reason. */
export const LEAVE_CONTEXT_MIN_CONFIDENCE = 0.8;

const VACUOUS_LEAVE_REASON =
  /^(新话题|新问题|无关|与上文无关|话题切换|换了话题|其他领域|别的领域|更合适|更专业|new topic|unrelated)[。．.！! ]*$/i;

/**
 * Whether a stated leave-context reason is substantive: it must cite
 * something concrete from the message (a distinctive token) or be a
 * real sentence — 「新话题」 alone is the classifier restating its
 * guess, not evidence.
 */
export function isSubstantiveLeaveReason(
  reason: string | null | undefined,
  message: string,
): boolean {
  const trimmed = reason?.trim() ?? '';
  if (trimmed.length < 6 || VACUOUS_LEAVE_REASON.test(trimmed)) return false;
  const messageTokens = distinctiveTokens(message);
  for (const token of distinctiveTokens(trimmed)) {
    if (messageTokens.has(token)) return true;
  }
  return trimmed.length >= 14;
}

/**
 * The self-check verdict for a decision that leaves the context
 * expert: the justification, or null when it cannot answer「为什么
 * 离开上下文」. Justified only by explicit evidence — a topic-change
 * marker, a substantive classifier leave reason at real confidence,
 * or the alpha.40 long-message rival-owns-it bar with cited evidence.
 * Parking on the default expert is never a justified leave.
 */
export function leaveContextJustification(
  decision: MainChatRouteDecision,
  message: string,
  defaultAgentId: string,
): string | null {
  if (hasExplicitNewTopicMarker(message)) return '用户明确换了话题';
  if (decision.agentId === defaultAgentId) return null;
  const confidence = decision.confidence ?? 0;
  if (
    confidence >= LEAVE_CONTEXT_MIN_CONFIDENCE &&
    isSubstantiveLeaveReason(decision.leaveContextReason, message)
  ) {
    return decision.leaveContextReason?.trim() ?? null;
  }
  if (
    message.trim().length > 40 &&
    confidence >= CONTEXT_BREAK_CONFIDENCE &&
    isSubstantiveLeaveReason(decision.evidence, message)
  ) {
    return decision.evidence?.trim() ?? null;
  }
  return null;
}

/**
 * Overturn evidence for leaving the previous thread while staying
 * with the same expert (alpha.54): the same bar as leaving the
 * expert, minus the default-parking ban — a same-expert new thread
 * is a switch too and needs its own justification.
 */
function threadSwitchJustification(
  decision: MainChatRouteDecision,
  message: string,
): string | null {
  if (hasExplicitNewTopicMarker(message)) return '用户明确换了话题';
  const confidence = Math.max(decision.confidence ?? 0, decision.threadConfidence ?? 0);
  if (
    confidence >= LEAVE_CONTEXT_MIN_CONFIDENCE &&
    isSubstantiveLeaveReason(decision.leaveContextReason, message)
  ) {
    return decision.leaveContextReason?.trim() ?? null;
  }
  if (
    message.trim().length > 40 &&
    confidence >= CONTEXT_BREAK_CONFIDENCE &&
    isSubstantiveLeaveReason(decision.evidence, message)
  ) {
    return decision.evidence?.trim() ?? null;
  }
  return null;
}

/**
 * Continuity-first gate (alpha.54, Wilson): the default decision is
 * the previous expert in the previous thread — assume the topic
 * continues, and switching expert OR thread (even within the same
 * expert) is an overturn that needs explicit evidence: a new-topic
 * marker, a substantive leave reason at real confidence, or the
 * long-message bar with cited evidence. No evidence, no switch —
 * the decision pins back to the previous expert + thread, however
 * the message was classified (a message judged unrelated to the
 * context no longer switches for free). A message that clearly
 * returns to an older segment continues there instead (that match
 * is itself the evidence). Pinned user decisions, decisive lessons
 * (filtered by the caller) and new-expert suggestions stand; a
 * genuine new topic with clear ownership still switches.
 */
export function applyLeaveContextSelfCheck<T extends PreviousRouteContext>(
  decision: MainChatRouteDecision,
  message: string,
  previous: T | readonly T[] | null,
  defaultAgentId: string,
): MainChatRouteDecision {
  const contexts: readonly T[] =
    previous === null ? [] : Array.isArray(previous) ? previous : [previous];
  if (contexts.length === 0) return decision;
  if (decision.source === 'pinned' || decision.suggestedExpert) return decision;
  const claim = contextPriorityTarget(message, contexts);
  const target = claim?.context ?? contexts[0];
  if (decision.agentId === target.agentId && decision.threadId === target.threadId) {
    return decision;
  }
  // A self-contained message sharing no distinctive word with the
  // previous exchange, owned confidently with cited evidence, is
  // itself overturn evidence （黄金多少钱一克 after NAS talk): the
  // continuity assumption covers reworded follow-ups, not a message
  // with a wholly new object. Any overlap at all keeps the stricter
  // leave-reason bar.
  const targetText = `${target.threadTitle} ${target.userText} ${target.assistantText}`;
  const selfContainedNewObject =
    distinctiveTokens(message).size >= 2 &&
    matchedDistinctiveTokens(message, targetText).length === 0 &&
    (decision.confidence ?? 0) >= LEAVE_CONTEXT_MIN_CONFIDENCE &&
    isSubstantiveLeaveReason(decision.evidence, message);
  const justified =
    selfContainedNewObject ||
    (decision.agentId === target.agentId
      ? threadSwitchJustification(decision, message) !== null
      : leaveContextJustification(decision, message, defaultAgentId) !== null);
  if (justified) return decision;
  return {
    agentId: target.agentId,
    threadId: target.threadId,
    reason: `延续上文，交给${target.agentName}`,
    suggestedExpert: null,
    confidence: decision.confidence ?? null,
    threadConfidence: null,
    evidence: decision.evidence ?? null,
    leaveContextReason: null,
    source: 'followup',
  };
}
