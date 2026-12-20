/**
 * Fork extension (alpha.32): the routing core's single decision entry.
 *
 * Expert assignment is the app's core optimisation, so it lives in one
 * encapsulated pure-TypeScript module group (`src/core/routing/` plus
 * the `routing-*.ts` submodules it composes). Screens and feature code
 * only collect inputs (message, bounded context segments, expert
 * candidates with learned profiles, correction samples, feedback
 * stats) and present outputs (decision, reason, calibrated confidence,
 * an optional one-tap choice). No routing rule lives in a screen.
 *
 * Decision order (Wilson's three rules, 2026-12-20, unchanged):
 * 1. Context first — recent segments are an input to expert matching;
 *    follow-ups return to the related segment's expert + thread.
 * 2. Expert before conversation — thread similarity never feeds the
 *    expert score; reuse is chosen only inside the winning expert.
 * 3. No fitting expert — the classifier may suggest a new expert (the
 *    caller asks the user); otherwise the most similar context expert
 *    answers, not the default. Default only with no context.
 *
 * Cascade (alpha.32): correction samples > keyword cascade > semantic
 * recall > classifier > heuristic fallback. Cheap layers decide only
 * on clear evidence; anything ambiguous escalates. The classifier is a
 * network turn owned by the caller: `decideRoute` first runs without
 * it and reports `needsClassifier`, then the caller re-runs with the
 * classifier's raw decision and the core applies the confidence gate,
 * calibration and context fallback. Every input is bounded (context
 * segments, candidate roster, samples), so decision cost does not grow
 * with history length.
 */

import {
  applyRouterConfidenceGate,
  heuristicRoute,
  pickSimilarThread,
  scoreHeuristicExperts,
  type MainChatRouteDecision,
  type RouteCandidateExpert,
} from '../main-chat';
import { applyContextFallback, type PreviousRouteContext } from '../routing-context';
import { bestCorrectionAgent, type RoutingCorrection } from '../routing-corrections';
import { shouldAskRouteChoice, type RouteChoice } from '../routing-feedback';
import {
  calibrateConfidence,
  capabilityBonus,
  cascadeRouteDecision,
  type ExpertKeywordIndex,
  type RoutingFeedbackStats,
} from '../routing-strategy';

export interface DecideRouteInput {
  message: string;
  /** Expert candidates with learned-profile topics already merged. */
  candidates: readonly RouteCandidateExpert[];
  defaultAgentId: string;
  /** Bounded recent context segments, newest first. */
  contextSegments: readonly PreviousRouteContext[];
  /** Past user reassignments (bounded sample set). */
  corrections?: readonly RoutingCorrection[];
  /** Per-expert right/wrong/reassign stats for calibration. */
  feedbackStats?: RoutingFeedbackStats;
  /** Attachments pin the message to the default expert's workspace. */
  hasAttachments?: boolean;
  /** Semantic-recall decision, when the platform supplied embeddings. */
  semanticDecision?: MainChatRouteDecision | null;
  /**
   * Raw classifier decision. `undefined` = not run yet (core may ask
   * for it via `needsClassifier`); `null` = ran and failed/unusable.
   */
  classifierDecision?: MainChatRouteDecision | null;
  /** Prebuilt keyword index over `candidates` (performance). */
  keywordIndex?: ExpertKeywordIndex;
  /** Dedicated classifier expert id — never a routing candidate. */
  classifierAgentId?: string | null;
}

export interface DecideRouteResult {
  /** Null only when `needsClassifier` — caller classifies and re-runs. */
  decision: MainChatRouteDecision | null;
  needsClassifier: boolean;
  /** Confidence after feedback calibration (label/choice input). */
  calibratedConfidence: number | null;
  /** One-tap choice to offer, or null to route silently. */
  choice: RouteChoice | null;
  /** True when a past user correction decided the route. */
  corrected: boolean;
}

/** Ranked local scores with capability bonus, for the choice prompt. */
function rankedForChoice(input: DecideRouteInput, roster: readonly RouteCandidateExpert[]) {
  return scoreHeuristicExperts(input.message, [...roster])
    .map(row => ({
      agentId: row.expert.agentId,
      name: row.expert.name,
      score: row.score + capabilityBonus(input.message, row.expert),
      matched: row.matched,
    }))
    .sort((a, b) => b.score - a.score);
}

