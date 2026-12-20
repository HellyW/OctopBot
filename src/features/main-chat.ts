/**
 * Main chat (主聊) orchestration: the client-side router.
 *
 * One main chat is the entry point; each message is classified by the
 * default expert (a throwaway thread, deleted afterwards), forwarded to the
 * chosen expert's most similar existing conversation — or a new one — and
 * the reply streams back into the main chat. Pure decision logic lives in
 * `src/core/main-chat.ts`; this module owns the network: roster + candidate
 * threads, the classification turn, and one-shot expert turns over the chat
 * WebSocket. No server change: every step uses the existing agents/threads/
 * chat contract.
 */

import { AgentsApi } from '@/core/api/agents';
import { ThreadsApi, readableText } from '@/core/api/threads';
import type {
  AgentSummary,
  AgentWelcome,
  LocalizedText,
  ServerFrame,
  ThreadSummary,
  TurnAttachment,
} from '@/core/api/types';
import type { HttpClient } from '@/core/api/http';
import { ChatSocket } from '@/core/chat/chat-socket';
import {
  MAIN_CHAT_DATA_THREAD_TITLE,
  MAIN_CHAT_ROUTER_THREAD_TITLE,
  MAIN_CHAT_THREAD_TITLE,
  applyRouterConfidenceGate,
  buildRouterPrompt,
  confidentHeuristicRoute,
  heuristicRoute,
  isFollowUpMessage,
  parseMainChatTranscript,
  parseRouterDecision,
  pickSimilarThread,
  recentRouteContext,
  type MainChatEntry,
  type PinnedRoute,
  type MainChatRouteDecision,
  type RouteCandidateExpert,
} from '@/core/main-chat';
import {
  ROUTING_INDEX_MAX_EXPERTS,
  ROUTING_INDEX_MAX_THREADS_PER_EXPERT,
  ROUTING_INDEX_SUMMARY_BUDGET,
  ROUTING_INDEX_VERSION,
  deriveExpertTopics,
  explainRoute,
  extractKeywords,
  parseRoutingIndex,
  routingCandidatesFromIndex,
  summarizeTurns,
  type IndexedExpert,
  type IndexedThread,
  type RoutingIndex,
} from '@/core/main-chat-index';
// Fork extension (alpha.31): context-aware routing — the previous
// expert, not the default, is the fallback for continuations.
import {
  applyContextFallback,
  contextRelation,
  recentRouteContexts,
} from '@/core/routing-context';
import { shouldAskRouteChoice, type RouteChoice } from '@/core/routing-feedback';
import { readDataCache, writeDataCache } from '@/platform/data-cache';
import {
  embedTexts,
  embeddingLanguageFor,
  warmSemanticEmbeddings,
} from '@/platform/semantic-embedding';
import {
  narrowRouterCandidates,
  rankSemanticExperts,
  semanticRouteDecision,
  type SemanticExpertScore,
} from '@/core/semantic-routing';
// Fork extension: reassignment learning (expert-first corrections).
import { bestCorrectionAgent, type RoutingCorrection } from '@/core/routing-corrections';
import { readDurable, writeDurable } from '@/platform/durable-store';

const MAIN_THREAD_KEY = 'main-chat.thread';
const TRANSCRIPT_KEY = 'main-chat.transcript';
/** Classification is a short JSON reply; a slow router must not stall sends. */
const ROUTER_TIMEOUT_MS = 25_000;

export interface StoredMainThread {
  agentId: string;
  threadId: string;
}

const mainThreadMemory = new Map<string, StoredMainThread>();

function rememberMainThread(scope: string | null, identity: StoredMainThread): void {
  if (!scope) return;
  mainThreadMemory.set(scope, identity);
  void writeDurable(scope, MAIN_THREAD_KEY, identity);
  void writeDataCache(scope, MAIN_THREAD_KEY, identity);
}

/**
 * Local-only main-chat identity for cache-first entry: memory, then durable
 * storage, then the legacy expiring cache. No network — the caller can open
 * the main chat on the first frame and validate in the background.
 */
export async function loadStoredMainChatThread(
  scope: string | null,
): Promise<StoredMainThread | null> {
  if (!scope) return null;
  const memory = mainThreadMemory.get(scope);
  if (memory) return memory;
  const durable = await readDurable<StoredMainThread>(scope, MAIN_THREAD_KEY);
  const stored =
    durable?.agentId && durable.threadId
      ? durable
      : await readDataCache<StoredMainThread>(scope, MAIN_THREAD_KEY);
  if (stored?.agentId && stored.threadId) {
    mainThreadMemory.set(scope, stored);
    return stored;
  }
  return null;
}

export function peekStoredMainChatThread(scope: string | null): StoredMainThread | null {
  return scope ? (mainThreadMemory.get(scope) ?? null) : null;
}

/** The default main-chat expert: the configured one, else `main`, else first. */
export function resolveDefaultExpert(
  agents: AgentSummary[],
  configuredId: string | null,
): AgentSummary | null {
  return (
    agents.find(agent => agent.agent_id === configuredId) ??
    agents.find(agent => agent.agent_id === 'main') ??
    agents[0] ??
    null
  );
}

/**
 * The dedicated main-chat thread on the default expert, created (and titled
 * 主聊) on first use and remembered per server+account. The thread carries
 * no server-side turns — routed turns run on the target expert — it gives
 * the main chat a stable identity; the transcript below is its history.
 * Changing the default expert starts a fresh main thread under the new one;
 * the transcript (and every target conversation) is untouched.
 */
const ensureInFlight = new Map<string, Promise<string>>();

export function ensureMainChatThread(
  http: HttpClient,
  scope: string | null,
  agentId: string,
): Promise<string> {
  const key = `${scope ?? ''}:${agentId}`;
  const pending = ensureInFlight.get(key);
  if (pending) return pending;
  const run = ensureMainChatThreadInner(http, scope, agentId).finally(() => {
    ensureInFlight.delete(key);
  });
  ensureInFlight.set(key, run);
  return run;
}

