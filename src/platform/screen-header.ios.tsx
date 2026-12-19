import { useEffect, useLayoutEffect, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Edge } from 'react-native-safe-area-context';
import { useNavigation } from 'expo-router';
import { SymbolView, type SFSymbol } from 'expo-symbols';
import { ChevronLeft } from '@/platform/icons';

import { LogoHeader } from '@/components/icons';
import { useI18n } from '@/i18n/I18nProvider';
import { typeScale, useTokens } from '@/theme';

import type { ComposeSymbol, ScreenHeaderProps } from './screen-header';

/** iOS renders the system navigation bar instead of a drawn one. */
export const NATIVE_HEADERS = true;

/** The navigation bar already clears the status bar. */
export const TOP_EDGES: Edge[] = [];

// Keep the top slop inside the bar: reaching into the status-bar strip
// makes iOS read the tap as a status-bar tap and scroll the list to top.
// The extra bottom slop keeps the target 44pt tall.
const HIT_SLOP = { top: 4, bottom: 20, left: 12, right: 12 };
// Trailing glyphs sit in 36pt frames; 4pt of slop makes each target 44pt.
const TRAILING_SLOP = { top: 4, bottom: 4, left: 4, right: 4 };

const COMPOSE_SYMBOLS: Record<ComposeSymbol, SFSymbol> = {
  newChat: 'plus.bubble',
  newRoutine: 'calendar.badge.plus',
};

/** Bar buttons dim while held, like the system's own. */
function pressedFeedback({ pressed }: { pressed: boolean }) {
  return pressed ? styles.pressed : null;
}

function trailingFeedback({ pressed }: { pressed: boolean }) {
  return [styles.trailingButton, pressed ? styles.pressed : null];
}

/**
 * iOS screen chrome: nothing is drawn here — the information is handed to the
 * `UINavigationBar` of the enclosing stack, which brings the system blur, the
 * large title that collapses on scroll, the standard back button and the
 * correct metrics for the device.
 *
 * The screens keep passing the same props they pass on Android, so no screen
 * decides what platform it is on.
 */
export function ScreenHeader({
  title,
  subtitle,
  largeTitle,
  brand,
  onMenu,
  onBack,
  onCompose,
  composeLabel,
  composeSymbol = 'newChat',
  onMore,
  onCall,
  callLabel,
  hidden,
}: ScreenHeaderProps) {
  const navigation = useNavigation();
  const { t: strings } = useI18n();
  const t = useTokens();
  // Callbacks are read through a ref so the options effect does not re-run on
  // every parent render (inline arrows change identity each time).
  const handlers = useRef({ onMenu, onBack, onCompose, onMore, onCall });
  useEffect(() => {
    handlers.current = { onMenu, onBack, onCompose, onMore, onCall };
  }, [onMenu, onBack, onCompose, onMore, onCall]);
  const hasCall = Boolean(onCall);
  const hasMenu = Boolean(onMenu);
  const hasMore = Boolean(onMore);

  useLayoutEffect(() => {
    // A pushed screen gets the system back button; only a deep link with no
    // history behind it needs one drawn by hand.
    const needsFallbackBack = Boolean(onBack) && !navigation.canGoBack();
    navigation.setOptions({
      headerShown: !hidden,
      headerTransparent: false,
      headerShadowVisible: false,
      headerTitleAlign: 'center',
      headerBackVisible: !hasMenu,
      headerBackButtonDisplayMode: 'minimal',
      headerLargeTitleEnabled: Boolean(largeTitle),
      title: largeTitle ?? title ?? '',
      headerTitle: brand
        ? () => (
            <View accessible accessibilityLabel={strings.appName}>
              <LogoHeader width={60} height={20} color={t.textBody} />
            </View>
          )
        : subtitle
          ? () => (
              <View style={styles.titleStack}>
                <Text style={[styles.title, { color: t.textPrimary }]} numberOfLines={1}>
                  {title}
                </Text>
                <Text style={[styles.subtitle, { color: t.textSecondary }]} numberOfLines={1}>
                  {subtitle}
                </Text>
              </View>
            )
          : undefined,
      headerLeft: hasMenu
        ? () => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={strings.a11y.menu}
              testID="header-menu"
              hitSlop={HIT_SLOP}
              style={pressedFeedback}
              onPress={() => handlers.current.onMenu?.()}
            >
              <SymbolView
                name="line.3.horizontal"
                size={20}
                weight="semibold"
                tintColor={t.textBody}
              />
            </Pressable>
          )
        : needsFallbackBack
          ? () => (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={strings.a11y.back}
                testID="header-back"
                hitSlop={HIT_SLOP}
                style={pressedFeedback}
                onPress={() => handlers.current.onBack?.()}
              >
                <ChevronLeft size={24} color={t.textBody} />
              </Pressable>
            )
          : undefined,
      headerRight:
        onCompose || hasMore || hasCall
          ? () => (
              <View style={styles.trailing}>
                {hasCall ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={callLabel ?? strings.call.start}
                    testID="header-call"
                    hitSlop={TRAILING_SLOP}
                    style={trailingFeedback}
                    onPress={() => handlers.current.onCall?.()}
                  >
                    <SymbolView name="phone" size={19} weight="medium" tintColor={t.textBody} />
                  </Pressable>
                ) : null}
                {hasMore ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={strings.a11y.more}
                    testID="header-more"
                    hitSlop={TRAILING_SLOP}
                    style={trailingFeedback}
                    onPress={() => handlers.current.onMore?.()}
                  >
                    <SymbolView
                      name="ellipsis.circle"
                      size={20}
                      weight="medium"
                      tintColor={t.textBody}
                    />
                  </Pressable>
                ) : null}
                {onCompose ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={composeLabel ?? strings.a11y.compose}
                    testID="header-compose"
                    hitSlop={TRAILING_SLOP}
                    style={trailingFeedback}
                    onPress={() => handlers.current.onCompose?.()}
                  >
                    <SymbolView
                      name={
                        ((composeSymbol in COMPOSE_SYMBOLS
                          ? COMPOSE_SYMBOLS[composeSymbol as ComposeSymbol]
                          : composeSymbol) ?? 'plus.bubble') as SFSymbol
                      }
                      size={20}
                      weight="medium"
                      tintColor={t.textBody}
                    />
                  </Pressable>
                ) : null}
              </View>
            )
          : undefined,
    });
  }, [
    navigation,
    brand,
    title,
    subtitle,
    largeTitle,
    hasMenu,
    hasMore,
    hasCall,
    callLabel,
    strings.call.start,
    onBack,
    onCompose,
    composeLabel,
    composeSymbol,
    strings.appName,
    strings.a11y.compose,
    strings.a11y.back,
    strings.a11y.menu,
    strings.a11y.more,
    hidden,
    t.textBody,
    t.textPrimary,
    t.textSecondary,
  ]);

  return null;
}

const styles = StyleSheet.create({
  pressed: {
    opacity: 0.35,
  },
  // Two or three glyphs read as one group in the header's glass capsule:
  // equal 36pt frames, 8pt apart, so the targets (44pt) never overlap.
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  trailingButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleStack: {
    alignItems: 'center',
    gap: 1,
  },
  title: {
    ...typeScale.headline,
  },
  subtitle: {
    ...typeScale.caption2,
  },
});
