import { useMemo, type ReactNode } from 'react';
import { useWindowDimensions } from 'react-native';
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
import {
  CHAT_SWIPE_LOCK_DISTANCE,
  DRAWER_SPRING,
  chatSwipeSide,
  drawerDragProgress,
  sidePanelSnapTarget,
  type ChatSwipeSide,
} from '@/utils/drawer-gesture';

/**
 * Full-width horizontal swipe on the conversation surface, Muse-style:
 * rightward anywhere pulls the drawer (session list) in following the
 * finger, leftward pulls the current expert's panel in from the right.
 * The direction locks only once the drag is clearly horizontal
 * (`chatSwipeSide`), and vertical movement fails the gesture, so message
 * scrolling keeps working; taps and long presses never reach the lock
 * distance. Horizontally scrolling content (tables, code) scrolls
 * natively alongside — the panel only claims the drag once it locks,
 * and releasing short of halfway settles it back shut.
 *
 * Rendered only on the conversation screen (and drawer-only on the chat
 * home); pushed screens keep the system back gesture. Disabled while
 * either panel is open — the panels own their close swipes.
 */
export function ChatSwipeSurface({
  enabled,
  expertEnabled,
  drawerProgress,
  expertProgress,
  onDragStart,
  onOpen,
  onCancel,
  children,
}: {
  enabled: boolean;
  /** False when there is no current expert to show (chat home). */
  expertEnabled: boolean;
  drawerProgress: SharedValue<number>;
  expertProgress: SharedValue<number>;
  /** Direction locked: mount that panel (still closed) so it can follow. */
  onDragStart: (side: ChatSwipeSide) => void;
  /** Snap decided open; the panel takes over the settle. */
  onOpen: (side: ChatSwipeSide) => void;
  /** Snap decided shut and the settle finished; unmount the panel. */
  onCancel: (side: ChatSwipeSide) => void;
  children: ReactNode;
}) {
  const { width: windowWidth } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const drawerPanelWidth = drawerWidth(windowWidth, insets.left);
  const expertPanelWidth = drawerWidth(windowWidth, insets.right);
  // 0 = undecided, 1 = drawer, -1 = expert; locked for the drag's life.
  const lockedSide = useSharedValue(0);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled)
        // Never claim a touch that starts in the header band: a menu tap
        // with slight drift would otherwise lock the drawer drag, mount a
        // closed panel and swallow the press, so the surface shifted but
        // the drawer only opened on a second tap.
        .hitSlop({ top: -(insets.top + 52) })
        .activeOffsetX([-CHAT_SWIPE_LOCK_DISTANCE, CHAT_SWIPE_LOCK_DISTANCE])
        .failOffsetY([-CHAT_SWIPE_LOCK_DISTANCE, CHAT_SWIPE_LOCK_DISTANCE])
        .onStart(() => {
          'worklet';
          lockedSide.set(0);
        })
        .onUpdate(event => {
          'worklet';
          if (lockedSide.get() === 0) {
            const side = chatSwipeSide(event.translationX, event.translationY);
            if (side === null || (side === 'expert' && !expertEnabled)) {
              return;
            }
            lockedSide.set(side === 'drawer' ? 1 : -1);
            scheduleOnRN(onDragStart, side);
          }
          if (lockedSide.get() === 1) {
            drawerProgress.set(drawerDragProgress(0, event.translationX, drawerPanelWidth));
          } else {
            expertProgress.set(drawerDragProgress(0, -event.translationX, expertPanelWidth));
          }
        })
        .onEnd(event => {
          'worklet';
          const locked = lockedSide.get();
          if (locked === 0) {
            return;
          }
          const side: ChatSwipeSide = locked === 1 ? 'drawer' : 'expert';
          const progress = locked === 1 ? drawerProgress : expertProgress;
          const panelWidth = locked === 1 ? drawerPanelWidth : expertPanelWidth;
          const target = sidePanelSnapTarget(
            progress.get(),
            event.velocityX,
            panelWidth,
            locked === 1 ? 1 : -1,
          );
          if (target === 1) {
            scheduleOnRN(onOpen, side);
            return;
          }
          const settle = (finished?: boolean) => {
            'worklet';
            if (finished) {
              scheduleOnRN(onCancel, side);
            }
          };
          const openVelocity = event.velocityX * locked;
          progress.set(
            reduceMotion
              ? withTiming(0, { duration: motion.state }, settle)
              : withSpring(0, { ...DRAWER_SPRING, velocity: openVelocity / panelWidth }, settle),
          );
        })
        .onFinalize((_event, success) => {
          'worklet';
          // Cancelled mid-drag (system interruption, a scroll view winning):
          // fall back shut instead of parking a panel half-open.
          const locked = lockedSide.get();
          if (success || locked === 0) {
            return;
          }
          const side: ChatSwipeSide = locked === 1 ? 'drawer' : 'expert';
          const progress = locked === 1 ? drawerProgress : expertProgress;
          if (progress.get() > 0) {
            progress.set(
              withSpring(0, DRAWER_SPRING, finished => {
                'worklet';
                if (finished) {
                  scheduleOnRN(onCancel, side);
                }
              }),
            );
          } else {
            scheduleOnRN(onCancel, side);
          }
        }),
    [
      drawerPanelWidth,
      drawerProgress,
      enabled,
      insets.top,
      expertEnabled,
      expertPanelWidth,
      expertProgress,
      lockedSide,
      onCancel,
      onDragStart,
      onOpen,
      reduceMotion,
    ],
  );

  return <GestureDetector gesture={pan}>{children}</GestureDetector>;
}