async function ensureMainChatThreadInner(
  http: HttpClient,
  scope: string | null,
  agentId: string,
): Promise<string> {
  const threads = new ThreadsApi(http);
  if (scope) {
    const stored = await loadStoredMainChatThread(scope);
    if (stored && stored.agentId === agentId && stored.threadId) {
      const existing = await threads.list(agentId).catch(() => null);
      if (existing?.some(thread => thread.thread_id === stored.threadId)) {
        rememberMainThread(scope, stored);
        return stored.threadId;
      }
      if (existing === null) {
        // Offline blip: trust the stored id rather than minting a second
        // main thread the user would then have to reconcile.
        return stored.threadId;
      }
      // Stored thread was deleted: adopt another 主聊 thread if one exists
      // instead of minting duplicates in the drawer.
      const adopted = existing.find(row => row.title?.trim() === MAIN_CHAT_THREAD_TITLE);
      if (adopted) {
        rememberMainThread(scope, { agentId, threadId: adopted.thread_id });
        return adopted.thread_id;
      }
    }
  }
  const created = await threads.create(agentId);
  await threads
    .update(agentId, created.thread_id, { title: MAIN_CHAT_THREAD_TITLE })
    .catch(() => undefined);
  rememberMainThread(scope, { agentId, threadId: created.thread_id });
  return created.thread_id;
}

/** The locally recorded routed exchanges (empty on first use / cache clear). */
export async function loadMainChatTranscript(scope: string | null): Promise<MainChatEntry[]> {
  if (!scope) {
    return [];
  }
  return parseMainChatTranscript(await readDataCache<unknown>(scope, TRANSCRIPT_KEY));
}

const transcriptWrites = new Map<string, Promise<void>>();

export function saveMainChatTranscript(scope: string | null, entries: MainChatEntry[]): void {
  if (!scope) return;
  // Serialize writes: two exchanges finishing close together must not let
  // the older snapshot land last and erase the newer one.
  const next = (transcriptWrites.get(scope) ?? Promise.resolve()).then(() =>
    writeDataCache(scope, TRANSCRIPT_KEY, entries),
  );
  transcriptWrites.set(scope, next);
}

const PENDING_ROUTED_KEY = 'main-chat.pending-routed';

export interface PendingRouted {
  agentId: string;
  threadId: string;
  entryId: string;
}

/** A HITL-paused routed turn, persisted so answering after a restart still
 * resumes on the assigned expert instead of the main thread. */
export async function loadPendingRouted(scope: string | null): Promise<PendingRouted | null> {
  if (!scope) return null;
  const raw = await readDataCache<Partial<PendingRouted>>(scope, PENDING_ROUTED_KEY);
  return raw?.agentId && raw.threadId && raw.entryId
    ? { agentId: raw.agentId, threadId: raw.threadId, entryId: raw.entryId }
    : null;
}

export function savePendingRouted(scope: string | null, pending: PendingRouted | null): void {
  if (scope) void writeDataCache(scope, PENDING_ROUTED_KEY, pending);
}

/**
 * Local routing index: every expert and every conversation,梳理 once at
 * main-chat initialization and refreshed incrementally afterwards.
 *
 * Why: routing on name + description + twelve titles mis-assigns tasks —
 * an expert's real remit lives in what their conversations actually cover.
 * The index therefore records capability signals (welcome copy, quick
 * prompts, task examples), topics distilled from past conversations, and
 * per-conversation title/summary/keywords/last-activity. It persists in
 * the data cache per server+account; a missing or malformed copy rebuilds
 * from the server. Refresh re-lists threads for all experts but only
 * re-reads history for conversations whose title/activity changed (or
 * whose summary never landed), bounded by a summary budget prioritized
 * pinned → recent. A failed expert keeps its previous rows rather than
 * vanishing from routing.
 */
const ROUTING_INDEX_KEY = 'main-chat.routing-index';
const ROUTING_INDEX_TTL_MS = 10 * 60_000;
const indexMemory = new Map<string, RoutingIndex>();
const indexWrites = new Map<string, Promise<void>>();

async function mapLimit<T, R>(
  rows: readonly T[],
  limit: number,
  run: (row: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(rows.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, rows.length) }, async () => {
      while (next < rows.length) {
        const at = next;
        next += 1;
        results[at] = await run(rows[at]);
      }
    }),
  );
  return results;
}

function localizedTexts(value: LocalizedText | null | undefined): string[] {
  if (!value) return [];
  if (typeof value === 'string') return [value];
  return [value.zh ?? '', value.en ?? ''].filter(Boolean);
}

function capabilitySignals(agent: AgentSummary, welcome: AgentWelcome | null): string[] {
  const rows: string[] = [];
  const push = (value: string | null | undefined) => {
    const text = value?.replace(/\s+/g, ' ').trim().slice(0, 160);
    if (text && !rows.includes(text)) rows.push(text);
  };
  push(agent.welcome_message);
  for (const text of localizedTexts(welcome?.welcome_message)) push(text);
  const prompts = welcome?.quick_prompts;
  if (Array.isArray(prompts)) {
    for (const prompt of prompts) {
      if (typeof prompt === 'string') {
        push(prompt);
      } else {
        for (const text of localizedTexts(prompt.title)) push(text);
        for (const text of localizedTexts(prompt.description)) push(text);
        for (const text of localizedTexts(prompt.prompt)) push(text);
      }
    }
  } else if (prompts) {
    for (const text of [...(prompts.zh ?? []), ...(prompts.en ?? [])]) push(text);
  }
  const examples = welcome?.task_examples;
  if (examples) {
    for (const text of [...(examples.zh ?? []), ...(examples.en ?? [])]) push(text);
  }
  if (agent.kind === 'team') push('团队协作 多专家分工');
  if (agent.kind === 'managed') push('外部托管专家');
  if (agent.knowledge_base_ids?.length) {
    push(`绑定 ${agent.knowledge_base_ids.length} 个知识库`);
  }
  return rows.slice(0, 16);
}

function epochMs(value: string | number | null | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  return 0;
}

