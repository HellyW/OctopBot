import {
  SHEET_SWIPE_RIGHT_DISTANCE,
  SHEET_SWIPE_RIGHT_VELOCITY,
  sheetSwipeRightFullDistance,
  sheetSwipeRightOffset,
  sheetSwipeRightOpacity,
  sheetSwipeRightProgress,
  sheetSwipeRightSink,
  sheetSwipeRightTransform,
  shouldDismissSheetRight,
} from '@/utils/sheet-gesture';

describe('sheetSwipeRightOffset', () => {
  it('follows the finger rightward', () => {
    expect(sheetSwipeRightOffset(40)).toBe(40);
  });

  it('never moves left of rest', () => {
    expect(sheetSwipeRightOffset(-40)).toBe(0);
  });
});

describe('shouldDismissSheetRight', () => {
  it('dismisses past the distance threshold', () => {
    expect(shouldDismissSheetRight(SHEET_SWIPE_RIGHT_DISTANCE + 1, 0)).toBe(true);
    expect(shouldDismissSheetRight(SHEET_SWIPE_RIGHT_DISTANCE, 0)).toBe(false);
  });

  it('dismisses on a fast rightward flick', () => {
    expect(shouldDismissSheetRight(10, SHEET_SWIPE_RIGHT_VELOCITY + 1)).toBe(true);
    expect(shouldDismissSheetRight(10, SHEET_SWIPE_RIGHT_VELOCITY)).toBe(false);
  });

  it('settles back for a slow short drag or a leftward flick', () => {
    expect(shouldDismissSheetRight(30, 100)).toBe(false);
    expect(shouldDismissSheetRight(30, -900)).toBe(false);
  });
});

describe('rightward sink', () => {
  const width = 390;
  const height = 844;

  it('progress runs 0..1 over the span and clamps', () => {
    expect(sheetSwipeRightProgress(0, width)).toBe(0);
    expect(sheetSwipeRightProgress(-50, width)).toBe(0);
    expect(sheetSwipeRightProgress(sheetSwipeRightFullDistance(width), width)).toBe(1);
    expect(sheetSwipeRightProgress(width * 2, width)).toBe(1);
  });

  it('sinks gradually: barely at first, deeper as the drag commits', () => {
    const early = sheetSwipeRightSink(24, width, height);
    const threshold = sheetSwipeRightSink(SHEET_SWIPE_RIGHT_DISTANCE, width, height);
    const late = sheetSwipeRightSink(160, width, height);
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(threshold);
    expect(threshold).toBeLessThan(late);
    // Eased, not linear: the first quarter of the span sinks far less
    // than a quarter of the height.
    expect(sheetSwipeRightSink(width * 0.15, width, height)).toBeLessThan(height * 0.25);
  });

  it('sinks a whole window height at full progress, off the bottom', () => {
    expect(sheetSwipeRightSink(sheetSwipeRightFullDistance(width), width, height)).toBe(height);
    expect(sheetSwipeRightSink(0, width, height)).toBe(0);
  });

  it('never moves horizontally: translateX is 0 at every drag distance', () => {
    for (const drag of [-100, 0, 24, SHEET_SWIPE_RIGHT_DISTANCE, 160, width, width * 2]) {
      expect(sheetSwipeRightTransform(drag, width, height).translateX).toBe(0);
    }
    const mid = sheetSwipeRightTransform(160, width, height);
    expect(mid.translateY).toBeGreaterThan(0);
    expect(mid.opacity).toBeLessThan(1);
  });

  it('fades as it sinks, gone at full progress', () => {
    expect(sheetSwipeRightOpacity(0, width)).toBe(1);
    expect(sheetSwipeRightOpacity(SHEET_SWIPE_RIGHT_DISTANCE, width)).toBeGreaterThan(0.8);
    expect(sheetSwipeRightOpacity(sheetSwipeRightFullDistance(width), width)).toBe(0);
  });
});
