/**
 * Fork extension (alpha.32): routing strategy — pure logic layer.
 *
 * Upstream Octop has no main-chat routing at all; everything here is a
 * fork-only client concern, kept in one pure-TypeScript module so the
 * feature layer can wire it in (or drop it) without touching upstream
 * shapes. Nothing here mutates server expert definitions: learned
 * profile keywords and feedback stats are client-side evidence only.
 *
 * Pieces, in cascade order:
 * 1. {@link cascadeRouteDecision} — keyword fast path. Only an obvious
 *    remit hit skips the semantic/classifier stages; anything less
 *    returns null and the caller continues down the cascade
 *    (context → expert-first semantic/classifier → suggest-new-expert
 *    or most-similar-context fallback, per alpha.31).
 * 2. {@link calibrateConfidence} — shrinks a router's self-reported
 *    confidence toward the expert's observed feedback accuracy.
 * 3. {@link learnedProfileKeywords} / {@link buildExpertProfile} —
 *    expert remit evidence learned from actual conversations, merged
 *    under user-configured text (config > conversation > name).
 * 4. Capability awareness — a message that plainly needs a device/web/
 *    code/files capability leans toward experts whose profile claims
 *    it. Bonus only, never a penalty: absence of a keyword in a short
 *    profile is not evidence the expert cannot do it.
 * 5. Feedback stats — right/wrong/reassign tallies per expert, the raw
 *    material for calibration and remit-adjustment hints.
 *
 * Expert-first throughout (alpha.31): expert scores come from remit
 * text only, never from thread text, so a similar old conversation
 * under the wrong expert cannot steal a task. Thread reuse is chosen
 * afterwards, inside the winning expert only.
 */

import {
  distinctiveTokens,
  GENERIC_TOKENS,
  isStrongToken,
  pickSimilarThread,
  scoreHeuristicExperts,
  threadEvidenceScore,
  type HeuristicExpertScore,
  type MainChatRouteDecision,
  type RouteCandidateExpert,
} from './main-chat';
import { clampThresholds, type CascadeThresholds } from './routing-shadow';

// ---------------------------------------------------------------------------
// 4. Capability awareness (defined first: the cascade consumes the bonus)
// ---------------------------------------------------------------------------

/**
 * Coarse capability tags a message can need and an expert can claim.
 * Deliberately restrained: only capabilities that change which expert
 * should own a message, not a full device-tool taxonomy.
 */
export type CapabilityTag =
  | 'device-calendar'
  | 'device-phone'
  | 'device-location'
  | 'device-clipboard'
  | 'device-health'
  | 'device-reminders'
  | 'device-contacts'
  | 'device-sms'
  | 'web'
  | 'code'
  | 'files'
  | 'spaces';

/** All tags, in stable report order. */
export const CAPABILITY_TAGS: readonly CapabilityTag[] = [
  'device-calendar',
  'device-phone',
  'device-location',
  'device-clipboard',
  'device-health',
  'device-reminders',
  'device-contacts',
  'device-sms',
  'web',
  'code',
  'files',
  'spaces',
];

/**
 * Message-side patterns. Conservative by design: an explicit action
 * phrase must appear. Bare nouns do not count — 「电话号码是多少」 is a
 * lookup, not a call; 「这段代码什么意思」 is a question any expert can
 * answer, not a coding task; 「最新版本」 is not a web search.
 */
const NEEDED_PATTERNS: Record<CapabilityTag, RegExp> = {
  'device-calendar':
    /(建|创建|新建|添加|加|安排|排)(一个|个)?(日程|日历事件|会议日程)|查(一下)?(我)?(的)?(日程|日历)|(明天|今天|后天|本周|这周|下周)(有什么|的)?(日程|安排)|add (an? )?(event|calendar)|create (an? )?(event|calendar)|schedule (an? )?(meeting|event)|what'?s on my calendar|check my (calendar|schedule)/i,
  'device-phone':
    /打(个)?电话(给|到)?|拨打|拨号|给.{1,12}打电话|\bcall\s+\S|\bdial\s+\S|phone call/i,
  'device-location':
    /(我|现在我|我现在)(在哪|在哪里|的位置)|我的(当前)?位置|定位(一下)?我|where am i|my (current )?location/i,
  'device-clipboard': /剪贴板|clipboard/i,
  'device-health':
    /步数|心率|睡眠数据|健康数据|血氧|运动记录|steps today|today'?s steps|heart rate|sleep data|health data/i,
  'device-reminders':
    /提醒我|设(一个|个)?提醒|创建提醒|加(一个|个)?提醒|remind me|set (a )?reminder|create (a )?reminder/i,
  'device-contacts':
    /通讯录|联系人(列表|信息|电话)?|查(一下)?.{0,12}的联系方式|find (the )?contact|look up .{0,24}in (my )?contacts|contact (list|info)/i,
  'device-sms': /发(送)?(一条|条)?短信|短信给|send (a )?(text|sms)|text message to/i,
  web: /联网(查|搜|搜索)?|上网(查|搜|搜索)|网上(查|搜|搜索)|查(一下)?最新|最新(新闻|消息|资讯|动态)|search (the )?web|search online|look (it )?up online|latest news/i,
  code: /写(一段|个)?代码|查\s?bug|修(复)?\s?bug|调试代码|代码报错|编程实现|write (the )?code|fix (the |this )?bug|debug (the |this )?code/i,
  files:
    /(打开|读取|读|查|找|查看)(一下)?(这个|那个|我的)?文件|文件(内容|在哪)|read (the |this )?file|open (the |this )?file|find (the |my )?file/i,
  // Space-building asks: an explicit build verb + page/tracker noun, or
  // naming a space outright. 「空间还有多少」 (storage) must not match.
  spaces:
    /(做|建|创建|生成|开发|写)(一个|个)?[^，。]{0,12}(空间|打卡页|仪表盘|追踪器|计划表|记账页|计算器页|交互页|小应用|小工具页)|空间(页面|应用)|make (a |an )?[^.]{0,24}(tracker|dashboard|planner) (space|page|app)|build (a |an )?space/i,
};

/**
 * Profile-side patterns. Broader than the message side: an expert
 * profile is a remit claim, so the bare domain noun (「日历」「电话」)
 * is enough to say the expert covers it. Latin words are bounded so
 * "decode" does not claim `code` and "profile" does not claim `files`.
 */
const EXPERT_PATTERNS: Record<CapabilityTag, RegExp> = {
  'device-calendar': /日历|日程|\bcalendar\b|\bschedule\b/i,
  'device-phone': /电话|拨号|\bphone\b|\bcall(s|ing)?\b/i,
  'device-location': /定位|位置|\blocation\b|\bgps\b/i,
  'device-clipboard': /剪贴板|\bclipboard\b/i,
  'device-health': /健康|步数|心率|睡眠|\bhealth\b|\bfitness\b/i,
  'device-reminders': /提醒|\breminders?\b/i,
  'device-contacts': /通讯录|联系人|\bcontacts?\b/i,
  'device-sms': /短信|\bsms\b|text messages?/i,
  web: /联网|上网|新闻|资讯|搜索|\bweb\b|\binternet\b|\bsearch\b/i,
  code: /代码|编程|程序员|\bbug\b|\bcode\b|\bcoding\b|\bdeveloper\b/i,
  files: /文件|文档|\bfiles?\b|\bdocuments?\b/i,
  spaces:
    /空间|仪表盘|打卡|追踪器|前端|界面|\bspaces?\b|\bdashboard\b|\btracker\b|\bhtml\b|\bui\b/i,
};