function isIndexableThread(row: ThreadSummary, mainThreadId: string | null): boolean {
  const title = row.title?.trim() ?? '';
  return (
    row.thread_id !== mainThreadId &&
    title !== MAIN_CHAT_THREAD_TITLE &&
    title !== MAIN_CHAT_ROUTER_THREAD_TITLE &&
    title !== MAIN_CHAT_DATA_THREAD_TITLE
  );
}

async function refreshRoutingIndex(
  http: HttpClient,
  scope: string | null,
  agents: AgentSummary[],
  mainThreadId: string | null,
  previous: RoutingIndex | null,
): Promise<RoutingIndex> {
  const threadsApi = new ThreadsApi(http);
  const agentsApi = new AgentsApi(http);
  const previousById = new Map((previous?.experts ?? []).map(row => [row.agentId, row]));
  let complete = true;

  const experts = await mapLimit(
    agents.slice(0, ROUTING_INDEX_MAX_EXPERTS),
    4,
    async (agent): Promise<IndexedExpert> => {
      const old = previousById.get(agent.agent_id);
      const [listed, welcome] = await Promise.all([
        threadsApi.list(agent.agent_id, ROUTING_INDEX_MAX_THREADS_PER_EXPERT).catch(() => null),
        agentsApi.welcome(agent.agent_id).catch(() => null),
      ]);
      if (listed === null) {
        complete = false;
        if (old) {
          return {
            ...old,
            name: agent.name,
            description: agent.description,
            kind: agent.kind,
          };
        }
      }
      const oldThreads = new Map((old?.threads ?? []).map(row => [row.threadId, row]));
      const threads: IndexedThread[] = (listed ?? [])
        .filter(row => isIndexableThread(row, mainThreadId))
        .slice(0, ROUTING_INDEX_MAX_THREADS_PER_EXPERT)
        .map(row => {
          const title = row.title?.trim() ?? '';
          const lastActiveAt = epochMs(row.last_active) || epochMs(row.created_at);
          const before = oldThreads.get(row.thread_id);
          const unchanged =
            before !== undefined &&
            before.title === title &&
            before.summary.length > 0 &&
            (before.lastActiveAt === lastActiveAt || lastActiveAt === 0);
          return {
            threadId: row.thread_id,
            title,
            summary: unchanged ? before.summary : '',
            keywords: unchanged ? before.keywords : extractKeywords(title),
            lastActiveAt,
            pinned: row.pinned === true,
            hasMessages: row.has_messages !== false,
            summaryPending: row.has_messages !== false && !unchanged,
          };
        })
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.lastActiveAt - a.lastActiveAt);
      return {
        agentId: agent.agent_id,
        name: agent.name,
        description: agent.description,
        kind: agent.kind,
        capabilities: welcome
          ? capabilitySignals(agent, welcome)
          : (old?.capabilities ?? capabilitySignals(agent, null)),
        topics: old?.topics ?? [],
        threadCount: threads.length,
        lastActiveAt: threads.reduce((max, row) => Math.max(max, row.lastActiveAt), 0),
        threads,
      };
    },
  );

  // Summary pass: history only for new/changed conversations, pinned and
  // recent first, bounded so initialization never becomes a crawl.
  const pending = experts
    .flatMap(expert =>
      expert.threads.filter(thread => thread.summaryPending).map(thread => ({ expert, thread })),
    )
    .sort(
      (a, b) =>
        Number(b.thread.pinned) - Number(a.thread.pinned) ||
        Number(Boolean(b.thread.title)) - Number(Boolean(a.thread.title)) ||
        b.thread.lastActiveAt - a.thread.lastActiveAt,
    )
    .slice(0, ROUTING_INDEX_SUMMARY_BUDGET);
  await mapLimit(pending, 6, async ({ expert, thread }) => {
    try {
      const page = await threadsApi.history(expert.agentId, thread.threadId, { limit: 8 });
      thread.summary = summarizeTurns(
        page.messages.map(message => ({
          role: message.role,
          text: readableText(message.content),
        })),
      );
      thread.keywords = extractKeywords(`${thread.title} ${thread.summary}`);
      thread.summaryPending = false;
    } catch {
      // Stays pending; a later refresh retries. Title/keywords still route.
      complete = false;
    }
  });

  for (const expert of experts) {
    expert.topics = deriveExpertTopics(expert.threads);
  }
  const now = Date.now();
  const index: RoutingIndex = {
    version: ROUTING_INDEX_VERSION,
    builtAt: previous?.builtAt || now,
    refreshedAt: now,
    complete,
    experts,
  };
  if (scope) {
    indexMemory.set(scope, index);
    const write = (indexWrites.get(scope) ?? Promise.resolve()).then(() =>
      writeDataCache(scope, ROUTING_INDEX_KEY, index),
    );
    indexWrites.set(scope, write);
  }
  return index;
}

/**
 * The routing index, built on first use and incrementally refreshed when
 * stale or when the roster changed. Concurrent callers share one build.
 * A persisted copy that fails validation is discarded and rebuilt.
 */
export function ensureRoutingIndex(
  http: HttpClient,
  scope: string | null,
  agents: AgentSummary[],
  mainThreadId: string | null,
): Promise<RoutingIndex> {
  const run = (async (): Promise<RoutingIndex> => {
    let previous = scope ? (indexMemory.get(scope) ?? null) : null;
    if (!previous && scope) {
      previous = parseRoutingIndex(await readDataCache<unknown>(scope, ROUTING_INDEX_KEY));
      if (previous) indexMemory.set(scope, previous);
    }
    const rosterIds = new Set(agents.map(agent => agent.agent_id));
    const rosterMatches =
      previous !== null &&
      previous.experts.length === Math.min(agents.length, ROUTING_INDEX_MAX_EXPERTS) &&
      previous.experts.every(expert => rosterIds.has(expert.agentId));
    const fresh =
      previous !== null &&
      rosterMatches &&
      previous.complete &&
      Date.now() - previous.refreshedAt < ROUTING_INDEX_TTL_MS;
    if (previous && !fresh) {
      // Stale-while-revalidate: a send must never wait on a full index
      // refresh (per-expert list+welcome, up to 240 history reads) just
      // because the TTL lapsed or one history read failed last time.
      // Route on the previous index now; the refresh lands for the next
      // message. Roster drift is patched synchronously below so a new
      // expert is still routable and a deleted one is not.
      refreshRoutingIndexInBackground(http, scope, agents, mainThreadId, previous);
      return withRosterProfiles(previous, agents);
    }
    if (previous && fresh) {
      return previous;
    }
    return refreshRoutingIndex(http, scope, agents, mainThreadId, previous);
  })();
  return run;
}

