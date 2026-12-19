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

import { ThreadsApi } from '@/core/api/threads';
import type { AgentSummary, ServerFrame, TurnAttachment } from '@/core/api/types';
import type { HttpClient } from '@/core/api/http';
import { ChatSocket } from '@/core/chat/chat-socket';
import {
  MAIN_CHAT_ROUTER_THREAD_TITLE,
  MAIN_CHAT_THREAD_TITLE,
  ROUTE_CANDIDATE_THREADS_PER_EXPERT,
  buildRouterPrompt,
  confidentHeuristicRoute,
  heuristicRoute,
  parseMainChatTranscript,
  parseRouterDecision,
  recentRouteContext,
  type MainChatEntry,
  type PinnedRoute,
  type MainChatRouteDecision,
  type RouteCandidateExpert,
} from '@/core/main-chat';
import { readDataCache, writeDataCache } from '@/platform/data-cache';

const MAIN_THREAD_KEY = 'main-chat.thread';
const TRANSCRIPT_KEY = 'main-chat.transcript';
/** Classification is a short JSON reply; a slow router must not stall sends. */
const ROUTER_TIMEOUT_MS = 25_000;

interface StoredMainThread {
  agentId: string;
  threadId: string;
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
    const stored = await readDataCache<StoredMainThread>(scope, MAIN_THREAD_KEY);
    if (stored && stored.agentId === agentId && stored.threadId) {
      const existing = await threads.list(agentId).catch(() => null);
      if (existing?.some(thread => thread.thread_id === stored.threadId)) {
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
        if (scope) void writeDataCache(scope, MAIN_THREAD_KEY, { agentId, threadId: adopted.thread_id });
        return adopted.thread_id;
      }
    }
  }
  const created = await threads.create(agentId);
  await threads
    .update(agentId, created.thread_id, { title: MAIN_CHAT_THREAD_TITLE })
    .catch(() => undefined);
  if (scope) {
    void writeDataCache(scope, MAIN_THREAD_KEY, { agentId, threadId: created.thread_id });
  }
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
 * Experts with their reusable conversations for the router. The main thread
 * and router threads are never candidates; untitled/empty threads carry no
 * topic to match, so they are not offered either.
 */
const candidatesCache = new Map<string, { at: number; rows: RouteCandidateExpert[] }>();
const CANDIDATES_TTL_MS = 30_000;

export async function collectRouteCandidates(
  http: HttpClient,
  agents: AgentSummary[],
  mainThreadId: string | null,
  cacheKey?: string,
): Promise<RouteCandidateExpert[]> {
  if (cacheKey) {
    const hit = candidatesCache.get(cacheKey);
    if (hit && Date.now() - hit.at < CANDIDATES_TTL_MS) return hit.rows;
  }
  const threads = new ThreadsApi(http);
  const rows = await Promise.all(
    agents.slice(0, 24).map(async agent => {
      const rows = await threads.list(agent.agent_id).catch(() => []);
      return {
        agentId: agent.agent_id,
        name: agent.name,
        description: agent.description,
        threads: rows
          .filter(
            row =>
              row.thread_id !== mainThreadId &&
              row.title?.trim() &&
              row.title.trim() !== MAIN_CHAT_THREAD_TITLE &&
              row.title.trim() !== MAIN_CHAT_ROUTER_THREAD_TITLE &&
              row.has_messages !== false,
          )
          .slice(0, ROUTE_CANDIDATE_THREADS_PER_EXPERT)
          .map(row => ({ threadId: row.thread_id, title: row.title?.trim() ?? '' })),
      };
    }),
  );
  if (cacheKey) candidatesCache.set(cacheKey, { at: Date.now(), rows });
  return rows;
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
}

/**
 * Runs one turn on an expert thread over a dedicated socket and resolves at
 * its terminal frame. Frames are forwarded verbatim; the caller rewrites
 * thread ids when rendering them somewhere else (the main chat).
 */
