/**
 * Drawer swipe decisions, kept pure so the thresholds are testable without
 * a gesture runtime. Distances are points, velocities points/second.
 */

/** Leftward drag past which releasing closes the drawer. */
export const DRAWER_CLOSE_DISTANCE = 64;
/** Leftward flick speed that closes regardless of distance. */
export const DRAWER_CLOSE_VELOCITY = 500;
/** Rightward edge drag past which releasing opens the drawer. */
export const DRAWER_OPEN_DISTANCE = 48;
/** Rightward flick speed that opens regardless of distance. */
export const DRAWER_OPEN_VELOCITY = 500;

/** Open fraction while dragging, clamped to the panel's travel. */
export function drawerDragProgress(
  startProgress: number,
  translationX: number,
  panelWidth: number,
): number {
  'worklet';
  if (panelWidth <= 0) {
    return startProgress;
  }
  return Math.min(1, Math.max(0, startProgress + translationX / panelWidth));
}

/** Whether a released leftward drag should close instead of snapping back. */
export function shouldCloseDrawer(draggedDistance: number, velocityX: number): boolean {
  'worklet';
  return draggedDistance > DRAWER_CLOSE_DISTANCE || velocityX < -DRAWER_CLOSE_VELOCITY;
}

/** Whether a released rightward edge drag should open the drawer. */
export function shouldOpenDrawer(translationX: number, velocityX: number): boolean {
  'worklet';
  return translationX > DRAWER_OPEN_DISTANCE || velocityX > DRAWER_OPEN_VELOCITY;
}
