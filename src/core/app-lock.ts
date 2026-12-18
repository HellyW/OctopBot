/**
 * Pure lock-timing logic for the biometric app lock. The provider in
 * `src/features/app-lock.tsx` owns AppState and storage; this module only
 * decides whether a foreground return must re-lock.
 */

/** Background grace period before the lock re-arms. */
export const LOCK_TIMEOUT_MS = 60_000;

export function needsLockOnForeground(input: {
  enabled: boolean;
  /** Epoch ms when the app last left the foreground, null if it never did. */
  backgroundedAt: number | null;
  now: number;
  timeoutMs?: number;
}): boolean {
  if (!input.enabled || input.backgroundedAt === null) {
    return false;
  }
  return input.now - input.backgroundedAt >= (input.timeoutMs ?? LOCK_TIMEOUT_MS);
}
