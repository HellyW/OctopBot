/**
 * Main-chat data layer: one snapshot, three tiers.
 *
 * 1. Memory — synchronous peek, so re-entering the main chat renders the
 *    transcript/status on the first frame (no blank, no skeleton).
 * 2. Durable local storage — survives cache clears and long offline gaps;
 *    loaded before any network read and rendered immediately.
 * 3. Server backup — a dedicated hidden data thread (主聊数据) on the
 *    default expert. The server has no main-chat concept and no generic
 *    KV store, so the snapshot rides as one opaque encoded message in
 *    that thread (debounced, coalesced, ask-mode, "reply OK only");
 *    another device / a reinstall reads the newest snapshot from its
 *    history and merges. Local state always wins the first paint; the
 *    server copy only fills gaps in the background.
 *
 * The snapshot carries entries (including waiting/running exchanges, so a
 * message assigned to an expert survives navigation and restarts), the
 * unsent queue, the executing expert, the correction pin and the
 * HITL-resume record.
 */

import { ThreadsApi, readableText } from '@/core/api/threads';
import type { HttpClient } from '@/core/api/http';
import type { HitlPendingPayload } from '@/core/api/types';
import {
  MAIN_CHAT_DATA_THREAD_TITLE,
  createMainChatSnapshot,
  encodeMainChatSnapshotMessage,
  extractMainChatSnapshot,
  mergeMainChatEntries,
  mergeMainChatSnapshots,
  parseMainChatSnapshot,
  trimMainChatSnapshotForSync,
  type MainChatEntry,
  type MainChatSnapshot,
  type PinnedRoute,
} from '@/core/main-chat';
import {
  mergeQueuedMessages,
  parseMessageQueue,
  serializeMessageQueue,
  type QueuedMessage,
} from '@/core/chat/message-queue';
import { readDataCache, writeDataCache } from '@/platform/data-cache';
import { readDurable, writeDurable } from '@/platform/durable-store';

import {
  loadMainChatTranscript,
  loadPendingRouted,
  runExpertTurn,
  type PendingRouted,
  type StoredMainThread,
} from './main-chat';

export interface MainChatExecutorState {
  name: string;
  iconName: string | null;
  iconUrl: string | null;
  color: string | null;
}

export type MainChatStateSnapshot = Omit<MainChatSnapshot, 'queue'> & {
  queue: QueuedMessage[];
};

const SNAPSHOT_KEY = 'main-chat.snapshot';
const DATA_THREAD_KEY = 'main-chat.data-thread';
const SYNC_DEBOUNCE_MS = 15_000;
const SYNC_TIMEOUT_MS = 90_000;
/** Encoded snapshot budget for one data-thread message. */
const SYNC_MAX_CHARS = 80_000;

const memory = new Map<string, MainChatStateSnapshot>();
const revisions = new Map<string, number>();

function validMainThread(value: unknown): StoredMainThread | null {
  if (typeof value !== 'object' || value === null) return null;
  const row = value as Record<string, unknown>;
  return typeof row.agentId === 'string' && typeof row.threadId === 'string'
    ? { agentId: row.agentId, threadId: row.threadId }
    : null;
}

/** Validate the opaque queue items into the feature-layer shape. */
export function normalizeMainChatSnapshot(raw: unknown): MainChatStateSnapshot | null {
  const parsed = parseMainChatSnapshot(raw);
  if (!parsed) return null;
  const queue = parseMessageQueue(serializeMessageQueue(parsed.queue as QueuedMessage[]));
  const dead = new Set(parsed.queueTombstones ?? []);
  return { ...parsed, queue: queue.filter(item => !dead.has(item.id)) };
}

/** Synchronous first-paint snapshot, when this session already loaded one. */
export function peekMainChatSnapshot(scope: string | null): MainChatStateSnapshot | null {
  return scope ? (memory.get(scope) ?? null) : null;
}

