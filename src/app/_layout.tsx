import {
  DarkTheme,
  DefaultTheme,
  Stack,
  ThemeProvider as NavThemeProvider,
  useSegments,
} from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { enableFreeze } from 'react-native-screens';

import { AppDrawer } from '@/components/AppDrawer';
import { ChatSwipeSurface } from '@/components/ChatSwipeSurface';
import { DrawerEdgeGesture } from '@/components/DrawerEdgeGesture';
import { ExpertPanel } from '@/components/ExpertPanel';
import { MainChatPanel } from '@/features/MainChatPanel';
import { useChatPreferences } from '@/features/chat-preferences-context';
import {
  chatSwipeKind,
  drawerSection,
  rightPanelKind,
  rightPanelSwipeEnabled,
  type RightPanelKind,
} from '@/utils/drawer-section';
import { DRAWER_SPRING, sidePanelMainTransform, type ChatSwipeSide } from '@/utils/drawer-gesture';
import { LaunchSplash } from '@/components/LaunchSplash';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { AuthProvider, useAuth } from '@/features/auth';
import { AppLockProvider } from '@/features/app-lock';
import { LoginScreen } from '@/features/LoginScreen';
import { AppShellProvider, useAppShell } from '@/features/app-shell';
import { CalendarSyncProvider } from '@/features/calendar-sync';
import { ChatPreferencesProvider } from '@/features/chat-preferences';
import { DeviceApprovalBanner } from '@/features/DeviceApprovalBanner';
import { DeviceToolsProvider } from '@/features/device-tools';
import { NotificationsProvider } from '@/features/notifications';
import { SessionSocketProvider } from '@/features/session-socket';
import { registerLastAgentStore } from '@/features/last-agent-store';
import { registerDraftStorage } from '@/features/composer-drafts';
import { registerTemplateStorage } from '@/features/prompt-templates';
import { ShareIntentBridge } from '@/features/share-bridge';
import { useCodeFontReady } from '@/platform/font-ready';
import { syncWidgetSnapshot } from '@/platform/widget-data';
import { VoiceCallSettingsProvider } from '@/features/voice-call-settings';
import { I18nProvider, useI18n } from '@/i18n/I18nProvider';
import { NATIVE_HEADERS } from '@/platform/screen-header';
import { expoSecureStorage } from '@/platform/secure-store';
import { HORIZONTAL_GESTURE_OWNED_OPTIONS } from '@/platform/stack-transition';
import { KeyboardProvider } from '@/platform/keyboard';
import {
  darkTokens,
  lightTokens,
  ThemeProvider,
  useTheme,
  useBranchFade,
  useStackAnimation,
} from '@/theme';

/**
 * Branch wrapper: fills the themed background view so the swap fades below
 * animate over that background, never over the raw window.
 */
const APP_ROOT_STYLE = { flex: 1 } as const;

void SplashScreen.preventAutoHideAsync().catch(() => {
  // The splash screen may already be hidden during fast refresh or headless rendering.
});
SplashScreen.setOptions({ duration: 400, fade: true });

// Suspends re-renders of blurred screens (inactive tabs, covered stack
// screens) so background React work cannot jank the visible transition.
// This also makes freezeOnBlur default to true for every navigator: a
// streaming chat thread keeps its socket alive while blurred, and its
// queued updates replay in one commit on focus. No-op on web.
enableFreeze(true);

/**
 * Every screen opened from outside (a deep link, a notification) lands on top
 * of the tab group, so Back and the swipe-back gesture always have somewhere
 * to go. The tab group and the chat stack anchor their own roots the same way
 * (see `(tabs)/_layout.tsx`, `(tabs)/chat/_layout.tsx`).
 */
export const unstable_settings = { anchor: '(tabs)' };

