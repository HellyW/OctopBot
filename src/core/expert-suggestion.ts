/**
 * New-expert suggestion gating — pure logic.
 *
 * When main-chat routing finds no existing expert that fits, the
 * classifier may propose a brand-new expert (`SuggestedExpert` in
 * `main-chat.ts`, emitted only on `no_match`). The caller then asks the
 * user: accept and the expert is created and given the current task;
 * decline and the task falls back to the default expert. This module
 * owns only the "is it worth asking at all" decision and the memory of
 * past declines, so the same domain is not re-offered shortly after the
 * user said no. It deliberately knows nothing about the popup, expert
 * creation, or name collisions with existing experts — the caller
 * handles those (the classifier already suppresses duplicate names).
 *
 * A decline is remembered by a normalised key (name core + remit
 * keywords, see {@link suggestionKey}). Because the classifier rewords
 * its proposal every time, cooldown matching is not exact-key only:
 * a proposal whose name core matches a declined one and whose remit
 * keywords substantially overlap — or whose remit keywords alone
 * substantially overlap under a different name — counts as the same
 * domain and stays suppressed for the cooldown. The thresholds are
 * conservative (see `sameDomainKey`): a shared generic word never
 * suppresses a genuinely different domain.
 */

/** How long a declined domain stays suppressed: 7 days. */
export const DECLINE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
/** Classifier confidence floor for bothering the user with a popup. */
export const SUGGESTION_MIN_CONFIDENCE = 0.6;
/** Messages shorter than this are one-off questions, not a new remit. */
export const SUGGESTION_MIN_MESSAGE_LENGTH = 8;
/** Declines kept; older ones drop off instead of accumulating. */
export const DECLINED_SUGGESTION_LIMIT = 20;

/** The part of a classifier proposal this module reasons about. */
export interface ExpertSuggestion {
  name: string;
  description: string;
}

/** One remembered "no thanks": which domain, shown as what, when. */
export interface DeclinedExpertSuggestion {
  /** Normalised identity from {@link suggestionKey}. */
  key: string;
  /** Name as proposed when declined (for display/debugging). */
  name: string;
  /** Epoch ms the user declined. */
  at: number;
}

export interface ShouldOfferNewExpertInput {
  suggested: ExpertSuggestion | null | undefined;
  /** Classifier confidence in [0, 1]; absent means "not reported". */
  confidence?: number | null;
  declined: readonly DeclinedExpertSuggestion[];
  now: number;
  message: string;
}

/**
 * Generic role words that say "this is an expert" without naming a
 * domain. Stripped from names so 税务顾问 / 税务专家 / Tax Expert share
 * one core. Latin words are dropped as whole tokens only, so a name
 * like "Robotics" never loses its tail to "bot".
 */
const LATIN_ROLE_WORDS = new Set([
  'expert',
  'advisor',
  'adviser',
  'assistant',
  'consultant',
  'specialist',
  'coach',
  'guru',
  'helper',
  'agent',
  'bot',
  'ai',
]);

/** CJK role suffixes, longest first; stripped while a core remains. */
const CJK_ROLE_SUFFIXES = [
  '咨询师',
  '规划师',
  '专家',
  '顾问',
  '助手',
  '助理',
  '老师',
  '师傅',
  '达人',
  '教练',
  '专员',
  '师',
  '员',
  '家',
];

/** CJK seniority prefixes that do not change the domain. */
const CJK_NAME_PREFIXES = ['专业', '资深', '高级'];

/**
 * Name core: NFKC + lowercase, punctuation/space removed, generic role
 * words stripped （税务顾问 → 税务， "Tax Expert" → tax). A name that is
 * nothing but a role word （专家） keeps its normalised form so the key
 * is never empty. The remainder must keep at least 2 characters, so
 * 律师 stays 律师 instead of collapsing to 律.
 */
function stripCjkRoles(core: string): string {
  let result = core;
  for (const prefix of CJK_NAME_PREFIXES) {
    if (result.startsWith(prefix) && result.length - prefix.length >= 2) {
      result = result.slice(prefix.length);
      break;
    }
  }
  let stripped = true;
  while (stripped) {
    stripped = false;
    for (const suffix of CJK_ROLE_SUFFIXES) {
      if (result.endsWith(suffix) && result.length - suffix.length >= 2) {
        result = result.slice(0, result.length - suffix.length);
        stripped = true;
        break;
      }
    }
  }
  return result;
}