/** Capabilities a message plainly needs, in {@link CAPABILITY_TAGS} order. */
export function neededCapabilities(message: string): CapabilityTag[] {
  if (!message.trim()) return [];
  return CAPABILITY_TAGS.filter(tag => NEEDED_PATTERNS[tag].test(message));
}

/**
 * Capabilities an expert's profile claims, inferred from name,
 * description, capabilities and topics (never from thread text —
 * expert-first: what the expert is *for*, not what it once discussed).
 */
export function expertCapabilities(expert: RouteCandidateExpert): CapabilityTag[] {
  const text = [
    expert.name,
    expert.description ?? '',
    ...(expert.capabilities ?? []),
    ...(expert.topics ?? []),
  ].join(' ');
  if (!text.trim()) return [];
  return CAPABILITY_TAGS.filter(tag => EXPERT_PATTERNS[tag].test(text));
}

/** Score added per needed capability the expert claims. */
export const CAPABILITY_BONUS_PER_TAG = 0.12;
/** Hard cap however many capabilities hit: a lean, not a takeover. */
export const CAPABILITY_BONUS_MAX = 0.25;

/**
 * Capability lean for one expert: +{@link CAPABILITY_BONUS_PER_TAG} per
 * needed capability the expert claims, capped at
 * {@link CAPABILITY_BONUS_MAX}. Never negative — a profile that simply
 * does not mention a capability must not be punished for it.
 */
export function capabilityBonus(message: string, expert: RouteCandidateExpert): number {
  return capabilityBonusFor(neededCapabilities(message), expert);
}

/** {@link capabilityBonus} with the message side already computed. */
function capabilityBonusFor(
  needed: readonly CapabilityTag[],
  expert: RouteCandidateExpert,
): number {
  if (needed.length === 0) return 0;
  const claimed = new Set(expertCapabilities(expert));
  const hits = needed.filter(tag => claimed.has(tag)).length;
  return Math.min(CAPABILITY_BONUS_MAX, hits * CAPABILITY_BONUS_PER_TAG);
}

// ---------------------------------------------------------------------------
// 1. Cascade fast path (keyword layer)
// ---------------------------------------------------------------------------

/**
 * Fast-path bars. The heuristic *fallback* bar (heuristicRoute) is
 * score >= 0.42 with margin >= 0.15 — that only decides who answers
 * when the classifier already failed. Skipping the classifier entirely
 * is a much stronger claim, so the cascade demands roughly double:
 * score >= 0.85, margin >= 0.35, at least two distinctive matched
 * remit words. (confidentHeuristicRoute is stricter still — 1.15 /
 * 0.45 / 3 words — but it also demands a reusable thread; the cascade
 * does not, because a clear remit hit in a fresh conversation is
 * exactly the common case worth fast-pathing.)
 *
 * Naming the expert outright is the one explicit signal that may
 * relax the bar: score >= 0.7 with a clear margin, even on a single
 * matched word (the name itself).
 */
export const CASCADE_MIN_SCORE = 0.85;
export const CASCADE_MIN_MARGIN = 0.35;
export const CASCADE_MIN_MATCHED = 2;
export const CASCADE_NAMED_MIN_SCORE = 0.7;
export const CASCADE_NAMED_MIN_MARGIN = 0.15;

/**
 * Inverted keyword index over expert remit text (name / description /
 * capabilities / topics — never thread text, expert-first). Built once
 * per roster change and reused per message, it lets the cascade
 * coarse-filter a large roster to the plausible experts before the
 * precise heuristic scoring, instead of tokenising the message
 * against every profile row of every expert.
 */
export interface ExpertKeywordIndex {
  /** Distinctive remit token -> agentIds claiming it. */
  postings: ReadonlyMap<string, readonly string[]>;
  /** Distinctive remit token -> how many experts claim it (IDF input). */
  documentFrequency: ReadonlyMap<string, number>;
  /** agentId -> its distinctive remit tokens. */
  expertTokens: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * agentId -> per-row remit token sets for precise scoring without
   * re-tokenising the message against every row (the long-message
   * bottleneck in scoreHeuristicExperts). Optional so a hand-built
   * index still works; precise scoring then falls back to
   * scoreHeuristicExperts.
   */
  expertRows?: ReadonlyMap<string, IndexedExpertRows>;
  /** Roster size the index was built from; stale indexes are ignored. */
  size: number;
}

/** Per-row remit token sets, mirroring scoreHeuristicExperts' inputs. */
export interface IndexedExpertRows {
  nameTokens: ReadonlySet<string>;
  /** Description + capability rows (non-empty), as scored. */
  profileRows: readonly ReadonlySet<string>[];
  /** Joined topics token set, or null when the expert has no topics. */
  topicTokens: ReadonlySet<string> | null;
}

/** Builds the {@link ExpertKeywordIndex} for a roster. */
export function buildExpertKeywordIndex(
  candidates: readonly RouteCandidateExpert[],
): ExpertKeywordIndex {
  const postings = new Map<string, string[]>();
  const expertTokens = new Map<string, ReadonlySet<string>>();
  const expertRows = new Map<string, IndexedExpertRows>();
  for (const expert of candidates) {
    const nameTokens = distinctiveTokens(expert.name);
    const profileRows = [expert.description ?? '', ...(expert.capabilities ?? [])]
      .filter(Boolean)
      .map(row => distinctiveTokens(row));
    const topicTokens = expert.topics?.length ? distinctiveTokens(expert.topics.join(' ')) : null;
    expertRows.set(expert.agentId, { nameTokens, profileRows, topicTokens });
    // Union of the row sets equals tokenising the joined remit text:
    // rows join on spaces, so no token ever spans a row boundary.
    const tokens = new Set<string>(nameTokens);
    for (const row of profileRows) for (const token of row) tokens.add(token);
    if (topicTokens) for (const token of topicTokens) tokens.add(token);
    expertTokens.set(expert.agentId, tokens);
    for (const token of tokens) {
      const list = postings.get(token);
      if (list) list.push(expert.agentId);
      else postings.set(token, [expert.agentId]);
    }
  }
  const documentFrequency = new Map<string, number>();
  for (const [token, agentIds] of postings) {
    documentFrequency.set(token, agentIds.length);
  }
  return { postings, documentFrequency, expertTokens, expertRows, size: candidates.length };
}

/** Rosters larger than this coarse-filter through the keyword index. */
export const CASCADE_COARSE_MIN_CANDIDATES = 16;
/** Experts kept by the coarse filter for precise scoring. */
export const CASCADE_COARSE_LIMIT = 12;

/** Options for {@link cascadeRouteDecision}. */
export interface CascadeRouteOptions {
  /**
   * Prebuilt index for this exact roster (see
   * {@link buildExpertKeywordIndex}); ignored when its size or agent
   * ids do not match `candidates`. Without one, large rosters build
   * a throwaway index per call — still cheaper than precise-scoring
   * every expert against a long message.
   */
  index?: ExpertKeywordIndex | null;
  /** Coarse-filter keep count; defaults to {@link CASCADE_COARSE_LIMIT}. */
  coarseLimit?: number;
  /**
   * Measured-performance score adjustments by agentId (alpha.41, see
   * {@link performanceWeights}): repeatedly corrected experts are
   * demoted inside cascade scoring, proven ones lean in.
   */
  performanceWeights?: Readonly<Record<string, number>>;
  /**
   * Shadow-tuned cascade bars (alpha.48): runner-up margins + user
   * verdicts nudge the obvious-hit bars within hard bounds; clamped
   * here so no stored state can widen/narrow them past safety.
   */
  thresholds?: CascadeThresholds | null;
  /** Recent-context text for joint thread scoring (alpha.52). */
  contextText?: string;
}

