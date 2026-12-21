/**
 * Sheet swipe decisions, kept pure so the thresholds are testable without
 * a gesture runtime. Distances are points, velocities points/second.
 */

/** Rightward drag past which releasing dismisses instead of settling back. */
export const SHEET_SWIPE_RIGHT_DISTANCE = 72;
/** Rightward flick speed that dismisses regardless of distance. */
export const SHEET_SWIPE_RIGHT_VELOCITY = 600;

/** Sheet offset while dragging right: follows the finger, never leftward. */
export function sheetSwipeRightOffset(translationX: number): number {
  'worklet';
  return Math.max(0, translationX);
}

/** Whether a released rightward drag should dismiss instead of settling back. */
export function shouldDismissSheetRight(translationX: number, velocityX: number): boolean {
  'worklet';
  return translationX > SHEET_SWIPE_RIGHT_DISTANCE || velocityX > SHEET_SWIPE_RIGHT_VELOCITY;
}

/**
 * Rightward swipe dismissal is a sink, not a slide: the finger drags right,
 * the sheet drifts only a little that way while sinking below its resting
 * place and fading, so releasing past the threshold lets it keep sinking
 * off the bottom instead of shooting sideways. All of it derives from one
 * progress value, so settling back reverses the same motion smoothly.
 */

/** Fraction of the window width a rightward drag spans to reach full sink. */
export const SHEET_SWIPE_RIGHT_SPAN = 0.6;

/** How far the sheet drifts right per point of finger travel. */
const DRIFT_RATIO = 0.38;

/** Dismissal progress 0..1 for a rightward drag. */
export function sheetSwipeRightProgress(translationX: number, windowWidth: number): number {
  'worklet';
  const span = Math.max(1, windowWidth * SHEET_SWIPE_RIGHT_SPAN);
  return Math.min(1, Math.max(0, translationX / span));
}

/** Drag distance that takes the sink to completion (the exit target). */
export function sheetSwipeRightFullDistance(windowWidth: number): number {
  'worklet';
  return Math.max(1, windowWidth * SHEET_SWIPE_RIGHT_SPAN);
}

/** Sideways drift while sinking: follows the finger, damped. */
export function sheetSwipeRightDrift(translationX: number): number {
  'worklet';
  return sheetSwipeRightOffset(translationX) * DRIFT_RATIO;
}

/**
 * Downward sink while dragging right. Eased so the first points barely
 * move it and the sink deepens as the drag commits; at full progress the
 * sheet has sunk a whole window height, off the bottom.
 */
export function sheetSwipeRightSink(
  translationX: number,
  windowWidth: number,
  windowHeight: number,
): number {
  'worklet';
  const progress = sheetSwipeRightProgress(translationX, windowWidth);
  return Math.pow(progress, 1.8) * Math.max(0, windowHeight);
}

/** Sheet opacity while sinking: stays legible early, gone at full sink. */
export function sheetSwipeRightOpacity(translationX: number, windowWidth: number): number {
  'worklet';
  const progress = sheetSwipeRightProgress(translationX, windowWidth);
  return 1 - Math.pow(progress, 2.2);
}

/** Slight shrink as the sheet sinks away. */
export function sheetSwipeRightScale(translationX: number, windowWidth: number): number {
  'worklet';
  return 1 - sheetSwipeRightProgress(translationX, windowWidth) * 0.03;
}
