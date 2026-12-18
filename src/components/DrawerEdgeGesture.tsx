/* eslint-disable react-hooks/refs -- callbacksRef is only read inside the
   stable wrappers scheduleOnRN invokes from gesture worklets, never during
   render; the compiler lint cannot prove that deferral */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import {
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { drawerWidth } from '@/core/adaptive-layout';
import { motion } from '@/theme';
import { DRAWER_SPRING, drawerDragProgress, drawerSnapTarget } from '@/utils/drawer-gesture';

/** Width of the invisible leading-edge strip that catches the open swipe. */
const EDGE_WIDTH = 24;

/**
 * Rightward swipe from the leading edge pulls the drawer in, following the
 * finger frame for frame: the shared `progress` drives panel, scrim and
 * the main surface together. Release snaps open or shut by position and
 * velocity with a spring. Rendered only on section roots (no back gesture
 * to steal there) and only while the drawer is closed. The strip passes
 * taps through by only claiming horizontal pans: vertical scrolls fail
 * the gesture and keep scrolling.
 */
export function DrawerEdgeGesture({
  progress,
  onDragStart,
  onOpen,
  onCancel,
}: {
  progress: SharedValue<number>;
  /** Mount the (still closed) drawer so the panel can follow the drag. */
  onDragStart: () => void;
  /** Snap decided open; the drawer takes over the settle. */
  onOpen: () => void;
  /** Snap decided shut and the settle finished; unmount the drawer. */
  onCancel: () => void;
}) {
  const { width: windowWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const panelWidth = drawerWidth(windowWidth, insets.left);

  // Stable gesture object (see ChatSwipeSurface): callbacks and mutable
  // inputs ride in refs / shared values so cold-start re-renders never
  // recreate the native handler under the first edge swipe.
  const callbacksRef = useRef({ onDragStart, onOpen, onCancel });
  useEffect(() => {
    callbacksRef.current = { onDragStart, onOpen, onCancel };
  }, [onDragStart, onOpen, onCancel]);
  const stableDragStart = useCallback(() => callbacksRef.current.onDragStart(), []);
  const stableOpen = useCallback(() => callbacksRef.current.onOpen(), []);
  const stableCancel = useCallback(() => callbacksRef.current.onCancel(), []);
  const panelWidthValue = useSharedValue(panelWidth);
  const reduceMotionValue = useSharedValue(reduceMotion);
  useEffect(() => {
    panelWidthValue.set(panelWidth);
    reduceMotionValue.set(reduceMotion);
  }, [panelWidth, reduceMotion, panelWidthValue, reduceMotionValue]);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        // Rightward only, and early enough to feel attached to the finger.
        .activeOffsetX(8)
        .failOffsetY([-16, 16])
        .onStart(() => {
          'worklet';
          scheduleOnRN(stableDragStart);
        })
        .onUpdate(event => {
          'worklet';
          progress.set(drawerDragProgress(0, event.translationX, panelWidthValue.get()));
        })
        .onEnd(event => {
          'worklet';
          const target = drawerSnapTarget(progress.get(), event.velocityX, panelWidthValue.get());
          if (target === 1) {
            scheduleOnRN(stableOpen);
            return;
          }
          const settle = (finished?: boolean) => {
            'worklet';
            if (finished) {
              scheduleOnRN(stableCancel);
            }
          };
          progress.set(
            reduceMotionValue.get()
              ? withTiming(0, { duration: motion.state }, settle)
              : withSpring(
                  0,
                  { ...DRAWER_SPRING, velocity: event.velocityX / panelWidthValue.get() },
                  settle,
                ),
          );
        })
        .onFinalize((_event, success) => {
          'worklet';
          // Cancelled mid-drag: fall back shut instead of parking half-open.
          if (!success && progress.get() > 0) {
            progress.set(
              withSpring(0, DRAWER_SPRING, finished => {
                'worklet';
                if (finished) {
                  scheduleOnRN(stableCancel);
                }
              }),
            );
          }
        }),
    [panelWidthValue, progress, reduceMotionValue, stableCancel, stableDragStart, stableOpen],
  );

  return (
    <GestureDetector gesture={pan}>
      {/* Start below the header: the strip must never sit over the menu
          button, or a menu tap lands on the strip (mounting a closed
          drawer and shifting the surface) instead of opening it. */}
      <View style={[styles.edge, { top: insets.top + 52 }]} testID="drawer-edge-gesture" />
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  edge: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: EDGE_WIDTH,
  },
});