const indexRefreshInFlight = new Set<string>();

function refreshRoutingIndexInBackground(
  http: HttpClient,
  scope: string | null,
  agents: AgentSummary[],
  mainThreadId: string | null,
  previous: RoutingIndex,
): void {
  const key = scope ?? 'memory';
  if (indexRefreshInFlight.has(key)) return;
  indexRefreshInFlight.add(key);
  void refreshRoutingIndex(http, scope, agents, mainThreadId, previous)
    .catch(() => undefined)
    .finally(() => {
      indexRefreshInFlight.delete(key);
    });
}

/** Previous index patched to the current roster without any network. */
function withRosterProfiles(index: RoutingIndex, agents: AgentSummary[]): RoutingIndex {
  const roster = new Map(agents.map(agent => [agent.agent_id, agent]));
  const experts = index.experts
    .filter(expert => roster.has(expert.agentId))
    .map(expert => {
      const agent = roster.get(expert.agentId) as AgentSummary;
      return { ...expert, name: agent.name, description: agent.description, kind: agent.kind };
    });
  const known = new Set(experts.map(expert => expert.agentId));
  for (const agent of agents.slice(0, ROUTING_INDEX_MAX_EXPERTS)) {
    if (!known.has(agent.agent_id)) {
      experts.push({
        agentId: agent.agent_id,
        name: agent.name,
        description: agent.description,
        kind: agent.kind,
        capabilities: capabilitySignals(agent, null),
        topics: [],
        threadCount: 0,
        lastActiveAt: 0,
        threads: [],
      });
    }
  }
  return { ...index, experts };
}

/**
 * Fire-and-forget initialization: entering the main chat梳理 all experts
 * and conversations in the background so the first send already routes on
 * the full index instead of paying the build inline. Also pre-embeds the
 * expert profiles (and triggers the one-time system asset download) so
 * semantic recall on the send path only embeds the message itself.
 */
export function warmMainChatRoutingIndex(
  http: HttpClient,
  scope: string | null,
  agents: AgentSummary[],
  mainThreadId: string | null,
): void {
  void ensureRoutingIndex(http, scope, agents, mainThreadId)
    .then(index => {
      const profiles = index.experts.map(expertProfileText);
      warmSemanticEmbeddings(profiles, 'zh');
      warmSemanticEmbeddings(profiles, 'en');
    })
    .catch(() => undefined);
}

function expertProfileText(expert: IndexedExpert): string {
  // Remit first (name/description/topics), then what the expert actually
  // did lately, then capability copy. A name-only expert otherwise
  // embeds as a bare word and semantic recall can never find it for
  // messages that describe its domain without naming it.
  const recentTitles = expert.threads
    .filter(thread => thread.hasMessages && thread.title)
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
    .slice(0, 4)
    .map(thread => thread.title);
  return [
    expert.name,
    expert.description ?? '',
    expert.topics.join(' '),
    ...recentTitles,
    ...expert.capabilities.slice(0, 6),
  ]
    .join(' ')
    .slice(0, 512);
}

function threadProfileText(thread: IndexedThread): string {
  return `${thread.title} ${thread.summary} ${thread.keywords.join(' ')}`.slice(0, 512);
}

/**
 * Semantic recall over the local index. Returns null when embeddings are
 * unavailable (non-iOS, assets pending, timeout) — routing then behaves
 * exactly as before. Profile/thread vectors come from the in-memory
 * cache after warm-up, so the only fresh embedding is the message.
 */
async function semanticRecall(
  message: string,
  index: RoutingIndex,
): Promise<SemanticExpertScore[] | null> {
  const language = embeddingLanguageFor(message);
  const experts = index.experts.slice(0, ROUTING_INDEX_MAX_EXPERTS);
  const threadRows = experts.map(expert =>
    expert.threads
      .filter(thread => thread.hasMessages && (thread.title || thread.summary))
      .slice(0, 6),
  );
  const texts = [
    message.slice(0, 512),
    ...experts.map(expertProfileText),
    ...threadRows.flat().map(threadProfileText),
  ];
  const vectors = await embedTexts(texts, language).catch(() => null);
  if (!vectors || vectors.length !== texts.length) return null;
  const messageVector = vectors[0];
  let at = 1 + experts.length;
  return rankSemanticExperts(
    messageVector,
    experts.map((expert, expertAt) => {
      const threads = threadRows[expertAt].map(thread => {
        const vector = vectors[at];
        at += 1;
        return { threadId: thread.threadId, title: thread.title, vector };
      });
      return {
        agentId: expert.agentId,
        profileVector: vectors[1 + expertAt],
        threads,
      };
    }),
  );
}

/**
 * Incremental update after a routed exchange completes: the conversation
 * (new or reused) enters the index with its fresh title/summary at once,
 * so the next message routes with it — no waiting for the next refresh.
 */
