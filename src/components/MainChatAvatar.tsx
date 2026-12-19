import { useEffect } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

import { AgentAvatar } from '@/components/AgentAvatar';
import { PressableScale } from '@/components/PressableScale';
import type { MainChatAvatar as MainChatAvatarChoice } from '@/core/chat-preferences';
import { AvatarAnimation } from '@/platform/avatar-animation';
import { haptics } from '@/platform/haptics';
import { CircleAlert, CircleCheck } from '@/platform/icons';
import { useTokens } from '@/theme';

/** Avatar fields of an expert, as the roster carries them. */
export interface AvatarExpert {
  name: string;
  iconName: string | null;
  iconUrl: string | null;
  color: string | null;
}

/** What the main chat is doing, as the avatar performs it. */
export type MainChatAvatarState = 'idle' | 'routing' | 'executing' | 'waiting' | 'done' | 'error';

// One yoyo progress value drives every state, with amplitudes large
// enough to read at 44pt on a real device (the previous CSS-keyframe
// version moved ~1pt / 3% and was effectively invisible in the header).
// Shared-value animation on the UI thread, no JS timer; Reduce Motion
// stills it and the ring/badge remain as static state.
const STATE_PERIOD_MS: Record<MainChatAvatarState, number> = {
  idle: 2200,
  routing: 850,
  executing: 950,
  waiting: 900,
  done: 700,
  error: 550,
};

const MASCOT = require('@/assets/images/mascot-using-phone.png');

/**
 * The main chat's own avatar, per the user's choice: a picked photo, one
 * pinned expert's avatar, or (default) the OctopBot octopus.
 *
 * The face NEVER changes with routing: whichever expert is executing is
 * identified by text (status line + route chip), while the avatar stays
 * the main chat's own character, alive like Muse's. The default
 * octopus plays a generated state animation per state (breathing at
 * rest, looking around while routing, working while executing, expectant
 * while waiting, celebrating on done, apologetic on error); a photo or
 * pinned expert keeps the Reanimated lively transform. Reduce Motion
 * stills both.
 */
