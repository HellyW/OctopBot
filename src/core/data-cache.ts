/**
 * Pure logic for the stale-while-revalidate data cache: every entry is an
 * envelope with a save timestamp, entries expire, and the store prunes to a
 * bounded size so a long-lived install cannot grow without limit. Storage
 * itself lives in src/platform/data-cache.ts.
 */

export interface CacheEnvelope<T> {
  v: 1;
  savedAt: number;
  data: T;
}

/** Entries older than this are treated as absent (a week of offline use). */
export const CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Total budget for cached payloads across every screen. */
export const CACHE_MAX_BYTES = 8 * 1024 * 1024;
/** Hard cap on entry count, whichever bound hits first. */
export const CACHE_MAX_ENTRIES = 120;

export function encodeCacheEntry<T>(data: T, now: number): string {
  const envelope: CacheEnvelope<T> = { v: 1, savedAt: now, data };
  return JSON.stringify(envelope);
}

/** Parse an envelope; null for corrupt, foreign or expired content. */
export function decodeCacheEntry<T>(raw: string | null, now: number): CacheEnvelope<T> | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<CacheEnvelope<T>>;
    if (parsed.v !== 1 || typeof parsed.savedAt !== 'number' || !('data' in parsed)) {
      return null;
    }
    if (now - parsed.savedAt > CACHE_MAX_AGE_MS || parsed.savedAt > now + 60_000) {
      return null;
    }
    return parsed as CacheEnvelope<T>;
  } catch {
    return null;
  }
}

/**
 * Stable, filesystem-safe cache file name for a scope+key pair. The scope
 * carries server + account identity, so it is hashed (FNV-1a, two seeds)
 * rather than written to disk in plain text.
 */
export function cacheFileName(scope: string, key: string): string {
  const input = `${scope}\n${key}`;
  const hash = (seed: number) => {
    let h = seed;
    for (let i = 0; i < input.length; i += 1) {
      h ^= input.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  };
  return `${hash(0x811c9dc5)}${hash(0x01000193)}.json`;
}

export interface CacheIndexEntry {
  name: string;
  bytes: number;
  savedAt: number;
}

/**
 * Which entries to delete so the store fits its bounds: expired first,
 * then oldest until count and byte budgets hold. The entry just written
 * (`keep`) is never pruned.
 */
export function planCachePrune(entries: CacheIndexEntry[], now: number, keep?: string): string[] {
  const sorted = [...entries].sort((a, b) => a.savedAt - b.savedAt);
  const doomed = new Set<string>();
  for (const entry of sorted) {
    if (entry.name !== keep && now - entry.savedAt > CACHE_MAX_AGE_MS) {
      doomed.add(entry.name);
    }
  }
  let remaining = sorted.filter(entry => !doomed.has(entry.name));
  let bytes = remaining.reduce((sum, entry) => sum + entry.bytes, 0);
  for (const entry of remaining) {
    if (remaining.length <= CACHE_MAX_ENTRIES && bytes <= CACHE_MAX_BYTES) {
      break;
    }
    if (entry.name === keep) {
      continue;
    }
    doomed.add(entry.name);
    bytes -= entry.bytes;
    remaining = remaining.filter(item => item.name !== entry.name);
  }
  return [...doomed];
}

/** Scope string isolating one account on one server. */
export function cacheScope(baseUrl: string | null, userId: string | null): string | null {
  if (!baseUrl || !userId) {
    return null;
  }
  return `${baseUrl}\n${userId}`;
}
