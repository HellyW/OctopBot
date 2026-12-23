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
import { isSpaceExpertName } from '@/core/space-expert';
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
  buildRouterPrompt,
  isFollowUpMessage,
  parseMainChatTranscript,
  parseRouterDecision,
  heuristicRoute,
  recentRouteContext,
  type MainChatEntry,
  type PinnedRoute,
  type MainChatRouteDecision,
  type RouteCandidateExpert,
} from '@/core/main-chat';
import { formatUnfinishedTasks } from '@/core/main-chat-task-control';
import {
  advanceExpertTurnWatch,
  createExpertTurnWatch,
  frameBelongsToThread,
} from '@/core/main-chat-task-state';
import {
  ROUTING_INDEX_MAX_EXPERTS,
  ROUTING_INDEX_MAX_THREADS_PER_EXPERT,
  ROUTING_INDEX_SUMMARY_BUDGET,
  ROUTING_INDEX_VERSION,
  THREAD_DESCRIPTION_BATCH,
  THREAD_DESCRIPTION_BUDGET,
  buildThreadDescriptionPrompt,
  deriveExpertTopics,
  explainRoute,
  extractKeywords,
  parseRoutingIndex,
  parseThreadDescriptions,
  routingCandidatesFromIndex,
  summarizeTurns,
  type IndexedExpert,
  type IndexedThread,
  type RoutingIndex,
} from '@/core/main-chat-index';
// Fork extension (alpha.31): context-aware routing — the previous
// expert, not the default, is the fallback for continuations.
import {
  contextRelation,
  contextTextForScoring,
  recentRouteContexts,
  topicSegments,
} from '@/core/routing-context';
import {
  getCachedDecision,
  parseRoutingCache,
  putCachedDecision,
  serializeRoutingCache,
} from '@/core/routing-cache';
import type { RouteChoice } from '@/core/routing-feedback';
// Fork extension (alpha.32): routing core — one decision entry; this
// module only collects inputs (index, profiles, samples) and presents
// outputs. Rules live in src/core/routing/ + routing-*.ts submodules.
import {
  applyRouteChoicePick,
  buildExpertProfile,
  decideRoute,
  expertPerformance,
  mergeLearnedTopics,
  parseExpertProfiles,
  parseFeedbackStats,
  parseShadowState,
  recordShadowDecision,
  serializeExpertProfiles,
  serializeShadowState,
  ROUTING_SHADOW_KEY,
  type ExpertProfile,
  type RoutingFeedbackStats,
} from '@/core/routing';
import { CLASSIFIER_EXPERT_NAME, isClassifierExpertName } from '@/core/routing/decide';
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
import type { RoutingCorrection } from '@/core/routing-corrections';
import {
  ROUTING_LESSONS_KEY,
  buildLessonExtractionPrompt,
  formatLessonsForPrompt,
  makeLesson,
  mergeLessons,
  parseLessonExtraction,
  parseLessons,
  relevantLessons,
  serializeLessons,
  type LessonInput,
  type RoutingLesson,
} from '@/core/routing-lessons';
import { buildExpertCreateBody } from '@/core/expert-create';
import {
  buildLessonsDigest,
  buildRoleSeedPrompt,
  isRoleSeedAck,
  parseRoleSeedRecord,
  roleSeedCurrent,
  roleSeedKey,
  ROLE_PACK_VERSION,
  type MainChatRole,
  type RoleSeedRecord,
} from '@/core/main-chat-roles';
import { useChatPreferencesStore } from '@/store/chat-preferences-store';
import {
  buildVoiceCorrectionPrompt,
  parseVoiceCorrection,
  shouldCorrectVoiceText,
} from '@/core/voice-correction';
import { readDurable, writeDurable } from '@/platform/durable-store';