/**
 * Unique-token bonus exactly as scoreHeuristicExperts computes it,
 * parameterised by document frequency. Precise-scoring a coarse
 * subset would otherwise inflate the bonus (a token looks unique
 * inside the subset while half the roster claims it), so subset
 * scores are corrected back to full-roster IDF with this.
 */
function uniqueTokenBonus(matched: readonly string[], df: (token: string) => number): number {
  return Math.min(
    0.36,
    matched
      .filter(token => df(token) <= 1)
      .reduce((sum, token) => sum + (isStrongToken(token) ? 0.16 : 0.11), 0),
  );
}

/**
 * Precise heuristic scores for a subset of the roster.
 *
 * Threads are stripped before scoring: the expert score never reads
 * thread text (expert-first), yet scoreHeuristicExperts still scores
 * every thread of every expert it is handed — with long summaries
 * that is the real bottleneck, and it buys nothing here. Thread
 * evidence is computed afterwards, for the winner only. Stripping is
 * exact: profile/topic/unique/name components are unchanged.
 *
 * When `index` is given and the subset is not the whole roster, the
 * unique-token bonus is corrected from subset IDF to full-roster IDF
 * (see {@link uniqueTokenBonus}), so subset scores are identical to
 * full-roster scores.
 */
/**
 * Precise scores from the index alone: the scoreHeuristicExperts
 * formula mirrored over pre-tokenised rows, with the message
 * tokenised exactly once. scoreHeuristicExperts re-tokenises the
 * message for every profile row of every expert (similarity +
 * coverage each), which is what made a 100-expert roster with a long
 * context message cost >200ms; here each row is a set intersection
 * against the one message token set. Equivalence with the small-
 * roster path is pinned by tests comparing both on the same roster.
 * If the heuristic formula in main-chat.ts changes, mirror it here.
 */
function indexedPreciseScores(
  message: string,
  messageTokens: ReadonlySet<string>,
  subset: readonly RouteCandidateExpert[],
  needed: readonly CapabilityTag[],
  index: ExpertKeywordIndex,
  weights?: Readonly<Record<string, number>>,
): HeuristicExpertScore[] {
  const lowered = message.toLowerCase();
  const sharedCount = (row: ReadonlySet<string>): { shared: number; strong: boolean } => {
    let shared = 0;
    let strong = false;
    for (const token of row) {
      if (messageTokens.has(token)) {
        shared += 1;
        if (isStrongToken(token)) strong = true;
      }
    }
    return { shared, strong };
  };
  // textSimilarity / messageCoverage over token sets (main-chat.ts).
  const similarity = (row: ReadonlySet<string>): number => {
    if (row.size === 0 || messageTokens.size === 0) return 0;
    return sharedCount(row).shared / Math.sqrt(messageTokens.size * row.size);
  };
  const coverage = (row: ReadonlySet<string>): number => {
    if (messageTokens.size === 0) return 0;
    const { shared, strong } = sharedCount(row);
    if (shared < 2 && !(shared === 1 && strong)) return 0;
    return Math.min(1, shared / messageTokens.size);
  };
  return subset
    .map(expert => {
      const rows = index.expertRows?.get(expert.agentId);
      const tokens = index.expertTokens.get(expert.agentId) ?? new Set<string>();
      const matched = [...tokens]
        .filter(token => messageTokens.has(token))
        .sort((a, b) => Number(isStrongToken(b)) - Number(isStrongToken(a)) || b.length - a.length);
      const profileScore = rows
        ? Math.max(
            similarity(rows.nameTokens) * 0.9,
            ...rows.profileRows.map(row => Math.max(similarity(row), coverage(row) * 0.85)),
          )
        : 0;
      const topicScore = rows?.topicTokens
        ? Math.max(similarity(rows.topicTokens), coverage(rows.topicTokens) * 0.8)
        : 0;
      const uniqueBonus = uniqueTokenBonus(
        matched,
        token => index.documentFrequency.get(token) ?? 0,
      );
      const name = expert.name.trim().toLowerCase();
      const nameMention =
        name.length >= 2 && lowered.includes(name)
          ? 0.55
          : matched.some(token => isStrongToken(token) && name.includes(token))
            ? 0.35
            : 0;
      return {
        expert,
        score:
          profileScore * 1.15 +
          topicScore * 0.6 +
          uniqueBonus * 1.4 +
          nameMention +
          capabilityBonusFor(needed, expert) +
          (weights?.[expert.agentId] ?? 0),
        matched,
        bestThreadScore: 0,
      };
    })
    .sort((a, b) => b.score - a.score);
}

function preciseScores(
  message: string,
  messageTokens: ReadonlySet<string>,
  subset: readonly RouteCandidateExpert[],
  needed: readonly CapabilityTag[],
  index: ExpertKeywordIndex | null,
  rosterSize: number,
  weights?: Readonly<Record<string, number>>,
): HeuristicExpertScore[] {
  if (index?.expertRows) {
    return indexedPreciseScores(message, messageTokens, subset, needed, index, weights);
  }
  const stripped = subset.map(expert => ({ ...expert, threads: [] }));
  const byId = new Map(subset.map(expert => [expert.agentId, expert]));
  const correctIdf = index !== null && subset.length < rosterSize;
  const subsetDf = new Map<string, number>();
  if (correctIdf && index) {
    for (const expert of subset) {
      for (const token of index.expertTokens.get(expert.agentId) ?? []) {
        subsetDf.set(token, (subsetDf.get(token) ?? 0) + 1);
      }
    }
  }
  return scoreHeuristicExperts(message, stripped)
    .map(row => {
      const expert = byId.get(row.expert.agentId) ?? row.expert;
      let score = row.score + capabilityBonusFor(needed, expert) + (weights?.[expert.agentId] ?? 0);
      if (correctIdf && index) {
        const full = uniqueTokenBonus(
          row.matched,
          token => index.documentFrequency.get(token) ?? 0,
        );
        const local = uniqueTokenBonus(row.matched, token => subsetDf.get(token) ?? 0);
        score += (full - local) * 1.4;
      }
      return { ...row, expert, score };
    })
    .sort((a, b) => b.score - a.score);
}

/**
 * Keyword fast path of the routing cascade. Returns a decision only
 * when the local remit evidence is obvious; otherwise null and the
 * caller continues to semantic recall / the classifier. The default
 * expert never wins here — it is the fallback anyway, and returning
 * it would suppress the classifier's suggest-a-new-expert judgement.
 *
 * Score = heuristic remit score + capability bonus. Thread reuse is
 * optional (pickSimilarThread inside the winner only); a fresh
 * conversation with the right expert is a perfectly good fast path.
 *
 * Performance: the heuristic expert score only ever scans short
 * profile text, but precise scoring re-tokenises the message against
 * every profile row, so cost grows with roster x message length.
 * Rosters over {@link CASCADE_COARSE_MIN_CANDIDATES} therefore
 * coarse-filter through the inverted index first: experts are ranked
 * by a provable upper bound on their precise score and only the top
 * {@link CASCADE_COARSE_LIMIT} (plus the default and any explicitly
 * named expert) are precise-scored. The bound makes the filter exact,
 * not approximate: if a dropped expert could still change the
 * outcome (its bound beats the winner, or eats the margin), the
 * dropped experts are precise-scored too and the decision is made on
 * full information. The fast path is taken only when it provably
 * cannot differ from full scoring.
 */
