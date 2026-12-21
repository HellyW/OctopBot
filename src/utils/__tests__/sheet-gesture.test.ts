import {
  SHEET_SWIPE_RIGHT_DISTANCE,
  SHEET_SWIPE_RIGHT_VELOCITY,
  sheetSwipeRightOffset,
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
