import { Pedometer } from 'expo-sensors';
import { Platform } from 'react-native';

import type { DeviceHealthSummary, HealthSummaryInput } from '@/core/device-tools';
import { healthDayWindows } from '@/core/health-summary';

/**
 * Platform health reader — the ONLY place expo-sensors' Pedometer is
 * imported (AGENTS.md wrapper hygiene; no HarmonyOS port).
 *
 * What this build can and cannot read, honestly:
 * - Steps: iOS CoreMotion keeps ~7 days of pedometer history and needs no
 *   special entitlement, so daily counts work in a self-signed build after
 *   the motion permission. Android has no step-history API outside Health
 *   Connect, so counts come back null there.
 * - Sleep and weight live in HealthKit (iOS) / Health Connect (Android).
 *   HealthKit needs the `com.apple.developer.healthkit` entitlement in the
 *   provisioning profile — a free/self-signed profile does not carry it,
 *   and Health Connect needs its own native module + permission set. Until
 *   a build carries those, sleep/weight are reported unavailable rather
 *   than estimated.
 */

export type HealthPermissionState = 'granted' | 'denied' | 'undetermined';

export interface HealthReader {
  supported: boolean;
  getPermissionStatus: () => Promise<HealthPermissionState>;
  requestPermissions: () => Promise<HealthPermissionState>;
  healthSummary: (input: HealthSummaryInput) => Promise<DeviceHealthSummary>;
}

const supported = Platform.OS === 'ios' || Platform.OS === 'android';
/** Step history exists only through iOS CoreMotion in this build. */
const stepHistory = Platform.OS === 'ios';

function toState(response: { granted?: boolean; status?: string }): HealthPermissionState {
  if (response.granted) {
    return 'granted';
  }
  if (response.status === 'denied') {
    return 'denied';
  }
  return 'undetermined';
}

const noopReader: HealthReader = {
  supported: false,
  getPermissionStatus: async () => 'denied',
  requestPermissions: async () => 'denied',
  healthSummary: async () => {
    throw new Error('health unsupported on this platform');
  },
};

const expoReader: HealthReader = {
  supported: true,
  getPermissionStatus: async () => {
    try {
      return toState(await Pedometer.getPermissionsAsync());
    } catch {
      return 'denied';
    }
  },
  requestPermissions: async () => {
    try {
      return toState(await Pedometer.requestPermissionsAsync());
    } catch {
      return 'denied';
    }
  },
  healthSummary: async input => {
    const windows = healthDayWindows(input.days ?? 7, new Date());
    const unavailable = ['sleep', 'weight'];
    let steps: (number | null)[] = windows.map(() => null);
    if (stepHistory) {
      const available = await Pedometer.isAvailableAsync().catch(() => false);
      if (available) {
        steps = await Promise.all(
          windows.map(async window => {
            try {
              const result = await Pedometer.getStepCountAsync(
                new Date(window.start),
                new Date(Math.min(window.end, Date.now())),
              );
              return result.steps;
            } catch {
              return null;
            }
          }),
        );
      } else {
        unavailable.push('steps');
      }
    } else {
      unavailable.push('steps');
    }
    return {
      days: windows.map((window, index) => ({
        date: window.date,
        steps: steps[index] ?? null,
      })),
      sleepMinutes: null,
      weightKg: null,
      unavailable,
    };
  },
};

export const healthReader: HealthReader = supported ? expoReader : noopReader;
