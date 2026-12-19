/**
 * Main chat (主聊) client-side orchestration — pure logic.
 *
 * The server has no main-chat concept: experts own threads, and a turn runs
 * on exactly one expert's thread. The client therefore acts as the router:
 * the configured default expert classifies each main-chat message (in a
 * throwaway thread), the message is forwarded to the chosen expert's most
 * similar existing thread — or a new one — and the streamed reply is shown
 * back in the main chat. This module owns the router prompt, decision
 * parsing/validation, the local similarity fallback, and the main-chat
 * transcript shape (the routed turns never land in the main thread's server
 * history, so the client keeps its own record).
 */

import type { ChatTurn } from './chat/turn-reducer';

/** One existing conversation the router may reuse. */
export interface RouteCandidateThread {
  threadId: string;
  title: string;
}

/** One expert the router may pick, with its reusable conversations. */
export interface RouteCandidateExpert {
  agentId: string;
  name: string;
  description: string | null;
  threads: RouteCandidateThread[];
}

/** A validated routing decision. `threadId: null` means open a new thread. */
export interface MainChatRouteDecision {
  agentId: string;
  threadId: string | null;
  /** Router's short justification, shown on the route chip when present. */
  reason: string | null;
}

/** How many recent threads per expert the router is offered. */
export const ROUTE_CANDIDATE_THREADS_PER_EXPERT = 12;

/**
 * Title of the dedicated main-chat thread on the default expert. The thread
 * itself carries no server-side turns (routed turns run elsewhere); it exists
 * so the main chat has a stable identity in the drawer and deep links.
 */
export const MAIN_CHAT_THREAD_TITLE = '主聊';

/** Title of the throwaway classification thread (deleted after each route). */
export const MAIN_CHAT_ROUTER_THREAD_TITLE = '主聊路由';

/**
 * The classification prompt sent to the default expert. Self-contained: the
 * roster, each expert's reusable threads, a short recent-context digest and
 * the new message. The reply must be one JSON object; anything else falls
 * back to the local heuristic.
 */
export function buildRouterPrompt(
  message: string,
  experts: RouteCandidateExpert[],
  recentContext: string[],
): string {
  const roster = experts.map(expert => ({
    agent_id: expert.agentId,
    name: expert.name,
    description: expert.description ?? '',
    threads: expert.threads.map(thread => ({
      thread_id: thread.threadId,
      title: thread.title,
    })),
  }));
  const context =
    recentContext.length > 0
      ? `\n最近的主聊上下文（仅供判断话题延续）：\n${recentContext.map(line => `- ${line}`).join('\n')}\n`
      : '';
  return [
    '你是主聊的消息路由器。只做分类，不要回答消息本身，不要调用任何工具。',
    '根据下面的专家名单和他们已有的对话，把新消息分配给最合适的一位专家；',
    '如果某位专家已有话题相同或延续的对话，复用那条对话（填它的 thread_id），否则 thread_id 填 null 表示新开对话。',
    '话题延续优先：新消息明显是最近上下文的追问时，优先复用当时那位专家和那条对话。',
    '',
    `专家名单（JSON）：\n${JSON.stringify(roster)}`,
    context,
    `新消息：\n${message}`,
    '',
    '只输出一个 JSON 对象，不要输出任何其他文字：',
    '{"agent_id":"专家id","thread_id":"已有对话id或null","reason":"一句话理由"}',
  ].join('\n');
}

/**
 * Parses and validates a router reply. The model is never trusted with ids:
 * the agent must be on the roster and the thread must belong to that agent,
 * otherwise the decision is rejected (null) and the caller falls back.
 */
export function parseRouterDecision(
  raw: string,
  experts: RouteCandidateExpert[],
): MainChatRouteDecision | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) {
    return null;
  }
  let data: unknown;
  try {
    data = JSON.parse(match[0]);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) {
    return null;
  }
  const record = data as Record<string, unknown>;
  const agentId = typeof record.agent_id === 'string' ? record.agent_id : null;
  const expert = experts.find(candidate => candidate.agentId === agentId);
  if (!expert) {
    return null;
  }
  const rawThread = record.thread_id;
  let threadId: string | null = null;
  if (typeof rawThread === 'string' && rawThread.trim() && rawThread !== 'null') {
    if (!expert.threads.some(thread => thread.threadId === rawThread)) {
      return null;
    }
    threadId = rawThread;
  }
  const reason =
    typeof record.reason === 'string' && record.reason.trim()
      ? record.reason.trim().slice(0, 80)
      : null;
  return { agentId: expert.agentId, threadId, reason };
}

// ---------------------------------------------------------------------------
// Local similarity (fallback when the router turn fails or is unusable)
// ---------------------------------------------------------------------------

/**
 * Tokenizes for overlap scoring: latin/digit words of length ≥ 2, plus CJK
 * character bigrams (single CJK chars when the run is one char). Titles and
 * messages are short, so bigrams give usable topic overlap without a
 * segmenter.
 */