export function cascadeRouteDecision(
  message: string,
  candidates: RouteCandidateExpert[],
  defaultAgentId: string,
  options?: CascadeRouteOptions,
): MainChatRouteDecision | null {
  if (!message.trim() || candidates.length === 0) return null;
  const messageTokens = distinctiveTokens(message);
  if (messageTokens.size === 0) return null;
  const needed = neededCapabilities(message);

  // Explicit naming, whitespace-insensitive ("NAS 管家" ~ "NAS管家").
  const squash = (value: string) => value.toLowerCase().replace(/\s+/g, '');
  const squashedMessage = squash(message);
  const isNamed = (expert: RouteCandidateExpert): boolean => {
    const name = squash(expert.name.trim());
    return name.length >= 2 && squashedMessage.includes(name);
  };

  const bars = clampThresholds(options?.thresholds ?? undefined);
  const passes = (best: HeuristicExpertScore | undefined, runnerScore: number): boolean => {
    if (!best || best.expert.agentId === defaultAgentId) return false;
    const margin = best.score - runnerScore;
    const obvious =
      best.score >= bars.minScore &&
      margin >= bars.minMargin &&
      best.matched.length >= CASCADE_MIN_MATCHED;
    const namedHit =
      isNamed(best.expert) &&
      best.score >= CASCADE_NAMED_MIN_SCORE &&
      margin >= CASCADE_NAMED_MIN_MARGIN &&
      best.matched.length >= 1;
    return obvious || namedHit;
  };

  const weights = options?.performanceWeights;
  let ranked: HeuristicExpertScore[];
  let runnerScore: number;
  if (candidates.length <= CASCADE_COARSE_MIN_CANDIDATES) {
    ranked = preciseScores(
      message,
      messageTokens,
      candidates,
      needed,
      null,
      candidates.length,
      weights,
    );
    runnerScore = ranked[1]?.score ?? 0;
  } else {
    const supplied = options?.index;
    const index =
      supplied &&
      supplied.size === candidates.length &&
      candidates.every(expert => supplied.expertTokens.has(expert.agentId))
        ? supplied
        : buildExpertKeywordIndex(candidates);

    // Coarse pass over the inverted index: matched-token counts per
    // expert, from postings only — experts sharing no token with the
    // message are never touched beyond their score bound below.
    const matchedById = new Map<string, string[]>();
    for (const token of messageTokens) {
      for (const agentId of index.postings.get(token) ?? []) {
        const list = matchedById.get(agentId);
        if (list) list.push(token);
        else matchedById.set(agentId, [token]);
      }
    }
    // Upper bound on an expert's precise score given m matched tokens
    // out of |M| message tokens: profile and topic components are
    // each <= sqrt(m/|M|) (cosine/coverage against any row), weighted
    // 1.15 + 0.6; unique bonus <= 1.4 * min(0.36, 0.16m); a strong
    // matched token inside the name adds at most 0.35 (the 0.55
    // full-name mention only applies to named experts, force-kept
    // below); capability bonus <= its cap. Zero-overlap experts are
    // bounded by the capability cap alone (<= 0.25).
    const capabilityBound = Math.min(
      CAPABILITY_BONUS_MAX,
      needed.length * CAPABILITY_BONUS_PER_TAG,
    );
    const upperBound = (expert: RouteCandidateExpert): number => {
      const matched = matchedById.get(expert.agentId) ?? [];
      const m = matched.length;
      // Measured-performance lean (alpha.41) is part of the precise
      // score, so its positive part belongs in the bound too.
      const weightBound = Math.max(0, weights?.[expert.agentId] ?? 0);
      if (m === 0) return capabilityBound + weightBound;
      const name = expert.name.trim().toLowerCase();
      const nameBound = matched.some(token => isStrongToken(token) && name.includes(token))
        ? 0.35
        : 0;
      return (
        1.75 * Math.sqrt(m / messageTokens.size) +
        1.4 * Math.min(0.36, 0.16 * m) +
        nameBound +
        capabilityBound +
        weightBound
      );
    };

    const coarseLimit = Math.max(1, Math.floor(options?.coarseLimit ?? CASCADE_COARSE_LIMIT));
    const bounds = new Map(candidates.map(expert => [expert.agentId, upperBound(expert)]));
    const byBound = [...candidates].sort(
      (a, b) => (bounds.get(b.agentId) ?? 0) - (bounds.get(a.agentId) ?? 0),
    );
    const keptIds = new Set<string>(byBound.slice(0, coarseLimit).map(row => row.agentId));
    // The default is the margin reference and a named expert may win
    // on the relaxed bar; both are always precise-scored.
    keptIds.add(defaultAgentId);
    for (const expert of candidates) {
      if (isNamed(expert)) keptIds.add(expert.agentId);
    }
    const kept = candidates.filter(expert => keptIds.has(expert.agentId));
    const dropped = candidates.filter(expert => !keptIds.has(expert.agentId));
    const droppedBound = dropped.reduce(
      (max, expert) => Math.max(max, bounds.get(expert.agentId) ?? 0),
      0,
    );

    ranked = preciseScores(message, messageTokens, kept, needed, index, candidates.length, weights);
    const keptRunner = ranked[1]?.score ?? 0;
    // Exactness guard: score the dropped experts too when one could
    // still be the true winner, or could eat a margin the kept
    // scoring appeared to clear. Otherwise the dropped bound stands
    // in for the runner-up and the outcome provably matches full
    // scoring.
    const ambiguous =
      dropped.length > 0 &&
      (droppedBound > (ranked[0]?.score ?? 0) ||
        (passes(ranked[0], keptRunner) && !passes(ranked[0], Math.max(keptRunner, droppedBound))));
    if (ambiguous) {
      ranked = [
        ...ranked,
        ...preciseScores(
          message,
          messageTokens,
          dropped,
          needed,
          index,
          candidates.length,
          weights,
        ),
      ].sort((a, b) => b.score - a.score);
      runnerScore = ranked[1]?.score ?? 0;
    } else {
      runnerScore = Math.max(keptRunner, droppedBound);
    }
  }

  const best = ranked[0];
  if (!best || !passes(best, runnerScore)) return null;

  const similar = pickSimilarThread(
    message,
    best.expert.threads,
    undefined,
    undefined,
    options?.contextText ?? '',
  );
  const bestThreadScore = similar
    ? best.expert.threads.reduce(
        (max, thread) => Math.max(max, threadEvidenceScore(message, thread)),
        0,
      )
    : 0;
  // Linear map from score to confidence, capped at 0.95: a keyword
  // match is never near-certain, however many words overlap. The 0.85
  // bar lands at ~0.86, a named-only 0.7 at ~0.81.
  const confidence = Math.min(0.95, 0.6 + best.score * 0.3);
  const matchedText = best.matched.slice(0, 3).join('、');
  const named = isNamed(best.expert);
  return {
    agentId: best.expert.agentId,
    threadId: similar?.threadId ?? null,
    reason: named
      ? `本地快速匹配：已点名${best.expert.name}`
      : `本地快速匹配${best.expert.name}（${matchedText}）`,
    suggestedExpert: null,
    confidence,
    // pickSimilarThread already applied its own strict bar (evidence
    // threshold + margin + matched words), so a reuse it approved
    // carries at least the router thread-confidence floor.
    threadConfidence: similar ? Math.min(0.95, Math.max(0.7, 0.65 + bestThreadScore * 0.1)) : null,
    evidence: matchedText || best.expert.name,
    source: 'heuristic',
  };
}

