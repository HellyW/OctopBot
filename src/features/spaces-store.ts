/**
 * Dedicated space workspace (client side): registry, HTML cache and
 * per-space state are three separate data-cache entries, so updating a
 * space's HTML never touches its state. Scope is server+account.
 */
import {
  isSpaceHtmlContent,
  parseSpaceRegistry,
  slugifySpaceName,
  spaceId,
  spaceSlugFromDeliveredFile,
  titleFromHtml,
  upsertSpace,
  validateSpaceHtml,
  SPACE_HTML_MAX_BYTES,
  type SpaceRecord,
} from '@/core/spaces';
import { ThreadsApi } from '@/core/api/threads';
import type { HttpClient } from '@/core/api/http';
import {
  cacheFileName,
  cacheKeyFor,
  chatFilesFromHistory,
  chatFilesFromMentionedPaths,
  fileExtension,
  serverUrl,
  type ChatFile,
} from '@/core/chat/chat-files';
import {
  MAIN_CHAT_DATA_THREAD_TITLE,
  MAIN_CHAT_ROUTER_THREAD_TITLE,
  MAIN_CHAT_THREAD_TITLE,
} from '@/core/main-chat';
import type { ResourceItem } from '@/core/resources';
import { isMiniAppContent, parseMiniApp } from '@/core/space-miniapp';
import { readDataCache, writeDataCache } from '@/platform/data-cache';
import { readCachedFileText } from '@/platform/file-opener';

const REGISTRY_KEY = 'spaces-registry';
const htmlKey = (id: string) => `space-html:${id}`;
const stateKey = (id: string) => `space-state:${id}`;

export async function loadSpaceRegistry(scope: string): Promise<SpaceRecord[]> {
  return parseSpaceRegistry(await readDataCache<unknown>(scope, REGISTRY_KEY));
}

export async function loadSpaceHtml(scope: string, id: string): Promise<string | null> {
  const html = await readDataCache<string>(scope, htmlKey(id));
  return typeof html === 'string' && html.length > 0 ? html : null;
}

export async function loadSpaceState(scope: string, id: string): Promise<unknown> {
  return readDataCache<unknown>(scope, stateKey(id));
}

export async function saveSpaceState(
  scope: string,
  id: string,
  state: unknown,
): Promise<void> {
  await writeDataCache(scope, stateKey(id), state);
}

/** Register (or update) a space from delivered HTML; state is preserved. */
export async function registerSpace(
  scope: string,
  input: { slug: string; agentId: string; agentName: string; sourcePath: string; html: string; threadId?: string },
): Promise<SpaceRecord | null> {
  if (input.html.length > SPACE_HTML_MAX_BYTES) return null;
  const id = spaceId(input.agentId, input.slug);
  const mini = isMiniAppContent(input.html) ? parseMiniApp(input.html) : null;
  const record: SpaceRecord = {
    id,
    slug: input.slug,
    title: mini?.app?.title ?? titleFromHtml(input.html, input.slug),
    agentId: input.agentId,
    agentName: input.agentName,
    sourcePath: input.sourcePath,
    kind: mini ? 'miniapp' : 'html',
    updatedAt: Date.now(),
    // MiniApp schema errors surface through the same issue channel;
    // an invalid package still registers so the repair path can run.
    issues: mini
      ? mini.issues.length > 0
        ? ['html-not-allowed' as const]
        : []
      : validateSpaceHtml(input.html).map(issue => issue.code),
    threadId: input.threadId,
  };
  await writeDataCache(scope, htmlKey(id), input.html);
  // Delivery completes the creation task: drop this expert's creating/
  // failed placeholder (same thread first) so the list shows one row
  // flipping from 创建中 to usable, never a duplicate.
  const before = await loadSpaceRegistry(scope);
  const placeholder =
    before.find(
      item =>
        item.status !== undefined &&
        item.status !== 'ready' &&
        item.agentId === input.agentId &&
        input.threadId !== undefined &&
        item.threadId === input.threadId,
    ) ??
    before.find(
      item =>
        item.status === 'creating' && item.agentId === input.agentId,
    );
  const previous = before.find(item => item.id === id);
  const registry = upsertSpace(
    placeholder ? before.filter(item => item.id !== placeholder.id) : before,
    {
      ...record,
      status: 'ready',
      pinned: previous?.pinned,
      lastOpenedAt: previous?.lastOpenedAt,
    },
  );
  await writeDataCache(scope, REGISTRY_KEY, registry);
  return record;
}