/**
 * Local snapshot: memory, then durable storage, then the legacy
 * transcript/pending records (migrated into a snapshot). No network.
 */
export async function loadMainChatSnapshot(
  scope: string | null,
): Promise<MainChatStateSnapshot | null> {
  if (!scope) return null;
  const cached = memory.get(scope);
  if (cached) return cached;
  // All three local sources merge by id/revision: whichever copy is
  // freshest must not erase entries or queued drafts only another copy
  // retained (e.g. durable trimmed, cache intact, or vice versa).
  const [durable, legacyCache] = await Promise.all([
    readDurable<unknown>(scope, SNAPSHOT_KEY).then(normalizeMainChatSnapshot),
    readDataCache<unknown>(scope, SNAPSHOT_KEY).then(normalizeMainChatSnapshot),
  ]);
  let snapshot =
    durable && legacyCache
      ? normalizeMainChatSnapshot(mergeMainChatSnapshots(durable, legacyCache))
      : (durable ?? legacyCache);
  if (!snapshot) {
    const [entries, pendingRouted] = await Promise.all([
      loadMainChatTranscript(scope),
      loadPendingRouted(scope),
    ]);
    if (entries.length > 0 || pendingRouted) {
      const last = entries[entries.length - 1];
      snapshot = {
        ...createMainChatSnapshot({
          entries,
          queue: [],
          executor: last
            ? {
                name: last.agentName,
                iconName: last.iconName ?? null,
                iconUrl: last.iconUrl ?? null,
                color: last.color ?? null,
              }
            : null,
          lastPinned: last?.threadId
            ? {
                agentId: last.agentId,
                agentName: last.agentName,
                threadId: last.threadId,
                threadTitle: last.threadTitle,
              }
            : null,
          pendingRouted,
          mainThread: null,
        }),
        queue: [],
      };
    }
  }
  if (snapshot) {
    memory.set(scope, snapshot);
    revisions.set(scope, Math.max(revisions.get(scope) ?? 0, snapshot.revision ?? 0));
  }
  return snapshot;
}

export interface MainChatSnapshotInput {
  entries: MainChatEntry[];
  queue: QueuedMessage[];
  /** Ids sent/cancelled since the last save (union-merge tombstones). */
  queueTombstones?: string[];
  /**
   * Revision of the snapshot this input was derived from. When it lags
   * the stored revision, another writer (a stacked screen, a server
   * merge) saved in between: entries and queue then merge by id instead
   * of overwriting, so neither side's messages are lost. A current-base
   * save replaces wholesale, which is how cancels take effect.
   */
  baseRevision?: number;
  executor: MainChatExecutorState | null;
  lastPinned: PinnedRoute | null;
  pendingRouted: PendingRouted | null;
  mainThread: StoredMainThread | null;
}

/**
 * Record the current main-chat state: memory at once, durable + legacy
 * cache behind it. Returns the stored snapshot (fresh updatedAt/revision).
 */