// ---------------------------------------------------------------------------
// 5. Feedback stats (defined before calibration, which consumes them)
// ---------------------------------------------------------------------------

/** Right/wrong/reassign tallies for one expert. */
export interface ExpertFeedbackStats {
  agentId: string;
  agentName: string;
  /** User confirmed the assignment was right. */
  right: number;
  /** User marked the assignment wrong (without naming a replacement). */
  wrong: number;
  /** Messages routed here that the user moved to another expert. */
  reassignedFrom: number;
  /** Messages the user moved here from another expert. */
  reassignedTo: number;
  /** Epoch ms of the most recent feedback event. */
  lastAt: number;
}

/** All feedback tallies, keyed by agentId. */
export type RoutingFeedbackStats = Record<string, ExpertFeedbackStats>;

/** One user feedback event on a routing decision. */
export interface RouteFeedbackEvent {
  kind: 'right' | 'wrong' | 'reassign';
  agentId: string;
  agentName: string;
  /** Reassign target; required for `reassign` to count both sides. */
  toAgentId?: string;
  toAgentName?: string;
  /** Epoch ms of the event. */
  at: number;
}

function emptyStats(agentId: string, agentName: string): ExpertFeedbackStats {
  return {
    agentId,
    agentName: agentName || agentId,
    right: 0,
    wrong: 0,
    reassignedFrom: 0,
    reassignedTo: 0,
    lastAt: 0,
  };
}

function cloneStats(stats: RoutingFeedbackStats): RoutingFeedbackStats {
  const next: RoutingFeedbackStats = {};
  for (const [agentId, row] of Object.entries(stats)) {
    next[agentId] = { ...row };
  }
  return next;
}

/**
 * Folds one feedback event into the tallies, immutably: the input is
 * never mutated and every row in the result is a fresh object, so
 * callers may keep the old snapshot (e.g. for undo or diffing).
 * A reassign counts once on each side (`reassignedFrom` on the source,
 * `reassignedTo` on the target) and is *not* also counted as `wrong` —
 * judged totals add the three outcome kinds without double-counting.
 * Self-reassigns and events without an agentId are ignored.
 */
export function recordRouteFeedback(
  stats: RoutingFeedbackStats,
  event: RouteFeedbackEvent,
): RoutingFeedbackStats {
  const next = cloneStats(stats);
  const agentId = event.agentId?.trim();
  if (!agentId) return next;
  if (event.kind === 'reassign' && event.toAgentId?.trim() === agentId) return next;
  const at = Number.isFinite(event.at) && event.at > 0 ? event.at : 0;
  const touch = (id: string, name: string | undefined): ExpertFeedbackStats => {
    const row = next[id] ?? emptyStats(id, name?.trim() ?? '');
    if (name?.trim()) row.agentName = name.trim();
    row.lastAt = Math.max(row.lastAt, at);
    next[id] = row;
    return row;
  };
  const row = touch(agentId, event.agentName);
  if (event.kind === 'right') row.right += 1;
  else if (event.kind === 'wrong') row.wrong += 1;
  else {
    row.reassignedFrom += 1;
    const toAgentId = event.toAgentId?.trim();
    if (toAgentId) touch(toAgentId, event.toAgentName).reassignedTo += 1;
  }
  return next;
}

function sanitizeCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.min(1_000_000, Math.floor(value))
    : 0;
}

