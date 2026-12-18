/**
 * Which stop a horizontal slider should sit on. `x` is the touch inside a
 * track of `width`; `count` stops are spread evenly, and the result is the
 * nearest one.
 */
export function snapStopIndex(x: number, width: number, count: number): number {
  'worklet';
  if (count <= 1 || width <= 0) {
    return 0;
  }
  const ratio = Math.min(1, Math.max(0, x / width));
  return Math.round(ratio * (count - 1));
}