export function MainChatAvatar({
  choice,
  title,
  pinnedExpert,
  state = 'idle',
  size = 28,
  fallbackTextSecondary,
  onPress,
  accessibilityLabel,
}: {
  choice: MainChatAvatarChoice;
  /** Main-chat title, for the initial-letter fallback. */
  title: string;
  pinnedExpert: AvatarExpert | null;
  state?: MainChatAvatarState;
  size?: number;
  fallbackTextSecondary: string;
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const t = useTokens();
  const reduceMotion = useReducedMotion();
  const progress = useSharedValue(0);
  const ringProgress = useSharedValue(0);

  useEffect(() => {
    cancelAnimation(progress);
    cancelAnimation(ringProgress);
    progress.value = 0;
    ringProgress.value = 0;
    if (reduceMotion) return;
    progress.value = withRepeat(
      withTiming(1, { duration: STATE_PERIOD_MS[state], easing: Easing.inOut(Easing.quad) }),
      -1,
      true,
    );
    if (state === 'executing' || state === 'done' || state === 'routing') {
      ringProgress.value = withRepeat(
        withTiming(1, { duration: 1150, easing: Easing.out(Easing.quad) }),
        -1,
        false,
      );
    }
  }, [progress, ringProgress, reduceMotion, state]);

  const livelyStyle = useAnimatedStyle(() => {
    const p = progress.value;
    switch (state) {
      case 'routing':
        return {
          transform: [
            { translateX: interpolate(p, [0, 1], [-3, 3]) },
            { translateY: interpolate(p, [0, 1], [0, -2]) },
            { rotate: `${interpolate(p, [0, 1], [-8, 8])}deg` },
            { scale: interpolate(p, [0, 1], [1.04, 1.12]) },
          ],
        };
      case 'executing':
        return {
          transform: [
            { translateY: interpolate(p, [0, 1], [1, -3]) },
            { scaleX: interpolate(p, [0, 1], [1.08, 0.96]) },
            { scaleY: interpolate(p, [0, 1], [0.94, 1.1]) },
            { rotate: `${interpolate(p, [0, 1], [-3, 3])}deg` },
          ],
        };
      case 'waiting':
        return {
          transform: [
            { translateY: interpolate(p, [0, 1], [0, -5]) },
            { rotate: `${interpolate(p, [0, 1], [-4, 4])}deg` },
            { scale: interpolate(p, [0, 1], [1, 1.07]) },
          ],
        };
      case 'done':
        return {
          transform: [
            { translateY: interpolate(p, [0, 1], [0, -7]) },
            { rotate: `${interpolate(p, [0, 1], [-5, 5])}deg` },
            { scale: interpolate(p, [0, 1], [1, 1.12]) },
          ],
        };
      case 'error':
        return {
          transform: [
            { translateX: interpolate(p, [0, 1], [-4, 4]) },
            { rotate: `${interpolate(p, [0, 1], [-6, 6])}deg` },
          ],
        };
      default:
        return {
          transform: [
            { translateY: interpolate(p, [0, 1], [1, -2.5]) },
            { rotate: `${interpolate(p, [0, 1], [-3, 3])}deg` },
            { scale: interpolate(p, [0, 1], [1, 1.09]) },
          ],
        };
    }
  });

  const ringStyle = useAnimatedStyle(() => ({
    opacity: interpolate(ringProgress.value, [0, 1], [0.65, 0]),
    transform: [{ scale: interpolate(ringProgress.value, [0, 1], [1.02, 1.6]) }],
  }));

  const badgeStyle = useAnimatedStyle(() => ({
    transform: [{ scale: interpolate(progress.value, [0, 1], [1, 1.45]) }],
  }));

  // The main chat's own face only: pinned expert / photo / octopus.
  const expert = choice.kind === 'expert' && pinnedExpert ? pinnedExpert : null;
  const identity =
    choice.kind === 'photo'
      ? `photo:${choice.uri}`
      : expert
        ? `expert:${expert.name}:${expert.iconUrl ?? expert.iconName ?? ''}`
        : `octopus:${state}`;

  const photoOrExpert = choice.kind === 'photo' || expert !== null;
  const face =
    choice.kind === 'photo' ? (
      <AgentAvatar
        name={title}
        iconUrl={choice.uri}
        size={size}
        fallbackTextSecondary={fallbackTextSecondary}
      />
    ) : expert ? (
      <AgentAvatar
        name={expert.name}
        iconName={expert.iconName}
        iconUrl={expert.iconUrl}
        color={expert.color}
        size={size}
        fallbackTextSecondary={fallbackTextSecondary}
      />
    ) : reduceMotion ? (
      // Reduce Motion: the still octopus, head centred in the disc.
      <View
        style={[
          styles.octopusDisc,
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: t.dangerSoft,
          },
        ]}
      >
        <Image
          source={MASCOT}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            width: size * 1.6,
            height: size * 1.6,
            transform: [{ translateX: -size * 0.38 }, { translateY: -size * 0.14 }],
          }}
          resizeMode="cover"
        />
      </View>
    ) : (
      // Default face: the generated octopus state animation, circle-cropped.
      <AvatarAnimation state={state} size={size} />
    );

  const lively = (
    <View style={[styles.wrap, { width: size, height: size }]}>
      {state === 'executing' || state === 'done' || state === 'routing' ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.ring,
            {
              width: size,
              height: size,
              borderRadius: size / 2,
              borderColor: state === 'done' ? t.success : t.accent,
            },
            reduceMotion ? styles.ringStill : ringStyle,
          ]}
        />
      ) : null}
      <Animated.View
        key={identity}
        entering={reduceMotion ? undefined : FadeIn.duration(280)}
        style={reduceMotion || !photoOrExpert ? undefined : livelyStyle}
      >
        {face}
      </Animated.View>
      {state === 'waiting' ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.badge,
            {
              width: Math.max(9, size * 0.34),
              height: Math.max(9, size * 0.34),
              borderRadius: Math.max(5, size * 0.17),
              backgroundColor: t.accent,
              borderColor: t.surface,
            },
            reduceMotion ? undefined : badgeStyle,
          ]}
        />
      ) : state === 'done' || state === 'error' ? (
        <View
          pointerEvents="none"
          style={[
            styles.stateBadge,
            {
              width: Math.max(11, size * 0.44),
              height: Math.max(11, size * 0.44),
              borderRadius: Math.max(6, size * 0.22),
              backgroundColor: t.surface,
            },
          ]}
        >
          {state === 'done' ? (
            <CircleCheck size={Math.max(11, size * 0.44)} color={t.success} />
          ) : (
            <CircleAlert size={Math.max(11, size * 0.44)} color={t.danger} />
          )}
        </View>
      ) : null}
    </View>
  );

  if (!onPress) {
    return lively;
  }
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      scaleTo={0.88}
      hitSlop={8}
      onPress={() => {
        haptics.selection();
        onPress();
      }}
    >
      {lively}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  octopusDisc: {
    overflow: 'hidden',
  },
  ring: {
    position: 'absolute',
    borderWidth: 2,
  },
  ringStill: {
    opacity: 0.45,
    transform: [{ scale: 1.12 }],
  },
  badge: {
    position: 'absolute',
    right: -1,
    top: -1,
    borderWidth: 1.5,
  },
  stateBadge: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
