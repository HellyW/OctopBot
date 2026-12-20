/**
 * Fork extension (alpha.31): user feedback on routing.
 *
 * Routing is a guess the user can see and correct at three moments:
 * the route chip opens an adjustment panel (change expert / change
 * conversation / new conversation), a genuinely ambiguous assignment
 * asks a one-tap quick choice instead of guessing, and a finished
 * reply carries a light right/wrong feedback. Every correction is
 * learned as a routing-corrections sample.
 *
 * This module owns only the pure "should we ask?" decision. Asking is
 * deliberately rare: interrupting for a clear assignment trains the
 * user to ignore the prompt, so it fires only when two experts are
 * truly close or confidence is low with a real alternative.
 */

export interface RouteChoiceCandidate {
  agentId: string;
  name: string;
  /** Local remit score (higher = likelier owner). */
  score: number;
  /** Distinctive words that matched this expert's remit. */
  matched: string[];
}

export interface RouteChoice {
  candidates: RouteChoiceCandidate[];
}

/** Below this local score an expert is not a plausible alternative. */
export const ROUTE_CHOICE_MIN_SCORE = 0.35;
/** Top-two margin under which the assignment is a coin flip. */
export const ROUTE_CHOICE_CLOSE_MARGIN = 0.12;
/** Classifier confidence under which a real alternative earns a prompt. */
export const ROUTE_CHOICE_LOW_CONFIDENCE = 0.65;

/**
 * Decides whether to ask the user to pick between experts. Returns the
 * candidates to offer (best first, at most 3), or null to route
 * silently. Never asks when: one expert clearly wins, no alternative
 * clears the plausibility bar, or the decision was already pinned by
 * the user / context / a past correction (caller gates those).
 */
export function shouldAskRouteChoice(input: {
  /** Ranked local scores, best first. */
  ranked: readonly RouteChoiceCandidate[];
  defaultAgentId: string;
  /** Classifier confidence in its pick, when it made one. */
  confidence?: number | null;
  /** The expert routing currently intends to use. */
  chosenAgentId: string;
}): RouteChoice | null {
  const plausible = input.ranked.filter(
    row => row.agentId !== input.defaultAgentId && row.score >= ROUTE_CHOICE_MIN_SCORE,
  );
  if (plausible.length < 2) return null;
  const [top, second] = plausible;
  const closeCall = top.score - second.score < ROUTE_CHOICE_CLOSE_MARGIN;
  const lowConfidence =
    input.confidence != null &&
    input.confidence < ROUTE_CHOICE_LOW_CONFIDENCE &&
    input.chosenAgentId !== input.defaultAgentId;
  if (!closeCall && !lowConfidence) return null;
  // Offer the intended pick first so ignoring/timeout keeps it, then
  // the alternatives by score.
  const ordered = [
    ...plausible.filter(row => row.agentId === input.chosenAgentId),
    ...plausible.filter(row => row.agentId !== input.chosenAgentId),
  ].slice(0, 3);
  if (ordered.length < 2) return null;
  return { candidates: ordered };
}