const MAIN_THREAD_KEY = 'main-chat.thread';
const TRANSCRIPT_KEY = 'main-chat.transcript';
/** Classification is a short JSON reply; a slow router must not stall sends. */
// 15s: classification early-finishes when the JSON closes, so a turn
// still open at 15s is a stalled model, not a slow decision — fall
// back to local heuristic/context instead of stalling the send.
const ROUTER_TIMEOUT_MS = 20_000;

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
const EXPERT_PROFILES_KEY = 'routing-expert-profiles';
const ROUTING_CACHE_KEY = 'routing-classification-cache';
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
  const configTextsByAgent = new Map<string, string[]>();
  let complete = true;

  const experts = await mapLimit(
    agents.slice(0, ROUTING_INDEX_MAX_EXPERTS),
    4,
    async (agent): Promise<IndexedExpert> => {
      const old = previousById.get(agent.agent_id);
      const [listed, welcome, memoryTexts] = await Promise.all([
        threadsApi.list(agent.agent_id, ROUTING_INDEX_MAX_THREADS_PER_EXPERT).catch(() => null),
        agentsApi.welcome(agent.agent_id).catch(() => null),
        // Fork extension (alpha.32): expert memory/config files are the
        // top-priority profile source. Read-only; the client has no
        // workspace write API, so learned profiles persist locally.
        Promise.all(
          ['SOUL.md', 'MEMORY.md', 'IDENTITY.md'].map(path =>
            agentsApi
              .workspaceFile(agent.agent_id, path)
              .then(row => row.content.slice(0, 3000))
              .catch(() => ''),
          ),
        ),
      ]);
      configTextsByAgent.set(agent.agent_id, [
        agent.description ?? '',
        agent.welcome_message ?? '',
        ...Object.values(agent.config ?? {}).filter(
          (value): value is string => typeof value === 'string',
        ),
        ...memoryTexts,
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
            // Keep the (possibly stale) abstract description across
            // refreshes; new activity only marks it pending for the
            // rolling background regeneration (alpha.52).
            description: before?.description ?? '',
            descriptionForLastActiveAt: before?.descriptionForLastActiveAt ?? 0,
            descriptionPending:
              row.has_messages !== false &&
              (!before?.description ||
                !unchanged ||
                (before?.descriptionForLastActiveAt ?? 0) < lastActiveAt),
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
      thread.keywords = extractKeywords(`${thread.title} ${thread.summary} ${thread.description}`);
      thread.summaryPending = false;
      // Fresh summary = description input changed; regenerate lazily.
      thread.descriptionPending = true;
    } catch {
      // Stays pending; a later refresh retries. Title/keywords still route.
      complete = false;
    }
  });

  const now = Date.now();
  // Fork extension (alpha.32): learned expert profiles, persisted
  // locally per expert (version + updatedAt, incremental rebuild —
  // previous keywords are kept, new evidence ranks first). Sources by
  // priority: user config/memory > actual conversations > name.
  const previousProfiles = scope
    ? parseExpertProfiles(
        await readDataCache<unknown>(scope, EXPERT_PROFILES_KEY).catch(() => null),
      )
    : {};
  // Measured performance (alpha.41): feedback tallies fold into each
  // profile so demotion evidence persists with the remit evidence.
  const feedbackStats = scope
    ? parseFeedbackStats(
        await readDataCache<unknown>(scope, 'routing-feedback-stats').catch(() => null),
      )
    : {};
  const profiles: Record<string, ExpertProfile> = {};
  for (const expert of experts) {
    const profile = buildExpertProfile({
      agentId: expert.agentId,
      configTexts: [
        ...(configTextsByAgent.get(expert.agentId) ?? [expert.description ?? '']),
        ...expert.capabilities,
      ],
      threads: expert.threads,
      name: expert.name,
      now,
      previous: previousProfiles[expert.agentId] ?? null,
      feedback: feedbackStats[expert.agentId] ?? null,
    });
    profiles[expert.agentId] = profile;
    // Cold-start remit (alpha.48) joins routing topics so a new
    // expert matches its domain before any conversation exists.
    expert.topics = mergeLearnedTopics(deriveExpertTopics(expert.threads), [
      ...(profile.remitDescription ? [profile.remitDescription] : []),
      ...profile.keywords,
    ]);
  }
  if (scope) {
    void writeDataCache(scope, EXPERT_PROFILES_KEY, serializeExpertProfiles(profiles));
  }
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
/** Drops the in-memory routing index so the next route rebuilds it —
 * called after an expert is created, so the new expert is immediately
 * routable with a full profile instead of waiting out the TTL. */
export function invalidateRoutingIndex(scope: string | null): void {
  if (scope) indexMemory.delete(scope);
}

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
/** Background profile refresh (alpha.33): invalidate + warm. Triggers:
 * classifier-expert init (first index build scans every expert's
 * config/memory), new expert created, roster/config drift (index
 * roster check), periodic TTL revalidation, correction samples
 * reaching a threshold. Never blocks a send; a failed refresh keeps
 * the previous index/profiles (stale-while-revalidate). */
export function refreshExpertProfiles(
  http: HttpClient,
  scope: string | null,
  agents: AgentSummary[],
  mainThreadId: string | null,
): void {
  invalidateRoutingIndex(scope);
  warmMainChatRoutingIndex(http, scope, agents, mainThreadId);
}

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
  return `${thread.title} ${thread.description} ${thread.summary} ${thread.keywords.join(' ')}`.slice(
    0,
    512,
  );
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
      existing.keywords = extractKeywords(
        `${existing.title} ${existing.summary} ${existing.description}`,
      );
      existing.lastActiveAt = Math.max(existing.lastActiveAt, exchange.at);
      existing.hasMessages = true;
      existing.summaryPending = false;
      // New turn: description is stale until the background rolling
      // regeneration; the old one keeps routing meanwhile.
      existing.descriptionPending = true;
    } else {
      expert.threads.unshift({
        threadId: exchange.threadId,
        title: exchange.threadTitle,
        summary,
        description: '',
        descriptionForLastActiveAt: 0,
        descriptionPending: true,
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
  /** Settled by inactive probe: history reconcile arbitrates. */
  probedInactive?: boolean;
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
    let probeTimer: ReturnType<typeof setTimeout> | null = null;
    let silenceTimer: ReturnType<typeof setTimeout> | null = null;
    let probesSinceFrame = 0;
    let unansweredProbes = 0;
    // Alpha.70: done alone never settles a routed turn. The watch holds
    // the outcome pending until turn.ended, or a turn_status probe
    // proves the server turn inactive (see main-chat-task-state).
    let watch = createExpertTurnWatch();

    const socket = new ChatSocket({
      baseUrl: options.baseUrl,
      path: `/api/agents/${options.agentId}/chat/ws`,
      tokenFactory: () => Promise.resolve(options.token()),
      onFrame: frame => {
        if (settled) {
          return;
        }
        // Alpha.78: another thread's frames on this agent socket must
        // not settle/resume/pollute this turn.
        if (!frameBelongsToThread(frame as { thread_id?: unknown }, options.threadId)) {
          return;
        }
        probesSinceFrame = 0;
        armSilenceWatchdog();
        options.onFrame?.(frame);
        if (frame.type === 'token' && typeof frame.content === 'string') {
          text += frame.content;
          if (options.earlyFinish?.(text)) {
            socket.cancel(options.threadId);
            finish({ hitlPaused: false, failed: false, errorMessage: null });
            return;
          }
        } else if (frame.type === 'thread_title' && typeof frame.title === 'string') {
          threadTitle = frame.title;
        }
        if (frame.type === 'turn_status') unansweredProbes = 0;
        const next = advanceExpertTurnWatch(watch, frame, {
          awaitTurnEnd: options.awaitTurnEnd === true,
          send,
        });
        watch = next.state;
        if (next.action.kind === 'finish') {
          finish(next.action.outcome);
        } else if (next.action.kind === 'pending') {
          scheduleProbe(1500);
        } else if (next.action.kind === 'resumed') {
          clearProbe();
        }
      },
      onStatus: status => {
        // A socket that gave up (or lost auth) before a terminal frame ends
        // the wait; reconnecting states ride out inside ChatSocket.
        if (status === 'closed' || status === 'unauthorized') {
          // A held outcome already saw done/error; the socket dying
          // after that does not turn a finished reply into a failure.
          finish(watch.pending ?? { hitlPaused: false, failed: true, errorMessage: null });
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
      clearProbe();
      if (silenceTimer !== null) clearTimeout(silenceTimer);
      socket.close();
      resolve({ text, threadTitle, ...outcome });
    };

    const clearProbe = () => {
      if (probeTimer !== null) {
        clearTimeout(probeTimer);
        probeTimer = null;
      }
    };
    // While an outcome is pending, ask the server whether the turn is
    // still active instead of guessing with a grace timer: active
    // keeps waiting (the expert is genuinely still working, e.g. a
    // team member continuing), inactive settles via the watch. Only
    // unanswered probes are bounded — an old server that never
    // replies to subscribe falls back to the held outcome.
    const scheduleProbe = (delayMs: number) => {
      clearProbe();
      probeTimer = setTimeout(() => {
        probeTimer = null;
        if (settled || !watch.pending) return;
        unansweredProbes += 1;
        if (unansweredProbes > 4) {
          finish(watch.pending);
          return;
        }
        socket.subscribe(options.threadId);
        scheduleProbe(5000);
      }, delayMs);
    };

    // Alpha.78 terminal guarantee: a routed/watch turn whose terminal
    // frames were lost (socket stayed open, team member finished
    // elsewhere) used to hang in 处理中 forever — probes only ran
    // after done. Silence now probes subscribe: turn_status inactive
    // after activity settles via the watch; three unanswered probes
    // settle as probedInactive and history reconcile arbitrates
    // (running there keeps the entry running under a fresh watcher).
    const armSilenceWatchdog = () => {
      if (options.awaitTurnEnd !== true || settled) return;
      if (silenceTimer !== null) clearTimeout(silenceTimer);
      silenceTimer = setTimeout(
        () => {
          silenceTimer = null;
          if (settled) return;
          probesSinceFrame += 1;
          if (probesSinceFrame > 3) {
            finish(
              watch.pending ?? {
                hitlPaused: false,
                failed: false,
                inactive: !send,
                probedInactive: true,
                errorMessage: null,
              },
            );
            return;
          }
          socket.subscribe(options.threadId);
          armSilenceWatchdog();
        },
        send ? 45_000 : 12_000,
      );
    };
    armSilenceWatchdog();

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

/** Role capability seeding (alpha.84): configured entry/classifier/
 * space experts receive the role skill pack + related long-term
 * memory digest in a throwaway thread and persist it into their own
 * long-term memory. Acked seeds recorded per role+expert+version;
 * unacked retry on next configuration or role use. Never blocks. */
export interface RoleSeedDeps {
  http: HttpClient;
  baseUrl: string;
  scope?: string | null;
  token: () => string | null;
}

const seedInFlight = new Set<string>();

export async function readRoleSeedRecord(
  scope: string | null,
  role: MainChatRole,
): Promise<RoleSeedRecord | null> {
  if (!scope) return null;
  return parseRoleSeedRecord(
    await readDataCache<unknown>(scope, roleSeedKey(role)).catch(() => null),
  );
}

/** Long-term memory digest migrated with the role. */
async function roleMemoryDigest(scope: string | null, role: MainChatRole): Promise<string> {
  if (!scope || role === 'space') return '';
  const lessons = parseLessons(
    await readDataCache<unknown>(scope, ROUTING_LESSONS_KEY).catch(() => null),
  );
  return buildLessonsDigest(
    lessons.map(
      lesson =>
        `${lesson.sceneText || lesson.keywords.join(' ')} → ${lesson.toAgentName}${lesson.reason ? `（${lesson.reason}）` : ''}`,
    ),
  );
}

/**
 * Seed `agent` for `role` unless already acked at the current pack
 * version. Returns true when the expert holds the capability pack.
 */
export async function seedExpertRole(
  deps: RoleSeedDeps,
  role: MainChatRole,
  agent: AgentSummary,
): Promise<boolean> {
  const scope = deps.scope ?? null;
  const flightKey = `${scope ?? ''}:${role}:${agent.agent_id}`;
  if (seedInFlight.has(flightKey)) return false;
  if (roleSeedCurrent(await readRoleSeedRecord(scope, role), agent.agent_id)) return true;
  seedInFlight.add(flightKey);
  const threads = new ThreadsApi(deps.http);
  let threadId: string | null = null;
  try {
    const created = await threads.create(agent.agent_id);
    threadId = created.thread_id;
    void threads
      .update(agent.agent_id, threadId, { title: MAIN_CHAT_ROUTER_THREAD_TITLE })
      .catch(() => undefined);
    const result = await runExpertTurn({
      baseUrl: deps.baseUrl,
      token: deps.token,
      agentId: agent.agent_id,
      threadId,
      text: buildRoleSeedPrompt({
        role,
        expertName: agent.name,
        memoryDigest: await roleMemoryDigest(scope, role),
      }),
      turnFields: { conversation_mode: 'ask' },
      timeoutMs: 60_000,
      earlyFinish: text => isRoleSeedAck(text),
    });
    if (result.failed || result.hitlPaused || !isRoleSeedAck(result.text)) return false;
    if (scope) {
      await writeDataCache(scope, roleSeedKey(role), {
        agentId: agent.agent_id,
        version: ROLE_PACK_VERSION,
        seededAt: Date.now(),
      } satisfies RoleSeedRecord).catch(() => undefined);
    }
    return true;
  } catch {
    return false;
  } finally {
    seedInFlight.delete(flightKey);
    if (threadId) void threads.removeQuietly(agent.agent_id, threadId);
  }
}

/** Fire-and-forget variant for role-use paths; failure retries later. */
export function seedExpertRoleInBackground(
  deps: RoleSeedDeps,
  role: MainChatRole,
  agent: AgentSummary | null | undefined,
): void {
  if (!agent) return;
  void seedExpertRole(deps, role, agent).catch(() => undefined);
}

/** Dedicated classifier expert (Wilson 2026-12-20): classification
 * runs on its own expert — configured once for structured JSON output —
 * instead of borrowing the default expert's history. Its long-term
 * routing memory (correction/profile summary) is kept in local cache
 * and folded into the classification prompt; the server exposes no
 * workspace-file write API, so nothing is written server-side beyond
 * creating the expert itself. Creation failure falls back to the
 * default expert and never blocks a send. */
export { CLASSIFIER_EXPERT_NAME, isClassifierExpertName } from '@/core/routing/decide';
const CLASSIFIER_EXPERT_KEY = 'routing-classifier-expert';
const CLASSIFIER_MEMORY_KEY = 'routing-classifier-memory';

export interface ClassifierExpertRecord {
  agentId: string;
  name: string;
  createdAt: number;
}

export async function readClassifierExpertRecord(
  scope: string | null,
): Promise<ClassifierExpertRecord | null> {
  if (!scope) return null;
  const raw = await readDataCache<unknown>(scope, CLASSIFIER_EXPERT_KEY).catch(() => null);
  if (raw && typeof raw === 'object') {
    const row = raw as Partial<ClassifierExpertRecord>;
    if (typeof row.agentId === 'string' && row.agentId) {
      return {
        agentId: row.agentId,
        name: typeof row.name === 'string' ? row.name : CLASSIFIER_EXPERT_NAME,
        createdAt: typeof row.createdAt === 'number' ? row.createdAt : 0,
      };
    }
  }
  return null;
}

/** Clears the local record; the next classification recreates it. */
export async function forgetClassifierExpert(scope: string | null): Promise<void> {
  if (scope) await writeDataCache(scope, CLASSIFIER_EXPERT_KEY, null);
}

async function ensureClassifierExpert(
  http: HttpClient,
  scope: string | null,
  agents: AgentSummary[],
): Promise<string | null> {
  // Configured classifier (alpha.84) wins over the auto-created one;
  // a stale id (expert deleted) falls through to the dedicated expert.
  const configuredId = useChatPreferencesStore.getState().mainChatClassifierExpertId;
  const configured = configuredId
    ? agents.find(agent => agent.agent_id === configuredId)
    : undefined;
  if (configured) {
    if (scope) {
      void writeDataCache(scope, CLASSIFIER_EXPERT_KEY, {
        agentId: configured.agent_id,
        name: configured.name,
        createdAt: Date.now(),
      } satisfies ClassifierExpertRecord);
    }
    return configured.agent_id;
  }
  const record = await readClassifierExpertRecord(scope);
  if (record && agents.some(agent => agent.agent_id === record.agentId)) {
    return record.agentId;
  }
  // Id record above wins; name match adopts an already-created expert.
  const existing = agents.find(agent => isClassifierExpertName(agent.name));
  if (existing) {
    if (scope) {
      void writeDataCache(scope, CLASSIFIER_EXPERT_KEY, {
        agentId: existing.agent_id,
        name: existing.name,
        createdAt: Date.now(),
      } satisfies ClassifierExpertRecord);
    }
    return existing.agent_id;
  }
  try {
    const api = new AgentsApi(http);
    const created = await api.create(
      buildExpertCreateBody({
        name: CLASSIFIER_EXPERT_NAME,
        description: '系统专家：仅供主聊分配消息，请勿手动对话',
        // Slim by design (alpha.37): the per-turn router prompt carries
        // the full rules/roster/context, so the standing role prompt only
        // pins identity + output shape — duplicating rules here costs
        // tokens on every classification and can drift from the prompt.
        rolePrompt: [
          '你是「主聊路由 · 分类」，只做专家分配判断，不回答问题、不调用工具。',
          '只输出一个 JSON 对象（topic/agent_id/thread_id/reason/confidence/thread_confidence/evidence/no_match/suggested_expert），无解释、无寒暄、无代码块。',
          '先结合上下文抽象当前主题填 topic，再先专家后会话（会话按其 description 主题描述匹配）、无合适专家先建议新建；非必要不使用默认专家，有上下文/话题/教训/能力信号绝不落默认；保守稳定，绝不瞎分配。',
        ].join('\n'),
      }),
    );
    await api.start(created.agent_id).catch(() => undefined);
    if (scope) {
      // Initial routing memory (local; server has no workspace write
      // API): rules + the format correction/profile summaries take.
      void writeDataCache(scope, CLASSIFIER_MEMORY_KEY, {
        updatedAt: Date.now(),
        note: '路由规则：先上下文、先专家后会话、无合适专家先问建新专家。样本沉淀格式：用户改派倾向（专家×次数）、专家画像关键词。',
      });
    }
    if (scope) {
      void writeDataCache(scope, CLASSIFIER_EXPERT_KEY, {
        agentId: created.agent_id,
        name: created.name,
        createdAt: Date.now(),
      } satisfies ClassifierExpertRecord);
    }
    return created.agent_id;
  } catch {
    return null;
  }
}

/** Light voice-transcript correction (alpha.33) on the classifier
 * expert (default fallback), throwaway thread, 8s budget. Any
 * failure/timeout returns null and the caller keeps the raw text —
 * sending is never blocked. */
export async function correctVoiceText(
  deps: {
    http: HttpClient;
    baseUrl: string;
    scope?: string | null;
    token: () => string | null;
  },
  defaultAgentId: string,
  agents: AgentSummary[],
  rawText: string,
  hotwords: string[],
): Promise<string | null> {
  if (!shouldCorrectVoiceText(rawText)) return null;
  const threads = new ThreadsApi(deps.http);
  const classifierId =
    (await ensureClassifierExpert(deps.http, deps.scope ?? null, agents).catch(() => null)) ??
    defaultAgentId;
  let threadId: string | null = null;
  try {
    const created = await threads.create(classifierId);
    threadId = created.thread_id;
    const result = await runExpertTurn({
      baseUrl: deps.baseUrl,
      token: deps.token,
      agentId: classifierId,
      threadId,
      text: buildVoiceCorrectionPrompt(rawText, hotwords),
      turnFields: { conversation_mode: 'ask' },
      timeoutMs: 8_000,
    });
    if (result.failed || result.hitlPaused) return null;
    const corrected = parseVoiceCorrection(rawText, result.text);
    return corrected !== rawText ? corrected : null;
  } catch {
    return null;
  } finally {
    if (threadId) void threads.removeQuietly(classifierId, threadId);
  }
}

/** Routing long-term memory summary folded into classification. */
async function classifierMemoryNote(
  scope: string | null,
  corrections: readonly RoutingCorrection[] | undefined,
  message?: string,
  lessons?: readonly RoutingLesson[],
  feedbackStats?: RoutingFeedbackStats,
): Promise<string> {
  const lines: string[] = [];
  // Self-learning lessons first (alpha.40): structured scene -> expert
  // -> reason, most relevant to this message, bounded count. Decay +
  // conflict arbitration (alpha.41) run inside relevantLessons.
  if (message && lessons?.length) {
    const note = formatLessonsForPrompt(relevantLessons(message, lessons, undefined, Date.now()));
    if (note) lines.push(note);
  }
  // Measured performance (alpha.41): experts the user keeps correcting
  // are named so the classifier weighs them down on close calls.
  if (feedbackStats) {
    const demoted = Object.values(feedbackStats)
      .map(row => ({ row, performance: expertPerformance(row) }))
      .filter(entry => entry.performance.weight < 0)
      .sort((a, b) => a.performance.weight - b.performance.weight)
      .slice(0, 6);
    if (demoted.length) {
      lines.push(
        `专家实测表现（用户评价沉淀）：${demoted
          .map(
            entry =>
              `${entry.row.agentName}分对率约${Math.round(entry.performance.rightRate * 100)}%（${entry.performance.judged}次评价，谨慎分配，接近时优先其他专家）`,
          )
          .join('；')}`,
      );
    }
  }
  if (corrections?.length) {
    const byExpert = new Map<string, number>();
    for (const row of corrections) {
      byExpert.set(row.agentName, (byExpert.get(row.agentName) ?? 0) + 1);
    }
    // Bounded sediment: top 8 experts by count, one compact line —
    // memory must not grow the prompt with history length.
    const top = [...byExpert.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
    lines.push(`用户历史改派倾向：${top.map(([name, n]) => `${name}×${n}`).join('、')}`);
  }
  if (scope && lines.length) {
    void writeDataCache(scope, CLASSIFIER_MEMORY_KEY, {
      updatedAt: Date.now(),
      note: lines.join('\n'),
    });
  }
  return lines.join('\n');
}

/**
 * Classifies one message in a throwaway thread on the classifier
 * expert (default expert as fallback)
 * (deleted afterwards so routing never pollutes its conversation list).
 * Any failure — timeout, unparseable reply, invented ids — returns null and
 * the caller uses the local heuristic instead.
 */
async function classifyWithDefaultExpert(
  deps: {
    http: HttpClient;
    baseUrl: string;
    scope?: string | null;
    token: () => string | null;
    registerCancel?: (cancel: () => void) => void;
    isCancelled?: () => boolean;
  },
  defaultAgentId: string,
  message: string,
  candidates: RouteCandidateExpert[],
  transcript: MainChatEntry[],
  agents: AgentSummary[] = [],
  corrections?: readonly RoutingCorrection[],
  lessons?: readonly RoutingLesson[],
  feedbackStats?: RoutingFeedbackStats,
): Promise<MainChatRouteDecision | null> {
  const threads = new ThreadsApi(deps.http);
  // Dedicated classifier expert first; default expert is the fallback
  // when it cannot be created/found. Either way the throwaway thread
  // is deleted afterwards and swept if a kill leaves it behind.
  const classifierId =
    (await ensureClassifierExpert(deps.http, deps.scope ?? null, agents).catch(() => null)) ??
    defaultAgentId;
  // Configured classifier capability pack: seed in background until acked.
  if (useChatPreferencesStore.getState().mainChatClassifierExpertId === classifierId) {
    seedExpertRoleInBackground(
      deps,
      'classifier',
      agents.find(a => a.agent_id === classifierId),
    );
  }
  if (useChatPreferencesStore.getState().mainChatExpertId === defaultAgentId) {
    seedExpertRoleInBackground(
      deps,
      'entry',
      agents.find(a => a.agent_id === defaultAgentId),
    );
  }
  const memoryNote = await classifierMemoryNote(
    deps.scope ?? null,
    corrections,
    message,
    lessons,
    feedbackStats,
  );
  let routerThreadId: string | null = null;
  let titleUpdate: Promise<void> = Promise.resolve();
  try {
    const created = await threads.create(classifierId);
    routerThreadId = created.thread_id;
    // Title is only a machinery marker for drawer/index filtering; it
    // must not serialize ahead of the classification turn.
    titleUpdate = threads
      .update(classifierId, routerThreadId, { title: MAIN_CHAT_ROUTER_THREAD_TITLE })
      .then(() => undefined)
      .catch(() => undefined);
    const result = await runExpertTurn({
      baseUrl: deps.baseUrl,
      token: deps.token,
      agentId: classifierId,
      threadId: routerThreadId,
      text:
        (memoryNote ? `${memoryNote}\n` : '') +
        buildRouterPrompt(
          message,
          candidates,
          recentRouteContext(transcript, 10, Date.now()),
          defaultAgentId,
          // Alpha.66: unfinished tasks help the classifier send a
          // supplement/cancel/amend back to the owning expert. The
          // current message's own waiting entry is excluded; the
          // note is hard-bounded inside formatUnfinishedTasks.
          formatUnfinishedTasks(
            transcript
              .filter(
                entry =>
                  entry.status === 'running' ||
                  entry.status === 'waiting' ||
                  entry.status === 'routing',
              )
              .filter(
                (entry, index, rows) => !(index === rows.length - 1 && entry.userText === message),
              )
              .map(entry => ({
                text: entry.userText,
                agentName: entry.agentName,
                phase:
                  entry.status === 'running'
                    ? ('running' as const)
                    : entry.status === 'routing'
                      ? ('routing' as const)
                      : ('waiting' as const),
                sentAt: entry.at,
              })),
            Date.now(),
          ),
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
    // Raw decision; the routing core applies the confidence gate,
    // calibration and context fallback in decideRoute.
    return parseRouterDecision(result.text, candidates);
  } catch {
    return null;
  } finally {
    if (routerThreadId) {
      // Cleanup leaves the critical path: forwarding to the chosen expert
      // starts now, deletion settles in the background. Router threads
      // are filtered from drawer/index, and the next classification
      // sweeps any that a killed app left behind.
      const threadId = routerThreadId;
      void titleUpdate.then(() => threads.removeQuietly(classifierId, threadId));
      sweepRouterThreads(deps.http, classifierId, threadId);
    }
  }
}

/**
 * Self-learning on feedback (alpha.40, Wilson): every right/wrong
 * verdict and manual expert/conversation switch becomes a structured
 * lesson in the classifier expert's memory. The deterministic lesson
 * is persisted immediately; then the classifier expert re-classifies
 * the judged message in a throwaway thread and extracts the scene /
 * reason, which enriches the stored lesson. Fire-and-forget: learning
 * never blocks the UI, and any classifier failure keeps the
 * deterministic lesson. Memory is local (data cache) — the server
 * has no workspace write API; that boundary is deliberate.
 */
export async function learnFromRouteFeedback(
  deps: {
    http: HttpClient;
    baseUrl: string;
    scope?: string | null;
    token: () => string | null;
  },
  input: LessonInput & { verdictLabel: string },
  agents: AgentSummary[] = [],
): Promise<void> {
  const scope = deps.scope ?? null;
  if (!scope) return;
  const persist = async (lesson: RoutingLesson) => {
    const existing = parseLessons(
      await readDataCache<unknown>(scope, ROUTING_LESSONS_KEY).catch(() => null),
    );
    await writeDataCache(
      scope,
      ROUTING_LESSONS_KEY,
      serializeLessons(mergeLessons(existing, lesson)),
    );
  };
  const base = makeLesson(input);
  await persist(base).catch(() => undefined);
  // Classifier re-classification + lesson extraction, off the UI path.
  try {
    const classifierId = await ensureClassifierExpert(deps.http, scope, agents).catch(() => null);
    if (!classifierId) return;
    const threads = new ThreadsApi(deps.http);
    const created = await threads.create(classifierId);
    try {
      void threads
        .update(classifierId, created.thread_id, { title: MAIN_CHAT_ROUTER_THREAD_TITLE })
        .catch(() => undefined);
      const result = await runExpertTurn({
        baseUrl: deps.baseUrl,
        token: deps.token,
        agentId: classifierId,
        threadId: created.thread_id,
        text: buildLessonExtractionPrompt({
          message: input.message,
          verdict: input.verdictLabel,
          fromAgentName: input.fromAgentName ?? '',
          toAgentName: input.toAgentName,
          threadTitle: input.threadTitle,
        }),
        turnFields: { conversation_mode: 'ask' },
        timeoutMs: 12_000,
        earlyFinish: text => parseLessonExtraction(text) !== null,
      });
      if (result.failed || result.hitlPaused) return;
      const extracted = parseLessonExtraction(result.text);
      if (!extracted) return;
      await persist(
        makeLesson({
          ...input,
          reason: extracted.reason
            ? `${extracted.scene ? `场景：${extracted.scene}。` : ''}${extracted.reason}`
            : base.reason,
        }),
      ).catch(() => undefined);
    } finally {
      void threads.removeQuietly(classifierId, created.thread_id);
      sweepRouterThreads(deps.http, classifierId, created.thread_id);
    }
  } catch {
    // Deterministic lesson already stored; extraction is enrichment.
  }
}

const coldStartRemitAttempts = new Set<string>();

/**
 * Cold-start guidance (alpha.48): a brand-new expert (no conversations
 * yet, remit only from the deterministic config digest) gets the
 * classifier expert to pre-read its config and write a one-line remit
 * description into its learned profile, in the background. One attempt
 * per expert per session; failure keeps the config digest. Never
 * blocks a send.
 */
export function warmColdStartRemits(
  deps: {
    http: HttpClient;
    baseUrl: string;
    scope?: string | null;
    token: () => string | null;
  },
  agents: AgentSummary[],
  index: RoutingIndex,
  defaultAgentId: string,
): void {
  const scope = deps.scope ?? null;
  if (!scope) return;
  const fresh = index.experts.filter(
    expert =>
      expert.threadCount === 0 &&
      !isClassifierExpertName(expert.name) &&
      !isSpaceExpertName(expert.name) &&
      !coldStartRemitAttempts.has(`${scope}:${expert.agentId}`),
  );
  if (!fresh.length) return;
  void (async () => {
    const profiles = parseExpertProfiles(
      await readDataCache<unknown>(scope, EXPERT_PROFILES_KEY).catch(() => null),
    );
    const targets = fresh.filter(expert => profiles[expert.agentId]?.remitSource !== 'classifier');
    if (!targets.length) return;
    const classifierId =
      (await ensureClassifierExpert(deps.http, scope, agents).catch(() => null)) ?? defaultAgentId;
    const threads = new ThreadsApi(deps.http);
    let changed = false;
    for (const expert of targets.slice(0, 4)) {
      coldStartRemitAttempts.add(`${scope}:${expert.agentId}`);
      const agent = agents.find(row => row.agent_id === expert.agentId);
      let threadId: string | null = null;
      try {
        const created = await threads.create(classifierId);
        threadId = created.thread_id;
        void threads
          .update(classifierId, threadId, { title: MAIN_CHAT_ROUTER_THREAD_TITLE })
          .catch(() => undefined);
        const result = await runExpertTurn({
          baseUrl: deps.baseUrl,
          token: deps.token,
          agentId: classifierId,
          threadId,
          text: [
            '为新专家生成一行管辖描述，供主聊分配消息时判断它负责什么。只输出这一行（40字内，含领域关键词），无解释。',
            `专家名：${expert.name}`,
            `描述：${agent?.description ?? expert.description ?? ''}`,
            `能力信号：${expert.capabilities.join('；').slice(0, 600)}`,
            `已有画像词：${(profiles[expert.agentId]?.keywords ?? []).join('、')}`,
          ].join('\n'),
          turnFields: { conversation_mode: 'ask' },
          timeoutMs: 12_000,
        });
        const remit = result.text.replace(/\s+/g, ' ').trim().slice(0, 160);
        if (result.failed || remit.length < 4) continue;
        const previous = profiles[expert.agentId];
        profiles[expert.agentId] = buildExpertProfile({
          agentId: expert.agentId,
          configTexts: [agent?.description ?? '', ...expert.capabilities],
          threads: expert.threads,
          name: expert.name,
          now: Date.now(),
          previous: previous ?? null,
          remitDescription: remit,
        });
        changed = true;
      } catch {
        // Config digest stands; next session may retry.
      } finally {
        if (threadId) void threads.removeQuietly(classifierId, threadId);
      }
    }
    if (changed) {
      await writeDataCache(scope, EXPERT_PROFILES_KEY, serializeExpertProfiles(profiles)).catch(
        () => undefined,
      );
      invalidateRoutingIndex(scope);
    }
  })().catch(() => undefined);
}

const descriptionWarmInFlight = new Set<string>();
/** Per-session attempt memo (scope:threadId:lastActiveAt) so a failing
 * classifier is not retried on every message; next session retries. */
const descriptionAttempts = new Set<string>();

/**
 * Abstract conversation descriptions (alpha.52, Wilson): each indexed
 * conversation gets a one-line topic description (object + matter +
 * current state) beyond its title, generated by the classifier expert
 * in the background and cached in the local index. Lazy + batched +
 * budgeted: at most THREAD_DESCRIPTION_BUDGET threads per warm run,
 * THREAD_DESCRIPTION_BATCH per model call, pinned/recent first, one
 * run per scope at a time, never on the send path. New turns mark a
 * description pending (rolling update); until regeneration lands the
 * stale description — or, before the first generation, the extractive
 * summary — keeps routing. Any failure leaves that fallback standing.
 */
export function warmThreadDescriptions(
  deps: {
    http: HttpClient;
    baseUrl: string;
    scope?: string | null;
    token: () => string | null;
  },
  agents: AgentSummary[],
  index: RoutingIndex,
  defaultAgentId: string,
): void {
  const scope = deps.scope ?? null;
  if (!scope || descriptionWarmInFlight.has(scope)) return;
  const pending = index.experts
    .filter(expert => !isClassifierExpertName(expert.name) && !isSpaceExpertName(expert.name))
    .flatMap(expert =>
      expert.threads
        .filter(
          thread =>
            thread.hasMessages &&
            thread.descriptionPending &&
            !thread.summaryPending &&
            (thread.title || thread.summary) &&
            !descriptionAttempts.has(`${scope}:${thread.threadId}:${thread.lastActiveAt}`),
        )
        .map(thread => ({ expert, thread })),
    )
    .sort(
      (a, b) =>
        Number(b.thread.pinned) - Number(a.thread.pinned) ||
        b.thread.lastActiveAt - a.thread.lastActiveAt,
    )
    .slice(0, THREAD_DESCRIPTION_BUDGET);
  if (!pending.length) return;
  descriptionWarmInFlight.add(scope);
  void (async () => {
    try {
      const classifierId =
        (await ensureClassifierExpert(deps.http, scope, agents).catch(() => null)) ??
        defaultAgentId;
      const threadsApi = new ThreadsApi(deps.http);
      let changed = false;
      for (let at = 0; at < pending.length; at += THREAD_DESCRIPTION_BATCH) {
        const batch = pending.slice(at, at + THREAD_DESCRIPTION_BATCH);
        for (const { thread } of batch) {
          descriptionAttempts.add(`${scope}:${thread.threadId}:${thread.lastActiveAt}`);
        }
        let threadId: string | null = null;
        try {
          const created = await threadsApi.create(classifierId);
          threadId = created.thread_id;
          void threadsApi
            .update(classifierId, threadId, { title: MAIN_CHAT_ROUTER_THREAD_TITLE })
            .catch(() => undefined);
          const wanted = new Set(batch.map(row => row.thread.threadId));
          const result = await runExpertTurn({
            baseUrl: deps.baseUrl,
            token: deps.token,
            agentId: classifierId,
            threadId,
            text: buildThreadDescriptionPrompt(batch.map(row => row.thread)),
            turnFields: { conversation_mode: 'ask' },
            timeoutMs: 20_000,
            earlyFinish: text => parseThreadDescriptions(text, wanted).size >= batch.length,
          });
          if (result.failed || result.hitlPaused) continue;
          const descriptions = parseThreadDescriptions(result.text, wanted);
          for (const { thread } of batch) {
            const description = descriptions.get(thread.threadId);
            if (!description) continue;
            thread.description = description;
            thread.descriptionForLastActiveAt = thread.lastActiveAt;
            thread.descriptionPending = false;
            thread.keywords = extractKeywords(
              `${thread.title} ${thread.summary} ${thread.description}`,
            );
            changed = true;
          }
        } catch {
          // Summary fallback stands; attempt memo bounds retries.
        } finally {
          if (threadId) void threadsApi.removeQuietly(classifierId, threadId);
        }
      }
      if (changed) {
        indexMemory.set(scope, index);
        const write = (indexWrites.get(scope) ?? Promise.resolve()).then(() =>
          writeDataCache(scope, ROUTING_INDEX_KEY, index),
        );
        indexWrites.set(scope, write);
      }
    } finally {
      descriptionWarmInFlight.delete(scope);
    }
  })().catch(() => undefined);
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
  /** Assignment evidence lines (alpha.48 long-press explanation). */
  explanation?: string[];
  /** Runner-up margin for shadow tuning (alpha.48). */
  shadowMargin?: number | null;
  runnerUpName?: string | null;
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
    /** Fork extension (alpha.32): per-expert feedback stats for calibration. */
    feedbackStats?: RoutingFeedbackStats;
    /** Experts with a running task (alpha.48 load awareness). */
    busyAgentIds?: readonly string[];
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
  const recentSegments = recentRouteContexts(input.transcript);
  // Long-term topic segments (bounded 20) let a far-back topic resume;
  // recent segments rank first for follow-up pinning. A recent thread
  // takes its topic segment's fingerprint/summary (alpha.41) so
  // follow-ups match the whole conversation, not one exchange.
  const topics = topicSegments(input.transcript);
  const topicByThread = new Map(topics.map(segment => [segment.threadId, segment]));
  const contextSegments = [
    ...recentSegments.map(segment => {
      const topic = topicByThread.get(segment.threadId);
      return topic
        ? { ...segment, fingerprint: topic.fingerprint, topicSummary: topic.summary }
        : segment;
    }),
    ...topics.filter(segment => !recentSegments.some(row => row.threadId === segment.threadId)),
  ];
  const previousContext = contextSegments[0] ?? null;
  if (
    isFollowUpMessage(input.message) ||
    contextRelation(input.message, previousContext) === 'followup'
  ) {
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
    input.agents.filter(agent => {
      const prefs = useChatPreferencesStore.getState();
      return (
        !isClassifierExpertName(agent.name) &&
        !isSpaceExpertName(agent.name) &&
        agent.agent_id !== prefs.mainChatClassifierExpertId &&
        agent.agent_id !== prefs.mainChatSpaceExpertId
      );
    }),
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
  // Context-joint candidate scoring (alpha.52): the original
  // conversation of a reworded follow-up must reach the classifier's
  // candidate list even when the new message shares no words with it.
  const contextText = contextTextForScoring(contextSegments);
  const { candidates, ranked } = routingCandidatesFromIndex(
    input.message,
    index,
    Date.now(),
    8,
    lastRouted ? [lastRouted.threadId] : [],
    contextText,
  );
  // Fork extension (alpha.32): the routing core decides; this layer
  // only supplies network inputs (semantic recall, classifier turn)
  // and presents the one-tap choice. Cascade: corrections > keyword
  // cascade > semantic > classifier > heuristic, then context
  // fallback, calibration and the choice prompt — all in decideRoute.
  const lessons = deps.scope
    ? parseLessons(await readDataCache<unknown>(deps.scope, ROUTING_LESSONS_KEY).catch(() => null))
    : [];
  // Shadow evaluation (alpha.48): tuned cascade bars in, runner-up
  // record out. Cold-start experts get classifier remit guidance in
  // the background while this message routes on current evidence.
  const shadowState = deps.scope
    ? parseShadowState(
        await readDataCache<unknown>(deps.scope, ROUTING_SHADOW_KEY).catch(() => null),
      )
    : null;
  warmColdStartRemits(deps, input.agents, index, input.defaultExpert.agent_id);
  // Abstract conversation descriptions regenerate in the background
  // (batched/budgeted); this message routes on whatever is cached.
  warmThreadDescriptions(deps, input.agents, index, input.defaultExpert.agent_id);
  const decideInput = {
    message: input.message,
    candidates,
    defaultAgentId: input.defaultExpert.agent_id,
    contextSegments,
    corrections: input.corrections,
    lessons,
    feedbackStats: input.feedbackStats,
    now: Date.now(),
    hasAttachments: input.hasAttachments,
    classifierAgentId:
      useChatPreferencesStore.getState().mainChatClassifierExpertId ??
      (await readClassifierExpertRecord(deps.scope ?? null))?.agentId ??
      null,
    spaceAgentId: useChatPreferencesStore.getState().mainChatSpaceExpertId,
    busyAgentIds: input.busyAgentIds,
    cascadeThresholds: shadowState?.thresholds ?? null,
  };
  let routed = decideRoute(decideInput);
  if (routed.needsClassifier) {
    // Semantic recall (iOS system embeddings) understands synonyms the
    // keyword index misses; a strict-gated match skips classification,
    // otherwise it only narrows the roster the classifier must read —
    // bounded prompt, faster first token, fewer distractors.
    const semantic = await semanticRecall(input.message, index).catch(() => null);
    let semanticDecision: MainChatRouteDecision | null = null;
    if (semantic) {
      for (const row of semantic) {
        const candidate = candidates.find(item => item.agentId === row.agentId);
        const expert = index.experts.find(item => item.agentId === row.agentId);
        if (!candidate || !expert) continue;
        for (const threadScore of row.threads.filter(thread => thread.score >= 0.6).slice(0, 2)) {
          if (candidate.threads.some(thread => thread.threadId === threadScore.threadId)) continue;
          const thread = expert.threads.find(item => item.threadId === threadScore.threadId);
          if (thread) {
            candidate.threads.push({
              threadId: thread.threadId,
              title: thread.title || thread.summary.slice(0, 40),
              description: thread.description || undefined,
              summary: thread.summary || undefined,
              keywords: thread.keywords,
              lastActiveAt: thread.lastActiveAt || undefined,
              pinned: thread.pinned || undefined,
            });
          }
        }
      }
      semanticDecision = semanticRouteDecision(
        semantic,
        candidates,
        input.defaultExpert.agent_id,
        heuristicRoute(input.message, candidates, input.defaultExpert.agent_id, contextText),
      );
    }
    if (semanticDecision) {
      routed = decideRoute({ ...decideInput, semanticDecision });
    } else {
      const narrowed = semantic
        ? narrowRouterCandidates(
            candidates,
            semantic,
            input.defaultExpert.agent_id,
            12,
            // Recent context experts stay visible to the classifier
            // (alpha.40 context priority).
            [...new Set(contextSegments.slice(0, 4).map(row => row.agentId))],
          )
        : candidates;
      // Classification cache: same-topic messages reuse the expert
      // choice for 7 days instead of paying a classifier turn.
      const roster = narrowed.map(row => ({
        agentId: row.agentId,
        name: row.name,
        description: row.description,
      }));
      const cacheScopeKey = deps.scope ?? null;
      const cachedEntries = cacheScopeKey
        ? parseRoutingCache(await readDataCache<unknown>(cacheScopeKey, ROUTING_CACHE_KEY))
        : [];
      const cached = getCachedDecision(
        cachedEntries,
        input.message,
        roster,
        input.defaultExpert.agent_id,
      );
      let classifierDecision: MainChatRouteDecision | null;
      if (cached) {
        classifierDecision = cached.decision;
        if (cacheScopeKey) {
          void writeDataCache(
            cacheScopeKey,
            ROUTING_CACHE_KEY,
            serializeRoutingCache(cached.entries),
          );
        }
      } else {
        classifierDecision = await classifyWithDefaultExpert(
          deps,
          input.defaultExpert.agent_id,
          input.message,
          narrowed,
          input.transcript,
          input.agents,
          input.corrections,
          lessons,
          input.feedbackStats,
        );
        if (classifierDecision && cacheScopeKey) {
          void writeDataCache(
            cacheScopeKey,
            ROUTING_CACHE_KEY,
            serializeRoutingCache(
              putCachedDecision(
                cachedEntries,
                input.message,
                roster,
                classifierDecision,
                input.defaultExpert.agent_id,
              ),
            ),
          );
        }
      }
      routed = decideRoute({ ...decideInput, classifierDecision });
    }
  }
  let decision = routed.decision as MainChatRouteDecision;
  if (deps.askRouteChoice && routed.choice) {
    const picked = await deps.askRouteChoice(routed.choice).catch(() => null);
    if (picked) {
      decision = applyRouteChoicePick(decision, picked, input.message, candidates, contextText);
    }
  }
  // Explainable label even when the classifier/heuristic gave no reason:
  // matched topic words + the conversation being continued.
  const explained =
    decision.reason ??
    (decision.topic ? `当前主题：${decision.topic}` : null) ??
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
  if (deps.scope && shadowState && routed.shadow) {
    void writeDataCache(
      deps.scope,
      ROUTING_SHADOW_KEY,
      serializeShadowState(recordShadowDecision(shadowState, routed.shadow, Date.now())),
    ).catch(() => undefined);
  }
  const routeMeta = {
    explanation: routed.explanation,
    shadowMargin: routed.shadow?.margin ?? null,
    runnerUpName: routed.shadow?.runnerUpName ?? null,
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
      ...routeMeta,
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
      ...routeMeta,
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
      ...routeMeta,
    };
  }
}
