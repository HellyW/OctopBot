/**
 * Composer drafts — unsent text kept per conversation so leaving a thread
 * (or restarting the app) does not lose what the user was typing.
 *
 * Pure logic, storage-agnostic: the store keeps drafts in memory and hands a
 * serialized snapshot to an injected `save` after a short debounce. Entries
 * are capped by count (least recently edited dropped first) and by length.
 */

/** Drafts kept at once; the least recently edited fall off first. */
export const MAX_DRAFTS = 30;
/** Longest draft kept, in UTF-16 code units — far above a chat message. */
export const MAX_DRAFT_CHARS = 4000;
/** Upper bound on the serialized snapshot handed to `save`. */
export const MAX_PERSISTED_CHARS = 32_000;
/** Typing pauses this long before the snapshot is written. */
export const SAVE_DEBOUNCE_MS = 600;

/** Thread slot of the chat home composer (a conversation not yet created). */
export const HOME_DRAFT_THREAD = 'home';

export interface DraftScope {
  /** Normalized server base URL. */
  server: string;
  userId: string;
  /** Omitted for the home composer, which outlives an expert switch. */
  agentId?: string;
  threadId: string;
}

/** One string key per conversation; the separator cannot occur in a URL host. */
export function draftKey(scope: DraftScope): string {
  return [scope.server, scope.userId, scope.agentId ?? '', scope.threadId].join('\n');
}

export function homeDraftKey(server: string, userId: string): string {
  return draftKey({ server, userId, threadId: HOME_DRAFT_THREAD });
}

/**
 * What the composer field does when its draft key changes under it (a
 * conversation switch reusing the screen, a thread id arriving after
 * mount): keep-and-file a seed that arrived before the key existed, swap
 * to the new conversation's stored draft, or leave the field alone.
 */
export type DraftSwitch =
  | { kind: 'keep-and-file'; text: string }
  | { kind: 'swap'; text: string }
  | { kind: 'keep' };

export function resolveDraftSwitch(
  previousKey: string | undefined,
  nextKey: string | undefined,
  fieldText: string,
  storedDraft: string,
): DraftSwitch {
  if (previousKey === nextKey || !nextKey) {
    return { kind: 'keep' };
  }
  if (!previousKey && fieldText.trim().length > 0) {
    return { kind: 'keep-and-file', text: fieldText };
  }
  return { kind: 'swap', text: storedDraft };
}

interface DraftEntry {
  text: string;
  updatedAt: number;
}

type DraftMap = Map<string, DraftEntry>;

function isEntry(value: unknown): value is DraftEntry {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as DraftEntry).text === 'string' &&
    typeof (value as DraftEntry).updatedAt === 'number'
  );
}

/** Newest first, capped by count and length; garbage entries are dropped. */
function trimEntries(entries: [string, DraftEntry][]): [string, DraftEntry][] {
  return entries
    .filter(([, entry]) => entry.text.trim().length > 0)
    .map(([key, entry]): [string, DraftEntry] => [
      key,
      { text: entry.text.slice(0, MAX_DRAFT_CHARS), updatedAt: entry.updatedAt },
    ])
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, MAX_DRAFTS);
}

export function parseDrafts(raw: string | null): DraftMap {
  if (!raw) {
    return new Map();
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return new Map();
    }
    const entries = Object.entries(parsed as Record<string, unknown>).filter(
      (pair): pair is [string, DraftEntry] => isEntry(pair[1]),
    );
    return new Map(trimEntries(entries));
  } catch {
    return new Map();
  }
}

/**
 * Snapshot for persistence: newest drafts first, oldest dropped until the
 * JSON fits `MAX_PERSISTED_CHARS`. Memory keeps them until the next restart.
 */
export function serializeDrafts(drafts: DraftMap): string {
  const kept = trimEntries([...drafts.entries()]);
  for (;;) {
    const json = JSON.stringify(Object.fromEntries(kept));
    if (json.length <= MAX_PERSISTED_CHARS || kept.length === 0) {
      return json;
    }
    kept.pop();
  }
}

export interface DraftPersistence {
  load: () => Promise<string | null>;
  save: (raw: string) => Promise<void>;
}

export interface DraftStore {
  get(key: string): string;
  /** Empty or whitespace-only text removes the draft. */
  set(key: string, text: string): void;
  clear(key: string): void;
  /** Attach storage once; loaded drafts never overwrite newer in-memory edits. */
  attach(persistence: DraftPersistence): Promise<void>;
  /** Resolves once storage is attached and the stored drafts were read. */
  whenHydrated(): Promise<void>;
  hydrated(): boolean;
  /** Write a pending snapshot now (e.g. when the app goes to the background). */
  flush(): Promise<void>;
}

export function createDraftStore(now: () => number = Date.now): DraftStore {
  const drafts: DraftMap = new Map();
  let persistence: DraftPersistence | null = null;
  let isHydrated = false;
  let hydration: Promise<void> | null = null;
  let resolveHydration: (() => void) | null = null;
  const hydratedSignal = new Promise<void>(resolve => {
    resolveHydration = resolve;
  });
  let timer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;
  // Keys edited before storage answered — their stored copy is stale.
  const touched = new Set<string>();

  const write = async () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!dirty || !persistence || !isHydrated) {
      return;
    }
    dirty = false;
    try {
      await persistence.save(serializeDrafts(drafts));
    } catch {
      // Storage unavailable: drafts still live in memory for this session.
    }
  };

  const schedule = (key: string) => {
    dirty = true;
    if (!isHydrated) {
      touched.add(key);
    }
    if (!persistence || !isHydrated) {
      return;
    }
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      void write();
    }, SAVE_DEBOUNCE_MS);
  };

  const markHydrated = () => {
    isHydrated = true;
    resolveHydration?.();
  };

  return {
    get: key => drafts.get(key)?.text ?? '',
    set: (key, text) => {
      const current = drafts.get(key)?.text ?? '';
      const next = text.slice(0, MAX_DRAFT_CHARS);
      if (next.trim().length === 0) {
        if (drafts.delete(key) || !isHydrated) {
          schedule(key);
        }
        return;
      }
      if (next === current) {
        return;
      }
      drafts.delete(key);
      drafts.set(key, { text: next, updatedAt: now() });
      // Count cap: drop the least recently edited.
      while (drafts.size > MAX_DRAFTS) {
        let oldestKey: string | null = null;
        let oldest = Infinity;
        for (const [k, entry] of drafts) {
          if (entry.updatedAt < oldest) {
            oldest = entry.updatedAt;
            oldestKey = k;
          }
        }
        if (oldestKey === null) {
          break;
        }
        drafts.delete(oldestKey);
      }
      schedule(key);
    },
    clear: key => {
      // Before hydration the stored copy may still hold this key: record it.
      if (drafts.delete(key) || !isHydrated) {
        schedule(key);
      }
    },
    attach: store => {
      if (hydration) {
        return hydration;
      }
      persistence = store;
      hydration = (async () => {
        let raw: string | null = null;
        try {
          raw = await store.load();
        } catch {
          // Unreadable storage behaves like an empty one.
        }
        // Text typed (or a draft cleared) before storage answered wins.
        const merged = trimEntries([
          ...[...parseDrafts(raw)].filter(([key]) => !touched.has(key)),
          ...drafts,
        ]);
        drafts.clear();
        for (const [key, entry] of merged) {
          drafts.set(key, entry);
        }
        touched.clear();
        markHydrated();
        if (dirty) {
          void write();
        }
      })();
      return hydration;
    },
    whenHydrated: () => hydratedSignal,
    hydrated: () => isHydrated,
    flush: write,
  };
}