function sanitizeStatsRow(agentId: string, raw: unknown): ExpertFeedbackStats | null {
  if (!agentId.trim() || typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const name =
    typeof record.agentName === 'string' && record.agentName.trim()
      ? record.agentName.trim().slice(0, 60)
      : agentId;
  return {
    agentId,
    agentName: name,
    right: sanitizeCount(record.right),
    wrong: sanitizeCount(record.wrong),
    reassignedFrom: sanitizeCount(record.reassignedFrom),
    reassignedTo: sanitizeCount(record.reassignedTo),
    lastAt:
      typeof record.lastAt === 'number' && Number.isFinite(record.lastAt) && record.lastAt > 0
        ? record.lastAt
        : 0,
  };
}

/**
 * Tolerant read of stored feedback stats: accepts the serialized JSON
 * string, a parsed record keyed by agentId, or an array of rows.
 * Malformed rows drop out; counts are clamped to non-negative
 * integers. Anything unusable reads as no feedback yet ({}) rather
 * than throwing — losing tallies must never break routing.
 */
export function parseFeedbackStats(raw: unknown): RoutingFeedbackStats {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return {};
    try {
      data = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  const stats: RoutingFeedbackStats = {};
  if (Array.isArray(data)) {
    for (const item of data) {
      const id =
        typeof item === 'object' && item !== null
          ? (item as Record<string, unknown>).agentId
          : null;
      if (typeof id !== 'string') continue;
      const row = sanitizeStatsRow(id.trim(), item);
      if (row) stats[row.agentId] = row;
    }
    return stats;
  }
  if (typeof data !== 'object' || data === null) return {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    // The record key is authoritative; a row's own agentId is only a
    // fallback for hand-edited or partially migrated payloads.
    const row = sanitizeStatsRow(key.trim(), value);
    if (row) stats[row.agentId] = row;
  }
  return stats;
}

/** Deterministic serialization (keys sorted) for the data cache. */
export function serializeFeedbackStats(stats: RoutingFeedbackStats): string {
  const ordered: RoutingFeedbackStats = {};
  for (const agentId of Object.keys(stats).sort()) {
    ordered[agentId] = stats[agentId];
  }
  return JSON.stringify(ordered);
}

/** One expert's feedback row with derived rates, for display/hints. */
export interface FeedbackSummaryRow extends ExpertFeedbackStats {
  /** Outcomes judged: right + wrong + reassignedFrom. */
  judged: number;
  /** right / judged, or null when nothing has been judged yet. */
  rightRate: number | null;
  /** reassignedFrom / judged, or null when nothing judged yet. */
  reassignRate: number | null;
  /** {@link needsRemitHint} for this row, precomputed for display. */
  needsRemitHint: boolean;
}

/**
 * Feedback rows with derived rates, most-judged first (ties: more
 * reassignments away first, then name) — the experts with the most
 * evidence, and the most doubt, surface at the top.
 */
export function feedbackSummary(stats: RoutingFeedbackStats): FeedbackSummaryRow[] {
  return Object.values(stats)
    .map(row => {
      const judged = row.right + row.wrong + row.reassignedFrom;
      return {
        ...row,
        judged,
        rightRate: judged > 0 ? row.right / judged : null,
        reassignRate: judged > 0 ? row.reassignedFrom / judged : null,
        needsRemitHint: needsRemitHint(row),
      };
    })
    .sort(
      (a, b) =>
        b.judged - a.judged ||
        b.reassignedFrom - a.reassignedFrom ||
        a.agentName.localeCompare(b.agentName),
    );
}

/** Reassignments away needed before a remit hint may fire. */
export const REMIT_HINT_MIN_REASSIGNED = 3;
/** Reassign rate (of judged) needed before a remit hint may fire. */
export const REMIT_HINT_MIN_RATE = 0.4;

/**
 * Whether the evidence justifies suggesting the user adjust this
 * expert's remit: at least {@link REMIT_HINT_MIN_REASSIGNED} messages
 * moved away AND they are at least {@link REMIT_HINT_MIN_RATE} of all
 * judged outcomes. Both bars matter — 2-of-2 is an anecdote, and
 * 3-of-30 is routing working as intended. Accepts a raw stats row or
 * a summary row (its `judged` is reused when present).
 */
export function needsRemitHint(row: ExpertFeedbackStats & { judged?: number }): boolean {
  const judged = row.judged ?? row.right + row.wrong + row.reassignedFrom;
  if (judged <= 0 || row.reassignedFrom < REMIT_HINT_MIN_REASSIGNED) return false;
  return row.reassignedFrom / judged >= REMIT_HINT_MIN_RATE;
}

// ---------------------------------------------------------------------------
// 5b. Measured performance profile (alpha.41)
// ---------------------------------------------------------------------------

/**
 * An expert's measured track record, folded into its profile and into
 * cascade scoring: not just what the expert claims to cover, but how
 * often assignments to it actually stuck. `weight` is the score
 * adjustment — proven experts lean in slightly, repeatedly corrected
 * experts are demoted so a close rival (or the context expert) wins.
 */
export interface ExpertPerformance {
  /** Outcomes judged: right + wrong + reassignedFrom. */
  judged: number;
  /** Shrunk right rate (prior 0.5, weight 8), 0..1. */
  rightRate: number;
  /** Score adjustment, capped [{@link PERFORMANCE_WEIGHT_MIN}, {@link PERFORMANCE_WEIGHT_MAX}]. */
  weight: number;
}

/** Judged outcomes needed before performance moves any score. */
export const PERFORMANCE_MIN_JUDGED = 4;
export const PERFORMANCE_WEIGHT_MIN = -0.22;
export const PERFORMANCE_WEIGHT_MAX = 0.1;

/**
 * Measured performance from feedback tallies. Small samples shrink
 * toward 0.5 and below {@link PERFORMANCE_MIN_JUDGED} the weight is
 * exactly 0 — anecdotes do not demote anyone. Asymmetry is
 * deliberate: demotion (max -0.22) outweighs promotion (max +0.10),
 * because a wrong expert costs more than a missed lean.
 */
export function expertPerformance(stats?: ExpertFeedbackStats | null): ExpertPerformance {
  if (!stats) return { judged: 0, rightRate: 0.5, weight: 0 };
  const right = sanitizeCount(stats.right);
  const judged = right + sanitizeCount(stats.wrong) + sanitizeCount(stats.reassignedFrom);
  // Reassignments TO this expert are weak positive evidence (the user
  // chose it), counted at half weight in the rate only.
  const chosen = sanitizeCount(stats.reassignedTo) * 0.5;
  const rightRate = (right + chosen + 4) / (judged + chosen + 8);
  if (judged < PERFORMANCE_MIN_JUDGED) return { judged, rightRate, weight: 0 };
  const evidence = judged / (judged + 8);
  const raw = (rightRate - 0.5) * 0.9 * evidence;
  return {
    judged,
    rightRate,
    weight: Math.min(PERFORMANCE_WEIGHT_MAX, Math.max(PERFORMANCE_WEIGHT_MIN, raw)),
  };
}

/** Per-expert score adjustments for the cascade, keyed by agentId. */
export function performanceWeights(stats?: RoutingFeedbackStats | null): Record<string, number> {
  const weights: Record<string, number> = {};
  if (!stats) return weights;
  for (const [agentId, row] of Object.entries(stats)) {
    const { weight } = expertPerformance(row);
    if (weight !== 0) weights[agentId] = weight;
  }
  return weights;
}

// ---------------------------------------------------------------------------
// 2. Confidence calibration
// ---------------------------------------------------------------------------

/** No feedback evidence: self-reported confidence is capped here. */
export const CALIBRATION_NO_SAMPLE_CAP = 0.85;
/**
 * Shrinkage strength: with n judged outcomes the observed accuracy
 * gets weight w = n / (n + CALIBRATION_PRIOR_WEIGHT). At n = 8 the
 * observation and the (capped) self-report count equally; small
 * samples stay conservative, large samples dominate.
 */
export const CALIBRATION_PRIOR_WEIGHT = 8;

/**
 * Calibrates a router's self-reported confidence against the chosen
 * expert's observed feedback accuracy.
 *
 *   judged   n = right + wrong + reassignedFrom
 *   observed   = right / n
 *   base       = min(raw, 0.85)          // unproven experts stay capped
 *   w          = n / (n + 8)
 *   calibrated = (1 - w) * base + w * observed
 *
 * With no samples the result is just the capped self-report. As
 * samples accumulate it shrinks toward the observed accuracy — an
 * expert the user keeps correcting loses confidence however sure the
 * router sounds, and a proven expert may exceed the 0.85 cap.
 * Monotone in both raw confidence and observed accuracy. Returns null
 * when there is no raw confidence to calibrate.
 */
export function calibrateConfidence(
  raw: number | null | undefined,
  stats?: ExpertFeedbackStats | null,
): number | null {
  if (raw === null || raw === undefined || !Number.isFinite(raw)) return null;
  const base = Math.min(CALIBRATION_NO_SAMPLE_CAP, Math.max(0, raw));
  if (!stats) return base;
  const right = sanitizeCount(stats.right);
  const judged = right + sanitizeCount(stats.wrong) + sanitizeCount(stats.reassignedFrom);
  if (judged === 0) return base;
  const observed = right / judged;
  const w = judged / (judged + CALIBRATION_PRIOR_WEIGHT);
  return Math.min(1, Math.max(0, (1 - w) * base + w * observed));
}

// ---------------------------------------------------------------------------
// 3. Expert profile learning
// ---------------------------------------------------------------------------

/**
 * Filler beyond `GENERIC_TOKENS`: request scaffolding and English
 * stopwords that survive tokenisation but say nothing about a remit.
 * A learned keyword keyed on these would match almost every message.
 */
const PROFILE_STOP_TOKENS = new Set([
  '帮我看',
  '麻烦',
  '能不能',
  '为什么',
  '怎么办',
  '怎么样',
  '哪个',
  '哪些',
  '多少',
  '什么时候',
  '在哪里',
  '我要',
  '我想',
  '给我',
  '告诉',
  '知道',
  '觉得',
  '对话',
  '会话',
  '记录',
  '查看',
  '检查',
  '处理',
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
  'very',
  'also',
  'only',
  'over',
  'after',
  'before',
  'again',
  'once',
]);

function isLearnableToken(token: string): boolean {
  if (token.length < 2 || token.length > 24) return false;
  if (GENERIC_TOKENS.has(token) || PROFILE_STOP_TOKENS.has(token)) return false;
  // Pure numbers are values, not remit words ("720" alone routes
  // nothing); identifiers mixing letters/digits stay (openlist-mount).
  if (/^\d+$/.test(token)) return false;
  return true;
}

/** Minimal thread shape profile learning reads. */
export interface ProfileThread {
  title: string;
  summary?: string;
  keywords?: string[];
}

/**
 * Remit keywords learned from an expert's actual conversations:
 * title/summary tokens plus the index keywords, counted once per
 * conversation (document frequency, so one long thread cannot
 * outvote the rest).
 *
 * A word earns its place by recurring across >= 2 conversations —
 * that is remit evidence. The one exception is a strong identifier
 * token ({@link isStrongToken}: a real latin word / identifier like
 * `rclone`), specific enough to count from a single conversation.
 * Recurring words always rank before single-occurrence identifiers.
 * Generic/stop words never qualify. This only *proposes* keywords;
 * the server expert definition is never modified.
 */
export function learnedProfileKeywords(threads: readonly ProfileThread[], limit = 12): string[] {
  const cap = Math.max(0, Math.floor(limit));
  if (cap === 0 || threads.length === 0) return [];
  const documentFrequency = new Map<string, number>();
  for (const thread of threads) {
    const own = new Set<string>();
    for (const keyword of thread.keywords ?? []) {
      const phrase = keyword.trim().toLowerCase();
      if (isLearnableToken(phrase)) own.add(phrase);
    }
    for (const token of distinctiveTokens(`${thread.title} ${thread.summary ?? ''}`)) {
      if (isLearnableToken(token)) own.add(token);
    }
    for (const token of own) {
      documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
    }
  }
  const ranked = [...documentFrequency.entries()]
    .filter(([token, count]) => count >= 2 || isStrongToken(token))
    .sort(
      (a, b) =>
        Number(b[1] >= 2) - Number(a[1] >= 2) ||
        b[1] - a[1] ||
        Number(isStrongToken(b[0])) - Number(isStrongToken(a[0])) ||
        b[0].length - a[0].length ||
        a[0].localeCompare(b[0]),
    )
    .map(([token]) => token);
  // Drop fragments of a longer kept phrase ("储池" under "存储池"):
  // scoring tokenises the phrase into those bigrams anyway, so the
  // fragments only waste topic slots and read as noise.
  const kept: string[] = [];
  for (const token of ranked) {
    if (kept.some(longer => longer.length > token.length && longer.includes(token))) continue;
    kept.push(token);
    if (kept.length >= cap) break;
  }
  return kept;
}

/**
 * Merges learned keywords under existing topics: existing topics keep
 * their order and priority (they may be user-configured), learned
 * words fill the remaining slots, duplicates (case-insensitive) drop.
 */
export function mergeLearnedTopics(
  existingTopics: readonly string[],
  learned: readonly string[],
  limit = 18,
): string[] {
  const cap = Math.max(0, Math.floor(limit));
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const topic of [...existingTopics, ...learned]) {
    const trimmed = topic.trim();
    if (!trimmed || seen.has(trimmed.toLowerCase())) continue;
    seen.add(trimmed.toLowerCase());
    merged.push(trimmed);
    if (merged.length >= cap) break;
  }
  return merged;
}

// --- Expert profile: config > conversation > name-inferred -----------------

/** Current expert-profile format version. */
export const EXPERT_PROFILE_VERSION = 1;
/** Keyword cap for a merged profile. */
export const EXPERT_PROFILE_KEYWORD_LIMIT = 24;
/** Per-source keyword caps inside a profile. */
export const EXPERT_PROFILE_SOURCE_LIMITS = {
  config: 16,
  conversation: 16,
  inferred: 8,
} as const;

/**
 * Client-side learned profile for one expert. Source priority is the
 * whole point: what the user configured (description / capabilities /
 * topics / memory text) outranks what actual conversations suggest,
 * which outranks what the expert's name merely implies. `keywords` is
 * the priority-merged view; `sources` keeps the provenance so a later
 * rebuild can refresh one layer without losing the others.
 */
export interface ExpertProfile {
  agentId: string;
  version: number;
  /** Epoch ms this profile was built. */
  updatedAt: number;
  keywords: string[];
  capabilities: CapabilityTag[];
  sources: {
    config: string[];
    conversation: string[];
    inferred: string[];
  };
  /** Measured assignment track record (alpha.41). */
  performance: ExpertPerformance;
  /**
   * One-line remit description (alpha.48 cold start): generated when
   * the expert is new — classifier pre-reads its config, deterministic
   * config digest as fallback — so a fresh expert is routable before
   * it has any conversation history. Empty until generated.
   */
  remitDescription: string;
  /** How the remit line was produced; classifier lines win. */
  remitSource: 'classifier' | 'config' | null;
}

/** Keywords from configured texts: short phrases whole, prose tokenised. */
function configKeywords(configTexts: readonly string[]): string[] {
  const keywords: string[] = [];
  const seen = new Set<string>();
  const push = (token: string) => {
    if (!isLearnableToken(token) || seen.has(token)) return;
    seen.add(token);
    keywords.push(token);
  };
  for (const text of configTexts) {
    const trimmed = text.trim();
    if (!trimmed) continue;
    // A short configured phrase ("存储池与硬盘健康", "黄金积存金") is a
    // remit claim as written; keep it whole instead of shredding it
    // into bigrams. Longer prose contributes its distinctive tokens.
    if (trimmed.length <= 12 && !/[，。；;：:、/|]/.test(trimmed)) {
      push(trimmed.toLowerCase());
    }
    for (const token of distinctiveTokens(trimmed)) push(token);
  }
  return keywords;
}

/** Keywords merely implied by the expert's name — weakest evidence. */
function inferredKeywords(name: string): string[] {
  const keywords: string[] = [];
  const seen = new Set<string>();
  const push = (token: string) => {
    if (!isLearnableToken(token) || seen.has(token)) return;
    seen.add(token);
    keywords.push(token);
  };
  const trimmed = name.trim();
  if (trimmed.length >= 2 && trimmed.length <= 12) push(trimmed.toLowerCase());
  for (const token of distinctiveTokens(trimmed)) push(token);
  return keywords;
}

function mergeKeywordLayers(layers: readonly (readonly string[])[], limit: number): string[] {
  return mergeLearnedTopics([], layers.flat(), limit);
}

/**
 * Builds (or incrementally refreshes) an expert profile.
 *
 * Fresh evidence always ranks first within its source layer; the
 * previous profile's keywords are retained behind it (deduplicated,
 * capped), so a rebuild from a thinner thread window does not forget
 * remit words learned earlier — they only fall off when newer
 * evidence fills the cap. Capabilities are the union of the previous
 * profile's and what current config/conversation/name evidence claims,
 * for the same reason.
 */
export function buildExpertProfile(input: {
  agentId: string;
  /** User-configured remit texts: description, capabilities, topics, memory. */
  configTexts: readonly string[];
  threads: readonly ProfileThread[];
  name: string;
  /** Epoch ms now (injected so the logic stays pure/testable). */
  now: number;
  previous?: ExpertProfile | null;
  /** Measured feedback tallies for this expert (alpha.41). */
  feedback?: ExpertFeedbackStats | null;
  /** Classifier-generated remit line for a cold-start expert. */
  remitDescription?: string | null;
}): ExpertProfile {
  const previous =
    input.previous && input.previous.agentId === input.agentId ? input.previous : null;
  const sources = {
    config: mergeKeywordLayers(
      [configKeywords(input.configTexts), previous?.sources.config ?? []],
      EXPERT_PROFILE_SOURCE_LIMITS.config,
    ),
    conversation: mergeKeywordLayers(
      [
        learnedProfileKeywords(input.threads, EXPERT_PROFILE_SOURCE_LIMITS.conversation),
        previous?.sources.conversation ?? [],
      ],
      EXPERT_PROFILE_SOURCE_LIMITS.conversation,
    ),
    inferred: mergeKeywordLayers(
      [inferredKeywords(input.name), previous?.sources.inferred ?? []],
      EXPERT_PROFILE_SOURCE_LIMITS.inferred,
    ),
  };
  const keywords = mergeKeywordLayers(
    [sources.config, sources.conversation, sources.inferred, previous?.keywords ?? []],
    EXPERT_PROFILE_KEYWORD_LIMIT,
  );
  const claimed = new Set<CapabilityTag>([
    ...(previous?.capabilities ?? []),
    ...expertCapabilities({
      agentId: input.agentId,
      name: input.name,
      description: input.configTexts.join(' '),
      capabilities: [...input.configTexts],
      topics: sources.conversation,
      threads: [],
    }),
  ]);
  return {
    agentId: input.agentId,
    version: EXPERT_PROFILE_VERSION,
    updatedAt: Number.isFinite(input.now) && input.now > 0 ? input.now : (previous?.updatedAt ?? 0),
    keywords,
    capabilities: CAPABILITY_TAGS.filter(tag => claimed.has(tag)),
    sources,
    // Fresh tallies win; without them the previous measurement stands.
    performance: input.feedback
      ? expertPerformance(input.feedback)
      : (previous?.performance ?? expertPerformance(null)),
    // Cold start (alpha.48): a classifier remit line replaces the
    // config digest; an existing line survives rebuilds; a brand-new
    // expert with only config evidence gets the deterministic digest
    // immediately so it routes before any classifier turn lands.
    remitDescription:
      input.remitDescription?.trim().slice(0, 160) ||
      previous?.remitDescription ||
      deriveRemitDescription(input.name, input.configTexts, keywords),
    remitSource: input.remitDescription?.trim()
      ? 'classifier'
      : (previous?.remitSource ??
        (deriveRemitDescription(input.name, input.configTexts, keywords) ? 'config' : null)),
  };
}

/**
 * Deterministic cold-start remit line from configured texts: the
 * first substantive config sentence, else the top learned keywords.
 * The classifier-generated line (feature layer) supersedes this.
 */
export function deriveRemitDescription(
  name: string,
  configTexts: readonly string[],
  keywords: readonly string[] = [],
): string {
  for (const text of configTexts) {
    const cleaned = text.replace(/\s+/g, ' ').trim();
    if (cleaned.length >= 6 && cleaned !== name.trim()) {
      return cleaned.slice(0, 160);
    }
  }
  const words = keywords.filter(word => word !== name.trim().toLowerCase()).slice(0, 6);
  return words.length ? `${name}：${words.join('、')}`.slice(0, 160) : '';
}

function sanitizeStringList(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  const list: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, 60);
    if (!trimmed || seen.has(trimmed.toLowerCase())) continue;
    seen.add(trimmed.toLowerCase());
    list.push(trimmed);
    if (list.length >= limit) break;
  }
  return list;
}

