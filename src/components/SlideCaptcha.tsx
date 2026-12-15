import { useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { Check, ChevronRight } from 'lucide-react-native';

import { SLIDE_COMPLETE_RATIO } from '@/core/captcha/widget';
import { haptics } from '@/platform/haptics';
import { continuousCorners, layout, motion, radius, typeScale, useTheme } from '@/theme';

const THUMB = layout.hitTarget;

interface SlideCaptchaProps {
  hint: string;
  verifiedLabel: string;
  onVerified: () => void;
}

/**
 * The default login check: drag the thumb to the end of the track.
 * The server does not verify a token for this provider — reaching the end
 * is the whole check, matching the web slider (including its 92% threshold).
 * The thumb is a 44pt target, and VoiceOver can complete it with increment.
 */
export function SlideCaptcha({ hint, verifiedLabel, onVerified }: SlideCaptchaProps) {
  const { tokens } = useTheme();
  const reduceMotion = useReducedMotion();
  const offset = useSharedValue(0);
  const maxOffset = useSharedValue(0);
  const verified = useSharedValue(0);
  const motionMs = useSharedValue(reduceMotion ? 0 : motion.state);
  const [done, setDone] = useState(false);

  useEffect(() => {
    motionMs.set(reduceMotion ? 0 : motion.state);
  }, [reduceMotion, motionMs]);

  const finish = useCallback(() => {
    setDone(true);
    haptics.notify('success');
    onVerified();
  }, [onVerified]);

  const complete = useCallback(() => {
    if (verified.get() === 1) {
      return;
    }
    const limit = maxOffset.get();
    offset.set(limit);
    verified.set(1);
    finish();
  }, [finish, maxOffset, offset, verified]);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-4, 4])
        .failOffsetY([-16, 16])
        .onUpdate(event => {
          'worklet';
          if (verified.get() === 1) {
            return;
          }
          const limit = maxOffset.get();
          offset.set(Math.min(limit, Math.max(0, event.translationX)));
        })
        .onEnd(event => {
          'worklet';
          if (verified.get() === 1) {
            return;
          }
          const limit = maxOffset.get();
          const next = Math.min(limit, Math.max(0, event.translationX));
          if (limit > 0 && next / limit >= SLIDE_COMPLETE_RATIO) {
            offset.set(limit);
            verified.set(1);
            scheduleOnRN(finish);
            return;
          }
          offset.set(withTiming(0, { duration: motionMs.get() }));
        }),
    [finish, maxOffset, motionMs, offset, verified],
  );

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: offset.get() }],
  }));
  const fillStyle = useAnimatedStyle(() => ({
    width: offset.get() + THUMB / 2,
  }));

  return (
    <View
      accessibilityRole="adjustable"
      accessibilityLabel={hint}
      accessibilityValue={{
        text: done ? verifiedLabel : hint,
        min: 0,
        max: 100,
        now: done ? 100 : 0,
      }}
      accessibilityActions={[{ name: 'increment' }]}
      onAccessibilityAction={event => {
        if (event.nativeEvent.actionName === 'increment') {
          complete();
        }
      }}
      testID="slide-captcha-track"
      onLayout={event => {
        maxOffset.set(Math.max(0, event.nativeEvent.layout.width - THUMB));
      }}
      style={[
        styles.track,
        continuousCorners,
        {
          backgroundColor: done ? tokens.successSoft : tokens.fill,
          borderColor: done ? tokens.success : tokens.borderStrong,
        },
      ]}
    >
      <Text
        style={[
          styles.label,
          typeScale.footnote,
          { color: done ? tokens.success : tokens.textTertiary, paddingLeft: done ? 8 : THUMB },
        ]}
        numberOfLines={1}
      >
        {done ? verifiedLabel : hint}
      </Text>
      {done ? null : (
        <Animated.View
          pointerEvents="none"
          style={[styles.fill, { backgroundColor: tokens.accentSoft }, fillStyle]}
        />
      )}
      <GestureDetector gesture={pan}>
        <Animated.View
          testID="slide-captcha-thumb"
          style={[
            styles.thumb,
            continuousCorners,
            thumbStyle,
            {
              backgroundColor: done ? tokens.success : tokens.surfaceRaised,
              borderColor: done ? tokens.success : tokens.borderStrong,
            },
          ]}
        >
          {done ? (
            <Check size={18} color={tokens.textInverse} strokeWidth={2.5} />
          ) : (
            <ChevronRight size={18} color={tokens.textSecondary} />
          )}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    height: THUMB,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.field,
    justifyContent: 'center',
    overflow: 'hidden',
  },
  label: {
    textAlign: 'center',
    paddingRight: 8,
  },
  fill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
  },
  thumb: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: THUMB,
    height: THUMB,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.field,
  },
});