export function similarityTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const lower = text.toLowerCase();
  for (const word of lower.match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? []) {
    tokens.add(word);
  }
  for (const run of lower.match(/[㐀-鿿豈-﫿]+/g) ?? []) {
    if (run.length === 1) {
      tokens.add(run);
    } else {
      for (let i = 0; i + 1 < run.length; i += 1) {
        tokens.add(run.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

/**
 * Overlap of `a` and `b` in [0, 1]: shared tokens over the smaller side, so
 * a short title fully contained in a longer message scores 1.
 */
export function textSimilarity(a: string, b: string): number {
  const left = similarityTokens(a);
  const right = similarityTokens(b);
  if (left.size === 0 || right.size === 0) {
    return 0;
  }
  let shared = 0;
  for (const token of left) {
    if (right.has(token)) {
      shared += 1;
    }
  }
  return shared / Math.min(left.size, right.size);
}

/** Minimum title/message overlap for reusing a thread without the router. */
export const SIMILAR_THREAD_THRESHOLD = 0.34;

/** The most similar thread for a message, or null when none clears the bar. */
export function pickSimilarThread(
  message: string,
  threads: RouteCandidateThread[],
  threshold: number = SIMILAR_THREAD_THRESHOLD,
): RouteCandidateThread | null {
  let best: RouteCandidateThread | null = null;
  let bestScore = 0;
  for (const thread of threads) {
    const score = textSimilarity(message, thread.title);
    if (score > bestScore) {
      bestScore = score;
      best = thread;
    }
  }
  return bestScore >= threshold ? best : null;
}

/**
 * Deterministic fallback routing: score each expert by name/description
 * overlap plus their best thread-title overlap; a clear winner takes the
 * message (reusing its similar thread), otherwise the default expert does.
 */
export function heuristicRoute(
  message: string,
  experts: RouteCandidateExpert[],
  defaultAgentId: string,
): MainChatRouteDecision {
  let best: { expert: RouteCandidateExpert; score: number } | null = null;
  for (const expert of experts) {
    const profileScore = Math.max(
      textSimilarity(message, expert.name),
      expert.description ? textSimilarity(message, expert.description) : 0,
    );
    const threadScore = expert.threads.reduce(
      (max, thread) => Math.max(max, textSimilarity(message, thread.title)),
      0,
    );
    const score = profileScore + threadScore;
    if (!best || score > best.score) {
      best = { expert, score };
    }
  }
  const fallback = experts.find(expert => expert.agentId === defaultAgentId) ?? experts[0];
  const chosen = best && best.score > 0 ? best.expert : fallback;
  if (!chosen) {
    return { agentId: defaultAgentId, threadId: null, reason: null };
  }
  const similar = pickSimilarThread(message, chosen.threads);
  return { agentId: chosen.agentId, threadId: similar?.threadId ?? null, reason: null };
}

// ---------------------------------------------------------------------------
// Main-chat transcript (client-side record of routed exchanges)
// ---------------------------------------------------------------------------

/** One routed exchange as recorded locally for the main-chat history. */
export interface MainChatEntry {
  id: string;
  /** Epoch ms the user sent the message. */
  at: number;
  userText: string;
  agentId: string;
  agentName: string;
  /** Expert avatar at route time, so the label survives roster changes. */
  iconName?: string | null;
  iconUrl?: string | null;
  color?: string | null;
  threadId: string;
  threadTitle: string;
  /** True when an existing conversation was reused, false for a new one. */
  reused: boolean;
  assistantText: string;
  status: 'done' | 'failed';
}

/** Bounded so the local record stays small; older exchanges drop off. */
export const MAIN_CHAT_TRANSCRIPT_LIMIT = 200;

function isEntry(value: unknown): value is MainChatEntry {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.id === 'string' &&
    typeof entry.at === 'number' &&
    typeof entry.userText === 'string' &&
    typeof entry.agentId === 'string' &&
    typeof entry.agentName === 'string' &&
    typeof entry.threadId === 'string' &&
    typeof entry.threadTitle === 'string' &&
    typeof entry.reused === 'boolean' &&
    typeof entry.assistantText === 'string' &&
    (entry.status === 'done' || entry.status === 'failed')
  );
}

/** Tolerant read of the stored transcript; malformed rows drop out. */
export function parseMainChatTranscript(raw: unknown): MainChatEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .filter(isEntry)
    .map(entry => ({
      ...entry,
      iconName: typeof entry.iconName === 'string' ? entry.iconName : null,
      iconUrl: typeof entry.iconUrl === 'string' ? entry.iconUrl : null,
      color: typeof entry.color === 'string' ? entry.color : null,
    }))
    .slice(-MAIN_CHAT_TRANSCRIPT_LIMIT);
}

/** Appends an entry, keeping only the newest `MAIN_CHAT_TRANSCRIPT_LIMIT`. */
export function appendMainChatEntry(
  entries: MainChatEntry[],
  entry: MainChatEntry,
): MainChatEntry[] {
  return [...entries, entry].slice(-MAIN_CHAT_TRANSCRIPT_LIMIT);
}

/**
 * Short digest of recent exchanges for the router prompt: which expert and
 * conversation handled what, so follow-ups stay with the same thread.
 */
export function recentRouteContext(entries: MainChatEntry[], limit = 5): string[] {
  return entries
    .slice(-limit)
    .map(
      entry =>
        `「${entry.userText.slice(0, 60)}」→ ${entry.agentName} / ${entry.threadTitle} (thread_id=${entry.threadId})`,
    );
}

/** Transcript entries as main-chat turns: user, route chip, answer. */
export function mainChatEntriesToTurns(entries: MainChatEntry[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const entry of entries) {
    turns.push({ kind: 'user', id: `${entry.id}-u`, text: entry.userText, at: entry.at });
    turns.push({
      kind: 'route',
      id: `${entry.id}-r`,
      agentId: entry.agentId,
      agentName: entry.agentName,
      iconName: entry.iconName ?? null,
      iconUrl: entry.iconUrl ?? null,
      color: entry.color ?? null,
      threadId: entry.threadId,
      threadTitle: entry.threadTitle,
      reused: entry.reused,
      at: entry.at,
    });
    if (entry.status === 'failed') {
      turns.push({ kind: 'error', id: `${entry.id}-e`, text: entry.assistantText });
    } else if (entry.assistantText) {
      turns.push({
        kind: 'assistant',
        id: `${entry.id}-a`,
        text: entry.assistantText,
        at: entry.at,
      });
    }
  }
  return turns;
}
