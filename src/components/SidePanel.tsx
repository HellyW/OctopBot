import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import {
  BackHandler,
  Keyboard,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { drawerWidth } from '@/core/adaptive-layout';
import { EASE_SHEET, layout, motion, useTokens } from '@/theme';
import { DRAWER_SPRING, drawerDragProgress, sidePanelSnapTarget } from '@/utils/drawer-gesture';

interface SidePanelProps {
  /** Requested state; the panel animates toward it. */
  visible: boolean;
  /** Open fraction shared with the chat swipe and the main surface. */
  progress: SharedValue<number>;
  onClose: () => void;
  /** Fired once the close animation has finished — the parent unmounts. */
  onDismissed: () => void;
  /** Accessibility label for the scrim's close button. */
  closeLabel: string;
  scrimTestID: string;
  children: ReactNode;
}

/**
 * Right-side panel shell, the mirror of the left drawer: a leftward
 * swipe on the conversation pulls it in following the finger, release
 * snaps by position and velocity, and a rightward swipe, scrim tap,
 * Android back or the VoiceOver escape gesture closes it. Content is
 * the caller's — the expert profile on a plain conversation, the
 * main-chat configuration on the main chat. Mutually exclusive with
 * the drawer (the shell enforces it).
 */
export function SidePanel({
  visible,
  progress,
  onClose,
  onDismissed,
  closeLabel,
  scrimTestID,
  children,
}: SidePanelProps) {
  const t = useTokens();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const panelWidth = drawerWidth(windowWidth, insets.right);
  const reduceMotion = useReducedMotion();
  const dragStart = useSharedValue(1);

  // Pre-mounted closed so the first drag follows the finger without a
  // lazy mount mid-gesture: do not run the close settle until the panel
  // has actually been open.
  const wasVisible = useRef(false);
  useEffect(() => {
    if (visible) {
      wasVisible.current = true;
      progress.set(
        reduceMotion
          ? withTiming(1, { duration: motion.sheet, easing: EASE_SHEET })
          : withSpring(1, DRAWER_SPRING),
      );
      return;
    }
    if (!wasVisible.current) {
      return;
    }
    Keyboard.dismiss();
    const settle = (finished?: boolean) => {
      'worklet';
      if (finished) {
        scheduleOnRN(onDismissed);
      }
    };
    progress.set(
      reduceMotion
        ? withTiming(0, { duration: 240, easing: EASE_SHEET }, settle)
        : withSpring(0, DRAWER_SPRING, settle),
    );
  }, [visible, progress, onDismissed, reduceMotion]);

  useEffect(() => {
    if (!visible) {
      return;
    }
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [visible, onClose]);

  // Rightward drag pulls it shut, following the finger; vertical drags
  // fail into the content scroll.
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-8, 8])
        .failOffsetY([-16, 16])
        .enabled(visible)
        .onStart(() => {
          'worklet';
          dragStart.set(progress.get());
        })
        .onUpdate(event => {
          'worklet';
          progress.set(drawerDragProgress(dragStart.get(), -event.translationX, panelWidth));
        })
        .onEnd(event => {
          'worklet';
          if (sidePanelSnapTarget(progress.get(), event.velocityX, panelWidth, -1) === 0) {
            scheduleOnRN(onClose);
            return;
          }
          progress.set(
            withSpring(1, { ...DRAWER_SPRING, velocity: -event.velocityX / panelWidth }),
          );
        })
        .onFinalize((_event, success) => {
          'worklet';
          if (!success) {
            progress.set(withSpring(1, DRAWER_SPRING));
          }
        }),
    [dragStart, onClose, panelWidth, progress, visible],
  );

  const scrimStyle = useAnimatedStyle(() => ({ opacity: progress.get() }));
  const panelStyle = useAnimatedStyle(() => ({
    opacity: reduceMotion ? progress.get() : 1,
    transform: [{ translateX: reduceMotion ? 0 : panelWidth * (1 - progress.get()) }],
  }));

  return (
    <View
      style={StyleSheet.absoluteFill}
      // Pre-mounted closed: fully inert until requested open (see
      // AppDrawer); the opening drag is owned by the surface gesture.
      pointerEvents={visible ? 'auto' : 'none'}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
      accessibilityViewIsModal={visible}
      onAccessibilityEscape={onClose}
    >
      <GestureDetector gesture={pan}>
        <View style={StyleSheet.absoluteFill}>
          <Animated.View
            style={[StyleSheet.absoluteFill, scrimStyle, { backgroundColor: t.scrim }]}
          >
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={closeLabel}
              testID={scrimTestID}
            />
          </Animated.View>
          <Animated.View
            accessibilityViewIsModal
            pointerEvents={visible ? 'auto' : 'none'}
            accessibilityElementsHidden={!visible}
            importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
            style={[
              styles.panel,
              {
                backgroundColor: t.groupedBg,
                borderLeftColor: t.borderSubtle,
                width: panelWidth,
                paddingRight: insets.right,
                paddingTop: Math.max(40, insets.top + 8),
                paddingBottom: Math.max(20, insets.bottom + 16),
              },
              panelStyle,
            ]}
          >
            {children}
          </Animated.View>
        </View>
      </GestureDetector>
    </View>
  );
}

/** Shared content padding for right-panel bodies. */
export const sidePanelContentStyle = {
  paddingHorizontal: layout.screenMargin + 4,
  gap: 12,
} as const;

const styles = StyleSheet.create({
  panel: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: 0,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
});