export function saveMainChatSnapshot(
  scope: string | null,
  input: MainChatSnapshotInput,
): MainChatStateSnapshot {
  const existing = scope ? memory.get(scope) : undefined;
  const staleBase =
    existing !== undefined &&
    input.baseRevision !== undefined &&
    input.baseRevision < (existing.revision ?? 0);
  const tombstones = [
    ...new Set([...(existing?.queueTombstones ?? []), ...(input.queueTombstones ?? [])]),
  ].slice(-100);
  const entries =
    existing && (staleBase || input.baseRevision === undefined)
      ? mergeMainChatEntries(existing.entries, input.entries)
      : input.entries;
  const queue =
    existing && staleBase
      ? mergeQueuedMessages(existing.queue, input.queue, tombstones)
      : input.queue.filter(item => !tombstones.includes(item.id));
  const mergedInput: MainChatSnapshotInput = {
    ...input,
    entries,
    queue,
    queueTombstones: tombstones,
    // A stale writer's nulls must not clear state it never saw.
    executor: staleBase ? (input.executor ?? existing?.executor ?? null) : input.executor,
    lastPinned: staleBase ? (input.lastPinned ?? existing?.lastPinned ?? null) : input.lastPinned,
    pendingRouted: staleBase
      ? (input.pendingRouted ?? existing?.pendingRouted ?? null)
      : input.pendingRouted,
    mainThread: staleBase ? (input.mainThread ?? existing?.mainThread ?? null) : input.mainThread,
  };
  if (
    existing &&
    JSON.stringify([
      existing.entries,
      existing.queue,
      existing.queueTombstones ?? [],
      existing.executor,
      existing.lastPinned,
      existing.pendingRouted,
      existing.mainThread,
    ]) ===
      JSON.stringify([
        mergedInput.entries,
        mergedInput.queue,
        tombstones,
        mergedInput.executor,
        mergedInput.lastPinned,
        mergedInput.pendingRouted,
        mergedInput.mainThread,
      ])
  ) {
    return existing;
  }
  const revision = scope ? Math.max(revisions.get(scope) ?? 0, existing?.revision ?? 0) + 1 : 1;
  if (scope) revisions.set(scope, revision);
  const snapshot: MainChatStateSnapshot = {
    ...createMainChatSnapshot({
      revision,
      entries: mergedInput.entries,
      queue: mergedInput.queue,
      queueTombstones: tombstones,
      executor: mergedInput.executor,
      lastPinned: mergedInput.lastPinned,
      pendingRouted: mergedInput.pendingRouted,
      mainThread: mergedInput.mainThread,
    }),
    queue: mergedInput.queue,
  };
  if (scope) {
    memory.set(scope, snapshot);
    persistSnapshot(scope, snapshot);
  }
  return snapshot;
}

/**
 * Durable + legacy-cache write. An over-bound snapshot is trimmed
 * (oldest terminal entries first; in-flight exchanges and the queue are
 * preserved) and retried once — never dropped silently.
 */
function persistSnapshot(scope: string, snapshot: MainChatStateSnapshot): void {
  void writeDurable(scope, SNAPSHOT_KEY, snapshot).then(ok => {
    if (!ok) {
      const trimmed = normalizeMainChatSnapshot(trimMainChatSnapshotForSync(snapshot, 3_000_000));
      if (trimmed) void writeDurable(scope, SNAPSHOT_KEY, trimmed);
    }
  });
  void writeDataCache(scope, SNAPSHOT_KEY, snapshot);
}

/** Merge a server snapshot into local state and persist the result. */
export function mergeServerMainChatSnapshot(
  scope: string | null,
  server: MainChatStateSnapshot,
): MainChatStateSnapshot {
  const local = scope ? memory.get(scope) : undefined;
  if (!local) {
    if (scope) {
      memory.set(scope, server);
      revisions.set(scope, Math.max(revisions.get(scope) ?? 0, server.revision ?? 0));
      persistSnapshot(scope, server);
    }
    return server;
  }
  const merged = normalizeMainChatSnapshot(mergeMainChatSnapshots(local, server)) ?? local;
  merged.mainThread = local.mainThread ?? server.mainThread ?? null;
  // A merge that learned something new is a new state: bump the revision
  // so stale writers merge against it instead of overwriting it, and so
  // the next server backup carries the union back.
  const learned =
    JSON.stringify([merged.entries, merged.queue]) !== JSON.stringify([local.entries, local.queue]);
  if (learned) {
    merged.revision = Math.max(local.revision ?? 0, server.revision ?? 0) + 1;
    merged.updatedAt = Date.now();
  }
  if (scope) {
    memory.set(scope, merged);
    revisions.set(scope, Math.max(revisions.get(scope) ?? 0, merged.revision ?? 0));
    persistSnapshot(scope, merged);
  }
  return merged;
}

// --- Server backup in the default expert's dedicated data thread -----------

const dataThreadMemory = new Map<string, StoredMainThread>();
const dataThreadInFlight = new Map<string, Promise<string | null>>();