function RootNavigator() {
  const { resolvedMode, tokens, hydrated: themeHydrated } = useTheme();
  // Reduce Motion swaps the platform push for a fade (HIG: fewer/gentler).
  const stackAnimation = useStackAnimation();
  const {
    drawerOpen,
    openDrawer,
    beginDrawerDrag,
    closeDrawer,
    finishDrawerClose,
    drawerGroups,
    drawerActiveChat,
    expertOpen,
    expertPresented,
    openExpert,
    beginExpertDrag,
    closeExpert,
    finishExpertClose,
    activeAgent,
    agents,
    activeMainChat,
    openMainChatExpertSettings,
    openMainChatAvatarSettings,
    openActiveExpertDetail,
    navigate,
    loadGroupThreads,
    openThread,
    pinThread,
    renameThread,
    deleteThread,
  } = useAppShell();
  const { ready, user } = useAuth();
  const chatPreferences = useChatPreferences();
  const { t: strings } = useI18n();
  const segments = useSegments();
  // Top-level swaps (splash → login, splash → app, login → app) share one
  // fade pair with the splash exit so the handover reads as one surface.
  const { entering: branchEntering, exiting: branchExiting } = useBranchFade();

  // The theme provider already resolves `system` against the OS scheme; an
  // explicit Light/Dark choice must win over the OS setting here too.
  const effectiveDark = resolvedMode === 'dark';

  // Navigation chrome follows the app tokens so overscroll/transition
  // areas never flash a foreign shade.
  const navTheme = useMemo(() => {
    const base = effectiveDark ? DarkTheme : DefaultTheme;
    const palette = effectiveDark ? darkTokens : lightTokens;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: palette.bg,
        card: palette.bg,
        text: palette.textPrimary,
        // iOS tints the header's back chevron with `primary`; keep it in the
        // same ink as the menu and compose glyphs beside it.
        primary: tokens.textBody,
        border: tokens.borderSubtle,
        notification: tokens.accent,
      },
    };
  }, [effectiveDark, tokens.textBody, tokens.borderSubtle, tokens.accent]);

  // Stable across the pathname/drawer re-renders RootNavigator sees.
  const rootStyle = useMemo(() => [APP_ROOT_STYLE, { backgroundColor: tokens.bg }], [tokens.bg]);

  // One open fraction drives drawer panel, scrim and the main surface, so
  // an edge drag moves all three in the same frame (Muse-style recede:
  // slight shrink, shift and rounded corners as the drawer arrives).
  const drawerProgress = useSharedValue(0);
  const expertProgress = useSharedValue(0);
  const reduceMotion = useReducedMotion();
  const mainStyle = useAnimatedStyle(() => {
    if (reduceMotion) {
      return { transform: [{ scale: 1 }, { translateX: 0 }], borderRadius: 0 };
    }
    const t = sidePanelMainTransform(drawerProgress.get(), expertProgress.get());
    return {
      transform: [{ scale: t.scale }, { translateX: t.translateX }],
      borderRadius: t.borderRadius,
    };
  });

  // Conversation surface swipes: rightward anywhere opens the drawer,
  // leftward (thread only) opens the right panel — the main chat's own
  // configuration on the main chat, the current expert's profile on a
  // plain conversation. Other pushed screens keep the system back
  // gesture; section roots keep the edge strip below.
  const routeSegments: readonly string[] = segments;
  // Landing segments count as the chat home (see chatSwipeKind): the
  // swipe gesture mounts enabled on cold start, so the first rightward
  // swipe works before any menu tap.
  const swipeKind = chatSwipeKind(routeSegments);
  const onChatThread = swipeKind === 'thread';
  const onChatHome = swipeKind === 'home';
  const currentRightPanelKind = rightPanelKind(activeMainChat, chatPreferences.mainChatEnabled);
  // Latched when a drag/open begins: toggling the main chat off inside
  // its own panel must not swap the open panel into expert settings
  // mid-presentation. While closed the pre-mounted panel already shows
  // the current kind, so the first drag never reveals the wrong one.
  const [latchedRightPanelKind, setLatchedRightPanelKind] = useState<RightPanelKind>('expert');
  const presentedRightPanelKind =
    expertPresented || expertOpen ? latchedRightPanelKind : currentRightPanelKind;
  const swipeCallbacks = useMemo(
    () => ({
      onDragStart: (side: ChatSwipeSide) => {
        if (side === 'drawer') {
          beginDrawerDrag();
        } else {
          setLatchedRightPanelKind(currentRightPanelKind);
          beginExpertDrag();
        }
      },
      onOpen: (side: ChatSwipeSide) => {
        if (side === 'drawer') {
          openDrawer();
        } else {
          setLatchedRightPanelKind(currentRightPanelKind);
          openExpert();
        }
      },
      onCancel: (side: ChatSwipeSide) => {
        // A cancel that lands after the menu tap already requested the
        // panel open must not settle it shut or unmount it: re-assert the
        // open settle so one tap opens fully.
        if (side === 'drawer') {
          if (drawerOpen) {
            drawerProgress.set(withSpring(1, DRAWER_SPRING));
          } else {
            finishDrawerClose();
          }
        } else if (expertOpen) {
          expertProgress.set(withSpring(1, DRAWER_SPRING));
        } else {
          finishExpertClose();
        }
      },
    }),
    [
      beginDrawerDrag,
      beginExpertDrag,
      openDrawer,
      openExpert,
      finishDrawerClose,
      finishExpertClose,
      drawerOpen,
      expertOpen,
      currentRightPanelKind,
      drawerProgress,
      expertProgress,
    ],
  );

  const fontsReady = useCodeFontReady();
  // The native splash stays up until the stored Light/Dark choice is known,
  // so the first frames it uncovers are already in the right theme. No
  // minimum hold on top: the launch screen is not a branding moment (HIG).
  const launchReady = fontsReady && themeHydrated;

  useEffect(() => {
    if (!launchReady) {
      return;
    }
    void SplashScreen.hideAsync().catch(() => {
      // Already hidden.
    });
  }, [launchReady]);

  // Keep the home/lock-screen widget snapshot in step with the drawer tree.
  useEffect(() => {
    if (user) {
      syncWidgetSnapshot(drawerGroups);
    }
  }, [user, drawerGroups]);

  if (!launchReady) {
    return <LaunchSplash />;
  }

  return (
    <NavThemeProvider value={navTheme}>
      <StatusBar style={effectiveDark ? 'light' : 'dark'} />
      <View style={rootStyle}>
        {!ready ? (
          <LaunchSplash />
        ) : !user ? (
          // Distinct keys force a real unmount/mount on branch swaps — the
          // same Animated.View type at one position would be updated in
          // place, and layout animations only fire on mount/unmount.
          <Animated.View
            key="login"
            entering={branchEntering}
            exiting={branchExiting}
            style={APP_ROOT_STYLE}
          >
            <LoginScreen storage={expoSecureStorage} />
          </Animated.View>
        ) : (
          // No exiting here on purpose: this wrapper owns the native stack
          // and the drawer, and fading a navigator subtree out while auth
          // tears down invites native-view teardown artifacts. Logout is
          // rare; the incoming login fade carries the swap.
          <Animated.View key="app" entering={branchEntering} style={APP_ROOT_STYLE}>
            {/* While the drawer is open the screen behind it is out of reach
                for VoiceOver and TalkBack, the same as for touch. */}
            <ChatSwipeSurface
              enabled={!drawerOpen && !expertOpen && (onChatThread || onChatHome)}
              expertEnabled={
                onChatThread && rightPanelSwipeEnabled(currentRightPanelKind, activeAgent !== null)
              }
              drawerProgress={drawerProgress}
              expertProgress={expertProgress}
              onDragStart={swipeCallbacks.onDragStart}
              onOpen={swipeCallbacks.onOpen}
              onCancel={swipeCallbacks.onCancel}
            >
              <Animated.View
                collapsable={false}
                style={[APP_ROOT_STYLE, styles.mainSurface, mainStyle]}
                accessibilityElementsHidden={drawerOpen || expertOpen}
                importantForAccessibility={
                  drawerOpen || expertOpen ? 'no-hide-descendants' : 'auto'
                }
              >
                <Stack
                  screenOptions={{
                    headerShown: NATIVE_HEADERS,
                    ...stackAnimation,
                    contentStyle: { backgroundColor: tokens.bg },
                  }}
                >
                  {/* The tab group carries its own stacks; a header here would
                    stack a second bar above theirs. */}
                  <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                  {/* The remote page owns horizontal drags; browser history
                    moves only from its toolbar, and leaving the browser is
                    the explicit header Back control. */}
                  <Stack.Screen name="browser" options={HORIZONTAL_GESTURE_OWNED_OPTIONS} />
                </Stack>
                {/* Device actions waiting on a thread that is not on screen. */}
                <DeviceApprovalBanner />
                <ShareIntentBridge />
              </Animated.View>
            </ChatSwipeSurface>
            {/* Edge swipe opens the drawer on section roots only: pushed
                screens keep the system back gesture on the same edge. */}
            {!drawerOpen &&
            !onChatHome &&
            drawerSection(segments) !== null &&
            segments.length <= 2 ? (
              <DrawerEdgeGesture
                progress={drawerProgress}
                onDragStart={beginDrawerDrag}
                onOpen={openDrawer}
                onCancel={() => {
                  if (drawerOpen) {
                    drawerProgress.set(withSpring(1, DRAWER_SPRING));
                  } else {
                    finishDrawerClose();
                  }
                }}
              />
            ) : null}
            {/* Pre-mounted closed: the first drag must not lazy-mount the
                panel mid-gesture. Inert while closed (see AppDrawer). */}
            <AppDrawer
              visible={drawerOpen}
              progress={drawerProgress}
              onClose={closeDrawer}
              onDismissed={finishDrawerClose}
              activeChat={drawerActiveChat}
              onNavigate={navigate}
              section={drawerSection(segments)}
              accountName={user?.username ?? strings.me.notLoggedIn}
              groups={drawerGroups}
              onGroupPress={loadGroupThreads}
              onThreadPress={openThread}
              onThreadPin={pinThread}
              onThreadRename={renameThread}
              onThreadDelete={deleteThread}
            />
            {presentedRightPanelKind === 'main' ? (
              <MainChatPanel
                visible={expertOpen}
                progress={expertProgress}
                agents={agents}
                onClose={closeExpert}
                onDismissed={finishExpertClose}
                onOpenExpert={openMainChatExpertSettings}
                onOpenAvatar={openMainChatAvatarSettings}
              />
            ) : activeAgent ? (
              <ExpertPanel
                visible={expertOpen}
                progress={expertProgress}
                agent={activeAgent}
                onClose={closeExpert}
                onDismissed={finishExpertClose}
                onOpenDetail={openActiveExpertDetail}
              />
            ) : null}
          </Animated.View>
        )}
      </View>
    </NavThemeProvider>
  );
}

