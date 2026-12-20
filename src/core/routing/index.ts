/**
 * Fork extension (alpha.32): routing core module group.
 *
 * Expert assignment is encapsulated here, pure TypeScript with no
 * React/RN dependency. The outside world sees one decision entry
 * (`decideRoute`) plus the profile/feedback persistence shapes; each
 * concern stays an independent submodule composed behind it:
 *
 * - `decide.ts` — cascade composition + Wilson's three rules
 * - `../routing-strategy.ts` — cascade gate, confidence calibration,
 *   learned expert profiles, capability awareness, feedback stats
 * - `../routing-context.ts` — bounded context segments + fallback
 * - `../routing-corrections.ts` — reassignment learning samples
 * - `../routing-feedback.ts` — when to ask a one-tap choice
 * - `../semantic-routing.ts` — embedding recall gate
 * - `../main-chat.ts` — classifier prompt/parse/gate, heuristic scores
 * - `../main-chat-index.ts` — local expert/conversation index
 *
 * Screens collect inputs and present outputs; they hold no rules.
 */

export {
  applyRouteChoicePick,
  CLASSIFIER_EXPERT_NAME,
  decideRoute,
  isClassifierExpertName,
  type DecideRouteInput,
  type DecideRouteResult,
} from './decide';
export {
  buildExpertKeywordIndex,
  buildExpertProfile,
  calibrateConfidence,
  expertPerformance,
  feedbackSummary,
  mergeLearnedTopics,
  neededCapabilities,
  parseExpertProfiles,
  parseFeedbackStats,
  performanceWeights,
  profileStale,
  recordRouteFeedback,
  serializeExpertProfiles,
  serializeFeedbackStats,
  type CapabilityTag,
  type ExpertFeedbackStats,
  type ExpertKeywordIndex,
  type ExpertPerformance,
  type ExpertProfile,
  type RouteFeedbackEvent,
  type RoutingFeedbackStats,
} from '../routing-strategy';
export {
  applyLeaveContextSelfCheck,
  fingerprintMatchScore,
  leaveContextJustification,
  mostSimilarContext,
  recentRouteContexts,
  topicSegments,
  type PreviousRouteContext,
  type TopicSegment,
} from '../routing-context';
export type { RoutingCorrection } from '../routing-corrections';
export {
  arbitrateLessons,
  decisiveLesson,
  formatLessonsForPrompt,
  lessonStrength,
  makeLesson,
  mergeLessons,
  parseLessons,
  relevantLessons,
  serializeLessons,
  ROUTING_LESSONS_KEY,
  type RoutingLesson,
  type RoutingLessonKind,
} from '../routing-lessons';
export type { RouteChoice } from '../routing-feedback';
export {
  emptyShadowState,
  parseShadowState,
  recordShadowDecision,
  recordShadowOutcome,
  serializeShadowState,
  ROUTING_SHADOW_KEY,
  type CascadeThresholds,
  type ShadowRecord,
  type ShadowState,
} from '../routing-shadow';
export { deriveRemitDescription } from '../routing-strategy';
