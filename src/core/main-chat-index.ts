/**
 * Persistent local routing index for the main chat — pure logic.
 *
 * Routing used to see only each expert's name, description and the titles
 * of their twelve most recent conversations, which is too thin to assign a
 * task to the right expert (a description rarely names every topic an
 * expert actually handles, and titles alone hide what a conversation is
 * about). The client therefore keeps a local index of *every* expert and
 * *every* conversation it can list: expert capabilities (description,
 * welcome copy, quick prompts, task examples), the topics their past
 * conversations cover, and per-conversation title + summary + keywords +
 * last activity. The index is built once at main-chat initialization,
 * refreshed incrementally (only changed conversations re-read history),
 * persisted in the data cache, and rebuilt from scratch whenever the
 * stored copy is missing or malformed.
 *
 * This module owns the index shape, tolerant parsing, summary/keyword
 * extraction, local relevance scoring and candidate ranking. Network and
 * persistence live in `src/features/main-chat.ts`.
 */

import {
  distinctiveTokens,
  isStrongToken,
  matchedDistinctiveTokens,
  messageCoverage,
  textSimilarity,
  type RouteCandidateExpert,
} from './main-chat';

export const ROUTING_INDEX_VERSION = 1;
/** Experts kept in the index (the roster is small; this only bounds abuse). */
export const ROUTING_INDEX_MAX_EXPERTS = 64;
/** Conversations kept per expert; the list endpoint is asked for this many. */
export const ROUTING_INDEX_MAX_THREADS_PER_EXPERT = 200;
/** History summaries fetched per refresh; the rest stay title-only until
 * a later refresh (prioritized pinned → recent, so the useful ones land). */
export const ROUTING_INDEX_SUMMARY_BUDGET = 240;

export interface IndexedThread {
  threadId: string;
  title: string;
  /** Short digest of recent readable turns; '' until history was read. */
  summary: string;
  keywords: string[];
  /** Epoch ms of last activity (0 when the server never stamped it). */
  lastActiveAt: number;
  pinned: boolean;
  hasMessages: boolean;
  /** True when the summary still needs a history read. */
  summaryPending: boolean;
}

export interface IndexedExpert {
  agentId: string;
  name: string;
  description: string | null;
  kind: string;
  /** Capability signals: welcome copy, quick prompts, task examples. */
  capabilities: string[];
  /** Topics distilled from this expert's conversation titles/keywords. */
  topics: string[];
  threadCount: number;
  lastActiveAt: number;
  threads: IndexedThread[];
}

export interface RoutingIndex {
  version: typeof ROUTING_INDEX_VERSION;
  builtAt: number;
  refreshedAt: number;
  /** False when some expert's thread list failed and old rows were kept. */
  complete: boolean;
  experts: IndexedExpert[];
}

const clean = (value: unknown, max: number): string =>
  typeof value === 'string'
    ? value
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
    : '';

const cleanList = (value: unknown, maxItems: number, maxLength: number): string[] => {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const rows: string[] = [];
  for (const item of value) {
    const text = clean(item, maxLength);
    if (text && !seen.has(text)) {
      seen.add(text);
      rows.push(text);
      if (rows.length >= maxItems) break;
    }
  }
  return rows;
};

const finiteTime = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

function parseThread(value: unknown): IndexedThread | null {
  if (typeof value !== 'object' || value === null) return null;
  const row = value as Record<string, unknown>;
  const threadId = clean(row.threadId, 200);
  if (!threadId) return null;
  return {
    threadId,
    title: clean(row.title, 120),
    summary: clean(row.summary, 360),
    keywords: cleanList(row.keywords, 16, 40),
    lastActiveAt: finiteTime(row.lastActiveAt),
    pinned: row.pinned === true,
    hasMessages: row.hasMessages !== false,
    summaryPending: row.summaryPending === true,
  };
}

function parseExpert(value: unknown): IndexedExpert | null {
  if (typeof value !== 'object' || value === null) return null;
  const row = value as Record<string, unknown>;
  const agentId = clean(row.agentId, 200);
  const name = clean(row.name, 80);
  if (!agentId || !name) return null;
  const threadsById = new Map<string, IndexedThread>();
  if (Array.isArray(row.threads)) {
    for (const item of row.threads) {
      const thread = parseThread(item);
      if (thread) threadsById.set(thread.threadId, thread);
    }
  }
  const threads = [...threadsById.values()]
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastActiveAt - a.lastActiveAt)
    .slice(0, ROUTING_INDEX_MAX_THREADS_PER_EXPERT);
  return {
    agentId,
    name,
    description: clean(row.description, 300) || null,
    kind: clean(row.kind, 40) || 'expert',
    capabilities: cleanList(row.capabilities, 16, 160),
    topics: cleanList(row.topics, 24, 40),
    threadCount:
      typeof row.threadCount === 'number' && Number.isFinite(row.threadCount)
        ? Math.max(threads.length, Math.floor(row.threadCount))
        : threads.length,
    lastActiveAt: finiteTime(row.lastActiveAt),
    threads,
  };
}

