import { drawerDragProgress, shouldCloseDrawer, shouldOpenDrawer } from '@/utils/drawer-gesture';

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
