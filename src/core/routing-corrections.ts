/**
 * Routing-correction learning — pure logic.
 *
 * When the user reassigns a main-chat message to a different expert (or
 * corrects the previous assignment), that choice is a labelled sample:
 * messages about the same topic should lean toward the expert the user
 * picked. This module owns the sample shape, keyword extraction, the
 * bounded boost a sample set may add to an expert's local routing score,
 * and tolerant (de)serialisation for the data cache.
 *
 * The boost is deliberately small and capped: a correction is evidence,
 * not a rule. It may break a near-tie toward the corrected expert, but it
 * must never overpower a clear remit match elsewhere （宁可兜底不要错分）.
 * Samples also age: weight halves every 90 days and expires past 180
 * ({@link correctionAgeWeight}), judged against an injectable `now`.
 * Callers add {@link correctionBoost} to the heuristic score, or consult
 * {@link bestCorrectionAgent} for a standalone signal. `main-chat.ts`
 * must not import this module (it is imported here for tokenisation);
 * integration belongs in the feature layer that owns both.
 */

import { distinctiveTokens, isStrongToken } from './main-chat';

/** One user correction: this topic belongs to this expert. */
export interface RoutingCorrection {
  id: string;
  /** Distinctive tokens of the corrected message, strongest first. */
  keywords: string[];
  agentId: string;
  agentName: string;
  /** Epoch ms the correction was made. */
  at: number;
}

/** Samples kept; older corrections drop off instead of accumulating. */
export const CORRECTION_LIMIT = 50;
/** Keywords stored per sample. */
export const CORRECTION_KEYWORD_LIMIT = 12;
/** Hard cap on the score boost corrections may add, however many hit. */
export const CORRECTION_BOOST_MAX = 0.35;
/** Minimum boost for {@link bestCorrectionAgent} to name an expert. */
export const CORRECTION_BOOST_MIN = 0.18;
/**
 * Sample ageing (alpha.33): a correction's weight halves every 90 days
 * of wall-clock age and expires outright past 180 days. Who owned a
 * topic half a year ago is stale evidence — remits, experts and the
 * user's own habits move on — so old samples fade instead of voting
 * forever at near-full strength.
 */
export const CORRECTION_HALF_LIFE_MS = 90 * 86_400_000;
/** Samples older than this (strictly) no longer count at all. */
export const CORRECTION_MAX_AGE_MS = 180 * 86_400_000;

/**
 * Filler beyond `GENERIC_TOKENS` in main-chat: request scaffolding and
 * English stopwords that survive bigram/word tokenisation but say
 * nothing about the topic. A correction sample keyed on these would
 * boost its expert for almost every later message.
 */
const STOP_TOKENS = new Set([
  '帮我看',
  '麻烦',
  '劳驾',
  '一下子',
  '能不能',
  '可不可以',
  '是不是',
  '有没有',
  '为什么',
  '怎么办',
  '怎么样',
  '什么样',
  '哪个',
  '哪些',
  '多少',
  '什么时候',
  '在哪里',
  '我要',
  '我想',
  '你能',
  '给我',
  '告诉',
  '知道',
  '觉得',
  '感觉',
  '东西',
  '事情',
  '情况',
  '时候',
  '现在',
  '今天',
  '明天',
  '昨天',
  '刚才',
  '刚刚',
  '已经',
  '还是',
  '还有',
  '或者',
  '但是',
  '因为',
  '所以',
  '如果',
  '然后',
  '就是',
  '不是',
  '没有',
  '不用',
  '不要',
  '不能',
  '可以',
  '应该',
  '可能',
  '需要',
  '问题',
  'the',
  'and',
  'for',
  'with',
  'this',
  'that',
  'please',
  'help',
  'what',
  'how',
  'when',
  'where',
  'which',
  'who',
  'why',
  'can',
  'could',
  'would',
  'should',
  'will',
  'just',
  'about',
  'into',
  'from',
  'have',
  'has',
  'had',
  'are',
  'was',
  'were',
  'been',
  'you',
  'your',
  'yours',
  'mine',
  'them',
  'they',
  'then',
  'than',
  'there',
  'here',
  'some',
  'any',
  'all',
  'not',
  'but',
  'get',
  'got',
  'make',
  'made',
  'using',
  'use',
  'used',
  'check',
  'look',
  'see',
  'show',
  'tell',
  'give',
  'find',
  'me',
  'my',
  'we',
  'us',
  'an',
  'in',
  'on',
  'of',
  'to',
  'is',
  'it',
  'be',
  'do',
  'does',
  'did',
]);