function sanitizeProfile(agentId: string, raw: unknown): ExpertProfile | null {
  if (!agentId.trim() || typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const rawSources =
    typeof record.sources === 'object' && record.sources !== null
      ? (record.sources as Record<string, unknown>)
      : {};
  const sources = {
    config: sanitizeStringList(rawSources.config, EXPERT_PROFILE_SOURCE_LIMITS.config),
    conversation: sanitizeStringList(
      rawSources.conversation,
      EXPERT_PROFILE_SOURCE_LIMITS.conversation,
    ),
    inferred: sanitizeStringList(rawSources.inferred, EXPERT_PROFILE_SOURCE_LIMITS.inferred),
  };
  const storedKeywords = sanitizeStringList(record.keywords, EXPERT_PROFILE_KEYWORD_LIMIT);
  return {
    agentId,
    // Keep a stored version as-is (a future format stays recognisable);
    // missing/garbage versions read as the current one.
    version:
      typeof record.version === 'number' && Number.isFinite(record.version) && record.version > 0
        ? Math.floor(record.version)
        : EXPERT_PROFILE_VERSION,
    updatedAt:
      typeof record.updatedAt === 'number' &&
      Number.isFinite(record.updatedAt) &&
      record.updatedAt > 0
        ? record.updatedAt
        : 0,
    // A profile whose merged view was lost rebuilds it from sources,
    // in priority order, rather than reading as keyword-less.
    keywords:
      storedKeywords.length > 0
        ? storedKeywords
        : mergeKeywordLayers(
            [sources.config, sources.conversation, sources.inferred],
            EXPERT_PROFILE_KEYWORD_LIMIT,
          ),
    capabilities: CAPABILITY_TAGS.filter(
      tag => Array.isArray(record.capabilities) && record.capabilities.includes(tag),
    ),
    sources,
    performance: sanitizePerformance(record.performance),
    remitDescription:
      typeof record.remitDescription === 'string'
        ? record.remitDescription.trim().slice(0, 160)
        : '',
    remitSource:
      record.remitSource === 'classifier' || record.remitSource === 'config'
        ? record.remitSource
        : null,
  };
}

function sanitizePerformance(raw: unknown): ExpertPerformance {
  if (typeof raw !== 'object' || raw === null) return expertPerformance(null);
  const record = raw as Record<string, unknown>;
  const judged = sanitizeCount(record.judged);
  const rightRate =
    typeof record.rightRate === 'number' && Number.isFinite(record.rightRate)
      ? Math.min(1, Math.max(0, record.rightRate))
      : 0.5;
  const weight =
    typeof record.weight === 'number' && Number.isFinite(record.weight)
      ? Math.min(PERFORMANCE_WEIGHT_MAX, Math.max(PERFORMANCE_WEIGHT_MIN, record.weight))
      : 0;
  return { judged, rightRate, weight: judged >= PERFORMANCE_MIN_JUDGED ? weight : 0 };
}

/**
 * Tolerant read of stored expert profiles: serialized JSON string or a
 * parsed record keyed by agentId. Malformed rows drop out, unknown
 * capability tags filter away, missing layers default to empty.
 * Anything unusable reads as {} — a lost profile only means the next
 * build starts from config/name evidence again.
 */
export function parseExpertProfiles(raw: unknown): Record<string, ExpertProfile> {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return {};
    try {
      data = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return {};
  const profiles: Record<string, ExpertProfile> = {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    const profile = sanitizeProfile(key.trim(), value);
    if (profile) profiles[profile.agentId] = profile;
  }
  return profiles;
}

/** Deterministic serialization (keys sorted) for the data cache. */
export function serializeExpertProfiles(profiles: Record<string, ExpertProfile>): string {
  const ordered: Record<string, ExpertProfile> = {};
  for (const agentId of Object.keys(profiles).sort()) {
    ordered[agentId] = profiles[agentId];
  }
  return JSON.stringify(ordered);
}

/**
 * Whether a profile is too old to trust without a rebuild: missing,
 * undated, or older than `ttlMs`. Exactly at the TTL it is still
 * fresh; a future `updatedAt` (clock skew) is not stale. A
 * non-positive TTL means no freshness window — always stale.
 */
export function profileStale(
  profile: ExpertProfile | null | undefined,
  now: number,
  ttlMs: number,
): boolean {
  if (!profile || !Number.isFinite(profile.updatedAt) || profile.updatedAt <= 0) return true;
  if (!Number.isFinite(now) || !Number.isFinite(ttlMs) || ttlMs <= 0) return true;
  return now - profile.updatedAt > ttlMs;
}
