import * as ExpoLocation from 'expo-location';
import { Platform } from 'react-native';

import type { CurrentLocationInput, DeviceLocation } from '@/core/device-tools';

/**
 * Platform location reader — the ONLY place expo-location is imported
 * (AGENTS.md wrapper hygiene; expo-location has no HarmonyOS port, so that
 * target resolves to the unsupported reader and the tool is not advertised).
 *
 * Foreground permission only: a fix is taken when the expert asks, after
 * the consent switch and the in-conversation approval card. No background
 * tracking, no history.
 */

export type LocationPermissionState = 'granted' | 'denied' | 'undetermined';

export interface LocationReader {
  supported: boolean;
  getPermissionStatus: () => Promise<LocationPermissionState>;
  requestPermissions: () => Promise<LocationPermissionState>;
  currentLocation: (input: CurrentLocationInput) => Promise<DeviceLocation>;
}

const supported = Platform.OS === 'ios' || Platform.OS === 'android';

function toState(response: { granted?: boolean; status?: string }): LocationPermissionState {
  if (response.granted) {
    return 'granted';
  }
  if (response.status === 'denied') {
    return 'denied';
  }
  return 'undetermined';
}

const noopReader: LocationReader = {
  supported: false,
  getPermissionStatus: async () => 'denied',
  requestPermissions: async () => 'denied',
  currentLocation: async () => {
    throw new Error('location unsupported on this platform');
  },
};

const expoReader: LocationReader = {
  supported: true,
  getPermissionStatus: async () => {
    try {
      return toState(await ExpoLocation.getForegroundPermissionsAsync());
    } catch {
      return 'denied';
    }
  },
  requestPermissions: async () => {
    try {
      return toState(await ExpoLocation.requestForegroundPermissionsAsync());
    } catch {
      return 'denied';
    }
  },
  currentLocation: async input => {
    const servicesOn = await ExpoLocation.hasServicesEnabledAsync().catch(() => false);
    if (!servicesOn) {
      throw new Error('location services are turned off on the device');
    }
    const position = await ExpoLocation.getCurrentPositionAsync({
      accuracy:
        input.accuracy === 'high' ? ExpoLocation.Accuracy.High : ExpoLocation.Accuracy.Balanced,
    });
    return {
      latitude: position.coords.latitude,
      longitude: position.coords.longitude,
      accuracyMeters: position.coords.accuracy ?? null,
      altitudeMeters: position.coords.altitude ?? null,
      timestamp: position.timestamp,
    };
  },
};

export const locationReader: LocationReader = supported ? expoReader : noopReader;
