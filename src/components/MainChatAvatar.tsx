import { Image, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';

import { AgentAvatar } from '@/components/AgentAvatar';
import { PressableScale } from '@/components/PressableScale';
import type { MainChatAvatar as MainChatAvatarChoice } from '@/core/chat-preferences';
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

// UI-thread CSS animations (the TypingDots pattern): the avatar stays alive
// without a JS timer. Idle breathes slowly; routing sways while it decides;
// executing pulses with an expanding ring; waiting bounces gently under a
// pulsing badge so a pending decision is visible at a glance. Reduce Motion
// stills all of it — the badge and ring remain as static state.
const breathe = {
  animationName: {
    '0%': { transform: [{ translateY: 0 }, { scale: 1 }, { rotate: '0deg' }] },
    '35%': { transform: [{ translateY: -0.8 }, { scale: 1.035 }, { rotate: '0deg' }] },
    '55%': { transform: [{ translateY: -0.8 }, { scale: 1.035 }, { rotate: '-2deg' }] },
    '75%': { transform: [{ translateY: 0 }, { scale: 1.01 }, { rotate: '1.5deg' }] },
    '100%': { transform: [{ translateY: 0 }, { scale: 1 }, { rotate: '0deg' }] },
  },
  animationDuration: 3600,
  animationIterationCount: 'infinite',
  animationTimingFunction: 'ease-in-out',
} as const;

const sway = {
  animationName: {
    '0%': { transform: [{ translateX: -1.2 }, { rotate: '-4deg' }, { scale: 1.03 }] },
    '25%': { transform: [{ translateX: 0 }, { rotate: '0deg' }, { scale: 1.07 }] },
    '50%': { transform: [{ translateX: 1.2 }, { rotate: '4deg' }, { scale: 1.03 }] },
    '75%': { transform: [{ translateX: 0 }, { rotate: '0deg' }, { scale: 1.07 }] },
    '100%': { transform: [{ translateX: -1.2 }, { rotate: '-4deg' }, { scale: 1.03 }] },
  },
  animationDuration: 1100,
  animationIterationCount: 'infinite',
  animationTimingFunction: 'ease-in-out',
} as const;

const pulse = {
  animationName: {
    '0%': { transform: [{ scaleX: 1 }, { scaleY: 1 }, { translateY: 0 }] },
    '30%': { transform: [{ scaleX: 1.06 }, { scaleY: 0.94 }, { translateY: 0.6 }] },
    '55%': { transform: [{ scaleX: 0.96 }, { scaleY: 1.07 }, { translateY: -1 }] },
    '80%': { transform: [{ scaleX: 1.03 }, { scaleY: 0.98 }, { translateY: 0.2 }] },
    '100%': { transform: [{ scaleX: 1 }, { scaleY: 1 }, { translateY: 0 }] },
  },
  animationDuration: 1250,
  animationIterationCount: 'infinite',
  animationTimingFunction: 'ease-in-out',
} as const;

const ringPulse = {
  animationName: {
    '0%': { transform: [{ scale: 1 }], opacity: 0.55 },
    '100%': { transform: [{ scale: 1.45 }], opacity: 0 },
  },
  animationDuration: 1200,
  animationIterationCount: 'infinite',
  animationTimingFunction: 'ease-out',
} as const;

const bounce = {
  animationName: {
    '0%': { transform: [{ translateY: 0 }, { rotate: '0deg' }] },
    '30%': { transform: [{ translateY: -2.4 }, { rotate: '-2deg' }] },
    '55%': { transform: [{ translateY: 0 }, { rotate: '0deg' }] },
    '75%': { transform: [{ translateY: -1.4 }, { rotate: '2deg' }] },
    '100%': { transform: [{ translateY: 0 }, { rotate: '0deg' }] },
  },
  animationDuration: 1150,
  animationIterationCount: 'infinite',
  animationTimingFunction: 'ease-in-out',
} as const;

const hop = {
  animationName: {
    '0%': { transform: [{ translateY: 0 }, { scale: 1 }, { rotate: '0deg' }] },
    '25%': { transform: [{ translateY: -3.2 }, { scale: 1.08 }, { rotate: '-3deg' }] },
    '45%': { transform: [{ translateY: 0 }, { scale: 0.97 }, { rotate: '0deg' }] },
    '65%': { transform: [{ translateY: -1.8 }, { scale: 1.04 }, { rotate: '3deg' }] },
    '85%': { transform: [{ translateY: 0 }, { scale: 1 }, { rotate: '0deg' }] },
    '100%': { transform: [{ translateY: 0 }, { scale: 1 }, { rotate: '0deg' }] },
  },
  animationDuration: 1400,
  animationIterationCount: 'infinite',
  animationTimingFunction: 'ease-in-out',
} as const;

const shake = {
  animationName: {
    '0%': { transform: [{ translateX: 0 }, { rotate: '0deg' }] },
    '8%': { transform: [{ translateX: -1.8 }, { rotate: '-4deg' }] },
    '16%': { transform: [{ translateX: 1.8 }, { rotate: '4deg' }] },
    '24%': { transform: [{ translateX: -1.4 }, { rotate: '-3deg' }] },
    '32%': { transform: [{ translateX: 1.4 }, { rotate: '3deg' }] },
    '42%': { transform: [{ translateX: 0 }, { rotate: '0deg' }] },
    '100%': { transform: [{ translateX: 0 }, { rotate: '0deg' }] },
  },
  animationDuration: 2200,
  animationIterationCount: 'infinite',
  animationTimingFunction: 'ease-in-out',
} as const;

const badgePulse = {
  animationName: {
    '0%': { transform: [{ scale: 1 }], opacity: 1 },
    '50%': { transform: [{ scale: 1.35 }], opacity: 0.75 },
    '100%': { transform: [{ scale: 1 }], opacity: 1 },
  },
  animationDuration: 1000,
  animationIterationCount: 'infinite',
  animationTimingFunction: 'ease-in-out',
} as const;

const STATE_ANIMATION = {
  idle: breathe,
  routing: sway,
  executing: pulse,
  waiting: bounce,
  done: hop,
  error: shake,
} as const;

const MASCOT = require('@/assets/images/mascot-using-phone.png');

/**
 * The main chat's own avatar, per the user's choice: a picked photo, one
 * pinned expert's avatar, or (default) the OctopBot octopus.
 * A pinned expert that no longer exists falls back to the octopus.
 *
 * It is alive like Muse's: breathing at rest, swaying while routing,
 * pulsing with a ring while an expert executes, bouncing under a badge
 * while a decision waits. Switching expert cross-fades the new face in.
 * Tapping it (when `onPress` is given) answers with a haptic tick and the
 * shared press scale.
 */
export function MainChatAvatar({
  choice,
  title,
  executor,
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
  executor: AvatarExpert | null;
  pinnedExpert: AvatarExpert | null;
  state?: MainChatAvatarState;
  size?: number;
  fallbackTextSecondary: string;
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const t = useTokens();
  const reduceMotion = useReducedMotion();
  // While an expert executes (or waits on the user) its face is the
  // avatar: with the default octopus choice it takes over the disc; a
  // pinned/photo identity keeps its face and carries the executor as a
  // corner badge instead of hiding who is working.
  const executing = (state === 'executing' || state === 'waiting') && executor !== null;
  const expert =
    executing && choice.kind === 'default'
      ? executor
      : choice.kind === 'expert' && pinnedExpert
        ? pinnedExpert
        : null;
  const executorBadge = executing && expert !== executor ? executor : null;
  // Identity of the face on show: a change re-mounts with a fade, so expert
  // switches glide instead of snapping.
  const identity =
    choice.kind === 'photo'
      ? `photo:${choice.uri}`
      : expert
        ? `expert:${expert.name}:${expert.iconUrl ?? expert.iconName ?? ''}`
        : 'octopus';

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
    ) : (
      // Default face: the OctopBot octopus (brand mascot, head-cropped on
      // a soft brand-tinted disc) — one character for the one main chat.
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
            width: size * 1.35,
            height: size * 1.35,
            transform: [{ translateX: -size * 0.18 }, { translateY: -size * 0.12 }],
          }}
          resizeMode="cover"
        />
      </View>
    );

  const lively = (
    <View style={[styles.wrap, { width: size, height: size }]}>
      {state === 'executing' || state === 'done' ? (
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
            reduceMotion ? styles.ringStill : ringPulse,
          ]}
        />
      ) : null}
      <Animated.View
        key={identity}
        entering={reduceMotion ? undefined : FadeIn.duration(280)}
        style={reduceMotion ? undefined : STATE_ANIMATION[state]}
      >
        {face}
      </Animated.View>
      {state === 'waiting' ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.badge,
            {
              width: Math.max(8, size * 0.32),
              height: Math.max(8, size * 0.32),
              borderRadius: Math.max(4, size * 0.16),
              backgroundColor: t.accent,
              borderColor: t.surface,
            },
            reduceMotion ? undefined : badgePulse,
          ]}
        />
      ) : state === 'done' || state === 'error' ? (
        <View
          pointerEvents="none"
          style={[
            styles.stateBadge,
            {
              width: Math.max(10, size * 0.42),
              height: Math.max(10, size * 0.42),
              borderRadius: Math.max(5, size * 0.21),
              backgroundColor: t.surface,
            },
          ]}
        >
          {state === 'done' ? (
            <CircleCheck size={Math.max(10, size * 0.42)} color={t.success} />
          ) : (
            <CircleAlert size={Math.max(10, size * 0.42)} color={t.danger} />
          )}
        </View>
      ) : null}
      {executorBadge ? (
        <View
          pointerEvents="none"
          style={[
            styles.executorBadge,
            {
              width: Math.max(16, size * 0.48),
              height: Math.max(16, size * 0.48),
              borderRadius: Math.max(8, size * 0.24),
              backgroundColor: t.surface,
              borderColor: t.surface,
            },
          ]}
        >
          <AgentAvatar
            name={executorBadge.name}
            iconName={executorBadge.iconName}
            iconUrl={executorBadge.iconUrl}
            color={executorBadge.color}
            size={Math.max(14, size * 0.42)}
            fallbackTextSecondary={fallbackTextSecondary}
          />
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
    borderWidth: 1.5,
  },
  ringStill: {
    opacity: 0.4,
  },
  badge: {
    position: 'absolute',
    right: -1,
    top: -1,
    borderWidth: 1.5,
  },
  executorBadge: {
    position: 'absolute',
    right: -4,
    bottom: -4,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  stateBadge: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