export function recordRoutedExchangeInIndex(
  scope: string | null,
  exchange: {
    agentId: string;
    threadId: string;
    threadTitle: string;
    userText: string;
    assistantText: string;
    at: number;
  },
): void {
  if (!scope) return;
  const apply = (index: RoutingIndex | null): void => {
    if (!index) return;
    const expert = index.experts.find(row => row.agentId === exchange.agentId);
    if (!expert) return;
    const summary = summarizeTurns([
      { role: 'user', text: exchange.userText },
      { role: 'assistant', text: exchange.assistantText },
    ]);
    const existing = expert.threads.find(row => row.threadId === exchange.threadId);
    if (existing) {
      existing.title = exchange.threadTitle || existing.title;
      // Keep the conversation's origin: overwriting the summary with
      // only the latest exchange makes long threads drift off-topic in
      // the index and mis-route later continuations.
      const origin = existing.summary.startsWith('起：') ? existing.summary.split('；')[0] : '';
      existing.summary = summary
        ? origin && !summary.startsWith('起：')
          ? `${origin}；${summary}`.slice(0, 360)
          : summary
        : existing.summary;
      existing.keywords = extractKeywords(`${existing.title} ${existing.summary}`);
      existing.lastActiveAt = Math.max(existing.lastActiveAt, exchange.at);
      existing.hasMessages = true;
      existing.summaryPending = false;
    } else {
      expert.threads.unshift({
        threadId: exchange.threadId,
        title: exchange.threadTitle,
        summary,
        keywords: extractKeywords(`${exchange.threadTitle} ${summary}`),
        lastActiveAt: exchange.at,
        pinned: false,
        hasMessages: true,
        summaryPending: false,
      });
      expert.threads = expert.threads.slice(0, ROUTING_INDEX_MAX_THREADS_PER_EXPERT);
    }
    expert.threadCount = expert.threads.length;
    expert.lastActiveAt = Math.max(expert.lastActiveAt, exchange.at);
    expert.topics = deriveExpertTopics(expert.threads);
    indexMemory.set(scope, index);
    const write = (indexWrites.get(scope) ?? Promise.resolve()).then(() =>
      writeDataCache(scope, ROUTING_INDEX_KEY, index),
    );
    indexWrites.set(scope, write);
  };
  const memory = indexMemory.get(scope);
  if (memory) {
    apply(memory);
    return;
  }
  void readDataCache<unknown>(scope, ROUTING_INDEX_KEY).then(raw => apply(parseRoutingIndex(raw)));
}

export interface ExpertTurnResult {
  /** Concatenated assistant text. */
  text: string;
  /** Server-assigned title when a `thread_title` frame arrived. */
  threadTitle: string | null;
  /** The turn paused for approval / a question; answering resumes it. */
  hitlPaused: boolean;
  failed: boolean;
  cancelled?: boolean;
  /** Watch mode only: subscribe found no active turn (already finished). */
  inactive?: boolean;
  errorMessage: string | null;
}

export interface ExpertTurnOptions {
  baseUrl: string;
  token: () => string | null;
  agentId: string;
  threadId: string;
  text: string;
  attachments?: TurnAttachment[];
  /** Composer turn fields (model / mode / knowledge) for the target turn. */
  turnFields?: Record<string, unknown>;
  /** Every server frame, for live rendering in the main chat. */
  onFrame?: (frame: ServerFrame) => void;
  /** Hands the caller a stop switch for the running turn. */
  registerCancel?: (cancel: () => void) => void;
  /** Give up after this long (router turns); unset = wait for the turn. */
  timeoutMs?: number;
  /**
   * Router turns only: once the accumulated text satisfies this predicate
   * (the classification JSON object has closed), finish immediately and
   * cancel the turn instead of waiting for the model's wind-down and the
   * terminal frame — the parse result is identical either way.
   */
  earlyFinish?: (text: string) => boolean;
  /**
   * Main-chat routed turns: `done` can arrive before the server releases
   * the turn (`turn.ended`). Settling on `done` and closing the socket
   * drops that frame, stranding the main-chat queue behind a finished
   * conversation. Wait a short grace for `turn.ended` after a terminal
   * `done` / `error`; the stored outcome settles anyway when it expires.
   * Router turns leave this off — their latency is the product.
   */
  awaitTurnEnd?: boolean;
}

/**
 * Runs one turn on an expert thread over a dedicated socket and resolves at
 * its terminal frame. Frames are forwarded verbatim; the caller rewrites
 * thread ids when rendering them somewhere else (the main chat).
 */
export function runExpertTurn(options: ExpertTurnOptions): Promise<ExpertTurnResult> {
  return expertTurn(options, true);
}

/**
 * Subscribe-only twin of {@link runExpertTurn}: attaches to a turn already
 * running on the expert thread (main-chat state restore after navigation /
 * restart) without sending anything. Resolves `inactive` when the subscribe
 * reply says no turn is active — the caller then reconciles from history.
 */
export function watchExpertTurn(
  options: Omit<ExpertTurnOptions, 'text' | 'attachments' | 'turnFields'>,
): Promise<ExpertTurnResult> {
  return expertTurn({ ...options, text: '' }, false);
}

