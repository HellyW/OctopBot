import { useEffect, type ReactNode } from 'react';

import {
  configureVoiceCallSettingsStore,
  useVoiceCallSettings,
  useVoiceCallSettingsStore,
} from '@/store/voice-call-settings-store';
import type { SecureStorage } from '@/platform/secure-storage';

export { useVoiceCallSettings };
export type { VoiceCallSettingsStoreState as VoiceCallSettingsValue } from '@/store/voice-call-settings-store';

/**
 * Configures secure storage and hydrates voice-call settings once.
 */
export function VoiceCallSettingsBootstrap({
  storage,
  children,
}: {
  storage: SecureStorage;
  children: ReactNode;
}) {
  useEffect(() => {
    configureVoiceCallSettingsStore(storage);
    void useVoiceCallSettingsStore.getState().hydrate();
  }, [storage]);

  return children;
}

/** @deprecated Use VoiceCallSettingsBootstrap — kept for import path stability during migration. */
export const VoiceCallSettingsProvider = VoiceCallSettingsBootstrap;
