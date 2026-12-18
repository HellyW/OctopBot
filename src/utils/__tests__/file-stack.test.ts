import { stackDragPosition, stackSnapIndex, stackTransform, stackVisible } from '../file-stack';

describe('stackTransform', () => {
  it('keeps the front card flat and full size', () => {
    expect(stackTransform(0)).toMatchObject({ rotate: 0, translateX: 0, scale: 1, opacity: 1 });
  });

  it('fans neighbours out symmetrically', () => {
    const right = stackTransform(1);
    const left = stackTransform(-1);
    expect(right.rotate).toBe(-left.rotate);
    expect(right.translateX).toBe(-left.translateX);
    expect(right.scale).toBe(left.scale);
    expect(right.scale).toBeLessThan(1);
  });

  it('clamps beyond the visible window and fades out', () => {
    expect(stackTransform(9).rotate).toBe(stackTransform(2).rotate);
    expect(stackTransform(3).opacity).toBe(0);
    expect(stackVisible(2)).toBe(true);
    expect(stackVisible(2.5)).toBe(false);
  });

  it('orders z by depth', () => {
    expect(stackTransform(0).zIndex).toBeGreaterThan(stackTransform(1).zIndex);
    expect(stackTransform(1).zIndex).toBeGreaterThan(stackTransform(2).zIndex);
  });
});

describe('stackSnapIndex', () => {
  it('left swipe advances, right swipe goes back', () => {
    expect(stackSnapIndex(1, 5, -80, 0)).toBe(2);
    expect(stackSnapIndex(1, 5, 80, 0)).toBe(0);
  });

  it('a flick changes card even when short', () => {
    expect(stackSnapIndex(1, 5, -10, -600)).toBe(2);
    expect(stackSnapIndex(1, 5, 10, 600)).toBe(0);
  });

  it('a short slow drag stays', () => {
    expect(stackSnapIndex(2, 5, -20, -100)).toBe(2);
  });

  it('clamps at both ends instead of wrapping', () => {
    expect(stackSnapIndex(0, 5, 200, 900)).toBe(0);
    expect(stackSnapIndex(4, 5, -200, -900)).toBe(4);
    expect(stackSnapIndex(0, 1, -200, -900)).toBe(0);
  });
});

describe('stackDragPosition', () => {
  it('follows the finger fractionally', () => {
    expect(stackDragPosition(2, 5, -80)).toBeCloseTo(2.5);
    expect(stackDragPosition(2, 5, 80)).toBeCloseTo(1.5);
  });

  it('resists past the ends', () => {
    expect(stackDragPosition(0, 5, 400)).toBeGreaterThanOrEqual(-0.35);
    expect(stackDragPosition(4, 5, -400)).toBeLessThanOrEqual(4.35);
  });
});