export async function removeSpace(scope: string, id: string): Promise<SpaceRecord[]> {
  const registry = (await loadSpaceRegistry(scope)).filter(item => item.id !== id);
  await writeDataCache(scope, REGISTRY_KEY, registry);
  await writeDataCache(scope, htmlKey(id), '');
  await writeDataCache(scope, stateKey(id), null);
  return registry;
}

export interface SpaceDiscoveryAgent {
  agentId: string;
  agentName: string;
  /** Known threads; empty means list them from the server. */
  threads: { threadId: string; title: string }[];
}

interface SpaceCandidate {
  file: ChatFile;
  agentId: string;
  agentName: string;
  threadId?: string;
}

const MACHINERY_TITLES = new Set([
  MAIN_CHAT_THREAD_TITLE,
  MAIN_CHAT_ROUTER_THREAD_TITLE,
  MAIN_CHAT_DATA_THREAD_TITLE,
]);

/**
 * Delivery-is-registration discovery: scan experts' recent conversation
 * history directly for delivered space files and register them, instead
 * of depending on the resource-library cache (which only exists after
 * the user opens that screen — alpha.43 spaces never showed up). The
 * resource cache is still read as an extra candidate source. A file
 * qualifies by path (spaces/<slug>.html, any spelling) or, for HTML
 * delivered elsewhere, by space content markers.
 */