export function runExpertTurn(options: ExpertTurnOptions): Promise<ExpertTurnResult> {
  return new Promise(resolve => {
    let text = '';
    let threadTitle: string | null = null;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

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
        } else if (frame.type === 'thread_title' && typeof frame.title === 'string') {
          threadTitle = frame.title;
        } else if (frame.type === 'hitl_required') {
          finish({ hitlPaused: true, failed: false, errorMessage: null });
        } else if (frame.type === 'done') {
          finish({
            hitlPaused: frame.hitl_paused === true,
            failed: false,
            errorMessage: null,
          });
        } else if (frame.type === 'turn.ended') {
          finish({
            hitlPaused: frame.hitl_paused === true,
            failed: frame.failed === true,
            errorMessage: null,
          });
        } else if (frame.type === 'error') {
          finish({
            hitlPaused: false,
            failed: true,
            errorMessage: typeof frame.message === 'string' ? frame.message : null,
          });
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
      socket.close();
      resolve({ text, threadTitle, ...outcome });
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
    void socket
      .connect()
      .then(() => {
        if (
          !settled &&
          !socket.sendUserTurn({
            ...options.turnFields,
            text: options.text,
            thread_id: options.threadId,
            attachments: options.attachments,
          })
        ) {
          finish({ hitlPaused: false, failed: true, errorMessage: null });
        }
      })
      .catch(() => {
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
  try {
    const created = await threads.create(defaultAgentId);
    routerThreadId = created.thread_id;
    await threads
      .update(defaultAgentId, routerThreadId, { title: MAIN_CHAT_ROUTER_THREAD_TITLE })
      .catch(() => undefined);
    const result = await runExpertTurn({
      baseUrl: deps.baseUrl,
      token: deps.token,
      agentId: defaultAgentId,
      threadId: routerThreadId,
      text: buildRouterPrompt(message, candidates, recentRouteContext(transcript), defaultAgentId),
      turnFields: { conversation_mode: 'ask' },
      timeoutMs: ROUTER_TIMEOUT_MS,
      registerCancel: deps.registerCancel,
    });
    if (result.failed || result.hitlPaused) {
      return null;
    }
    return parseRouterDecision(result.text, candidates);
  } catch {
    return null;
  } finally {
    if (routerThreadId) {
      // Awaited (bounded by the http timeout) so router threads do not pile
      // up when the app is killed right after routing.
      await threads.removeQuietly(defaultAgentId, routerThreadId);
    }
  }
}

export interface RoutedTarget {
  expert: AgentSummary;
  threadId: string;
  threadTitle: string;
  reused: boolean;
  reason: string | null;
  suggestedExpert: import('@/core/main-chat').SuggestedExpert | null;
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
    token: () => string | null;
    registerCancel?: (cancel: () => void) => void;
    isCancelled?: () => boolean;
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
  },
): Promise<RoutedTarget> {
  if (input.pinned && (!input.hasAttachments || input.pinned.agentId === input.defaultExpert.agent_id)) {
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
  const candidates = await collectRouteCandidates(deps.http, input.agents, input.mainThreadId, deps.baseUrl);
  let decision: MainChatRouteDecision | null = null;
  if (input.hasAttachments) {
    decision = heuristicRoute(
      input.message,
      candidates.filter(candidate => candidate.agentId === input.defaultExpert.agent_id),
      input.defaultExpert.agent_id,
    );
  } else if (candidates.length > 1) {
    // Strong local match skips the classification turn (latency + tokens).
    decision =
      confidentHeuristicRoute(input.message, candidates, input.defaultExpert.agent_id) ??
      (await classifyWithDefaultExpert(
      deps,
      input.defaultExpert.agent_id,
      input.message,
        candidates,
        input.transcript,
      ));
  }
  decision ??= heuristicRoute(input.message, candidates, input.defaultExpert.agent_id);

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
    };
  }
}
