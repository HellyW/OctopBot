/**
 * Dedicated space workspace (client side): registry, HTML cache and
 * per-space state are three separate data-cache entries, so updating a
 * space's HTML never touches its state. Scope is server+account.
 */
import {
  parseSpaceRegistry,
  spaceId,
  titleFromHtml,
  upsertSpace,
  validateSpaceHtml,
  SPACE_HTML_MAX_BYTES,
  type SpaceRecord,
} from '@/core/spaces';
import { readDataCache, writeDataCache } from '@/platform/data-cache';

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
  const record: SpaceRecord = {
    id,
    slug: input.slug,
    title: titleFromHtml(input.html, input.slug),
    agentId: input.agentId,
    agentName: input.agentName,
    sourcePath: input.sourcePath,
    updatedAt: Date.now(),
    issues: validateSpaceHtml(input.html).map(issue => issue.code),
    threadId: input.threadId,
  };
  await writeDataCache(scope, htmlKey(id), input.html);
  const registry = upsertSpace(await loadSpaceRegistry(scope), record);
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