export async function discoverDeliveredSpaces(input: {
  scope: string;
  baseUrl: string;
  token: string | null;
  httpClient: HttpClient;
  agents: SpaceDiscoveryAgent[];
}): Promise<{ registry: SpaceRecord[]; updatedIds: string[] }> {
  const { scope } = input;
  const candidates: SpaceCandidate[] = [];
  const seen = new Set<string>();
  const add = (candidate: SpaceCandidate) => {
    const key = `${candidate.agentId}\n${candidate.file.key}\n${candidate.file.delivery ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(candidate);
  };

  const cached = await readDataCache<ResourceItem[]>(scope, 'resources');
  for (const item of cached ?? []) {
    add({ file: item.file, agentId: item.agentId, agentName: item.agentName, threadId: item.threadId });
  }

  const api = new ThreadsApi(input.httpClient);
  for (const agent of input.agents) {
    let threads = agent.threads;
    if (threads.length === 0) {
      try {
        threads = (await api.list(agent.agentId, 30)).map(t => ({
          threadId: t.thread_id,
          title: t.title ?? '',
        }));
      } catch {
        continue;
      }
    }
    const scannable = threads
      .filter(thread => !MACHINERY_TITLES.has(thread.title.trim()))
      .slice(0, 30);
    for (const thread of scannable) {
      try {
        const page = await api.history(agent.agentId, thread.threadId, { limit: 100 });
        for (const message of page.messages) {
          const delivered = chatFilesFromHistory(message, agent.agentId);
          for (const file of delivered) {
            add({ file, agentId: agent.agentId, agentName: agent.agentName, threadId: thread.threadId });
          }
          if (message.role === 'assistant') {
            const text = (message.content as unknown[])
              .flatMap(block =>
                typeof block === 'object' && block !== null &&
                typeof (block as { text?: unknown }).text === 'string'
                  ? [(block as { text: string }).text]
                  : [],
              )
              .join('\n');
            for (const file of chatFilesFromMentionedPaths(agent.agentId, text, delivered)) {
              add({ file, agentId: agent.agentId, agentName: agent.agentName, threadId: thread.threadId });
            }
          }
        }
      } catch {
        // One unreadable thread must not blank the space list.
      }
    }
  }

  const updatedIds: string[] = [];
  // Newest candidates last so the latest delivery of a slug wins.
  for (const candidate of candidates) {
    const pathSlug = spaceSlugFromDeliveredFile(candidate.file);
    const ext = fileExtension(candidate.file.name);
    if (!pathSlug && ext !== 'html' && ext !== 'htm' && ext !== 'json') continue;
    try {
      const html = await readCachedFileText({
        ...(candidate.file.url
          ? {
              url: serverUrl(input.baseUrl, candidate.file.url),
              headers: input.token ? { Authorization: `Bearer ${input.token}` } : undefined,
            }
          : {}),
        ...(candidate.file.data ? { data: candidate.file.data } : {}),
        cacheKey: cacheKeyFor(scope, candidate.file),
        fileName: cacheFileName(candidate.file),
        ...(candidate.file.mime ? { mimeType: candidate.file.mime } : {}),
      });
      const slug = pathSlug ?? (isSpaceHtmlContent(html) || isMiniAppContent(html) ? slugifySpaceName(candidate.file.name) : null);
      if (!slug) continue;
      const existingHtml = await loadSpaceHtml(scope, spaceId(candidate.agentId, slug));
      if (existingHtml === html) continue;
      const record = await registerSpace(scope, {
        slug,
        agentId: candidate.agentId,
        agentName: candidate.agentName,
        sourcePath: `spaces/${slug}.${isMiniAppContent(html) ? 'json' : 'html'}`,
        html,
        threadId: candidate.threadId,
      });
      if (record && existingHtml) updatedIds.push(record.id);
    } catch {
      // One unreadable delivery must not blank the space list.
    }
  }
  return { registry: await loadSpaceRegistry(scope), updatedIds };
}

/**
 * Register a space the moment its creation task is dispatched, so the
 * space list shows it as 创建中 while the expert works. Delivery
 * (registerSpace) replaces the placeholder; failure marks it failed.
 */
export async function registerCreatingSpace(
  scope: string,
  input: {
    agentId: string;
    agentName: string;
    threadId?: string;
    title: string;
    requestText: string;
  },
): Promise<SpaceRecord> {
  const slug = `pending-${Date.now().toString(36)}`;
  const record: SpaceRecord = {
    id: spaceId(input.agentId, slug),
    slug,
    title: input.title,
    agentId: input.agentId,
    agentName: input.agentName,
    sourcePath: '',
    updatedAt: Date.now(),
    threadId: input.threadId,
    status: 'creating',
    requestText: input.requestText.slice(0, 500),
  };
  const registry = upsertSpace(await loadSpaceRegistry(scope), record);
  await writeDataCache(scope, REGISTRY_KEY, registry);
  return record;
}

/** Mark a placeholder failed (task ended without delivery); retryable. */
export async function markSpaceFailed(scope: string, id: string): Promise<void> {
  const registry = (await loadSpaceRegistry(scope)).map(item =>
    item.id === id && item.status === 'creating'
      ? { ...item, status: 'failed' as const, updatedAt: Date.now() }
      : item,
  );
  await writeDataCache(scope, REGISTRY_KEY, registry);
}

/** Retry a failed placeholder: back to 创建中 for the re-dispatched task. */
export async function markSpaceCreating(scope: string, id: string): Promise<void> {
  const registry = (await loadSpaceRegistry(scope)).map(item =>
    item.id === id && item.status === 'failed'
      ? { ...item, status: 'creating' as const, updatedAt: Date.now() }
      : item,
  );
  await writeDataCache(scope, REGISTRY_KEY, registry);
}

/** Remember the open so the list can order recent-first (alpha.56). */
export async function touchSpaceOpened(scope: string, id: string): Promise<void> {
  const registry = (await loadSpaceRegistry(scope)).map(item =>
    item.id === id ? { ...item, lastOpenedAt: Date.now() } : item,
  );
  await writeDataCache(scope, REGISTRY_KEY, registry);
}

/** Pin/unpin a space at the top of the list (alpha.56). */
export async function setSpacePinned(
  scope: string,
  id: string,
  pinned: boolean,
): Promise<SpaceRecord[]> {
  const registry = (await loadSpaceRegistry(scope)).map(item =>
    item.id === id ? { ...item, pinned: pinned || undefined } : item,
  );
  await writeDataCache(scope, REGISTRY_KEY, registry);
  return registry;
}