/**
 * Tolerant read of the persisted index. Anything structurally wrong —
 * wrong version, no experts, malformed rows everywhere — returns null and
 * the caller rebuilds from the server instead of routing on garbage.
 */
export function parseRoutingIndex(raw: unknown): RoutingIndex | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const row = raw as Record<string, unknown>;
  if (row.version !== ROUTING_INDEX_VERSION || !Array.isArray(row.experts)) return null;
  const byId = new Map<string, IndexedExpert>();
  for (const item of row.experts) {
    const expert = parseExpert(item);
    if (expert) byId.set(expert.agentId, expert);
  }
  if (byId.size === 0) return null;
  return {
    version: ROUTING_INDEX_VERSION,
    builtAt: finiteTime(row.builtAt),
    refreshedAt: finiteTime(row.refreshedAt),
    complete: row.complete !== false,
    experts: [...byId.values()].slice(0, ROUTING_INDEX_MAX_EXPERTS),
  };
}

/** Generic words that carry no topic signal for keyword extraction. */
const STOP_TOKENS = new Set([
  '帮我',
  '帮忙',
  '一下',
  '一个',
  '这个',
  '那个',
  '什么',
  '怎么',
  '如何',
  '可以',
  '需要',
  '问题',
  '对话',
  '聊天',
  '新对',
  '请问',
  '谢谢',
  '好的',
  '现在',
  '今天',
  '明天',
  '昨天',
  'the',
  'and',
  'for',
  'with',
  'this',
  'that',
  'please',
  'help',
]);

