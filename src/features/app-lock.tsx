import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { ScanFace } from 'lucide-react-native';

import { PressableScale } from '@/components/PressableScale';
import { needsLockOnForeground } from '@/core/app-lock';
import { AppLockContext, type AppLockValue } from '@/features/app-lock-context';
import { useI18n } from '@/i18n/I18nProvider';
import { biometricAuth } from '@/platform/biometric';
import type { SecureStorage } from '@/platform/secure-storage';
import { continuousCorners, layout, radius, typeScale, useTokens } from '@/theme';

const ENABLED_KEY = 'security.biometricLock.enabled';

/**
 * Biometric app lock. When enabled, a cold start begins locked and a
 * return to the foreground after the grace period re-locks; the lock
 * screen offers the OS prompt (face/finger with passcode fallback).
 * The overlay covers the whole app — content behind it is neither
 * visible nor reachable by assistive tech.
 */
export function AppLockProvider({
  storage,
  children,
}: {
  storage: SecureStorage;
  children: ReactNode;
}) {
  const { t: strings } = useI18n();
  const tokens = useTokens();
  const [enabled, setEnabledState] = useState(false);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [locked, setLocked] = useState(false);
  const [failed, setFailed] = useState(false);
  const backgroundedAt = useRef<number | null>(null);
  const authenticating = useRef(false);
  const enabledRef = useRef(false);
  const stringsRef = useRef(strings);
  useEffect(() => {
    stringsRef.current = strings;
  }, [strings]);

  // Hydrate the persisted switch; an enabled lock starts locked (cold
  // start). Availability is probed once for the Settings row.
  useEffect(() => {
    let cancelled = false;
    void Promise.all([storage.get(ENABLED_KEY), biometricAuth.isAvailable()])
      .then(([stored, isAvailable]) => {
        if (cancelled) {
          return;
        }
        setAvailable(isAvailable);
        const on = stored === 'true' && isAvailable;
        enabledRef.current = on;
        setEnabledState(on);
        setLocked(on);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [storage]);

  const unlock = useCallback(async () => {
    if (authenticating.current) {
      return;
    }
    authenticating.current = true;
    try {
      const result = await biometricAuth.authenticate(
        stringsRef.current.settings.lockPrompt,
        stringsRef.current.common.cancel,
      );
      if (result === 'success') {
        setFailed(false);
        setLocked(false);
      } else if (result === 'unavailable') {
        // Enrollment was removed while the lock was on: never trap the
        // user outside — drop the lock and the persisted switch.
        enabledRef.current = false;
        setEnabledState(false);
        setLocked(false);
        void storage.set(ENABLED_KEY, 'false').catch(() => undefined);
      } else {
        setFailed(true);
      }
    } finally {
      authenticating.current = false;
    }
  }, [storage]);

  // Prompt as soon as the lock screen appears.
  useEffect(() => {
    if (locked) {
      void unlock();
    }
  }, [locked, unlock]);

  // Re-lock after the grace period in the background. The OS biometric
  // prompt itself backgrounds the app on some targets, so transitions
  // during authentication are ignored.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (authenticating.current) {
        return;
      }
      if (state === 'background' || state === 'inactive') {
        backgroundedAt.current = Date.now();
      } else if (state === 'active') {
        if (
          needsLockOnForeground({
            enabled: enabledRef.current,
            backgroundedAt: backgroundedAt.current,
            now: Date.now(),
          })
        ) {
          setLocked(true);
        }
        backgroundedAt.current = null;
      }
    });
    return () => subscription.remove();
  }, []);

  const setEnabled = useCallback(
    async (next: boolean): Promise<boolean> => {
      if (authenticating.current) {
        return false;
      }
      authenticating.current = true;
      try {
        const result = await biometricAuth.authenticate(
          stringsRef.current.settings.lockPrompt,
          stringsRef.current.common.cancel,
        );
        if (result !== 'success') {
          return false;
        }
      } finally {
        authenticating.current = false;
      }
      enabledRef.current = next;
      setEnabledState(next);
      void storage.set(ENABLED_KEY, String(next)).catch(() => undefined);
      return true;
    },
    [storage],
  );

  const value = useMemo<AppLockValue>(
    () => ({ enabled, available, setEnabled }),
    [enabled, available, setEnabled],
  );

  return (
    <AppLockContext.Provider value={value}>
      <View style={styles.root}>
        <View
          style={styles.root}
          accessibilityElementsHidden={locked}
          importantForAccessibility={locked ? 'no-hide-descendants' : 'auto'}
        >
          {children}
        </View>
        {locked ? (
          <View style={[styles.overlay, { backgroundColor: tokens.bg }]} testID="app-lock-screen">
            <View style={[styles.iconBadge, { backgroundColor: tokens.accentSoft }]}>
              <ScanFace size={34} color={tokens.accent} />
            </View>
            <Text style={[styles.title, { color: tokens.textPrimary }]}>
              {strings.settings.lockTitle}
            </Text>
            <Text style={[styles.prompt, { color: tokens.textSecondary }]}>
              {failed ? strings.settings.lockFailed : strings.settings.lockPrompt}
            </Text>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={strings.settings.lockUnlock}
              testID="app-lock-unlock"
              style={[styles.unlockButton, { backgroundColor: tokens.accent }]}
              onPress={() => void unlock()}
            >
              <Text style={[styles.unlockLabel, { color: tokens.textInverse }]}>
                {strings.settings.lockUnlock}
              </Text>
            </PressableScale>
          </View>
        ) : null}
      </View>
    </AppLockContext.Provider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 14,
  },
  iconBadge: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
  title: {
    ...typeScale.title2,
  },
  prompt: {
    ...typeScale.body,
    textAlign: 'center',
  },
  unlockButton: {
    minHeight: layout.hitTarget,
    minWidth: 180,
    borderRadius: radius.input,
    ...continuousCorners,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    marginTop: 10,
  },
  unlockLabel: {
    ...typeScale.headline,
  },
});