function expertTurn(options: ExpertTurnOptions, send: boolean): Promise<ExpertTurnResult> {
  return new Promise(resolve => {
    let text = '';
    let threadTitle: string | null = null;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let turnEndTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingOutcome: Omit<ExpertTurnResult, 'text' | 'threadTitle'> | null = null;

    const socket = new ChatSocket({
      baseUrl: options.baseUrl,
      path: `/api/agents/${options.agentId}/chat/ws`,
      tokenFactory: () => Promise.resolve(options.token()),
      onFrame: frame => {
        if (settled) {
          return;
        }
        options.onFrame?.(frame);
        if (frame.type === 'token' && typeof frame.content === 'string') {
          text += frame.content;
          if (options.earlyFinish?.(text)) {
            socket.cancel(options.threadId);
            finish({ hitlPaused: false, failed: false, errorMessage: null });
          }
        } else if (frame.type === 'thread_title' && typeof frame.title === 'string') {
          threadTitle = frame.title;
        } else if (frame.type === 'hitl_required') {
          finish({ hitlPaused: true, failed: false, errorMessage: null });
        } else if (frame.type === 'done') {
          const outcome = {
            hitlPaused: frame.hitl_paused === true,
            failed: false,
            errorMessage: null,
          };
          if (options.awaitTurnEnd && !outcome.hitlPaused) {
            awaitTurnEnd(outcome);
          } else {
            finish(outcome);
          }
        } else if (frame.type === 'turn.ended') {
          finish({
            hitlPaused: frame.hitl_paused === true,
            failed: pendingOutcome ? pendingOutcome.failed : frame.failed === true,
            errorMessage: pendingOutcome?.errorMessage ?? null,
          });
        } else if (frame.type === 'error') {
          const outcome = {
            hitlPaused: false,
            failed: true,
            errorMessage: typeof frame.message === 'string' ? frame.message : null,
          };
          if (options.awaitTurnEnd) {
            awaitTurnEnd(outcome);
          } else {
            finish(outcome);
          }
        } else if (
          !send &&
          frame.type === 'turn_status' &&
          (frame as { active?: unknown }).active !== true
        ) {
          finish({ hitlPaused: false, failed: false, inactive: true, errorMessage: null });
        }
      },
      onStatus: status => {
        // A socket that gave up (or lost auth) before a terminal frame ends
        // the wait; reconnecting states ride out inside ChatSocket.
        if (status === 'closed' || status === 'unauthorized') {
          finish({ hitlPaused: false, failed: true, errorMessage: null });
        }
      },
    });

    const finish = (outcome: Omit<ExpertTurnResult, 'text' | 'threadTitle'>) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
      }
      if (turnEndTimer !== null) {
        clearTimeout(turnEndTimer);
      }
      socket.close();
      resolve({ text, threadTitle, ...outcome });
    };

    const awaitTurnEnd = (outcome: Omit<ExpertTurnResult, 'text' | 'threadTitle'>) => {
      if (pendingOutcome) return;
      pendingOutcome = outcome;
      turnEndTimer = setTimeout(() => finish(outcome), 1500);
    };

    options.registerCancel?.(() => {
      socket.cancel(options.threadId);
      // The server may never send a terminal frame for a cancelled turn;
      // settle after a grace period so callers never hang busy forever.
      setTimeout(() => {
        finish({ hitlPaused: false, failed: false, cancelled: true, errorMessage: null });
      }, 3000);
    });
    if (options.timeoutMs !== undefined) {
      timer = setTimeout(() => {
        socket.cancel(options.threadId);
        finish({ hitlPaused: false, failed: true, errorMessage: null });
      }, options.timeoutMs);
    }

    socket.subscribe(options.threadId);
    const sendTurn = (): boolean =>
      !send ||
      settled ||
      socket.sendUserTurn({
        ...options.turnFields,
        text: options.text,
        thread_id: options.threadId,
        attachments: options.attachments,
      });
    void socket
      .connect()
      .then(async () => {
        if (sendTurn()) return;
        // The frame never left the phone, so riding out a brief reconnect
        // and sending once more cannot duplicate the turn.
        if (await socket.waitUntilOpen(5_000)) {
          if (sendTurn()) return;
        }
        finish({ hitlPaused: false, failed: true, errorMessage: null });
      })
      .catch(async () => {
        // ChatSocket keeps retrying in the background after a refused
        // first handshake; give it a short window before failing the turn.
        if (!settled && (await socket.waitUntilOpen(5_000)) && sendTurn()) {
          return;
        }
        finish({ hitlPaused: false, failed: true, errorMessage: null });
      });
  });
}

/**
 * Classifies one message with the default expert in a throwaway thread
 * (deleted afterwards so routing never pollutes its conversation list).
 * Any failure — timeout, unparseable reply, invented ids — returns null and
 * the caller uses the local heuristic instead.
 */
async function classifyWithDefaultExpert(
  deps: {
    http: HttpClient;
    baseUrl: string;
    token: () => string | null;
    registerCancel?: (cancel: () => void) => void;
    isCancelled?: () => boolean;
  },
  defaultAgentId: string,
  message: string,
  candidates: RouteCandidateExpert[],
  transcript: MainChatEntry[],
): Promise<MainChatRouteDecision | null> {
  const threads = new ThreadsApi(deps.http);
  let routerThreadId: string | null = null;
  let titleUpdate: Promise<void> = Promise.resolve();
  try {
    const created = await threads.create(defaultAgentId);
    routerThreadId = created.thread_id;
    // Title is only a machinery marker for drawer/index filtering; it
    // must not serialize ahead of the classification turn.
    titleUpdate = threads
      .update(defaultAgentId, routerThreadId, { title: MAIN_CHAT_ROUTER_THREAD_TITLE })
      .then(() => undefined)
      .catch(() => undefined);
    const result = await runExpertTurn({
      baseUrl: deps.baseUrl,
      token: deps.token,
      agentId: defaultAgentId,
      threadId: routerThreadId,
      text: buildRouterPrompt(
        message,
        candidates,
        recentRouteContext(transcript, 5, Date.now()),
        defaultAgentId,
      ),
      turnFields: { conversation_mode: 'ask' },
      timeoutMs: ROUTER_TIMEOUT_MS,
      registerCancel: deps.registerCancel,
      // The decision is complete the moment the JSON object closes;
      // waiting for done/title frames is pure first-token latency.
      earlyFinish: text => parseRouterDecision(text, candidates) !== null,
    });
    if (result.failed || result.hitlPaused) {
      return null;
    }
    const parsed = parseRouterDecision(result.text, candidates);
    // Strict gate: low/missing confidence or unverifiable evidence
    // downgrades to the default expert instead of gambling on a guess.
    return parsed ? applyRouterConfidenceGate(parsed, candidates, message, defaultAgentId) : null;
  } catch {
    return null;
  } finally {
    if (routerThreadId) {
      // Cleanup leaves the critical path: forwarding to the chosen expert
      // starts now, deletion settles in the background. Router threads
      // are filtered from drawer/index, and the next classification
      // sweeps any that a killed app left behind.
      const threadId = routerThreadId;
      void titleUpdate.then(() => threads.removeQuietly(defaultAgentId, threadId));
      sweepRouterThreads(deps.http, defaultAgentId, threadId);
    }
  }
}

const routerSweeps = new Set<string>();