/**
 * Request scaffolding stripped before tokenising, longest first.
 * Removing the phrase (not just its bigrams) also breaks the CJK run,
 * so no cross-boundary noise bigrams （个存/警怎/么处） are minted —
 * those never hit again and only dilute the sample's hit ratio.
 */
const FILLER_PHRASES = [
  '帮我看看',
  '帮我看',
  '怎么处理',
  '可不可以',
  '能不能',
  '是不是',
  '有没有',
  '为什么',
  '怎么办',
  '怎么样',
  '麻烦你',
  '看一下',
  '查一下',
  '检查一下',
  '一下子',
  '帮我',
  '麻烦',
  '请问',
  '看看',
  '这个',
  '那个',
  '如何',
  '什么',
  '一下',
  '处理',
  '查看',
  '检查',
  '确认',
  '谢谢',
  '好的',
];

/**
 * Distinctive topic tokens of a corrected message, strongest first
 * (identifiers / real latin words, then longer tokens, then order of
 * appearance), stopwords and bare numbers removed, capped at
 * {@link CORRECTION_KEYWORD_LIMIT}. Same tokenisation as routing
 * scoring (`distinctiveTokens`), so a later message tokenised the same
 * way can actually hit these keywords.
 */
/**
 * Function characters: a CJK bigram containing one （我的/这个/不是/为了）
 * is grammar, not topic, however the surrounding words segment.
 */
const FUNCTION_CHARS = new Set('的了是我你他她它这那没不也又再被和与或而之其为以于怎么哪谁啥');

/**
 * Strips request-scaffolding phrases before tokenising. Shared with
 * the classification cache (`routing-cache.ts`), whose message
 * fingerprint must not change when only the scaffolding does — and
 * must not mint cross-boundary noise bigrams （我看/看这） from it.
 */
export function stripRoutingFillerPhrases(text: string): string {
  let cleaned = text;
  for (const phrase of FILLER_PHRASES) {
    cleaned = cleaned.split(phrase).join(' ');
  }
  return cleaned;
}

export function extractCorrectionKeywords(text: string): string[] {
  const cleaned = stripRoutingFillerPhrases(text);
  const lower = cleaned.toLowerCase();
  const ranked = [...distinctiveTokens(cleaned)]
    .filter(
      token =>
        !STOP_TOKENS.has(token) &&
        !/^\d+$/.test(token) &&
        // A lone CJK char is a fragment of a stripped phrase, not a topic.
        !(token.length === 1 && token >= '㐀' && token <= '鿿') &&
        !(
          token.length === 2 &&
          [...token].every(char => char >= '㐀' && char <= '鿿') &&
          [...token].some(char => FUNCTION_CHARS.has(char))
        ),
    )
    .map(token => ({ token, at: lower.indexOf(token) }))
    .sort(
      (a, b) =>
        Number(isStrongToken(b.token)) - Number(isStrongToken(a.token)) ||
        b.token.length - a.token.length ||
        a.at - b.at,
    );
  return ranked.slice(0, CORRECTION_KEYWORD_LIMIT).map(row => row.token);
}