/** Topic keywords for a text: readable phrases first, then frequent tokens. */
export function extractKeywords(text: string, limit = 12): string[] {
  // Phrase segments (split on punctuation/space, 2-8 CJK chars) read as
  // topics a classifier can judge ("存储池告警", "提交记录"); bare
  // bigrams ("储池", "交记") are noise in a prompt and in topic lists.
  const phrases: string[] = [];
  for (const segment of text.split(/[\s,，。；;：:、/|()（）【】\[\]{}<>《》"'“”‘’·—-]+/)) {
    const trimmed = segment.trim();
    if (
      /^[\u3400-\u9fff\uf900-\ufaff]{2,8}$/.test(trimmed) &&
      !STOP_TOKENS.has(trimmed) &&
      !phrases.includes(trimmed)
    ) {
      phrases.push(trimmed);
    }
  }
  const counts = new Map<string, number>();
  for (const token of distinctiveTokens(text)) {
    if (STOP_TOKENS.has(token)) continue;
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  // distinctiveTokens is a set; recount occurrences for a frequency signal.
  const lower = text.toLowerCase();
  for (const token of counts.keys()) {
    let occurrences = 0;
    let at = lower.indexOf(token);
    while (at >= 0 && occurrences < 6) {
      occurrences += 1;
      at = lower.indexOf(token, at + token.length);
    }
    counts.set(token, Math.max(1, occurrences));
  }
  const tokens = [...counts.entries()]
    .sort(
      (a, b) =>
        Number(isStrongToken(b[0])) - Number(isStrongToken(a[0])) ||
        b[1] - a[1] ||
        b[0].length - a[0].length,
    )
    .map(([token]) => token);
  return [...new Set([...phrases.slice(0, 6), ...tokens])].slice(0, limit);
}

/**
 * Conversation summary from readable history turns: the latest user ask
 * plus the latest assistant answer, markdown/code stripped. Routing only
 * needs the gist — what this conversation is about and where it left off.
 */
export function summarizeTurns(turns: { role: string; text: string }[]): string {
  const readable = turns
    .map(turn => ({
      role: turn.role,
      text: clean(
        turn.text.replace(/```[\s\S]*?```/g, ' ').replace(/[#>*_`|[\]()!-]{2,}/g, ' '),
        600,
      ),
    }))
    .filter(turn => turn.text.length >= 2);
  if (readable.length === 0) return '';
  const lastUser = [...readable].reverse().find(turn => turn.role === 'user');
  const lastAssistant = [...readable].reverse().find(turn => turn.role === 'assistant');
  const firstUser = readable.find(turn => turn.role === 'user');
  const parts: string[] = [];
  if (firstUser && firstUser !== lastUser) parts.push(`起：${firstUser.text.slice(0, 110)}`);
  if (lastUser) parts.push(`问：${lastUser.text.slice(0, 130)}`);
  if (lastAssistant) parts.push(`答：${lastAssistant.text.slice(0, 130)}`);
  return clean(parts.join('；'), 360);
}

/** Expert topics: keywords recurring across their conversations. */
export function deriveExpertTopics(threads: IndexedThread[], limit = 18): string[] {
  const counts = new Map<string, number>();
  for (const thread of threads) {
    for (const keyword of new Set([...thread.keywords, ...extractKeywords(thread.title, 6)])) {
      counts.set(keyword, (counts.get(keyword) ?? 0) + 1);
    }
  }
  // With several conversations, a topic must recur — a one-off keyword
  // from a single thread is that thread's business, not the expert's
  // remit, and listing it invites mis-routing on a coincidental word.
  const minCount = threads.length > 2 ? 2 : 1;
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length);
  const recurring = sorted.filter(([, count]) => count >= minCount);
  // A thin profile (few recurring topics) starves the classifier: fill
  // the tail with the strongest one-off keywords so the expert's actual
  // remit is still visible. Recurring topics always rank first.
  const rows =
    recurring.length >= 6 ? recurring : [...recurring, ...sorted.filter(([, c]) => c < minCount)];
  return rows.slice(0, limit).map(([token]) => token);
}

// ---------------------------------------------------------------------------
// Local relevance scoring + candidate ranking
// ---------------------------------------------------------------------------

export interface ScoredThread {
  thread: IndexedThread;
  score: number;
  /** Matched topic words, for the explainable route label. */
  matched: string[];
}

export interface ScoredExpert {
  expert: IndexedExpert;
  score: number;
  matched: string[];
  threads: ScoredThread[];
}

function matchedTokens(message: string, text: string): string[] {
  return matchedDistinctiveTokens(message, text)
    .filter(token => !STOP_TOKENS.has(token))
    .slice(0, 4);
}

function recencyBoost(lastActiveAt: number, now: number): number {
  if (!lastActiveAt) return 0;
  const ageDays = Math.max(0, (now - lastActiveAt) / 86_400_000);
  // Fresh conversations are likelier continuations; decay over ~30 days.
  return 0.12 / (1 + ageDays / 7);
}

/** Relevance of one indexed conversation to a new message, in ~[0, 2]. */
export function scoreIndexedThread(
  message: string,
  thread: IndexedThread,
  now: number,
): ScoredThread {
  const titleScore = textSimilarity(message, thread.title);
  const summaryScore = thread.summary ? textSimilarity(message, thread.summary) : 0;
  const keywordText = thread.keywords.join(' ');
  const keywordScore = keywordText ? textSimilarity(message, keywordText) : 0;
  const matched = [
    ...new Set([
      ...matchedTokens(message, thread.title),
      ...matchedTokens(message, keywordText),
      ...matchedTokens(message, thread.summary),
    ]),
  ].slice(0, 4);
  // Keyword fingerprint weighs more (alpha.51) so reworded continuations
  // still surface their original conversation as a candidate.
  const relevance = titleScore * 1.2 + summaryScore * 0.8 + keywordScore * 0.9;
  // Recency/pinned only break ties among genuinely relevant threads.
  // As an additive base they made every recently-active conversation
  // "relevant" to every message — a direct mis-routing driver.
  const score =
    relevance > 0
      ? relevance * (1 + recencyBoost(thread.lastActiveAt, now) + (thread.pinned ? 0.03 : 0))
      : 0;
  return { thread, score, matched };
}

/**
 * Ranks every indexed expert for a message: profile/capability/topic
 * overlap plus their best conversations. This is both the local heuristic
 * signal and the pre-filter that decides which conversations the router
 * prompt offers — the full index stays local, the prompt stays bounded.
 */
export function rankIndexedExperts(
  message: string,
  index: RoutingIndex,
  now: number = Date.now(),
): ScoredExpert[] {
  return index.experts
    .map(expert => {
      const profileText = [expert.name, expert.description ?? '', ...expert.capabilities].join(' ');
      const profileRows = [expert.description ?? '', ...expert.capabilities].filter(Boolean);
      const profileScore = Math.max(
        textSimilarity(message, expert.name),
        ...profileRows.map(row =>
          Math.max(textSimilarity(message, row), messageCoverage(message, row) * 0.85),
        ),
      );
      const topicScore = expert.topics.length
        ? Math.max(
            textSimilarity(message, expert.topics.join(' ')),
            messageCoverage(message, expert.topics.join(' ')) * 0.8,
          )
        : 0;
      const nameMention =
        expert.name.trim().length >= 2 &&
        message.toLowerCase().includes(expert.name.trim().toLowerCase())
          ? 0.55
          : 0;
      const threads = expert.threads
        .filter(thread => thread.hasMessages && (thread.title || thread.summary))
        .map(thread => scoreIndexedThread(message, thread, now))
        .sort((a, b) => b.score - a.score);
      const bestThread = threads[0]?.score ?? 0;
      const secondThread = threads[1]?.score ?? 0;
      const matched = [
        ...new Set([
          ...matchedTokens(message, profileText),
          ...matchedTokens(message, expert.topics.join(' ')),
          ...(threads[0]?.matched ?? []),
        ]),
      ].slice(0, 4);
      return {
        expert,
        score:
          profileScore + topicScore * 0.35 + bestThread * 0.9 + secondThread * 0.1 + nameMention,
        matched,
        threads,
      };
    })
    .sort((a, b) => b.score - a.score);
}

/**
 * Router candidates from the index: every expert (so "no expert fits"
 * stays judgeable) with capability/topic context, but only their most
 * relevant + most recent conversations — never the whole index.
 */
export function routingCandidatesFromIndex(
  message: string,
  index: RoutingIndex,
  now: number = Date.now(),
  threadsPerExpert = 8,
  includeThreadIds: readonly string[] = [],
): { candidates: RouteCandidateExpert[]; ranked: ScoredExpert[] } {
  const ranked = rankIndexedExperts(message, index, now);
  const include = new Set(includeThreadIds);
  const candidates = ranked.map(({ expert, score, matched, threads }) => {
    // Only genuinely relevant conversations are offered. Recent-but-
    // unrelated threads used to be padded in, and the classifier then
    // reused them because they were there. The one exception is the
    // last routed conversation, offered so a follow-up can continue it.
    const offered = threads
      .filter(
        row =>
          include.has(row.thread.threadId) ||
          (row.score >= 0.28 &&
            (row.matched.length >= 2 ||
              (row.matched.length === 1 && isStrongToken(row.matched[0])))),
      )
      .slice(0, threadsPerExpert);
    return {
      agentId: expert.agentId,
      name: expert.name,
      description: expert.description,
      capabilities: expert.capabilities,
      topics: expert.topics,
      threadCount: expert.threadCount,
      // Recent conversation titles as remit evidence (not reusable):
      // without them an expert whose profile is just a name and whose
      // threads did not keyword-match looks like a blank to the
      // classifier, and its messages fall through to the default.
      recentConversationTitles: expert.threads
        .filter(thread => thread.hasMessages && thread.title)
        // Most recent first: the list is pinned-first, and an old pinned
        // thread is stale remit evidence compared to last week's work.
        .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
        .slice(0, 8)
        .map(thread => thread.title),
      localScore: Math.round(score * 100) / 100,
      matched,
      threads: offered.map(row => ({
        threadId: row.thread.threadId,
        title: row.thread.title || row.thread.summary.slice(0, 40),
        summary: row.thread.summary || undefined,
        keywords: row.thread.keywords,
        lastActiveAt: row.thread.lastActiveAt || undefined,
        pinned: row.thread.pinned || undefined,
        localScore: Math.round(row.score * 100) / 100,
        matched: row.matched,
      })),
    };
  });
  return { candidates, ranked };
}

/**
 * Explainable route label from local signals when the router gave no
 * reason (heuristic path): which expert, matched on what, continuing
 * which conversation. Short enough for the route chip.
 */
export function explainRoute(
  ranked: ScoredExpert[],
  agentId: string,
  threadId: string | null,
): string | null {
  const row = ranked.find(candidate => candidate.expert.agentId === agentId);
  if (!row) return null;
  const thread = threadId
    ? row.threads.find(candidate => candidate.thread.threadId === threadId)
    : undefined;
  const matched = [...new Set([...(thread?.matched ?? []), ...row.matched])].slice(0, 3);
  if (matched.length === 0) return null;
  if (thread) {
    return `与「${thread.thread.title.slice(0, 24)}」同话题（${matched.join('、')}）`;
  }
  return `匹配${row.expert.name}的${matched.join('、')}`;
}
