import { healthDayWindows } from '../health-summary';

describe('healthDayWindows', () => {
  it('returns local calendar days ending today, oldest first', () => {
    const now = new Date(2026, 11, 18, 15, 30);
    const windows = healthDayWindows(3, now);
    expect(windows.map(window => window.date)).toEqual(['2026-12-16', '2026-12-17', '2026-12-18']);
    expect(windows[2]?.start).toBe(new Date(2026, 11, 18).getTime());
    expect(windows[2]?.end).toBe(new Date(2026, 11, 19).getTime());
    // Windows are contiguous.
    expect(windows[0]?.end).toBe(windows[1]?.start);
  });

  it('crosses month boundaries', () => {
    const windows = healthDayWindows(2, new Date(2026, 0, 1, 9, 0));
    expect(windows.map(window => window.date)).toEqual(['2025-12-31', '2026-01-01']);
  });

  it('clamps the window count to 1..30', () => {
    const now = new Date(2026, 5, 15);
    expect(healthDayWindows(0, now)).toHaveLength(1);
    expect(healthDayWindows(90, now)).toHaveLength(30);
  });
});