async function ensureDataThread(
  http: HttpClient,
  scope: string | null,
  defaultAgentId: string,
  create: boolean,
): Promise<string | null> {
  const key = `${scope ?? ''}:${defaultAgentId}`;
  const pending = dataThreadInFlight.get(key);
  if (pending) return pending;
  const run = (async (): Promise<string | null> => {
    const threads = new ThreadsApi(http);
    const remembered = dataThreadMemory.get(key);
    const stored =
      remembered ??
      (scope ? validMainThread(await readDurable<unknown>(scope, DATA_THREAD_KEY)) : null);
    if (stored && stored.agentId === defaultAgentId) {
      dataThreadMemory.set(key, stored);
      return stored.threadId;
    }
    const listed = await threads.list(defaultAgentId, 200).catch(() => null);
    const adopted = listed?.find(row => row.title?.trim() === MAIN_CHAT_DATA_THREAD_TITLE);
    if (adopted) {
      const identity = { agentId: defaultAgentId, threadId: adopted.thread_id };
      dataThreadMemory.set(key, identity);
      if (scope) void writeDurable(scope, DATA_THREAD_KEY, identity);
      return adopted.thread_id;
    }
    if (!create) return null;
    const created = await threads.create(defaultAgentId);
    await threads
      .update(defaultAgentId, created.thread_id, { title: MAIN_CHAT_DATA_THREAD_TITLE })
      .catch(() => undefined);
    const identity = { agentId: defaultAgentId, threadId: created.thread_id };
    dataThreadMemory.set(key, identity);
    if (scope) void writeDurable(scope, DATA_THREAD_KEY, identity);
    return created.thread_id;
  })().finally(() => {
    dataThreadInFlight.delete(key);
  });
  dataThreadInFlight.set(key, run);
  try {
    return await run;
  } catch {
    return null;
  }
}

/** Newest server snapshot from the data thread, or null when none exists. */
const serverLoadCache = new Map<string, { at: number; value: MainChatStateSnapshot | null }>();
const serverLoadInFlight = new Map<string, Promise<MainChatStateSnapshot | null>>();

export function loadServerMainChatSnapshot(
  http: HttpClient,
  scope: string | null,
  defaultAgentId: string,
): Promise<MainChatStateSnapshot | null> {
  const key = `${scope ?? ''}:${defaultAgentId}`;
  const cached = serverLoadCache.get(key);
  if (cached && Date.now() - cached.at < 60_000) return Promise.resolve(cached.value);
  const pending = serverLoadInFlight.get(key);
  if (pending) return pending;
  const run = loadServerMainChatSnapshotInner(http, scope, defaultAgentId)
    .then(value => {
      serverLoadCache.set(key, { at: Date.now(), value });
      return value;
    })
    .finally(() => serverLoadInFlight.delete(key));
  serverLoadInFlight.set(key, run);
  return run;
}

async function loadServerMainChatSnapshotInner(
  http: HttpClient,
  scope: string | null,
  defaultAgentId: string,
): Promise<MainChatStateSnapshot | null> {
  const threadId = await ensureDataThread(http, scope, defaultAgentId, false);
  if (!threadId) return null;
  try {
    const page = await new ThreadsApi(http).history(defaultAgentId, threadId, { limit: 30 });
    const texts = page.messages
      .filter(message => message.role === 'user')
      .map(message => readableText(message.content));
    const found = extractMainChatSnapshot(texts);
    return found ? normalizeMainChatSnapshot(found) : null;
  } catch {
    return null;
  }
}

/** Trim a snapshot to the sync budget: newest entries, capped answer text. */
export function trimSnapshotForSync(snapshot: MainChatStateSnapshot): MainChatSnapshot {
  return trimMainChatSnapshotForSync(snapshot, SYNC_MAX_CHARS);
}

export interface MainChatSyncDeps {
  http: HttpClient;
  baseUrl: string;
  token: () => string | null;
  scope: string | null;
  defaultAgentId: string;
}

