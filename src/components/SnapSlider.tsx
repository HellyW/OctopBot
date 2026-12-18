import { useCallback, useEffect, useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { snapStopIndex } from '@/components/snap-stop';
import { haptics } from '@/platform/haptics';
import { layout, typeScale, useTokens } from '@/theme';

const THUMB = 28;
const TRACK = 4;

const SNAP = {
  duration: 400,
  dampingRatio: 0.8,
  reduceMotion: ReduceMotion.System,
} as const;

export interface SnapStop<T extends string> {
  id: T;
  label: string;
}

/**
 * A horizontal slider that rests only on its stops. The thumb follows the
 * finger onto the nearest stop, with a selection haptic as it catches.
 */
export function SnapSlider<T extends string>({
  value,
  options,
  onChange,
  accessibilityLabel,
  testID,
}: {
  value: T;
  options: readonly SnapStop<T>[];
  onChange: (id: T) => void;
  accessibilityLabel: string;
  testID?: string;
}) {
  const t = useTokens();
  const selected = Math.max(
    0,
    options.findIndex(option => option.id === value),
  );
  const width = useSharedValue(0);
  const count = useSharedValue(options.length);
  const index = useSharedValue(selected);
  const place = useSharedValue(selected);

  useEffect(() => {
    count.set(options.length);
  }, [count, options.length]);

  useEffect(() => {
    // A drag already moved the thumb here. Jumping again would cut the spring.
    if (index.get() === selected) {
      return;
    }
    index.set(selected);
    place.set(selected);
  }, [index, place, selected]);

  const commit = useCallback(
    (next: number) => {
      const option = options[next];
      if (!option) {
        return;
      }
      haptics.selection();
      onChange(option.id);
    },
    [onChange, options],
  );

  const step = useCallback(
    (delta: number) => {
      const next = Math.min(options.length - 1, Math.max(0, selected + delta));
      const option = options[next];
      if (!option || option.id === value) {
        return;
      }
      haptics.selection();
      onChange(option.id);
    },
    [onChange, options, selected, value],
  );

  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .activeOffsetX([-6, 6])
      .failOffsetY([-14, 14])
      .onStart(event => {
        'worklet';
        const track = width.get();
        const total = count.get();
        if (track <= 0 || total <= 1) {
          return;
        }
        const next = snapStopIndex(event.x, track, total);
        if (next === index.get()) {
          return;
        }
        index.set(next);
        place.set(withSpring(next, SNAP));
        scheduleOnRN(commit, next);
      })
      .onUpdate(event => {
        'worklet';
        const track = width.get();
        const total = count.get();
        if (track <= 0 || total <= 1) {
          return;
        }
        const next = snapStopIndex(event.x, track, total);
        if (next === index.get()) {
          return;
        }
        index.set(next);
        place.set(withSpring(next, SNAP));
        scheduleOnRN(commit, next);
      });
    const tap = Gesture.Tap().onEnd(event => {
      'worklet';
      const track = width.get();
      const total = count.get();
      if (track <= 0 || total <= 1) {
        return;
      }
      const next = snapStopIndex(event.x, track, total);
      if (next === index.get()) {
        return;
      }
      index.set(next);
      place.set(withSpring(next, SNAP));
      scheduleOnRN(commit, next);
    });
    return Gesture.Exclusive(pan, tap);
  }, [commit, count, index, place, width]);

  const fillStyle = useAnimatedStyle(() => {
    const span = Math.max(0, width.get() - THUMB);
    const stops = Math.max(1, count.get() - 1);
    return { width: (place.get() / stops) * span + THUMB / 2 };
  });

  const thumbStyle = useAnimatedStyle(() => {
    const span = Math.max(0, width.get() - THUMB);
    const stops = Math.max(1, count.get() - 1);
    return { transform: [{ translateX: (place.get() / stops) * span }] };
  });

  const current = options[selected]?.label ?? '';

  return (
    <View testID={testID}>
      <GestureDetector gesture={gesture}>
        <Animated.View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={accessibilityLabel}
          accessibilityValue={{
            min: 0,
            max: Math.max(0, options.length - 1),
            now: selected,
            text: current,
          }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={event => {
            if (event.nativeEvent.actionName === 'increment') {
              step(1);
            } else if (event.nativeEvent.actionName === 'decrement') {
              step(-1);
            }
          }}
          collapsable={false}
          onLayout={event => {
            width.set(event.nativeEvent.layout.width);
          }}
          style={styles.hit}
        >
          <View style={[styles.track, { backgroundColor: t.fill }]}>
            <Animated.View style={[styles.fill, { backgroundColor: t.accent }, fillStyle]} />
          </View>
          <Animated.View
            style={[
              styles.thumb,
              {
                backgroundColor: t.surfaceRaised,
                borderColor: t.borderSubtle,
                shadowColor: t.shadow,
              },
              thumbStyle,
            ]}
          />
        </Animated.View>
      </GestureDetector>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={styles.labels}
      >
        {options.map((option, stop) => (
          <Text
            key={option.id}
            style={[
              styles.label,
              stop === 0 ? styles.labelStart : null,
              stop === options.length - 1 ? styles.labelEnd : null,
              { color: option.id === value ? t.textBody : t.textTertiary },
              option.id === value ? styles.labelCurrent : null,
            ]}
          >
            {option.label}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  hit: {
    height: layout.hitTarget,
    justifyContent: 'center',
  },
  track: {
    height: TRACK,
    borderRadius: TRACK / 2,
    overflow: 'hidden',
  },
  fill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
  },
  thumb: {
    position: 'absolute',
    top: (layout.hitTarget - THUMB) / 2,
    left: 0,
    width: THUMB,
    height: THUMB,
    borderRadius: THUMB / 2,
    borderWidth: StyleSheet.hairlineWidth,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 1,
    shadowRadius: 3,
    elevation: 1,
  },
  labels: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  label: {
    ...typeScale.footnote,
    flex: 1,
    textAlign: 'center',
  },
  labelStart: {
    textAlign: 'left',
  },
  labelEnd: {
    textAlign: 'right',
  },
  labelCurrent: {
    fontWeight: '600',
  },
});
