import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import {
  CHAT_PREFERENCES_KEY,
  DEFAULT_CHAT_PREFERENCES,
  createChatPreferencesState,
  serializeChatPreferences,
  type ChatPreferences,
  type ChatPreferencesChange,
} from '@/core/chat-preferences';
import type { SecureStorage } from '@/platform/secure-storage';

export interface ChatPreferencesStoreState extends ChatPreferences {
  /** Merges and persists a change; the screen updates at once. */
  update: (patch: Partial<ChatPreferences>) => void;
  /** Hydrates from secure storage once at bootstrap. */
  hydrate: () => Promise<void>;
}

let storage: SecureStorage | null = null;
const preferenceState = createChatPreferencesState();

export function configureChatPreferencesStore(next: SecureStorage): void {
  storage = next;
}

function apply({ value, persist }: ChatPreferencesChange): void {
  useChatPreferencesStore.setState({
    replyHaptics: value.replyHaptics,
    expandThinking: value.expandThinking,
    textSize: value.textSize,
    readRepliesAloud: value.readRepliesAloud,
    speechSpeed: value.speechSpeed,
    mainChatEnabled: value.mainChatEnabled,
    mainChatExpertId: value.mainChatExpertId,
    mainChatClassifierExpertId: value.mainChatClassifierExpertId,
    mainChatSpaceExpertId: value.mainChatSpaceExpertId,
    mainChatAvatar: value.mainChatAvatar,
  });
  if (persist && storage) {
    void storage
      .set(CHAT_PREFERENCES_KEY, serializeChatPreferences(persist))
      .catch(() => undefined);
  }
}

export const useChatPreferencesStore = create<ChatPreferencesStoreState>(() => ({
  ...DEFAULT_CHAT_PREFERENCES,
  update: (patch: Partial<ChatPreferences>) => {
    apply(preferenceState.update(patch));
  },
  hydrate: async () => {
    if (!storage) {
      apply(preferenceState.load(null));
      return;
    }
    try {
      const raw = await storage.get(CHAT_PREFERENCES_KEY);
      apply(preferenceState.load(raw));
    } catch {
      apply(preferenceState.load(null));
    }
  },
}));

/** Compatibility hook: full preferences object (same shape as the old Context). */
export function useChatPreferences(): Omit<ChatPreferencesStoreState, 'hydrate'> {
  return useChatPreferencesStore(
    useShallow(s => ({
      replyHaptics: s.replyHaptics,
      expandThinking: s.expandThinking,
      textSize: s.textSize,
      readRepliesAloud: s.readRepliesAloud,
      speechSpeed: s.speechSpeed,
      mainChatEnabled: s.mainChatEnabled,
      mainChatExpertId: s.mainChatExpertId,
      mainChatClassifierExpertId: s.mainChatClassifierExpertId,
      mainChatSpaceExpertId: s.mainChatSpaceExpertId,
      mainChatAvatar: s.mainChatAvatar,
      update: s.update,
    })),
  );
}
