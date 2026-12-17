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

/** Flick speed (pt/s) that decides the snap regardless of position. */
export const DRAWER_SNAP_VELOCITY = 450;
/** Seconds of velocity projected into the snap decision. */
const SNAP_PROJECTION = 0.12;

/**
 * Where a released drag settles: a fast flick wins outright, otherwise the
 * release position projected a beat ahead by its velocity decides, so a
 * slow drag past halfway opens and one short of it falls back.
 */
export function drawerSnapTarget(progress: number, velocityX: number, panelWidth: number): 0 | 1 {
  'worklet';
  if (velocityX > DRAWER_SNAP_VELOCITY) {
    return 1;
  }
  if (velocityX < -DRAWER_SNAP_VELOCITY) {
    return 0;
  }
  const projected =
    panelWidth > 0 ? progress + (velocityX * SNAP_PROJECTION) / panelWidth : progress;
  return projected >= 0.5 ? 1 : 0;
}

/** Main surface recede at full drawer progress (Muse-style card shrink). */
export const DRAWER_MAIN_SCALE = 0.96;
export const DRAWER_MAIN_RADIUS = 24;
export const DRAWER_MAIN_SHIFT = 12;

/**
 * Main-content transform for a drawer progress fraction: the surface
 * shrinks slightly, shifts toward the trailing edge and gains rounded
 * corners as the drawer arrives, all linear in progress so it tracks the
 * finger frame for frame.
 */
export function drawerMainTransform(progress: number): {
  scale: number;
  translateX: number;
  borderRadius: number;
} {
  'worklet';
  const p = Math.min(1, Math.max(0, progress));
  return {
    scale: 1 - (1 - DRAWER_MAIN_SCALE) * p,
    translateX: DRAWER_MAIN_SHIFT * p,
    borderRadius: DRAWER_MAIN_RADIUS * p,
  };
}

/** Spring that settles the panel: critically damped-ish, no overshoot bounce. */
export const DRAWER_SPRING = {
  damping: 32,
  stiffness: 320,
  mass: 1,
  overshootClamping: true,
} as const;
