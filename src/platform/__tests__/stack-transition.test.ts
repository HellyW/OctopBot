import { EDGE_BACK_GESTURE_OPTIONS, HORIZONTAL_GESTURE_OWNED_OPTIONS } from '../stack-transition';

describe('stack gesture policy', () => {
  it('keeps ordinary back navigation on the leading edge only', () => {
    expect(EDGE_BACK_GESTURE_OPTIONS).toEqual({
      fullScreenGestureEnabled: false,
    });
  });

  it('keeps the native stack pop from racing in-app horizontal gestures', () => {
    expect(HORIZONTAL_GESTURE_OWNED_OPTIONS).toEqual({
      gestureEnabled: false,
      fullScreenGestureEnabled: false,
    });
  });
});
