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
 * Default avoidance (alpha.42, Wilson: 非必要不使用默认专家）: every
 * layer that can park a message on the default expert (confidence
 * gate, heuristic fallback, classifier self-assignment, cache replay
 * through the gate) is audited by a final guard in `decideRoute`.
 * A default landing survives only when it is necessary — attachments
 * (default workspace), a pending new-expert suggestion, the user
 * naming / correcting / lessoning to the default, no non-default
 * expert on the roster, or no context, topic, lesson or capability
 * signal at all. Any such signal reroutes to its expert instead.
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

import { isSpaceExpertName } from '@/core/space-expert';
import {
  applyRouterConfidenceGate,
  distinctiveTokens,
  heuristicRoute,
  matchedDistinctiveTokens,
  pickSimilarThread,
  scoreHeuristicExperts,
  type MainChatRouteDecision,
  type RouteCandidateExpert,
} from '../main-chat';
import {
  applyLeaveContextSelfCheck,
  contextPriorityTarget,
  contextTextForScoring,
  hasExplicitNewTopicMarker,
  mostSimilarContext,
  type PreviousRouteContext,
} from '../routing-context';
import { bestCorrectionAgent, type RoutingCorrection } from '../routing-corrections';
import { decisiveLesson, relevantLessons, type RoutingLesson } from '../routing-lessons';
import { shouldAskRouteChoice, type RouteChoice } from '../routing-feedback';
import type { CascadeThresholds, ShadowRecord } from '../routing-shadow';
import {
  calibrateConfidence,
  capabilityBonus,
  cascadeRouteDecision,
  expertCapabilities,
  neededCapabilities,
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
  /** Configured space-builder expert id — never a routing candidate. */
  spaceAgentId?: string | null;
  /**
   * Experts with a task currently running (alpha.48 load awareness).
   * A busy winner yields to an idle same-capability expert only for
   * topic assignments — context pins, corrections, lessons, named
   * experts and attachments never move.
   */
  busyAgentIds?: readonly string[];
  /** Shadow-tuned cascade bars (alpha.48), clamped in the cascade. */
  cascadeThresholds?: CascadeThresholds | null;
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
  /** Runner-up + margin for shadow evaluation (alpha.48). */
  shadow: ShadowRecord | null;
  /** Human-readable evidence lines: why this expert (alpha.48). */
  explanation: string[];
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

/** Weakest topic/capability signal that still beats the default expert.
 * Far below the heuristic win bar (0.42): that bar decides between
 * specialists, this one only decides specialist-vs-default, and
 * Wilson's rule is that any real signal wins that contest. One unique
 * matched remit word scores ~0.15-0.2; a capability hit adds 0.12. */
export const DEFAULT_AVOIDANCE_MIN_SCORE = 0.15;

/**
 * Final default-avoidance guard (alpha.42). Called on every finished
 * decision; non-default decisions pass through untouched. A default
 * landing is rescued, in priority order, by: a relevant (even
 * non-decisive) lesson, the most similar context expert, the
 * classifier's own specialist pick that the confidence gate demoted,
 * or the best topic/capability signal. Necessary defaults stand:
 * attachments, a pending suggestion, an explicit user verdict for the
 * default (`corrected`), the user naming the default expert, an
 * explicit topic switch away from context with no other signal, or
 * genuinely no signal anywhere.
 */
function avoidUnnecessaryDefault(
  decision: MainChatRouteDecision,
  input: DecideRouteInput,
  roster: readonly RouteCandidateExpert[],
  corrected: boolean,
): MainChatRouteDecision {
  const { message, defaultAgentId } = input;
  if (
    decision.agentId !== defaultAgentId ||
    decision.suggestedExpert ||
    input.hasAttachments ||
    corrected ||
    !roster.some(row => row.agentId !== defaultAgentId)
  ) {
    return decision;
  }
  const squash = (value: string) => value.toLowerCase().replace(/\s+/g, '');
  const defaultExpert = roster.find(row => row.agentId === defaultAgentId);
  if (
    defaultExpert &&
    squash(defaultExpert.name).length >= 2 &&
    squash(message).includes(squash(defaultExpert.name))
  ) {
    return decision;
  }
  const onRoster = (agentId: string) => roster.some(row => row.agentId === agentId);
  const contextText = contextTextForScoring(input.contextSegments);
  // 1. Lesson: the user's own prior verdict, even below the decisive
  // bar, outranks a context-free default.
  if (input.lessons?.length) {
    const lesson = relevantLessons(message, input.lessons, 4, input.now).find(
      row => row.toAgentId !== defaultAgentId && onRoster(row.toAgentId),
    );
    if (lesson) {
      return {
        agentId: lesson.toAgentId,
        threadId: lesson.threadId,
        reason: `按分类教训，交给${lesson.toAgentName}`,
        confidence: decision.confidence ?? null,
        suggestedExpert: null,
        source: 'heuristic',
      };
    }
  }
  // 2. Context: some previous expert is always closer than the
  // default — unless the user explicitly switched topics.
  if (!hasExplicitNewTopicMarker(message)) {
    const segment = mostSimilarContext(
      message,
      input.contextSegments.filter(row => onRoster(row.agentId)),
      defaultAgentId,
    );
    if (segment) {
      // A confident classifier default on a self-contained message
      // whose distinctive words share nothing with the context is an
      // explicit new topic by content （订机票 after NAS talk): the
      // default is necessary there, context must not drag it back.
      const segmentText = [
        segment.threadTitle,
        segment.userText,
        segment.assistantText,
        segment.topicSummary ?? '',
        ...(segment.fingerprint ?? []),
      ].join(' ');
      const selfContainedNewTopic =
        (input.classifierDecision?.confidence ?? 0) >= 0.8 &&
        distinctiveTokens(message).size >= 3 &&
        matchedDistinctiveTokens(message, segmentText).length === 0;
      if (!selfContainedNewTopic) {
        return {
          agentId: segment.agentId,
          threadId: segment.threadId,
          reason: `延续上文，交给${segment.agentName}`,
          confidence: decision.confidence ?? null,
          suggestedExpert: null,
          source: 'followup',
        };
      }
    }
  }
  // 3. Topic / capability: the classifier's demoted specialist pick is
  // itself a topic signal; otherwise the best local signal wins.
  const classifierPick = input.classifierDecision;
  if (
    classifierPick &&
    classifierPick.agentId !== defaultAgentId &&
    onRoster(classifierPick.agentId)
  ) {
    const expert = roster.find(row => row.agentId === classifierPick.agentId);
    return {
      agentId: classifierPick.agentId,
      threadId:
        classifierPick.threadId &&
        (classifierPick.threadConfidence ?? classifierPick.confidence ?? 0) >= 0.85
          ? classifierPick.threadId
          : expert
            ? (pickSimilarThread(message, expert.threads, undefined, undefined, contextText)
                ?.threadId ?? null)
            : null,
      reason: classifierPick.reason ?? decision.reason ?? null,
      confidence: classifierPick.confidence ?? decision.confidence ?? null,
      suggestedExpert: null,
      source: 'router',
    };
  }
  const best = rankedForChoice(input, roster).find(row => row.agentId !== defaultAgentId);
  if (best && best.score >= DEFAULT_AVOIDANCE_MIN_SCORE && best.matched.length >= 1) {
    const expert = roster.find(row => row.agentId === best.agentId);
    return {
      agentId: best.agentId,
      threadId: expert
        ? (pickSimilarThread(message, expert.threads, undefined, undefined, contextText)
            ?.threadId ?? null)
        : null,
      reason: `按话题归属，交给${best.name}`,
      confidence: decision.confidence ?? null,
      suggestedExpert: null,
      source: 'heuristic',
    };
  }
  // Capability-only hit: no remit word matched, but the message needs
  // an action only this expert claims (e.g. phone/calendar).
  const capable = roster
    .filter(row => row.agentId !== defaultAgentId)
    .map(row => ({ row, bonus: capabilityBonus(message, row) }))
    .filter(entry => entry.bonus > 0)
    .sort((a, b) => b.bonus - a.bonus)[0];
  if (capable) {
    return {
      agentId: capable.row.agentId,
      threadId:
        pickSimilarThread(message, capable.row.threads, undefined, undefined, contextText)
          ?.threadId ?? null,
      reason: `按能力归属，交给${capable.row.name}`,
      confidence: decision.confidence ?? null,
      suggestedExpert: null,
      source: 'heuristic',
    };
  }
  return decision;
}

export function decideRoute(input: DecideRouteInput): DecideRouteResult {
  const { message, defaultAgentId } = input;
  const contextText = contextTextForScoring(input.contextSegments);
  const roster = input.candidates.filter(
    row =>
      row.agentId !== input.classifierAgentId &&
      row.agentId !== input.spaceAgentId &&
      !isClassifierExpertName(row.name) &&
      !isSpaceExpertName(row.name),
  );
  let decision: MainChatRouteDecision | null = null;
  let corrected = false;
  let method: ShadowRecord['method'] = 'other';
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
  // Explicitly naming the default expert （让通用助手看看） is the
  // user's own assignment — a necessary default that beats context
  // and topic signals (alpha.42).
  const defaultRow = roster.find(row => row.agentId === defaultAgentId);
  const namesDefaultExpert =
    defaultRow !== undefined &&
    squash(defaultRow.name).length >= 2 &&
    (squashedMessage.startsWith(squash(defaultRow.name)) ||
      ['让', '请', '叫', '找', '由'].some(prefix =>
        squashedMessage.includes(`${prefix}${squash(defaultRow.name)}`),
      ));
  if (namesDefaultExpert && !input.hasAttachments) {
    corrected = true;
    decision = {
      agentId: defaultAgentId,
      threadId: null,
      reason: `按你点名，交给${defaultRow.name}`,
      confidence: 0.95,
      suggestedExpert: null,
      source: 'pinned',
    };
  } else if (
    correction &&
    roster.some(row => row.agentId === correction.agentId) &&
    !input.hasAttachments
  ) {
    // A correction TO the default expert is the user's explicit
    // verdict — a necessary default (alpha.42), not a parking.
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
    method = 'lesson';
    decision = lessonDecision;
  } else if (input.hasAttachments) {
    decision = heuristicRoute(
      message,
      roster.filter(row => row.agentId === defaultAgentId),
      defaultAgentId,
      contextText,
    );
  } else if (contextClaim?.relation === 'followup') {
    // Context priority (alpha.40): a follow-up / continuation action
    // （把文件发我） belongs to the previous expert + thread outright.
    // It never reaches the cascade or classifier — fresh classification
    // of a message with no standalone topic only invents a switch.
    method = 'context';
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
      thresholds: input.cascadeThresholds ?? null,
      contextText,
    });
    if (decision) method = 'cascade';
    decision ??= input.semanticDecision ?? null;
    if (decision && method !== 'cascade') method = 'cascade';
    if (!decision) {
      if (input.classifierDecision === undefined) {
        return {
          decision: null,
          needsClassifier: true,
          calibratedConfidence: null,
          choice: null,
          corrected: false,
          shadow: null,
          explanation: [],
        };
      }
      method = 'classifier';
      decision = input.classifierDecision
        ? applyRouterConfidenceGate(
            input.classifierDecision,
            roster,
            message,
            defaultAgentId,
            contextText,
          )
        : null;
    }
  }
  decision ??= heuristicRoute(message, roster, defaultAgentId, contextText);

  // Continuity-first gate (alpha.54): the previous expert + thread
  // is the default decision; switching either needs overturn
  // evidence, or the decision pins back. Lessons/corrections
  // (corrected) and naming another expert are the user's own word
  // and overturn continuity outright.
  if (!input.hasAttachments && !corrected && !namesOtherExpert) {
    decision = applyLeaveContextSelfCheck(
      decision,
      message,
      input.contextSegments.filter(segment => roster.some(row => row.agentId === segment.agentId)),
      defaultAgentId,
    );
  }
  // A decision that continues the latest segment stands as-is:
  // default avoidance and load awareness must not re-switch it
  // without overturn evidence of their own.
  const latestSegment = input.contextSegments.find(segment =>
    roster.some(row => row.agentId === segment.agentId),
  );
  const continuesLatest =
    latestSegment !== undefined &&
    decision.agentId === latestSegment.agentId &&
    decision.threadId === latestSegment.threadId;

  // Default avoidance (alpha.42): audit the finished decision — a
  // default landing with any context/topic/lesson/capability signal
  // reroutes to that signal's expert. Necessary defaults stand.
  let finalDecision: MainChatRouteDecision = continuesLatest
    ? decision
    : avoidUnnecessaryDefault(decision, input, roster, corrected);

  // Load awareness (alpha.48): a busy topic winner yields to an idle
  // expert of comparable remit/capability instead of queueing behind
  // its running task. Context pins (followup), user verdicts
  // (corrected), named experts, attachments and new-expert
  // suggestions never move — continuity beats speed there.
  const ranked = rankedForChoice(input, roster);
  let loadNote: string | null = null;
  const busy = new Set(input.busyAgentIds ?? []);
  if (
    busy.has(finalDecision.agentId) &&
    !corrected &&
    !input.hasAttachments &&
    !finalDecision.suggestedExpert &&
    finalDecision.source !== 'followup' &&
    finalDecision.source !== 'pinned' &&
    !continuesLatest &&
    finalDecision.agentId !== defaultAgentId
  ) {
    const winnerRow = ranked.find(row => row.agentId === finalDecision.agentId);
    const winnerExpert = roster.find(row => row.agentId === finalDecision.agentId);
    const needed = neededCapabilities(message);
    const winnerCaps = new Set(winnerExpert ? expertCapabilities(winnerExpert) : []);
    const alternative = ranked.find(row => {
      if (row.agentId === finalDecision.agentId || row.agentId === defaultAgentId) return false;
      if (busy.has(row.agentId)) return false;
      // Comparable remit: within 0.15 of the winner's local score and
      // above the specialist-vs-default signal floor.
      if (!winnerRow || row.score < winnerRow.score - 0.15 || row.score < 0.42) return false;
      // Same capability when the message needs one: the substitute
      // must claim every needed tag the busy winner claimed.
      const expert = roster.find(item => item.agentId === row.agentId);
      if (!expert) return false;
      const caps = new Set(expertCapabilities(expert));
      return needed.every(tag => !winnerCaps.has(tag) || caps.has(tag));
    });
    if (alternative) {
      const expert = roster.find(row => row.agentId === alternative.agentId);
      loadNote = `${winnerExpert?.name ?? '原专家'}正忙，改由空闲的${alternative.name}处理`;
      finalDecision = {
        agentId: alternative.agentId,
        threadId: expert
          ? (pickSimilarThread(message, expert.threads, undefined, undefined, contextText)
              ?.threadId ?? null)
          : null,
        reason: loadNote,
        confidence: finalDecision.confidence ?? null,
        suggestedExpert: null,
        source: 'heuristic',
      };
    }
  }

  // Shadow record (alpha.48): runner-up + margin from the local
  // ranking, whatever layer decided — verdicts tune the bars later.
  const winnerScore = ranked.find(row => row.agentId === finalDecision.agentId)?.score ?? 0;
  const runnerUp = ranked.find(row => row.agentId !== finalDecision.agentId) ?? null;
  const shadow: ShadowRecord = {
    method,
    winnerAgentId: finalDecision.agentId,
    runnerUpAgentId: runnerUp?.agentId ?? null,
    runnerUpName: runnerUp?.name ?? null,
    winnerScore,
    runnerUpScore: runnerUp?.score ?? 0,
    margin: winnerScore - (runnerUp?.score ?? 0),
  };

  // Explanation evidence (alpha.48): lesson / context / topic words /
  // runner-up gap / load note — shown on long-press of the route chip.
  const explanation: string[] = [];
  if (finalDecision.reason) explanation.push(finalDecision.reason);
  if (input.lessons?.length) {
    const hit = relevantLessons(message, input.lessons, 4, input.now).find(
      row => row.toAgentId === finalDecision.agentId,
    );
    if (hit) explanation.push(`分类教训：${hit.reason || `同类消息应交给${hit.toAgentName}`}`);
  }
  const contextHit = input.contextSegments.find(row => row.agentId === finalDecision.agentId);
  if (contextHit) {
    explanation.push(
      `上下文：延续「${contextHit.threadTitle || contextHit.userText.slice(0, 30)}」的对话`,
    );
  }
  const matched = ranked.find(row => row.agentId === finalDecision.agentId)?.matched ?? [];
  if (matched.length) explanation.push(`话题证据：${matched.slice(0, 5).join('、')}`);
  if (runnerUp) {
    explanation.push(
      `第二名 ${runnerUp.name}，本地分差 ${shadow.margin >= 0 ? '+' : ''}${shadow.margin.toFixed(2)}`,
    );
  }
  if (loadNote && !explanation.includes(loadNote)) explanation.push(loadNote);

  const calibratedConfidence = calibrateConfidence(
    finalDecision.confidence ?? null,
    input.feedbackStats?.[finalDecision.agentId] ?? null,
  );
  finalDecision = { ...finalDecision, confidence: calibratedConfidence };

  // Genuinely ambiguous assignment asks once instead of guessing.
  // Never for corrected/context continuations, attachments, or a
  // pending new-expert suggestion. Low *calibrated* confidence counts:
  // an expert the user keeps reassigning away from earns the prompt.
  const choice =
    !input.hasAttachments &&
    !corrected &&
    finalDecision.source !== 'followup' &&
    !finalDecision.suggestedExpert
      ? shouldAskRouteChoice({
          ranked: rankedForChoice(input, roster),
          defaultAgentId,
          confidence: calibratedConfidence,
          chosenAgentId: finalDecision.agentId,
        })
      : null;

  return {
    decision: finalDecision,
    needsClassifier: false,
    calibratedConfidence,
    choice,
    corrected,
    shadow,
    explanation,
  };
}

/** Applies a one-tap choice pick inside the chosen expert (rule 2). */
export function applyRouteChoicePick(
  decision: MainChatRouteDecision,
  pickedAgentId: string,
  message: string,
  candidates: readonly RouteCandidateExpert[],
  contextText = '',
): MainChatRouteDecision {
  if (pickedAgentId === decision.agentId) return decision;
  const candidate = candidates.find(row => row.agentId === pickedAgentId);
  return {
    agentId: pickedAgentId,
    threadId: candidate
      ? (pickSimilarThread(message, candidate.threads, undefined, undefined, contextText)
          ?.threadId ?? null)
      : null,
    reason: null,
    suggestedExpert: null,
    confidence: decision.confidence ?? null,
    source: 'pinned',
  };
}
