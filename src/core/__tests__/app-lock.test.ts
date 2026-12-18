import { LOCK_TIMEOUT_MS, needsLockOnForeground } from '../app-lock';

describe('needsLockOnForeground', () => {
  const backgroundedAt = 1_000_000;

  it('re-locks after the grace period', () => {
    expect(
      needsLockOnForeground({
        enabled: true,
        backgroundedAt,
        now: backgroundedAt + LOCK_TIMEOUT_MS,
      }),
    ).toBe(true);
    expect(
      needsLockOnForeground({
        enabled: true,
        backgroundedAt,
        now: backgroundedAt + LOCK_TIMEOUT_MS * 10,
      }),
    ).toBe(true);
  });

  it('stays unlocked inside the grace period', () => {
    expect(
      needsLockOnForeground({ enabled: true, backgroundedAt, now: backgroundedAt + 5_000 }),
    ).toBe(false);
  });

  it('never locks when disabled or never backgrounded', () => {
    expect(
      needsLockOnForeground({
        enabled: false,
        backgroundedAt,
        now: backgroundedAt + LOCK_TIMEOUT_MS * 10,
      }),
    ).toBe(false);
    expect(
      needsLockOnForeground({ enabled: true, backgroundedAt: null, now: backgroundedAt }),
    ).toBe(false);
  });
});