/** Deletes leftover router threads (killed app, failed delete) off-path. */
function sweepRouterThreads(http: HttpClient, agentId: string, keepThreadId: string): void {
  if (routerSweeps.has(agentId)) return;
  routerSweeps.add(agentId);
  const threads = new ThreadsApi(http);
  void threads
    .list(agentId, 50)
    .then(rows =>
      Promise.all(
        rows
          .filter(
            row =>
              row.thread_id !== keepThreadId && row.title?.trim() === MAIN_CHAT_ROUTER_THREAD_TITLE,
          )
          .map(row => threads.removeQuietly(agentId, row.thread_id)),
      ),
    )
    .catch(() => undefined)
    .finally(() => {
      routerSweeps.delete(agentId);
    });
}

export interface RoutedTarget {
  expert: AgentSummary;
  threadId: string;
  threadTitle: string;
  reused: boolean;
  reason: string | null;
  suggestedExpert: import('@/core/main-chat').SuggestedExpert | null;
  confidence?: number | null;
}

/**
 * Decides where a main-chat message goes and makes sure the target thread
 * exists: router classification first, local similarity as fallback, a new
 * conversation when nothing similar exists. Attachments were uploaded into
 * the default expert's workspace, so an attachment message stays with the
 * default expert (its workspace paths would not resolve elsewhere).
 */
