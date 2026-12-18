import {
  DRAWER_MAIN_RADIUS,
  DRAWER_MAIN_SCALE,
  DRAWER_MAIN_SHIFT,
  drawerDragProgress,
  drawerMainTransform,
  chatSwipeSide,
  drawerSnapTarget,
  sidePanelMainTransform,
  sidePanelSnapTarget,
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

describe('chatSwipeSide', () => {
  it('locks rightward to the drawer and leftward to the expert panel', () => {
    expect(chatSwipeSide(40, 4)).toBe('drawer');
    expect(chatSwipeSide(-40, 4)).toBe('expert');
  });

  it('stays undecided below the lock distance', () => {
    expect(chatSwipeSide(13, 0)).toBeNull();
    expect(chatSwipeSide(-13, 0)).toBeNull();
    expect(chatSwipeSide(14, 0)).toBe('drawer');
  });

  it('never claims a mostly-vertical drag', () => {
    expect(chatSwipeSide(30, 40)).toBeNull();
    expect(chatSwipeSide(-30, -40)).toBeNull();
    // Exactly at the dominance ratio it locks.
    expect(chatSwipeSide(36, 30)).toBe('drawer');
  });
});

describe('sidePanelSnapTarget', () => {
  it('mirrors the drawer decision for the expert panel', () => {
    // Opening moves leftward: a fast leftward flick opens, rightward closes.
    expect(sidePanelSnapTarget(0.2, -600, 320, -1)).toBe(1);
    expect(sidePanelSnapTarget(0.8, 600, 320, -1)).toBe(0);
    expect(sidePanelSnapTarget(0.6, 0, 320, -1)).toBe(1);
    expect(sidePanelSnapTarget(0.4, 0, 320, -1)).toBe(0);
  });

  it('matches drawerSnapTarget for the drawer side', () => {
    expect(sidePanelSnapTarget(0.45, 300, 320, 1)).toBe(drawerSnapTarget(0.45, 300, 320));
    expect(sidePanelSnapTarget(0.55, -300, 320, 1)).toBe(drawerSnapTarget(0.55, -300, 320));
  });
});

describe('sidePanelMainTransform', () => {
  it('shifts right for the drawer and left for the expert panel', () => {
    expect(sidePanelMainTransform(1, 0).translateX).toBe(DRAWER_MAIN_SHIFT);
    expect(sidePanelMainTransform(0, 1).translateX).toBe(-DRAWER_MAIN_SHIFT);
    expect(sidePanelMainTransform(0, 0)).toEqual({ scale: 1, translateX: 0, borderRadius: 0 });
  });

  it('lets the further-open panel drive scale and radius', () => {
    const t = sidePanelMainTransform(0.25, 0.75);
    expect(t.scale).toBeCloseTo(drawerMainTransform(0.75).scale);
    expect(t.borderRadius).toBe(drawerMainTransform(0.75).borderRadius);
    expect(t.translateX).toBeCloseTo(-DRAWER_MAIN_SHIFT / 2);
  });
});