function normalizeNameCore(name: string): string {
  const lowered = name.normalize('NFKC').toLowerCase();
  // Rebuild with latin role tokens removed: keep every non-latin
  // character, plus the surviving latin tokens in place, and drop all
  // spacing/punctuation.
  let rebuilt = '';
  let latinRun = '';
  const flushLatin = () => {
    if (latinRun && !LATIN_ROLE_WORDS.has(latinRun)) {
      rebuilt += latinRun;
    }
    latinRun = '';
  };
  for (const char of lowered) {
    if (/[a-z0-9]/.test(char)) {
      latinRun += char;
    } else {
      flushLatin();
      if (!/[\s\p{P}\p{S}]/u.test(char)) {
        rebuilt += char;
      }
    }
  }
  flushLatin();
  const core = stripCjkRoles(rebuilt);
  if (core && !CJK_ROLE_SUFFIXES.includes(core) && !CJK_NAME_PREFIXES.includes(core)) {
    return core;
  }
  // Nothing but role words survived （专家， "AI 助手", "Expert"): fall
  // back to the full normalised name so the key still identifies it —
  // "AI 助手" then reduces to ai instead of the generic 助手.
  return stripCjkRoles(lowered.replace(/[\s\p{P}\p{S}]+/gu, ''));
}

/** English filler/generic words that carry no domain signal. */
const LATIN_STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'about',
  'into',
  'from',
  'your',
  'you',
  'can',
  'will',
  'all',
  'any',
  'etc',
  'help',
  'helps',
  'helping',
  'provide',
  'provides',
  'providing',
  'advice',
  'advisory',
  'question',
  'questions',
  'expert',
  'assistant',
  'consultant',
  'specialist',
  'professional',
  'related',
  'service',
  'services',
  'support',
  'guidance',
  'information',
  'topic',
  'topics',
  'area',
  'areas',
  'field',
  'using',
  'use',
  'used',
]);

/**
 * Request scaffolding removed before CJK bigramming, longest first.
 * Removing the phrase also breaks the run, so no cross-boundary noise
 * bigrams （长个/理发 from 擅长个税/处理发票） are minted.
 */
const CJK_FILLER_PHRASES = [
  '专注于',
  '擅长于',
  '相关问题',
  '咨询服务',
  '擅长',
  '负责',
  '处理',
  '提供',
  '帮助',
  '解答',
  '回答',
  '咨询',
  '相关',
  '方面',
  '问题',
];

/** CJK bigrams that are grammar or boilerplate, not a domain. */
const CJK_STOP_BIGRAMS = new Set([
  '专业',
  '领域',
  '内容',
  '信息',
  '服务',
  '指导',
  '建议',
  '用户',
  '各种',
  '各类',
  '日常',
  '工作',
]);

/**
 * Function characters: a bigram containing one （我的/这个/不是） is
 * grammar, not topic. Kept narrow so real domain words that happen to
 * contain a preposition-like character （中医） survive.
 */
const CJK_FUNCTION_CHARS = new Set('的了是我你他她它这那没不也又再被和与或而之其为以于怎么哪谁啥');

/**
 * Remit keywords of a description: latin words (≥2 chars, stopwords
 * and bare numbers dropped) plus CJK bigrams (filler phrases removed
 * first, grammar/stop bigrams dropped; a lone CJK character stands
 * alone). Sorted for a deterministic key regardless of phrasing order.
 */
function descriptionKeywords(description: string): string[] {
  let cleaned = description.normalize('NFKC').toLowerCase().slice(0, 500);
  for (const phrase of CJK_FILLER_PHRASES) {
    cleaned = cleaned.split(phrase).join(' ');
  }
  const keywords = new Set<string>();
  for (const token of cleaned.split(/[^a-z0-9]+/)) {
    if (token.length >= 2 && !/^\d+$/.test(token) && !LATIN_STOP_WORDS.has(token)) {
      keywords.add(token);
    }
  }
  for (const run of cleaned.match(/[㐀-鿿]+/g) ?? []) {
    if (run.length === 1) {
      if (!CJK_FUNCTION_CHARS.has(run)) {
        keywords.add(run);
      }
      continue;
    }
    for (let i = 0; i + 1 < run.length; i += 1) {
      const bigram = run.slice(i, i + 2);
      if (
        !CJK_STOP_BIGRAMS.has(bigram) &&
        !CJK_FUNCTION_CHARS.has(bigram[0] ?? '') &&
        !CJK_FUNCTION_CHARS.has(bigram[1] ?? '')
      ) {
        keywords.add(bigram);
      }
    }
  }
  return [...keywords].sort();
}

