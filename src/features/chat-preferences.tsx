import { useEffect, type ReactNode } from 'react';

import {
  configureChatPreferencesStore,
  useChatPreferences,
  useChatPreferencesStore,
} from '@/store/chat-preferences-store';
import type { SecureStorage } from '@/platform/secure-storage';

export { useChatPreferences };

/**
 * Configures secure storage and hydrates chat reader preferences once.
 */
export function ChatPreferencesBootstrap({
  storage,
  children,
}: {
  storage: SecureStorage;
  children: ReactNode;
}) {
  useEffect(() => {
    configureChatPreferencesStore(storage);
    void useChatPreferencesStore.getState().hydrate();
  }, [storage]);

  return children;
}

/** @deprecated Use ChatPreferencesBootstrap — kept for import path stability during migration. */
export const ChatPreferencesProvider = ChatPreferencesBootstrap;