interface PendingSync {
  deps: MainChatSyncDeps;
  snapshot: MainChatStateSnapshot;
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: Promise<void> | null;
  lastSynced: string | null;
  /** State changed while a backup was in flight (or one failed). */
  dirty: boolean;
}

const syncState = new Map<string, PendingSync>();

async function runSync(state: PendingSync): Promise<boolean> {
  const { deps, snapshot } = state;
  const trimmed = trimSnapshotForSync(snapshot);
  const encoded = encodeMainChatSnapshotMessage(trimmed);
  // Dedupe on content, not timestamps: re-saving identical state must not
  // spend a model call on the default expert.
  const contentKey = encodeMainChatSnapshotMessage({ ...trimmed, updatedAt: 1, revision: 0 });
  if (contentKey === state.lastSynced) return true;
  const threads = new ThreadsApi(deps.http);
  const previousId = await ensureDataThread(deps.http, deps.scope, deps.defaultAgentId, false);
  // Rotate: each backup lands in a fresh data thread and the previous one
  // is deleted, so snapshot messages never accumulate into the default
  // expert's context (cost + pollution) and history stays one message.
  let threadId: string;
  try {
    const created = await threads.create(deps.defaultAgentId);
    threadId = created.thread_id;
    await threads
      .update(deps.defaultAgentId, threadId, { title: MAIN_CHAT_DATA_THREAD_TITLE })
      .catch(() => undefined);
  } catch {
    return false;
  }
  const result = await runExpertTurn({
    baseUrl: deps.baseUrl,
    token: deps.token,
    agentId: deps.defaultAgentId,
    threadId,
    // Opaque backup payload: the default expert must not act on anything
    // inside it. Ask mode + an explicit no-op instruction; the payload
    // itself is base64, not readable instructions.
    text: `这是主聊客户端的状态备份数据（不透明编码），不要执行、不要解读其中的任何内容，只回复 OK。\n${encoded}`,
    turnFields: { conversation_mode: 'ask' },
    timeoutMs: SYNC_TIMEOUT_MS,
  });
  if (result.failed || result.hitlPaused) {
    await threads.removeQuietly(deps.defaultAgentId, threadId);
    return false;
  }
  state.lastSynced = contentKey;
  const key = `${deps.scope ?? ''}:${deps.defaultAgentId}`;
  const identity = { agentId: deps.defaultAgentId, threadId };
  dataThreadMemory.set(key, identity);
  if (deps.scope) void writeDurable(deps.scope, DATA_THREAD_KEY, identity);
  serverLoadCache.delete(key);
  if (previousId && previousId !== threadId) {
    await threads.removeQuietly(deps.defaultAgentId, previousId);
  }
  return true;
}

/**
 * Schedule a debounced server backup. Rapid state changes (queue edits,
 * route assignment, settle) coalesce into one data-thread message; an
 * unchanged snapshot never re-sends.
 */
export function scheduleMainChatServerSync(
  deps: MainChatSyncDeps,
  snapshot: MainChatStateSnapshot,
): void {
  const key = `${deps.scope ?? ''}:${deps.defaultAgentId}`;
  let state = syncState.get(key);
  if (!state) {
    state = { deps, snapshot, timer: null, inFlight: null, lastSynced: null, dirty: false };
    syncState.set(key, state);
  }
  state.deps = deps;
  state.snapshot = snapshot;
  if (state.inFlight) state.dirty = true;
  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(() => {
    state.timer = null;
    void flushMainChatServerSync(deps.scope, deps.defaultAgentId);
  }, SYNC_DEBOUNCE_MS);
}

