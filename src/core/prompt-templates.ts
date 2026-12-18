/**
 * Prompt templates — reusable composer text the user saves once and recalls
 * by typing `/` at the start of the composer. Pure logic, storage-agnostic
 * (same shape as drafts): the store keeps templates in memory and hands a
 * serialized snapshot to an injected `save`.
 */

export const MAX_TEMPLATES = 50;
export const MAX_TEMPLATE_TITLE_CHARS = 60;
export const MAX_TEMPLATE_BODY_CHARS = 4000;

export interface PromptTemplate {
  id: string;
  title: string;
  body: string;
  updatedAt: number;
}

function isTemplate(value: unknown): value is PromptTemplate {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as PromptTemplate).id === 'string' &&
    typeof (value as PromptTemplate).title === 'string' &&
    typeof (value as PromptTemplate).body === 'string' &&
    typeof (value as PromptTemplate).updatedAt === 'number'
  );
}

function clean(template: PromptTemplate): PromptTemplate | null {
  const title = template.title.trim().slice(0, MAX_TEMPLATE_TITLE_CHARS);
  const body = template.body.slice(0, MAX_TEMPLATE_BODY_CHARS);
  if (!template.id || !title || body.trim().length === 0) {
    return null;
  }
  return { id: template.id, title, body, updatedAt: template.updatedAt };
}

/** Newest first, deduped by id, capped; garbage entries are dropped. */
export function normalizeTemplates(list: readonly PromptTemplate[]): PromptTemplate[] {
  const byId = new Map<string, PromptTemplate>();
  for (const entry of list) {
    const cleaned = clean(entry);
    if (cleaned && !byId.has(cleaned.id)) {
      byId.set(cleaned.id, cleaned);
    }
  }
  return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_TEMPLATES);
}

export function parseTemplates(raw: string | null): PromptTemplate[] {
  if (!raw) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return normalizeTemplates(parsed.filter(isTemplate));
  } catch {
    return [];
  }
}

export function serializeTemplates(list: readonly PromptTemplate[]): string {
  return JSON.stringify(normalizeTemplates(list));
}

/**
 * The slash query in the composer, or null when the field is not a template
 * recall. Only a leading `/` followed by one word (no spaces/newlines) counts,
 * so ordinary text starting with a path or a fraction never opens the library.
 */
export function slashQuery(text: string): string | null {
  const match = /^\/(\S*)$/.exec(text);
  return match ? match[1] : null;
}

/** Templates matching a slash query (title or body, case-insensitive). */
export function filterTemplates(list: readonly PromptTemplate[], query: string): PromptTemplate[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [...list];
  }
  return list.filter(
    template =>
      template.title.toLowerCase().includes(needle) || template.body.toLowerCase().includes(needle),
  );
}

export interface TemplatePersistence {
  load: () => Promise<string | null>;
  save: (raw: string) => Promise<void>;
}

export interface TemplateStore {
  list(): PromptTemplate[];
  /** Create (no id) or update; returns the stored template, null if invalid. */
  upsert(input: { id?: string; title: string; body: string }): PromptTemplate | null;
  remove(id: string): void;
  attach(persistence: TemplatePersistence): Promise<void>;
  subscribe(listener: () => void): () => void;
}

export function createTemplateStore(
  now: () => number = Date.now,
  makeId: () => string = () => `tpl-${now()}-${Math.random().toString(36).slice(2, 8)}`,
): TemplateStore {
  let templates: PromptTemplate[] = [];
  let persistence: TemplatePersistence | null = null;
  let hydration: Promise<void> | null = null;
  // Edits made before storage answered win over the stored copy.
  let editedBeforeHydration = false;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) {
      listener();
    }
  };
  const persist = () => {
    if (persistence) {
      void persistence.save(serializeTemplates(templates)).catch(() => undefined);
    }
  };
  const commit = (next: PromptTemplate[]) => {
    templates = normalizeTemplates(next);
    if (!hydration) {
      editedBeforeHydration = true;
    }
    emit();
    persist();
  };

  return {
    list: () => templates,
    upsert: input => {
      const existing = input.id ? templates.find(t => t.id === input.id) : undefined;
      const candidate = clean({
        id: existing?.id ?? makeId(),
        title: input.title,
        body: input.body,
        updatedAt: now(),
      });
      if (!candidate) {
        return null;
      }
      commit([candidate, ...templates.filter(t => t.id !== candidate.id)]);
      return candidate;
    },
    remove: id => {
      if (templates.some(t => t.id === id)) {
        commit(templates.filter(t => t.id !== id));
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
        if (!editedBeforeHydration) {
          templates = parseTemplates(raw);
          emit();
        } else {
          persist();
        }
      })();
      return hydration;
    },
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