/** The classifier expert must never be selected (dead loop). Excluded
 * by id AND by its system name marker, whichever is known. */
export const CLASSIFIER_EXPERT_NAME = '主聊路由 · 分类';
export function isClassifierExpertName(name: string | null | undefined): boolean {
  return name?.trim() === CLASSIFIER_EXPERT_NAME;
}

export function decideRoute(input: DecideRouteInput): DecideRouteResult {
  const { message, defaultAgentId } = input;
  const roster = input.candidates.filter(
    row =>
      row.agentId !== input.classifierAgentId && !isClassifierExpertName(row.name),
  );
  let decision: MainChatRouteDecision | null = null;
  let corrected = false;

  // A past reassignment of a similar message outranks every automatic
  // signal — the user already told us who owns this.
  const correction = input.corrections?.length
    ? bestCorrectionAgent(input.corrections, message)
    : null;
  if (
    correction &&
    correction.agentId !== defaultAgentId &&
    roster.some(row => row.agentId === correction.agentId) &&
    !input.hasAttachments
  ) {
    corrected = true;
    decision = {
      agentId: correction.agentId,
      threadId: null,
      reason: '按你上次的改派',
      confidence: Math.min(0.95, 0.7 + correction.boost),
      suggestedExpert: null,
      source: 'heuristic',
    };
  } else if (input.hasAttachments) {
    decision = heuristicRoute(
      message,
      roster.filter(row => row.agentId === defaultAgentId),
      defaultAgentId,
    );
  } else if (roster.length > 1) {
    // Cascade: keyword layer, then semantic recall, then classifier.
    decision = cascadeRouteDecision(message, roster, defaultAgentId, {
      index: input.keywordIndex,
    });
    decision ??= input.semanticDecision ?? null;
    if (!decision) {
      if (input.classifierDecision === undefined) {
        return {
          decision: null,
          needsClassifier: true,
          calibratedConfidence: null,
          choice: null,
          corrected: false,
        };
      }
      decision = input.classifierDecision
        ? applyRouterConfidenceGate(input.classifierDecision, roster, message, defaultAgentId)
        : null;
    }
  }
  decision ??= heuristicRoute(message, roster, defaultAgentId);

  // Rule 1/3: context fallback replaces a would-be default parking.
  if (!input.hasAttachments) {
    decision = applyContextFallback(decision, message, [...input.contextSegments], defaultAgentId);
  }

  const calibratedConfidence = calibrateConfidence(
    decision.confidence ?? null,
    input.feedbackStats?.[decision.agentId] ?? null,
  );
  decision = { ...decision, confidence: calibratedConfidence };

  // Genuinely ambiguous assignment asks once instead of guessing.
  // Never for corrected/context continuations, attachments, or a
  // pending new-expert suggestion. Low *calibrated* confidence counts:
  // an expert the user keeps reassigning away from earns the prompt.
  const choice =
    !input.hasAttachments && !corrected && decision.source !== 'followup' && !decision.suggestedExpert
      ? shouldAskRouteChoice({
          ranked: rankedForChoice(input, roster),
          defaultAgentId,
          confidence: calibratedConfidence,
          chosenAgentId: decision.agentId,
        })
      : null;

  return { decision, needsClassifier: false, calibratedConfidence, choice, corrected };
}

/** Applies a one-tap choice pick inside the chosen expert (rule 2). */
export function applyRouteChoicePick(
  decision: MainChatRouteDecision,
  pickedAgentId: string,
  message: string,
  candidates: readonly RouteCandidateExpert[],
): MainChatRouteDecision {
  if (pickedAgentId === decision.agentId) return decision;
  const candidate = candidates.find(row => row.agentId === pickedAgentId);
  return {
    agentId: pickedAgentId,
    threadId: candidate
      ? (pickSimilarThread(message, candidate.threads)?.threadId ?? null)
      : null,
    reason: null,
    suggestedExpert: null,
    confidence: decision.confidence ?? null,
    source: 'pinned',
  };
}