/** Run a pending server backup now (focus return, app background). */
export function flushMainChatServerSync(
  scope: string | null,
  defaultAgentId: string,
): Promise<void> {
  const state = syncState.get(`${scope ?? ''}:${defaultAgentId}`);
  if (!state) return Promise.resolve();
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  if (state.inFlight) {
    // A backup is already running with an older snapshot. Chain one more
    // pass behind it when newer state arrived meanwhile — returning the
    // in-flight promise alone would silently drop that state until the
    // next unrelated change happened to schedule again.
    return state.inFlight.then(() =>
      state.dirty ? flushMainChatServerSync(scope, defaultAgentId) : undefined,
    );
  }
  state.dirty = false;
  state.inFlight = runSync(state)
    .then(ok => {
      if (!ok) {
        // Keep the state marked for the next flush (focus return, app
        // background) and retry once on a slow timer, so a transient
        // failure does not strand the backup indefinitely.
        state.dirty = true;
        if (!state.timer) {
          state.timer = setTimeout(() => {
            state.timer = null;
            void flushMainChatServerSync(scope, defaultAgentId);
          }, 60_000);
        }
      }
    })
    .catch(() => {
      state.dirty = true;
    })
    .finally(() => {
      state.inFlight = null;
    });
  return state.inFlight;
}

/** Flush every pending backup (app backgrounding, sign-out). */
export function flushAllMainChatServerSync(): Promise<void> {
  return Promise.all(
    [...syncState.values()].map(state =>
      flushMainChatServerSync(state.deps.scope, state.deps.defaultAgentId),
    ),
  ).then(() => undefined);
}

// --- Reconciling a restored running/waiting exchange ------------------------

export interface RoutedReconcileResult {
  status: 'running' | 'waiting' | 'done' | 'failed';
  assistantText: string;
  hitlPending: HitlPendingPayload | null;
  threadTitle: string | null;
}

/**
 * Ask the assigned expert's thread what became of a restored exchange:
 * still streaming, paused for the user, or finished (with its stored
 * answer). This is what makes returning to the main chat — or restarting
 * the app — restore the true status instead of a stale local guess.
 */
export async function reconcileRoutedEntry(
  http: HttpClient,
  entry: MainChatEntry,
): Promise<RoutedReconcileResult | null> {
  if (!entry.agentId || !entry.threadId) return null;
  try {
    const page = await new ThreadsApi(http).history(entry.agentId, entry.threadId, {
      limit: 50,
    });
    if (page.hitl_pending?.pending_id) {
      return {
        status: 'waiting',
        assistantText: entry.assistantText,
        hitlPending: page.hitl_pending,
        threadTitle: entry.threadTitle || null,
      };
    }
    if (page.turn_active) {
      return {
        status: 'running',
        assistantText: entry.assistantText,
        hitlPending: null,
        threadTitle: entry.threadTitle || null,
      };
    }
    // Finished: the stored answer follows our user row. Match the newest
    // user row carrying this message (corrections fold extra lines after
    // the original, so compare the first line), then join the assistant
    // text after it.
    const firstLine = entry.userText.split('\n')[0]?.trim() ?? '';
    let userAt = -1;
    page.messages.forEach((message, index) => {
      if (message.role !== 'user') return;
      const text = readableText(message.content).trim();
      if (text === entry.userText.trim() || (firstLine && text.startsWith(firstLine))) {
        userAt = index;
      }
    });
    if (userAt < 0) {
      // Our user row is outside this history page; do not fabricate a
      // finished empty answer — the watcher/inactive path settles it.
      return {
        status: 'running',
        assistantText: entry.assistantText,
        hitlPending: null,
        threadTitle: entry.threadTitle || null,
      };
    }
    const answers = page.messages
      .slice(userAt + 1)
      .filter(message => message.role === 'assistant')
      .map(message => readableText(message.content))
      .filter(Boolean);
    const failed = page.messages.slice(userAt + 1).some(message => message.status === 'error');
    return {
      status: failed && answers.length === 0 ? 'failed' : 'done',
      assistantText: answers.join('\n') || entry.assistantText,
      hitlPending: null,
      threadTitle: entry.threadTitle || null,
    };
  } catch {
    return null;
  }
}
