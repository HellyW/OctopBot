import { StyleSheet, View } from 'react-native';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';

import { AgentAvatar } from '@/components/AgentAvatar';
import { PressableScale } from '@/components/PressableScale';
import type { MainChatAvatar as MainChatAvatarChoice } from '@/core/chat-preferences';
import { haptics } from '@/platform/haptics';
import { useTokens } from '@/theme';

/** Avatar fields of an expert, as the roster carries them. */
export interface AvatarExpert {
  name: string;
  iconName: string | null;
  iconUrl: string | null;
  color: string | null;
}

/** What the main chat is doing, as the avatar performs it. */
export type MainChatAvatarState = 'idle' | 'routing' | 'executing' | 'waiting';

// UI-thread CSS animations (the TypingDots pattern): the avatar stays alive
// without a JS timer. Idle breathes slowly; routing sways while it decides;
// executing pulses with an expanding ring; waiting bounces gently under a
// pulsing badge so a pending decision is visible at a glance. Reduce Motion
// stills all of it — the badge and ring remain as static state.
const breathe = {
  animationName: {
    '0%': { transform: [{ scale: 1 }] },
    '50%': { transform: [{ scale: 1.045 }] },
    '100%': { transform: [{ scale: 1 }] },
  },
  animationDuration: 2800,
  animationIterationCount: 'infinite',
  animationTimingFunction: 'ease-in-out',
} as const;

const sway = {
  animationName: {
    '0%': { transform: [{ rotate: '-3deg' }, { scale: 1.02 }] },
    '50%': { transform: [{ rotate: '3deg' }, { scale: 1.06 }] },
    '100%': { transform: [{ rotate: '-3deg' }, { scale: 1.02 }] },
  },
  animationDuration: 900,
  animationIterationCount: 'infinite',
  animationTimingFunction: 'ease-in-out',
} as const;

const pulse = {
  animationName: {
    '0%': { transform: [{ scale: 1 }] },
    '50%': { transform: [{ scale: 1.07 }] },
    '100%': { transform: [{ scale: 1 }] },
  },
  animationDuration: 1200,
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
    '0%': { transform: [{ translateY: 0 }] },
    '50%': { transform: [{ translateY: -2.5 }] },
    '100%': { transform: [{ translateY: 0 }] },
  },
  animationDuration: 1000,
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
} as const;

/**
 * The main chat's own avatar, per the user's choice: a picked photo, one
 * pinned expert's avatar, or (default) whoever is executing right now.
 * A pinned expert that no longer exists falls back to the executor.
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
  const expert = choice.kind === 'expert' && pinnedExpert ? pinnedExpert : executor;
  // Identity of the face on show: a change re-mounts with a fade, so expert
  // switches glide instead of snapping.
  const identity =
    choice.kind === 'photo'
      ? `photo:${choice.uri}`
      : `expert:${expert?.name ?? title}:${expert?.iconUrl ?? expert?.iconName ?? ''}`;

  const face =
    choice.kind === 'photo' ? (
      <AgentAvatar
        name={title}
        iconUrl={choice.uri}
        size={size}
        fallbackTextSecondary={fallbackTextSecondary}
      />
    ) : (
      <AgentAvatar
        name={expert?.name ?? title}
        iconName={expert?.iconName ?? null}
        iconUrl={expert?.iconUrl ?? null}
        color={expert?.color ?? null}
        size={size}
        fallbackTextSecondary={fallbackTextSecondary}
      />
    );

  const lively = (
    <View style={[styles.wrap, { width: size, height: size }]}>
      {state === 'executing' ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.ring,
            {
              width: size,
              height: size,
              borderRadius: size / 2,
              borderColor: t.accent,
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
});
