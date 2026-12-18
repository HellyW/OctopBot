import { snapStopIndex } from '../snap-stop';

describe('snapStopIndex', () => {
  const width = 300;

  it('sits on the nearest of three stops', () => {
    expect(snapStopIndex(0, width, 3)).toBe(0);
    expect(snapStopIndex(70, width, 3)).toBe(0);
    expect(snapStopIndex(80, width, 3)).toBe(1);
    expect(snapStopIndex(150, width, 3)).toBe(1);
    expect(snapStopIndex(230, width, 3)).toBe(2);
    expect(snapStopIndex(width, width, 3)).toBe(2);
  });

  it('clamps a touch that lands outside the track', () => {
    expect(snapStopIndex(-20, width, 3)).toBe(0);
    expect(snapStopIndex(width + 40, width, 3)).toBe(2);
  });

  it('stays on the only stop', () => {
    expect(snapStopIndex(10, 0, 3)).toBe(0);
    expect(snapStopIndex(10, width, 1)).toBe(0);
  });
});
