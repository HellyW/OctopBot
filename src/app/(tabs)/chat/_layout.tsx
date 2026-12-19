import { Stack } from 'expo-router';

import { isInstantChatEntry } from '@/features/chat-entry';
import { NATIVE_HEADERS } from '@/platform/screen-header';
import { HORIZONTAL_GESTURE_OWNED_OPTIONS } from '@/platform/stack-transition';
import { useStackAnimation } from '@/theme';

/** Opened from the chat home: the conversation swaps in place, no transition. */
const INSTANT_ENTRY = { animation: 'none' } as const;

/**
 * A conversation opened by a deep link or a notification still has the chat
 * home under it, so the explicit Back control and Android's back button
 * return there instead of leaving the app. Horizontal swipes on the thread
 * belong to the drawer/right panel, never to an interactive stack pop.
 */
export const unstable_settings = { anchor: 'index' };

/** Chat tab = own stack: home (index) → thread view. Tab bar stays visible. */
export default function ChatLayout() {
  // Reduce Motion swaps the platform push for a fade. A conversation opened
  // from elsewhere rises gently from bottom to top; one started on the chat
  // home appears in place at once (`enter=instant`, see features/chat-entry).
  const stackAnimation = useStackAnimation();
  const threadAnimation = useStackAnimation('rise');
  return (
    <Stack
      screenOptions={{
        headerShown: NATIVE_HEADERS,
        ...stackAnimation,
        contentStyle: { backgroundColor: 'transparent' },
      }}
    >
      <Stack.Screen name="index" />
      <Stack.Screen
        name="[threadId]"
        options={({ route }) => ({
          ...(isInstantChatEntry(route.params) ? INSTANT_ENTRY : threadAnimation),
          ...HORIZONTAL_GESTURE_OWNED_OPTIONS,
        })}
      />
    </Stack>
  );
}
