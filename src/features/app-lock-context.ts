import { createContext, useContext } from 'react';

/**
 * Isolated from `app-lock.tsx` so Fast Refresh of provider logic does not
 * recreate the context object (which would make consumers see `null`).
 */

export interface AppLockValue {
  /** The user turned the biometric lock on. */
  enabled: boolean;
  /** A face/finger is enrolled on this device (null while checking). */
  available: boolean | null;
  /**
   * Turns the lock on or off. Both directions require a successful
   * biometric/passcode check first; resolves false when it did not pass.
   */
  setEnabled: (next: boolean) => Promise<boolean>;
}

export const AppLockContext = createContext<AppLockValue | null>(null);

export function useAppLock(): AppLockValue {
  const value = useContext(AppLockContext);
  if (!value) {
    throw new Error('useAppLock must be used inside AppLockProvider');
  }
  return value;
}