function RootWithBoundary() {
  const { t: strings } = useI18n();
  const { tokens } = useTheme();
  return (
    <ErrorBoundary
      title={strings.chat.crashTitle}
      hint={strings.chat.crashHint}
      retryLabel={strings.chat.crashRetry}
      colors={{
        bg: tokens.bg,
        textPrimary: tokens.textPrimary,
        textSecondary: tokens.textSecondary,
        overlaySubtle: tokens.overlaySubtle,
      }}
    >
      <AuthProvider storage={expoSecureStorage}>
        <AppShellProvider>
          <SessionSocketProvider>
            <NotificationsProvider storage={expoSecureStorage}>
              <CalendarSyncProvider storage={expoSecureStorage}>
                <DeviceToolsProvider>
                  <RootNavigator />
                </DeviceToolsProvider>
              </CalendarSyncProvider>
            </NotificationsProvider>
          </SessionSocketProvider>
        </AppShellProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}

export default function RootLayout() {
  // One-time registration: the chat home persists the last-used expert id
  // through the same secure storage the rest of the session state uses.
  registerLastAgentStore(
    () => expoSecureStorage.get('chat.lastAgentId'),
    id => expoSecureStorage.set('chat.lastAgentId', id),
  );
  // Unsent composer drafts outlive a restart; registration is idempotent.
  registerDraftStorage(
    key => expoSecureStorage.get(key),
    (key, value) => expoSecureStorage.set(key, value),
  );
  registerTemplateStorage(
    key => expoSecureStorage.get(key),
    (key, value) => expoSecureStorage.set(key, value),
  );
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardProvider>
        <ThemeProvider storage={expoSecureStorage}>
          <I18nProvider storage={expoSecureStorage}>
            <ChatPreferencesProvider storage={expoSecureStorage}>
              <VoiceCallSettingsProvider storage={expoSecureStorage}>
                <AppLockProvider storage={expoSecureStorage}>
                  <RootWithBoundary />
                </AppLockProvider>
              </VoiceCallSettingsProvider>
            </ChatPreferencesProvider>
          </I18nProvider>
        </ThemeProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  // Clips the stack to the animated corner radius while the drawer drags.
  mainSurface: {
    overflow: 'hidden',
  },
});
