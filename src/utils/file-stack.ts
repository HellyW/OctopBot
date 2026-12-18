/**
 * Fan-fold file stack decisions, kept pure so the geometry and snap rules
 * are testable without a gesture runtime. Distances are points, velocities
 * points/second. The stack shows one card in front; its neighbours peek
 * out rotated behind it, and a horizontal swipe brings the next card up.
 */

/** Cards visible in the fan (front + peeking neighbours on each side). */
export const STACK_VISIBLE = 5;
/** Rotation of the outermost visible card, degrees. */
const MAX_ROTATE = 7;
/** Horizontal peek of the outermost visible card, points. */
const MAX_SHIFT = 26;
/** Scale of the outermost visible card. */
const MIN_SCALE = 0.92;
/** Swipe distance that changes card regardless of velocity. */
export const STACK_SWIPE_DISTANCE = 56;
/** Flick speed that changes card regardless of distance. */
export const STACK_SWIPE_VELOCITY = 420;

export interface StackTransform {
  rotate: number;
  translateX: number;
  scale: number;
  opacity: number;
  zIndex: number;
}

/**
 * Where a card sits in the fan. `offset` is its signed distance from the
 * front card (fractional while dragging, so the fan follows the finger);
 * cards beyond the visible window fade out behind the stack.
 */
export function stackTransform(offset: number): StackTransform {
  'worklet';
  const clamped = Math.max(-2, Math.min(2, offset));
  const depth = Math.abs(clamped);
  return {
    rotate: (clamped / 2) * MAX_ROTATE,
    translateX: (clamped / 2) * MAX_SHIFT,
    scale: 1 - (depth / 2) * (1 - MIN_SCALE),
    opacity: Math.abs(offset) > 2 ? 0 : 1 - depth * 0.12,
    zIndex: 100 - Math.round(depth * 10),
  };
}

/** Whether a card at this offset should render at all. */
export function stackVisible(offset: number): boolean {
  'worklet';
  return Math.abs(offset) <= 2;
}

/**
 * Index a released swipe settles on: left brings the next card forward,
 * right goes back; a short slow drag stays. Clamped to the group, so the
 * ends rubber-band back instead of wrapping.
 */
export function stackSnapIndex(
  index: number,
  count: number,
  translationX: number,
  velocityX: number,
): number {
  'worklet';
  if (count <= 1) {
    return 0;
  }
  let next = index;
  if (translationX < -STACK_SWIPE_DISTANCE || velocityX < -STACK_SWIPE_VELOCITY) {
    next = index + 1;
  } else if (translationX > STACK_SWIPE_DISTANCE || velocityX > STACK_SWIPE_VELOCITY) {
    next = index - 1;
  }
  return Math.max(0, Math.min(count - 1, next));
}

/** Fractional front position while dragging, for follow-finger transforms. */
export function stackDragPosition(index: number, count: number, translationX: number): number {
  'worklet';
  // One card-width of travel moves the fan by one card; the ends resist.
  const raw = index - translationX / 160;
  const min = -0.35;
  const max = Math.max(0, count - 1) + 0.35;
  return Math.max(min, Math.min(max, raw));
}