/**
 * Normalised identity of a proposal: `nameCore|keyword keyword …`.
 * Trivial variants — case, spacing, punctuation, keyword order, role
 * suffix （顾问 vs 专家） — map to the same key. Semantic rewording
 * produces a different key; {@link shouldOfferNewExpert} additionally
 * treats substantially overlapping keys as the same domain.
 */
export function suggestionKey(suggested: ExpertSuggestion): string {
  const nameCore = normalizeNameCore(suggested.name);
  return `${nameCore}|${descriptionKeywords(suggested.description).join(' ')}`;
}

interface ParsedKey {
  nameCore: string;
  keywords: Set<string>;
}

/** Splits a key this module minted; foreign keys parse as name-only. */
function parseKey(key: string): ParsedKey {
  const separator = key.indexOf('|');
  if (separator < 0) {
    return { nameCore: key, keywords: new Set() };
  }
  const rest = key.slice(separator + 1);
  return {
    nameCore: key.slice(0, separator),
    keywords: new Set(rest ? rest.split(' ').filter(Boolean) : []),
  };
}

/**
 * Same-domain test between two keys. Exact equality always counts.
 * Otherwise: same name core plus at least half of the smaller remit
 * shared (an empty remit on either side lets the name decide alone),
 * or — under different names — at least two shared remit keywords
 * covering at least half of the smaller remit. One shared word never
 * suppresses a different-named domain.
 */
function sameDomainKey(a: string, b: string): boolean {
  if (a === b) {
    return true;
  }
  const left = parseKey(a);
  const right = parseKey(b);
  const shared = [...left.keywords].filter(keyword => right.keywords.has(keyword)).length;
  const smaller = Math.min(left.keywords.size, right.keywords.size);
  if (left.nameCore !== '' && left.nameCore === right.nameCore) {
    return smaller === 0 || (shared >= 1 && shared / smaller >= 0.5);
  }
  return shared >= 2 && smaller > 0 && shared / smaller >= 0.5;
}

function isUsableDecline(row: DeclinedExpertSuggestion): boolean {
  return (
    typeof row.key === 'string' &&
    row.key.trim().length > 0 &&
    typeof row.at === 'number' &&
    Number.isFinite(row.at) &&
    row.at > 0
  );
}

/**
 * Canonical form: usable rows only, de-duplicated by exact key (newest
 * wins), newest first, capped at {@link DECLINED_SUGGESTION_LIMIT}.
 * Expiry is applied by the caller that knows `now`, not here.
 */
function canonicalize(declined: readonly DeclinedExpertSuggestion[]): DeclinedExpertSuggestion[] {
  const byKey = new Map<string, DeclinedExpertSuggestion>();
  for (const row of declined) {
    if (!isUsableDecline(row)) {
      continue;
    }
    const clean: DeclinedExpertSuggestion = {
      key: row.key.trim().slice(0, 1024),
      name: typeof row.name === 'string' ? row.name.trim().slice(0, 60) : '',
      at: row.at,
    };
    const known = byKey.get(clean.key);
    if (!known || clean.at >= known.at) {
      byKey.set(clean.key, clean);
    }
  }
  return [...byKey.values()].sort((a, b) => b.at - a.at).slice(0, DECLINED_SUGGESTION_LIMIT);
}

/** Existing expert remit for duplicate comparison (alpha.49). */
export interface ExistingExpertRemit { name: string; description?: string | null }

/**
 * True when a proposal duplicates an existing expert's remit: same
 * name core, or remit keywords substantially overlapping (same
 * same-domain test as decline cooldown). Suggesting a near-copy only
 * fragments routing, so the caller suppresses the popup and the
 * existing expert (or context fallback) takes the task.
 */
