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
 * Priority model (alpha.40, Wilson: 上一个/上几个专家优先级最高）:
 *   user correction sample
 *   > context expert (follow-up / continuation pin; related claim)
 *   > topic expert (remit/keyword/semantic/classifier winner)
 *   > capability expert (device/files/web bonus inside topic scoring)
 *   > default expert (only with no context and no topic owner).
 * Escapes from the context tier, all explicit: naming another expert,
 * a topic-change marker, or — against a merely-related claim only —
 * a long self-contained message a rival owns at >= 0.92 confidence.
 *
 * Why context used to lose (root cause, alpha.40): every layer below
 * scored the message standalone. The keyword cascade could decide
 * before context was consulted; semantic narrowing could hide the
 * previous expert from the classifier roster; the classifier prompt
 * called context "not a hijack" and let a fresh domain guess win;
 * the confidence-gate fusion rescued specialist picks over the
 * default; the classification cache replayed a stale expert for
 * similar wording; and the final context fallback only replaced a
 * default parking, never a rival pick. Short continuations
 * （把文件发我） share ~one token with the previous exchange, so no
 * overlap threshold ever fired. The fix is structural, not a bigger
 * bonus: continuation detection pins before the cascade, context
 * priority overrides after it, the cache and narrowing exempt
 * context, and the prompt states the same priority.
 *
 * Cascade (alpha.32): correction samples > keyword cascade > semantic
 * recall > classifier > heuristic fallback. Cheap layers decide only
 * on clear evidence; anything ambiguous escalates. The classifier is a
 * network turn owned by the caller: `decideRoute` first runs without
 * it and reports `needsClassifier`, then the caller re-runs with the
 * classifier's raw decision and the core applies the confidence gate,
 * calibration and context priority. Every input is bounded (context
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
import {
  applyLeaveContextSelfCheck,
  contextPriorityTarget,
  type PreviousRouteContext,
} from '../routing-context';
import { bestCorrectionAgent, type RoutingCorrection } from '../routing-corrections';
import { decisiveLesson, type RoutingLesson } from '../routing-lessons';
import { shouldAskRouteChoice, type RouteChoice } from '../routing-feedback';
import {
  calibrateConfidence,
  capabilityBonus,
  cascadeRouteDecision,
  performanceWeights,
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
  /** Classifier self-learning lessons (alpha.40), bounded set. */
  lessons?: readonly RoutingLesson[];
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
  /** Epoch ms now, for lesson decay/arbitration (alpha.41). */
  now?: number;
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

/** Ranked local scores with capability + measured-performance lean. */
function rankedForChoice(input: DecideRouteInput, roster: readonly RouteCandidateExpert[]) {
  const weights = performanceWeights(input.feedbackStats);
  return scoreHeuristicExperts(input.message, [...roster])
    .map(row => ({
      agentId: row.expert.agentId,
      name: row.expert.name,
      score:
        row.score + capabilityBonus(input.message, row.expert) + (weights[row.expert.agentId] ?? 0),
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
    row => row.agentId !== input.classifierAgentId && !isClassifierExpertName(row.name),
  );
  let decision: MainChatRouteDecision | null = null;
  let corrected = false;
  // Context claim over the recent segments; only honoured when the
  // claiming expert still exists on the roster.
  const rawClaim = input.hasAttachments
    ? null
    : contextPriorityTarget(message, input.contextSegments);
  // Explicitly naming another expert （让理财参谋把文件发我） is the
  // strongest new-topic evidence there is: it breaks the context pin
  // and the cascade's named-hit path assigns the named expert.
  const squash = (value: string) => value.toLowerCase().replace(/\s+/g, '');
  const squashedMessage = squash(message);
  const namesOtherExpert =
    rawClaim !== null &&
    roster.some(
      row =>
        row.agentId !== rawClaim.context.agentId &&
        squash(row.name).length >= 2 &&
        squashedMessage.includes(squash(row.name)),
    );
  const contextClaim =
    rawClaim && !namesOtherExpert && roster.some(row => row.agentId === rawClaim.context.agentId)
      ? rawClaim
      : null;

  // A past reassignment of a similar message outranks every automatic
  // signal — the user already told us who owns this.
  const correction = input.corrections?.length
    ? bestCorrectionAgent(input.corrections, message)
    : null;
  const lesson = input.lessons?.length ? decisiveLesson(message, input.lessons, input.now) : null;
  const lessonDecision: MainChatRouteDecision | null =
    lesson && !input.hasAttachments && roster.some(row => row.agentId === lesson.toAgentId)
      ? {
          agentId: lesson.toAgentId,
          threadId: lesson.threadId,
          reason: `按分类教训，交给${lesson.toAgentName}`,
          confidence: 0.93,
          suggestedExpert: null,
          source: 'heuristic',
        }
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
  } else if (lessonDecision) {
    // A decisive lesson is the user's own prior verdict on this scene
    // (alpha.40 self-learning): same tier as a correction sample,
    // including its conversation when the lesson names one.
    corrected = true;
    decision = lessonDecision;
  } else if (input.hasAttachments) {
    decision = heuristicRoute(
      message,
      roster.filter(row => row.agentId === defaultAgentId),
      defaultAgentId,
    );
  } else if (contextClaim?.relation === 'followup') {
    // Context priority (alpha.40): a follow-up / continuation action
    // （把文件发我） belongs to the previous expert + thread outright.
    // It never reaches the cascade or classifier — fresh classification
    // of a message with no standalone topic only invents a switch.
    decision = {
      agentId: contextClaim.context.agentId,
      threadId: contextClaim.context.threadId,
      reason: `延续上文，交给${contextClaim.context.agentName}`,
      suggestedExpert: null,
      confidence: 0.95,
      source: 'followup',
    };
  } else if (roster.length > 1) {
    // Cascade: keyword layer, then semantic recall, then classifier.
    decision = cascadeRouteDecision(message, roster, defaultAgentId, {
      index: input.keywordIndex,
      // Measured performance (alpha.41): repeatedly corrected experts
      // are demoted inside the cascade, proven ones lean in.
      performanceWeights: performanceWeights(input.feedbackStats),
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

  // Context priority + pre-assignment self-check (alpha.40/41): a
  // related message stays with its context expert unless leaving is
  // justified by explicit evidence — the classifier must answer why
  // it leaves the context, or the decision pins back.
  if (!input.hasAttachments && !corrected && !namesOtherExpert) {
    decision = applyLeaveContextSelfCheck(
      decision,
      message,
      input.contextSegments.filter(segment => roster.some(row => row.agentId === segment.agentId)),
      defaultAgentId,
    );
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
    !input.hasAttachments &&
    !corrected &&
    decision.source !== 'followup' &&
    !decision.suggestedExpert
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
    threadId: candidate ? (pickSimilarThread(message, candidate.threads)?.threadId ?? null) : null,
    reason: null,
    suggestedExpert: null,
    confidence: decision.confidence ?? null,
    source: 'pinned',
  };
}
