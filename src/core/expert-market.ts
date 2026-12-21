/**
 * Expert-market reuse (alpha.55) — pure logic.
 *
 * Before main chat asks the user to create a brand-new expert, it
 * looks for a ready-made one to reuse: the Octop expert market
 * (`GET /api/experts/hub?q&scene`, octop.cloud / SkillHub) first, then
 * the bundled expert library (`GET /api/experts`). A strong remit
 * match is installed directly (`POST /api/experts/hub/{slug}/install`
 * or `POST /api/agents/from-expert/{expert_id}`) without asking; no
 * match falls back to the original suggest-and-ask flow.
 *
 * Server item shapes vary by version, so parsing is tolerant: slug /
 * id / expert_id, name / label / title (plain or {zh,en}), and
 * description / summary / scene text are all accepted; rows without
 * an installable id or a name drop out.
 */
import { suggestionKey, type ExpertSuggestion } from './expert-suggestion';

export type ExpertMarketSource = 'hub' | 'bundled';

export interface ExpertMarketItem {
  /** Install handle: hub slug or bundled expert_id. */
  installId: string;
  name: string;
  description: string;
  source: ExpertMarketSource;
}

export interface ExpertMarketMatch {
  item: ExpertMarketItem;
  /** Remit similarity in [0, 1]; 1 = same name core. */
  score: number;
}

/** Minimum remit similarity for a silent direct install. */
export const MARKET_MATCH_MIN_SCORE = 0.5;

function textOf(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    for (const key of ['zh', 'en', 'label_zh', 'label_en', 'name', 'label', 'title']) {
      const text = textOf(row[key]);
      if (text) return text;
    }
  }
  return '';
}

function parseItem(raw: unknown, source: ExpertMarketSource): ExpertMarketItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const installId =
    textOf(row.slug) || textOf(row.expert_id) || textOf(row.id) || textOf(row.key);
  const name =
    textOf(row.name) || textOf(row.label) || textOf(row.title) || textOf(row.summary);
  if (!installId || !name) return null;
  const description =
    textOf(row.description) ||
    textOf(row.desc) ||
    textOf(row.summary) ||
    textOf(row.scene) ||
    textOf(row.category);
  const tags = Array.isArray(row.tags) ? row.tags.map(textOf).filter(Boolean).join(' ') : '';
  return {
    installId,
    name,
    description: [description, tags].filter(Boolean).join(' '),
    source,
  };
}

/** Tolerant read of a hub/library payload: array, or {items|experts|data}. */
export function parseExpertMarketItems(
  raw: unknown,
  source: ExpertMarketSource,
): ExpertMarketItem[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? ((raw as Record<string, unknown>).items ??
        (raw as Record<string, unknown>).experts ??
        (raw as Record<string, unknown>).data)
      : null;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const items: ExpertMarketItem[] = [];
  for (const entry of list) {
    const item = parseItem(entry, source);
    if (item && !seen.has(item.installId)) {
      seen.add(item.installId);
      items.push(item);
    }
  }
  return items;
}

function keyParts(suggestion: ExpertSuggestion): { core: string; keywords: Set<string> } {
  const key = suggestionKey(suggestion);
  const separator = key.indexOf('|');
  const rest = separator >= 0 ? key.slice(separator + 1) : '';
  return {
    core: separator >= 0 ? key.slice(0, separator) : key,
    keywords: new Set(rest ? rest.split(' ').filter(Boolean) : []),
  };
}

/**
 * Remit similarity between the classifier's proposal and a market
 * item. Same name core scores 1. Otherwise keyword overlap of the
 * smaller remit, requiring at least two shared keywords so one
 * generic word never triggers a silent install.
 */
export function marketMatchScore(
  suggested: ExpertSuggestion,
  item: ExpertMarketItem,
): number {
  const left = keyParts(suggested);
  const right = keyParts({ name: item.name, description: item.description });
  if (left.core && left.core === right.core) return 1;
  const shared = [...left.keywords].filter(keyword => right.keywords.has(keyword)).length;
  const smaller = Math.min(left.keywords.size, right.keywords.size);
  if (shared < 2 || smaller === 0) return 0;
  return shared / smaller;
}

/**
 * Best reusable market expert for a proposal, or null. Hub items win
 * ties over bundled ones (market first); below
 * {@link MARKET_MATCH_MIN_SCORE} nothing is installed silently.
 */
export function findExpertMarketMatch(
  suggested: ExpertSuggestion,
  items: readonly ExpertMarketItem[],
): ExpertMarketMatch | null {
  let best: ExpertMarketMatch | null = null;
  for (const item of items) {
    const score = marketMatchScore(suggested, item);
    if (score < MARKET_MATCH_MIN_SCORE) continue;
    if (
      !best ||
      score > best.score ||
      (score === best.score && item.source === 'hub' && best.item.source !== 'hub')
    ) {
      best = { item, score };
    }
  }
  return best;
}

/** One recorded silent install, kept so the source stays auditable. */
export interface ExpertMarketInstallRecord {
  installId: string;
  name: string;
  source: ExpertMarketSource;
  /** Proposal name that triggered the reuse. */
  suggestedName: string;
  at: number;
}

export function parseMarketInstallRecords(raw: unknown): ExpertMarketInstallRecord[] {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value.filter(
    (row): row is ExpertMarketInstallRecord =>
      !!row &&
      typeof row === 'object' &&
      typeof (row as ExpertMarketInstallRecord).installId === 'string' &&
      typeof (row as ExpertMarketInstallRecord).name === 'string' &&
      typeof (row as ExpertMarketInstallRecord).at === 'number',
  );
}

export function appendMarketInstallRecord(
  records: readonly ExpertMarketInstallRecord[],
  record: ExpertMarketInstallRecord,
): ExpertMarketInstallRecord[] {
  return [record, ...records].slice(0, 50);
}
