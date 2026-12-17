import {
  DRAWER_MAIN_RADIUS,
  DRAWER_MAIN_SCALE,
  DRAWER_MAIN_SHIFT,
  drawerDragProgress,
  drawerMainTransform,
  drawerSnapTarget,
  shouldCloseDrawer,
  shouldOpenDrawer,
} from '@/utils/drawer-gesture';

describe('drawerDragProgress', () => {
  it('follows the finger as a fraction of the panel width', () => {
    expect(drawerDragProgress(1, -100, 400)).toBe(0.75);
    expect(drawerDragProgress(0, 100, 400)).toBe(0.25);
  });

  it('clamps past both ends', () => {
    expect(drawerDragProgress(1, 50, 400)).toBe(1);
    expect(drawerDragProgress(1, -500, 400)).toBe(0);
  });

  it('keeps the start fraction for a degenerate width', () => {
    expect(drawerDragProgress(1, -100, 0)).toBe(1);
  });
});

describe('shouldCloseDrawer', () => {
  it('closes past the distance threshold', () => {
    expect(shouldCloseDrawer(65, 0)).toBe(true);
    expect(shouldCloseDrawer(64, 0)).toBe(false);
  });

  it('closes on a fast leftward flick', () => {
    expect(shouldCloseDrawer(10, -501)).toBe(true);
    expect(shouldCloseDrawer(10, -500)).toBe(false);
  });

  it('snaps back for a slow short drag', () => {
    expect(shouldCloseDrawer(20, -100)).toBe(false);
  });
});

describe('shouldOpenDrawer', () => {
  it('opens past the distance threshold', () => {
    expect(shouldOpenDrawer(49, 0)).toBe(true);
    expect(shouldOpenDrawer(48, 0)).toBe(false);
  });

  it('opens on a fast rightward flick', () => {
    expect(shouldOpenDrawer(10, 501)).toBe(true);
    expect(shouldOpenDrawer(10, 500)).toBe(false);
  });

  it('ignores leftward or slow short drags', () => {
    expect(shouldOpenDrawer(-80, -900)).toBe(false);
    expect(shouldOpenDrawer(20, 100)).toBe(false);
  });
});

describe('drawerSnapTarget', () => {
  it('opens past halfway and closes short of it at rest', () => {
    expect(drawerSnapTarget(0.6, 0, 320)).toBe(1);
    expect(drawerSnapTarget(0.4, 0, 320)).toBe(0);
    expect(drawerSnapTarget(0.5, 0, 320)).toBe(1);
  });

  it('lets a fast flick win over position', () => {
    expect(drawerSnapTarget(0.1, 600, 320)).toBe(1);
    expect(drawerSnapTarget(0.9, -600, 320)).toBe(0);
  });

  it('projects moderate velocity into the decision', () => {
    // 0.45 + 300*0.12/320 ≈ 0.56 → opens; mirrored drag closes.
    expect(drawerSnapTarget(0.45, 300, 320)).toBe(1);
    expect(drawerSnapTarget(0.55, -300, 320)).toBe(0);
  });

  it('falls back to position for a degenerate width', () => {
    expect(drawerSnapTarget(0.6, 100, 0)).toBe(1);
    expect(drawerSnapTarget(0.4, 100, 0)).toBe(0);
  });
});

describe('drawerMainTransform', () => {
  it('is identity when closed and fully receded when open', () => {
    expect(drawerMainTransform(0)).toEqual({ scale: 1, translateX: 0, borderRadius: 0 });
    expect(drawerMainTransform(1)).toEqual({
      scale: DRAWER_MAIN_SCALE,
      translateX: DRAWER_MAIN_SHIFT,
      borderRadius: DRAWER_MAIN_RADIUS,
    });
  });

  it('interpolates linearly and clamps out-of-range progress', () => {
    const mid = drawerMainTransform(0.5);
    expect(mid.scale).toBeCloseTo((1 + DRAWER_MAIN_SCALE) / 2);
    expect(mid.borderRadius).toBe(DRAWER_MAIN_RADIUS / 2);
    expect(drawerMainTransform(2)).toEqual(drawerMainTransform(1));
    expect(drawerMainTransform(-1)).toEqual(drawerMainTransform(0));
  });
});