export async function routeMainChatMessage(
  deps: {
    http: HttpClient;
    baseUrl: string;
    /** Cache scope (server+account) for the persisted routing index. */
    scope?: string | null;
    token: () => string | null;
    registerCancel?: (cancel: () => void) => void;
    isCancelled?: () => boolean;
    /** Fork extension (alpha.31): one-tap choice when assignment is a
     * genuine coin flip. Resolves the chosen agentId, or null on
     * timeout/ignore (highest score stands). */
    askRouteChoice?: (choice: RouteChoice) => Promise<string | null>;
  },
  input: {
    message: string;
    agents: AgentSummary[];
    defaultExpert: AgentSummary;
    mainThreadId: string | null;
    transcript: MainChatEntry[];
    hasAttachments: boolean;
    /**
     * A correction of the previous message: it must land in that exact
     * expert conversation, so classification is skipped. Ignored when the
     * expert no longer exists (falls through to normal routing).
     */
    pinned?: PinnedRoute | null;
    /** Fork extension: past user reassignments, strongest routing signal. */
    corrections?: readonly RoutingCorrection[];
  },
): Promise<RoutedTarget> {
  if (
    input.pinned &&
    (!input.hasAttachments || input.pinned.agentId === input.defaultExpert.agent_id)
  ) {
    const expert = input.agents.find(agent => agent.agent_id === input.pinned?.agentId);
    if (expert) {
      return {
        expert,
        threadId: input.pinned.threadId,
        threadTitle: input.pinned.threadTitle,
        reused: true,
        reason: null,
        suggestedExpert: null,
      };
    }
  }
  // Pure follow-ups ("继续" / "然后呢") and anaphoric continuations
  // ("那恢复了呢" / "刚才那个怎么办") carry no standalone topic to
  // classify; pinning them to the previous expert's conversation is the
  // only correct assignment — a fresh classification would be a coin
  // flip, and the default expert has none of the context.
  // Recent context segments (newest first): a message may continue any
  // of them, not just the latest — routing returns it to that segment's
  // expert and original thread.
  const contextSegments = recentRouteContexts(input.transcript);
  const previousContext = contextSegments[0] ?? null;
  if (isFollowUpMessage(input.message) || contextRelation(input.message, previousContext) === 'followup') {
    const last = previousContext;
    const expert = last ? input.agents.find(agent => agent.agent_id === last.agentId) : undefined;
    if (
      last &&
      expert &&
      (!input.hasAttachments || last.agentId === input.defaultExpert.agent_id)
    ) {
      return {
        expert,
        threadId: last.threadId,
        threadTitle: last.threadTitle,
        reused: true,
        reason: '延续上一条对话',
        suggestedExpert: null,
      };
    }
  }
  // Full local index first: every expert + conversation梳理, then local
  // ranking pre-filters what the classifier sees. A build failure degrades
  // to profile-only candidates instead of failing the send.
  const index = await ensureRoutingIndex(
    deps.http,
    deps.scope ?? null,
    input.agents,
    input.mainThreadId,
  ).catch((): RoutingIndex => ({
    version: ROUTING_INDEX_VERSION,
    builtAt: Date.now(),
    refreshedAt: Date.now(),
    complete: false,
    experts: input.agents.map(agent => ({
      agentId: agent.agent_id,
      name: agent.name,
      description: agent.description,
      kind: agent.kind,
      capabilities: capabilitySignals(agent, null),
      topics: [],
      threadCount: 0,
      lastActiveAt: 0,
      threads: [],
    })),
  }));
  const lastRouted = [...input.transcript].reverse().find(entry => entry.agentId && entry.threadId);
  const { candidates, ranked } = routingCandidatesFromIndex(
    input.message,
    index,
    Date.now(),
    8,
    lastRouted ? [lastRouted.threadId] : [],
  );
  let decision: MainChatRouteDecision | null = null;
  // Fork extension: a past reassignment of a similar message outranks
  // every automatic signal — the user already told us who owns this.
  const corrected = input.corrections?.length
    ? bestCorrectionAgent(input.corrections, input.message)
    : null;
  if (
    corrected &&
    corrected.agentId !== input.defaultExpert.agent_id &&
    input.agents.some(agent => agent.agent_id === corrected.agentId) &&
    !input.hasAttachments
  ) {
    decision = {
      agentId: corrected.agentId,
      threadId: null,
      reason: '按你上次的改派',
      confidence: Math.min(0.95, 0.7 + corrected.boost),
      suggestedExpert: null,
      source: 'heuristic',
    };
  } else if (input.hasAttachments) {
    decision = heuristicRoute(
      input.message,
      candidates.filter(candidate => candidate.agentId === input.defaultExpert.agent_id),
      input.defaultExpert.agent_id,
    );
  } else if (candidates.length > 1) {
    // Strong local match skips the classification turn (latency + tokens).
    decision = confidentHeuristicRoute(input.message, candidates, input.defaultExpert.agent_id);
    if (!decision) {
      // Semantic recall (iOS system embeddings) understands synonyms the
      // keyword index misses. A strict-gated match skips classification;
      // otherwise it only narrows the roster the classifier must read —
      // shorter prompt, faster first token, fewer distractors.
      const semantic = await semanticRecall(input.message, index).catch(() => null);
      if (semantic) {
        // Offer each expert's best semantic conversations as reuse
        // candidates too: keyword filtering alone would hide a synonym
        // continuation the embeddings just found.
        for (const row of semantic) {
          const candidate = candidates.find(item => item.agentId === row.agentId);
          const expert = index.experts.find(item => item.agentId === row.agentId);
          if (!candidate || !expert) continue;
          for (const threadScore of row.threads.filter(thread => thread.score >= 0.6).slice(0, 2)) {
            if (candidate.threads.some(thread => thread.threadId === threadScore.threadId)) {
              continue;
            }
            const thread = expert.threads.find(item => item.threadId === threadScore.threadId);
            if (thread) {
              candidate.threads.push({
                threadId: thread.threadId,
                title: thread.title || thread.summary.slice(0, 40),
                summary: thread.summary || undefined,
                keywords: thread.keywords,
                lastActiveAt: thread.lastActiveAt || undefined,
                pinned: thread.pinned || undefined,
              });
            }
          }
        }
        decision = semanticRouteDecision(
          semantic,
          candidates,
          input.defaultExpert.agent_id,
          heuristicRoute(input.message, candidates, input.defaultExpert.agent_id),
        );
      }
      if (!decision) {
        const narrowed = semantic
          ? narrowRouterCandidates(candidates, semantic, input.defaultExpert.agent_id)
          : candidates;
        decision = await classifyWithDefaultExpert(
          deps,
          input.defaultExpert.agent_id,
          input.message,
          narrowed,
          input.transcript,
        );
      }
    }
  }
  decision ??= heuristicRoute(input.message, candidates, input.defaultExpert.agent_id);
  // Fork extension (alpha.31): context is an input to expert matching.
  // If no expert clearly won and the message continues the previous
  // exchange, the previous expert (same thread) is the fallback — not
  // the default expert, who lacks the context. Attachments stay with
  // the default expert (workspace paths), and a decision naming another
  // expert is never overridden.
  if (!input.hasAttachments) {
    decision = applyContextFallback(
      decision,
      input.message,
      contextSegments,
      input.defaultExpert.agent_id,
    );
  }
  // Fork extension (alpha.31): genuinely ambiguous assignment asks a
  // one-tap quick choice instead of guessing. Rare by construction
  // (shouldAskRouteChoice); timeout/ignore keeps the highest score.
  // Never for pinned/corrected/context continuations or attachments.
  if (
    deps.askRouteChoice &&
    !input.hasAttachments &&
    !corrected &&
    decision.source !== 'followup' &&
    !decision.suggestedExpert
  ) {
    const choice = shouldAskRouteChoice({
      ranked: ranked.map(row => ({
        agentId: row.expert.agentId,
        name: row.expert.name,
        score: row.score,
        matched: row.matched,
      })),
      defaultAgentId: input.defaultExpert.agent_id,
      confidence: decision.confidence ?? null,
      chosenAgentId: decision.agentId,
    });
    if (choice) {
      const picked = await deps.askRouteChoice(choice).catch(() => null);
      if (picked && picked !== decision.agentId) {
        const pickedCandidate = candidates.find(row => row.agentId === picked);
        decision = {
          agentId: picked,
          threadId: pickedCandidate
            ? (pickSimilarThread(input.message, pickedCandidate.threads)?.threadId ?? null)
            : null,
          reason: null,
          suggestedExpert: null,
          confidence: decision.confidence ?? null,
          source: 'pinned',
        };
      }
    }
  }
  // Explainable label even when the classifier/heuristic gave no reason:
  // matched topic words + the conversation being continued.
  const explained =
    decision.reason ??
    explainRoute(ranked, decision.agentId, decision.threadId) ??
    (decision.agentId === input.defaultExpert.agent_id
      ? '未找到明确匹配的专家，默认专家兜底'
      : null);
  decision = {
    ...decision,
    reason:
      explained && decision.confidence != null
        ? `${explained}（置信度 ${Math.round(decision.confidence * 100)}%）`
        : explained,
  };

  const expert = decision.suggestedExpert
    ? input.defaultExpert
    : (input.agents.find(agent => agent.agent_id === decision.agentId) ?? input.defaultExpert);
  const candidate = candidates.find(row => row.agentId === expert.agent_id);
  const existing = decision.threadId
    ? candidate?.threads.find(thread => thread.threadId === decision.threadId)
    : undefined;
  if (existing) {
    return {
      expert,
      threadId: existing.threadId,
      threadTitle: existing.title,
      reused: true,
      reason: decision.reason,
      suggestedExpert: decision.suggestedExpert ?? null,
      confidence: decision.confidence ?? null,
    };
  }
  try {
    const created = await new ThreadsApi(deps.http).create(expert.agent_id);
    return {
      expert,
      threadId: created.thread_id,
      threadTitle: '',
      reused: false,
      reason: decision.reason,
      suggestedExpert: decision.suggestedExpert ?? null,
      confidence: decision.confidence ?? null,
    };
  } catch (error) {
    // Chosen expert deleted/disabled mid-route: fall back to the default
    // expert with a fresh thread instead of failing the send outright.
    if (expert.agent_id === input.defaultExpert.agent_id) throw error;
    const created = await new ThreadsApi(deps.http).create(input.defaultExpert.agent_id);
    return {
      expert: input.defaultExpert,
      threadId: created.thread_id,
      threadTitle: '',
      reused: false,
      reason: decision.reason,
      suggestedExpert: decision.suggestedExpert ?? null,
      confidence: decision.confidence ?? null,
    };
  }
}