/** FNV-1a, same family as the data-cache file-name hash. */
function hashText(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Identity of a sample for de-duplication: expert + keyword set. */
function correctionKey(correction: Pick<RoutingCorrection, 'agentId' | 'keywords'>): string {
  return `${correction.agentId}\n${[...correction.keywords].sort().join('\n')}`;
}

/**
 * Builds a correction sample from the corrected message. The id is
 * derived from expert + keywords + time, so re-recording the same
 * correction in the same millisecond is idempotent, while a later
 * repeat is a fresh (newer) sample that replaces the old one on merge.
 */
export function makeCorrection(
  text: string,
  agentId: string,
  agentName: string,
  now: number,
): RoutingCorrection {
  const keywords = extractCorrectionKeywords(text);
  return {
    id: `corr-${now}-${hashText(`${agentId}\n${keywords.join('\n')}`)}`,
    keywords,
    agentId,
    agentName: agentName.trim().slice(0, 60),
    at: now,
  };
}

/**
 * Age weight in [0, 1] of a sample made at `at`, judged at `now`:
 * 1 when fresh, halving every {@link CORRECTION_HALF_LIFE_MS}
 * (90 days → 0.5, 180 days → 0.25), and 0 once older than
 * {@link CORRECTION_MAX_AGE_MS} — expired samples are inert, however
 * many of them agree. A sample timestamped in the future (clock skew)
 * counts as fresh rather than vanishing.
 */
export function correctionAgeWeight(at: number, now: number): number {
  const ageMs = now - at;
  if (ageMs > CORRECTION_MAX_AGE_MS) {
    return 0;
  }
  return 0.5 ** (Math.max(0, ageMs) / CORRECTION_HALF_LIFE_MS);
}

/**
 * Score boost in [0, {@link CORRECTION_BOOST_MAX}] that past corrections
 * give `agentId` for `text`. Each of the expert's samples contributes
 * by the fraction of its keywords the message hits, weighted by
 * {@link correctionAgeWeight} at `now` (injectable for tests; the
 * wall clock by default, so stored samples genuinely fade and expire
 * in production); multiple samples combine with diminishing returns
 * (each next counts half), so repeating one correction cannot stack
 * past the cap and a single weak keyword overlap stays negligible.
 */
export function correctionBoost(
  corrections: readonly RoutingCorrection[],
  text: string,
  agentId: string,
  now: number = Date.now(),
): number {
  const mine = corrections.filter(
    correction =>
      correction.agentId === agentId &&
      correction.keywords.length > 0 &&
      correctionAgeWeight(correction.at, now) > 0,
  );
  if (mine.length === 0) {
    return 0;
  }
  const tokens = distinctiveTokens(text);
  if (tokens.size === 0) {
    return 0;
  }
  const lower = text.toLowerCase();
  const contributions = mine
    .map(correction => {
      const hits = correction.keywords.filter(
        keyword =>
          tokens.has(keyword) || (keyword.length >= 3 && lower.includes(keyword.toLowerCase())),
      ).length;
      if (hits === 0) {
        return 0;
      }
      const hitRatio = hits / correction.keywords.length;
      return CORRECTION_BOOST_MAX * hitRatio * correctionAgeWeight(correction.at, now);
    })
    .filter(value => value > 0)
    .sort((a, b) => b - a);
  let boost = 0;
  contributions.forEach((value, index) => {
    boost += value * 0.5 ** index;
  });
  return Math.min(CORRECTION_BOOST_MAX, boost);
}

/**
 * The expert past corrections most strongly point to for `text`, or null
 * when no expert's boost clears {@link CORRECTION_BOOST_MIN} — a weak or
 * ambiguous correction history must not name an expert on its own.
 * Ties go to the expert whose newest sample is most recent.
 */
export function bestCorrectionAgent(
  corrections: readonly RoutingCorrection[],
  text: string,
  now: number = Date.now(),
): { agentId: string; agentName: string; boost: number } | null {
  const byAgent = new Map<string, RoutingCorrection>();
  for (const correction of corrections) {
    if (correctionAgeWeight(correction.at, now) === 0) continue;
    const known = byAgent.get(correction.agentId);
    if (!known || correction.at > known.at) {
      byAgent.set(correction.agentId, correction);
    }
  }
  let best: { agentId: string; agentName: string; boost: number; at: number } | null = null;
  for (const latest of byAgent.values()) {
    const boost = correctionBoost(corrections, text, latest.agentId, now);
    if (
      boost >= CORRECTION_BOOST_MIN &&
      (!best || boost > best.boost || (boost === best.boost && latest.at > best.at))
    ) {
      best = { agentId: latest.agentId, agentName: latest.agentName, boost, at: latest.at };
    }
  }
  return best ? { agentId: best.agentId, agentName: best.agentName, boost: best.boost } : null;
}

/**
 * Canonical form: sanitised, de-duplicated (same expert + keyword set
 * keeps the newest), newest first, capped at {@link CORRECTION_LIMIT}.
 * Shared by merge/serialize/parse so every path stores the same shape.
 */
function canonicalize(corrections: readonly RoutingCorrection[]): RoutingCorrection[] {
  const byKey = new Map<string, RoutingCorrection>();
  for (const correction of corrections) {
    const key = correctionKey(correction);
    const known = byKey.get(key);
    if (!known || correction.at >= known.at) {
      byKey.set(key, correction);
    }
  }
  return [...byKey.values()].sort((a, b) => b.at - a.at).slice(0, CORRECTION_LIMIT);
}

/**
 * Merges new sample(s) into the stored set: a sample with the same
 * expert and keyword set replaces the older one (its recency refreshes
 * instead of stacking), everything else accumulates, newest first,
 * capped at {@link CORRECTION_LIMIT}.
 */
export function mergeCorrections(
  existing: readonly RoutingCorrection[],
  next: RoutingCorrection | readonly RoutingCorrection[],
): RoutingCorrection[] {
  return canonicalize([...existing, ...(Array.isArray(next) ? next : [next])]);
}

/** Serialises the canonical set for the data cache. */
export function serializeCorrections(corrections: readonly RoutingCorrection[]): string {
  return JSON.stringify(canonicalize(corrections));
}

function parseCorrectionRow(value: unknown): RoutingCorrection | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const row = value as Record<string, unknown>;
  if (
    typeof row.agentId !== 'string' ||
    !row.agentId.trim() ||
    typeof row.at !== 'number' ||
    !Number.isFinite(row.at) ||
    row.at <= 0 ||
    !Array.isArray(row.keywords)
  ) {
    return null;
  }
  const keywords = [
    ...new Set(
      row.keywords
        .filter((keyword): keyword is string => typeof keyword === 'string')
        .map(keyword => keyword.trim().toLowerCase().slice(0, 40))
        .filter(keyword => keyword.length > 0 && !STOP_TOKENS.has(keyword)),
    ),
  ].slice(0, CORRECTION_KEYWORD_LIMIT);
  if (keywords.length === 0) {
    return null;
  }
  const agentId = row.agentId.trim().slice(0, 120);
  return {
    id:
      typeof row.id === 'string' && row.id.trim()
        ? row.id.trim().slice(0, 120)
        : `corr-${row.at}-${hashText(`${agentId}\n${keywords.join('\n')}`)}`,
    keywords,
    agentId,
    agentName: typeof row.agentName === 'string' ? row.agentName.trim().slice(0, 60) : '',
    at: row.at,
  };
}

/**
 * Tolerant read of stored corrections: accepts the serialised string or
 * an already-parsed value (data-cache payloads arrive parsed). Anything
 * malformed drops out row by row; a wholly unusable value reads as no
 * corrections rather than failing routing.
 */
export function parseCorrections(raw: unknown): RoutingCorrection[] {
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
  const rows = value
    .map(parseCorrectionRow)
    .filter((row): row is RoutingCorrection => row !== null);
  return canonicalize(rows);
}
