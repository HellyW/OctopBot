/**
 * Local semantic embeddings — the only place the OctopSemanticEmbedding
 * native module is touched.
 *
 * iOS 17+ supplies NLContextualEmbedding (system model, zero bundle size);
 * every other target, older builds, and devices whose model assets have
 * not downloaded yet return null and routing falls back to keywords plus
 * the classifier. Vectors are cached in memory by text fingerprint so
 * expert profiles embed once per app session, not once per message; the
 * message itself is the only fresh embedding on the send path.
 */
import { requireOptionalNativeModule } from 'expo-modules-core';

interface SemanticEmbeddingNativeModule {
  embed: (texts: string[], language: string) => Promise<string>;
}

const native = requireOptionalNativeModule<SemanticEmbeddingNativeModule>('OctopSemanticEmbedding');

/** Hard bound so a cold/slow model can never stall a send. */
export const SEMANTIC_EMBED_TIMEOUT_MS = 400;
const CACHE_LIMIT = 2_048;

const vectorCache = new Map<string, number[]>();
let unavailableUntil = 0;

export type EmbeddingLanguage = 'zh' | 'en';

/** CJK text uses the Chinese model; everything else the Latin one. */
export function embeddingLanguageFor(text: string): EmbeddingLanguage {
  return /[\u3400-\u9fff\uf900-\ufaff]/.test(text) ? 'zh' : 'en';
}

function fingerprint(language: EmbeddingLanguage, text: string): string {
  // FNV-1a over the text: cache identity only, never leaves the device.
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${language}:${text.length}:${(hash >>> 0).toString(36)}`;
}

function parseVectors(json: string, expected: number): number[][] | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed) || parsed.length !== expected) return null;
    const rows: number[][] = [];
    for (const row of parsed) {
      if (!Array.isArray(row) || row.length === 0) return null;
      const vector: number[] = [];
      for (const value of row) {
        if (typeof value !== 'number' || !Number.isFinite(value)) return null;
        vector.push(value);
      }
      rows.push(vector);
    }
    return rows;
  } catch {
    return null;
  }
}

/**
 * Embeds texts in one native batch. Returns one vector per text, or null
 * when semantic recall is unavailable (no module, assets pending, timeout,
 * malformed result) — callers must treat null as "route as before".
 */
export async function embedTexts(
  texts: readonly string[],
  language: EmbeddingLanguage,
  timeoutMs: number = SEMANTIC_EMBED_TIMEOUT_MS,
): Promise<number[][] | null> {
  if (!native || texts.length === 0 || Date.now() < unavailableUntil) {
    return null;
  }
  const keys = texts.map(text => fingerprint(language, text));
  const missing: { index: number; text: string }[] = [];
  const results = new Array<number[] | null>(texts.length).fill(null);
  keys.forEach((key, index) => {
    const cached = vectorCache.get(key);
    if (cached) {
      results[index] = cached;
    } else {
      missing.push({ index, text: texts[index].slice(0, 512) });
    }
  });
  if (missing.length > 0) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<null>(resolve => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    const fetched = await Promise.race([
      native
        .embed(
          missing.map(row => row.text),
          language,
        )
        .catch(() => ''),
      timeout,
    ]);
    if (timer !== null) clearTimeout(timer);
    const vectors = typeof fetched === 'string' ? parseVectors(fetched, missing.length) : null;
    if (!vectors) {
      // Assets may still be downloading; retry after a pause instead of
      // paying the bridge round-trip on every send.
      unavailableUntil = Date.now() + 60_000;
      return null;
    }
    missing.forEach((row, at) => {
      results[row.index] = vectors[at];
      if (vectorCache.size >= CACHE_LIMIT) {
        const oldest = vectorCache.keys().next().value;
        if (oldest !== undefined) vectorCache.delete(oldest);
      }
      vectorCache.set(keys[row.index], vectors[at]);
    });
  }
  return results.every(row => row !== null) ? results : null;
}

/**
 * Fire-and-forget warm-up: triggers the one-time system asset download and
 * pre-embeds expert profiles while the user is still reading/typing, so
 * the send path only embeds the message itself.
 */
export function warmSemanticEmbeddings(
  texts: readonly string[],
  language: EmbeddingLanguage,
): void {
  if (!native || texts.length === 0) return;
  void embedTexts(texts.slice(0, 128), language, 10_000).catch(() => undefined);
}
