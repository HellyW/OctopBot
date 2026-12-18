import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';

/**
 * Platform biometric authentication — the ONLY place
 * expo-local-authentication is imported (AGENTS.md wrapper hygiene; no
 * HarmonyOS port, so that target reports unavailable and the lock cannot
 * be enabled there).
 *
 * The OS prompt includes the device-passcode fallback
 * (`disableDeviceFallback: false`): a failed face/finger scan falls back
 * to the passcode instead of trapping the user outside their own app.
 */

export type BiometricResult = 'success' | 'cancelled' | 'failed' | 'unavailable';

export interface BiometricAuth {
  /** Hardware present AND a face/finger enrolled. */
  isAvailable: () => Promise<boolean>;
  authenticate: (prompt: string, cancelLabel: string) => Promise<BiometricResult>;
}

const supported = Platform.OS === 'ios' || Platform.OS === 'android';

const noopAuth: BiometricAuth = {
  isAvailable: async () => false,
  authenticate: async () => 'unavailable',
};

const expoAuth: BiometricAuth = {
  isAvailable: async () => {
    try {
      const [hardware, enrolled] = await Promise.all([
        LocalAuthentication.hasHardwareAsync(),
        LocalAuthentication.isEnrolledAsync(),
      ]);
      return hardware && enrolled;
    } catch {
      return false;
    }
  },
  authenticate: async (prompt, cancelLabel) => {
    try {
      if (!(await expoAuth.isAvailable())) {
        return 'unavailable';
      }
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: prompt,
        cancelLabel,
        disableDeviceFallback: false,
      });
      if (result.success) {
        return 'success';
      }
      return result.error === 'user_cancel' || result.error === 'system_cancel'
        ? 'cancelled'
        : 'failed';
    } catch {
      return 'failed';
    }
  },
};

export const biometricAuth: BiometricAuth = supported ? expoAuth : noopAuth;
