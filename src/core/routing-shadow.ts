/**
 * Fork extension (alpha.48): shadow evaluation for routing.
 *
 * Every finished assignment records its runner-up and the score gap
 * (margin) — the "what if we had picked second place" data. User
 * verdicts (right / wrong / reassign) then tune the keyword-cascade
 * bars within hard bounds: wrong calls at small margins raise the
 * bars (escalate to the classifier more often); a long, proven
 * right streak may relax them slightly. Tuning is deliberately
 * slow and bounded — one verdict never swings routing, and the
 * bars can never leave [floor, ceiling] however the data looks.
 */

export interface CascadeThresholds {
  minScore: number;
  minMargin: number;
}

export const SHADOW_DEFAULT_THRESHOLDS: CascadeThresholds = {
  minScore: 0.85,
  minMargin: 0.35,
};
export const SHADOW_THRESHOLD_BOUNDS = {
  minScore: { floor: 0.78, ceiling: 0.92 },
  minMargin: { floor: 0.28, ceiling: 0.45 },
} as const;
/** Verdicts needed before thresholds may relax below the defaults. */
export const SHADOW_RELAX_MIN_JUDGED = 30;
export const SHADOW_RELAX_MIN_RIGHT_RATE = 0.9;
/** Recent verdict ring kept for inspection; older ones drop off. */
export const SHADOW_RECENT_LIMIT = 50;

export interface ShadowRecord {
  winnerAgentId: string;
  runnerUpAgentId: string | null;
  runnerUpName: string | null;
  winnerScore: number;
  runnerUpScore: number;
  /** winnerScore - runnerUpScore (local ranking gap). */
  margin: number;
}

export interface ShadowOutcome {
  margin: number;
  verdict: 'right' | 'wrong' | 'reassign';
  at: number;
}

export interface ShadowState {
  version: 1;
  /** Assignments shadow-recorded (runner-up captured). */
  decisions: number;
  right: number;
  wrong: number;
  thresholds: CascadeThresholds;
  recent: ShadowOutcome[];
  updatedAt: number;
}

export const ROUTING_SHADOW_KEY = 'routing-shadow-eval';

export function emptyShadowState(now = 0): ShadowState {
  return {
    version: 1,
    decisions: 0,
    right: 0,
    wrong: 0,
    thresholds: { ...SHADOW_DEFAULT_THRESHOLDS },
    recent: [],
    updatedAt: now,
  };
}

function clamp(value: number, floor: number, ceiling: number): number {
  return Math.min(ceiling, Math.max(floor, value));
}

export function clampThresholds(
  raw: Partial<CascadeThresholds> | null | undefined,
): CascadeThresholds {
  const score =
    typeof raw?.minScore === 'number' && Number.isFinite(raw.minScore)
      ? raw.minScore
      : SHADOW_DEFAULT_THRESHOLDS.minScore;
  const margin =
    typeof raw?.minMargin === 'number' && Number.isFinite(raw.minMargin)
      ? raw.minMargin
      : SHADOW_DEFAULT_THRESHOLDS.minMargin;
  return {
    minScore: clamp(
      score,
      SHADOW_THRESHOLD_BOUNDS.minScore.floor,
      SHADOW_THRESHOLD_BOUNDS.minScore.ceiling,
    ),
    minMargin: clamp(
      margin,
      SHADOW_THRESHOLD_BOUNDS.minMargin.floor,
      SHADOW_THRESHOLD_BOUNDS.minMargin.ceiling,
    ),
  };
}

/** Records one assignment's runner-up; thresholds do not move yet. */
export function recordShadowDecision(
  state: ShadowState,
  _record: ShadowRecord,
  now: number,
): ShadowState {
  return { ...state, decisions: state.decisions + 1, updatedAt: now };
}

/**
 * Folds one user verdict into the thresholds.
 * - wrong/reassign at a margin below the current bar: the cascade
 *   claimed more certainty than it had — raise both bars a step.
 * - wrong at a wide margin: the ranking itself was off, not the
 *   bar; thresholds stand (lessons/performance handle that expert).
 * - right: decay raised bars back toward the defaults; relax below
 *   defaults only with a long proven streak, one small step.
 */
export function recordShadowOutcome(state: ShadowState, outcome: ShadowOutcome): ShadowState {
  const right = state.right + (outcome.verdict === 'right' ? 1 : 0);
  const wrong = state.wrong + (outcome.verdict === 'right' ? 0 : 1);
  const judged = right + wrong;
  let { minScore, minMargin } = state.thresholds;
  if (outcome.verdict !== 'right') {
    if (outcome.margin < minMargin) {
      minMargin += 0.01;
      minScore += 0.005;
    }
  } else if (
    minMargin > SHADOW_DEFAULT_THRESHOLDS.minMargin ||
    minScore > SHADOW_DEFAULT_THRESHOLDS.minScore
  ) {
    minMargin = Math.max(SHADOW_DEFAULT_THRESHOLDS.minMargin, minMargin - 0.002);
    minScore = Math.max(SHADOW_DEFAULT_THRESHOLDS.minScore, minScore - 0.001);
  } else if (
    judged >= SHADOW_RELAX_MIN_JUDGED &&
    right / judged >= SHADOW_RELAX_MIN_RIGHT_RATE &&
    outcome.margin >= minMargin
  ) {
    minMargin -= 0.002;
    minScore -= 0.001;
  }
  return {
    ...state,
    right,
    wrong,
    thresholds: clampThresholds({ minScore, minMargin }),
    recent: [...state.recent, outcome].slice(-SHADOW_RECENT_LIMIT),
    updatedAt: outcome.at,
  };
}

function sanitizeCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** Tolerant read; anything unusable reads as a fresh state. */
export function parseShadowState(raw: unknown): ShadowState {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return emptyShadowState();
    try {
      data = JSON.parse(raw);
    } catch {
      return emptyShadowState();
    }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return emptyShadowState();
  }
  const record = data as Record<string, unknown>;
  const thresholdsRaw =
    typeof record.thresholds === 'object' && record.thresholds !== null
      ? (record.thresholds as Partial<CascadeThresholds>)
      : null;
  const recent: ShadowOutcome[] = [];
  if (Array.isArray(record.recent)) {
    for (const item of record.recent.slice(-SHADOW_RECENT_LIMIT)) {
      if (typeof item !== 'object' || item === null) continue;
      const row = item as Record<string, unknown>;
      if (
        typeof row.margin === 'number' &&
        Number.isFinite(row.margin) &&
        (row.verdict === 'right' || row.verdict === 'wrong' || row.verdict === 'reassign') &&
        typeof row.at === 'number'
      ) {
        recent.push({ margin: row.margin, verdict: row.verdict, at: row.at });
      }
    }
  }
  return {
    version: 1,
    decisions: sanitizeCount(record.decisions),
    right: sanitizeCount(record.right),
    wrong: sanitizeCount(record.wrong),
    thresholds: clampThresholds(thresholdsRaw),
    recent,
    updatedAt: sanitizeCount(record.updatedAt),
  };
}

export function serializeShadowState(state: ShadowState): string {
  return JSON.stringify({ ...state, thresholds: clampThresholds(state.thresholds) });
}
