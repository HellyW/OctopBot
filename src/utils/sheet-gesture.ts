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