export function suggestionDuplicatesExisting(
  suggested: ExpertSuggestion,
  existing: readonly ExistingExpertRemit[],
): boolean {
  if (!suggested.name.trim()) return false;
  const key = suggestionKey(suggested);
  return existing.some(row => {
    if (!row.name.trim()) return false;
    if (normalizeNameCore(row.name) === normalizeNameCore(suggested.name)) return true;
    return sameDomainKey(key, suggestionKey({ name: row.name, description: row.description ?? '' }));
  });
}

/**
 * Whether to pop the "create this expert?" prompt for a proposal.
 *
 * All gates must pass: a proposal with non-blank name and description;
 * confidence, when reported, finite and ≥ {@link SUGGESTION_MIN_CONFIDENCE}
 * (absent confidence does not block — the classifier already chose to
 * propose); a message of at least {@link SUGGESTION_MIN_MESSAGE_LENGTH}
 * characters after trimming (short one-off questions never spawn an
 * expert); and no decline of the same domain within
 * {@link DECLINE_COOLDOWN_MS} (a decline exactly one cooldown old has
 * expired; a future-dated decline still suppresses, clock skew should
 * not resurrect a prompt the user just refused). Name collisions with
 * existing experts are the caller's check, not this module's.
 */
export function shouldOfferNewExpert(input: ShouldOfferNewExpertInput): boolean {
  const { suggested, confidence, declined, now, message } = input;
  if (!suggested || !suggested.name.trim() || !suggested.description.trim()) {
    return false;
  }
  if (
    confidence != null &&
    (!Number.isFinite(confidence) || confidence < SUGGESTION_MIN_CONFIDENCE)
  ) {
    return false;
  }
  if (!Number.isFinite(now)) {
    return false;
  }
  if ([...message.trim()].length < SUGGESTION_MIN_MESSAGE_LENGTH) {
    return false;
  }
  const key = suggestionKey(suggested);
  return !declined.some(
    row =>
      isUsableDecline(row) &&
      now - row.at < DECLINE_COOLDOWN_MS &&
      sameDomainKey(key, row.key.trim()),
  );
}

/**
 * Records a decline and returns the new stored set: expired entries
 * (one cooldown old or more) drop out, any earlier decline of the same
 * domain is replaced so the cooldown restarts from this refusal, and
 * the set stays de-duplicated, newest first, capped at
 * {@link DECLINED_SUGGESTION_LIMIT}. A blank name records nothing (the
 * pruned set is still returned). The input array is not mutated.
 */
export function recordDecline(
  declined: readonly DeclinedExpertSuggestion[],
  suggested: ExpertSuggestion,
  now: number,
): DeclinedExpertSuggestion[] {
  if (!Number.isFinite(now) || now <= 0) {
    // No trustworthy clock: keep the stored set as-is rather than
    // expiring everything against a garbage timestamp.
    return canonicalize(declined);
  }
  const fresh = canonicalize(declined).filter(row => now - row.at < DECLINE_COOLDOWN_MS);
  if (!suggested.name.trim()) {
    return fresh;
  }
  const key = suggestionKey(suggested);
  const kept = fresh.filter(row => !sameDomainKey(key, row.key));
  return canonicalize([{ key, name: suggested.name.trim().slice(0, 60), at: now }, ...kept]);
}

/** Serialises the canonical set for storage. */
export function serializeDeclinedSuggestions(
  declined: readonly DeclinedExpertSuggestion[],
): string {
  return JSON.stringify(canonicalize(declined));
}

/**
 * Tolerant read of stored declines: accepts the serialised string or
 * an already-parsed value (data-cache payloads arrive parsed).
 * Anything malformed drops out row by row — a missing display name
 * reads as '' rather than losing the cooldown — and a wholly unusable
 * value reads as no declines instead of failing routing.
 */
export function parseDeclinedSuggestions(raw: unknown): DeclinedExpertSuggestion[] {
  let value = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) {
      return [];
    }
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) {
    return [];
  }
  const rows: DeclinedExpertSuggestion[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) {
      continue;
    }
    const row = entry as Record<string, unknown>;
    if (
      typeof row.key !== 'string' ||
      !row.key.trim() ||
      typeof row.at !== 'number' ||
      !Number.isFinite(row.at) ||
      row.at <= 0
    ) {
      continue;
    }
    rows.push({
      key: row.key.trim().slice(0, 1024),
      name: typeof row.name === 'string' ? row.name.trim().slice(0, 60) : '',
      at: row.at,
    });
  }
  return canonicalize(rows);
}
