import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { sheetWidth } from '@/core/adaptive-layout';
import { MaterialSurface } from '@/platform/material';
import { haptics } from '@/platform/haptics';
import { useKeyboardHeight, useKeyboardState } from '@/platform/keyboard';
import { EASE_SHEET, continuousCorners, motion, radius, typeScale, useTokens } from '@/theme';
import {
  sheetSwipeRightDrift,
  sheetSwipeRightFullDistance,
  sheetSwipeRightOffset,
  sheetSwipeRightOpacity,
  sheetSwipeRightProgress,
  sheetSwipeRightScale,
  sheetSwipeRightSink,
  shouldDismissSheetRight,
} from '@/utils/sheet-gesture';

/** Drag distance (pt) past which a release dismisses instead of settling back. */
const DISMISS_DISTANCE = 96;
/** Flick speed (pt/s) that dismisses regardless of distance. */
const DISMISS_VELOCITY = 700;

interface BottomSheetProps {
  visible: boolean;
  /** Asked to close by the scrim, a swipe, the hardware back button or Done. */
  onClose: () => void;
  /**
   * Close guard for a sheet holding unsaved input. When set, the scrim, a
   * swipe and the hardware back button call this instead of `onClose`, and a
   * swipe settles back; the owner asks, then closes by flipping `visible`.
   */
  onRequestClose?: () => void;
  /** Fired once the sheet has finished sliding off screen. */
  onDismissed?: () => void;
  /** Fired once the modal is presented, e.g. to focus a field inside it. */
  onShow?: () => void;
  /** Screen-reader label for the dismiss layer. */
  dismissLabel: string;
  /** Sheet heading, centered above the content like a system sheet. */
  title?: string;
  subtitle?: string;
  /** Trailing header control, e.g. Done. */
  headerAction?: ReactNode;
  /** Show the grabber. Off for sheets that cannot be resized. */
  grabber?: boolean;
  /**
   * Put the content in the sheet's own scroll view. The viewport is set to the
   * content height when it fits and capped at the space left over when it does
   * not — that is what makes the list scroll instead of drawing past the sheet.
   */
  scroll?: boolean;
  /**
   * Also dismiss on a rightward swipe anywhere on the sheet: the sheet
   * sinks below its resting place and fades as the finger moves right,
   * then either keeps sinking away (threshold + flick) or springs back.
   * Opt-in: sheets whose content
   * owns horizontal drags leave it off. Vertical scrolling keeps priority —
   * the gesture only claims clearly horizontal movement.
   */
  swipeRightToDismiss?: boolean;
  /**
   * Sheet content. Pass a function to receive the height left over after the
   * header and the bottom inset — a scrolling child needs it as `maxHeight`,
   * because a `maxHeight`-capped sheet does not shrink its children.
   */
  children: ReactNode | ((layout: { maxHeight: number }) => ReactNode);
  testID?: string;
}

/**
 * Bottom sheet — the app's one modal surface for choices and short tasks.
 *
 * Apple's sheet anatomy: it rises from the bottom edge over a dimmed scrim,
 * carries a grabber when it can be dragged, dismisses on a swipe down, on a
 * scrim tap and on the hardware back button. Reduce Motion collapses the
 * slide and the fade to an instant change.
 *
 * The sheet unmounts only after its exit animation, so the scrim leaves with
 * it instead of vanishing on the frame the parent flips `visible`. Only the
 * header takes the drag, so a scrollable list inside keeps its own scroll.
 */
export function BottomSheet({
  visible,
  onClose,
  onRequestClose,
  onDismissed,
  onShow,
  dismissLabel,
  title,
  subtitle,
  headerAction,
  grabber = true,
  scroll = false,
  swipeRightToDismiss = false,
  children,
  testID,
}: BottomSheetProps) {
  const t = useTokens();
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  // Sheets can host text inputs (the routine builder): rise above the IME
  // and give back the covered height so the body stays reachable.
  const keyboardHeight = useKeyboardHeight();
  const keyboardJs = useKeyboardState(state => state.height);
  const [mounted, setMounted] = useState(visible);
  // Measured header height, so the body can be capped exactly.
  const [headerHeight, setHeaderHeight] = useState(0);
  // Measured content height for `scroll`, so the viewport can be sized to it.
  const [contentHeight, setContentHeight] = useState(0);
  // Distance the sheet is pushed below its resting place. 0 = fully open.
  const translate = useSharedValue(windowHeight);
  const translateX = useSharedValue(0);
  const dragStart = useSharedValue(0);
  // 1 once a close has been committed, so a settling gesture cannot be
  // reopened by a late effect run.
  const closing = useSharedValue(0);
  const gestureClosing = useSharedValue(0);
  // Mirrors `onRequestClose` for the pan worklet.
  const guarded = useSharedValue(onRequestClose !== undefined);
  useEffect(() => {
    guarded.set(onRequestClose !== undefined);
  }, [guarded, onRequestClose]);
  const requestClose = onRequestClose ?? onClose;

  const duration = reduceMotion ? 0 : motion.sheet;

  const finishDismiss = useCallback(() => {
    setMounted(false);
    onDismissed?.();
  }, [onDismissed]);

  useEffect(() => {
    if (visible) {
      translateX.set(0);
      closing.set(0);
      gestureClosing.set(0);
      if (mounted) {
        translate.set(withTiming(0, { duration, easing: EASE_SHEET }));
        return;
      }
      // First open: start off screen, mount, then animate in on the next
      // frame so the open position is never painted first.
      translate.set(windowHeight);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- mount-on-open is the sheet's own lifecycle
      setMounted(true);
      requestAnimationFrame(() => {
        translate.set(withTiming(0, { duration, easing: EASE_SHEET }));
      });
      return;
    }
    if (!mounted || gestureClosing.get() === 1) {
      return;
    }
    closing.set(1);
    // Exit past the keyboard lift too, so a dismissal with the IME up
    // stays continuous instead of snapping down by the keyboard height.
    translate.set(
      withTiming(
        windowHeight + keyboardHeight.get(),
        { duration: reduceMotion ? 0 : 220, easing: EASE_SHEET },
        done => {
          if (done) {
            scheduleOnRN(finishDismiss);
          }
        },
      ),
    );
  }, [
    visible,
    mounted,
    duration,
    reduceMotion,
    windowHeight,
    keyboardHeight,
    gestureClosing,
    translate,
    translateX,
    closing,
    finishDismiss,
  ]);

  const closeFromGesture = useCallback(() => {
    gestureClosing.set(1);
    haptics.impact('light');
    onClose();
  }, [gestureClosing, onClose]);

  const askToClose = useCallback(() => {
    onRequestClose?.();
  }, [onRequestClose]);

  const pan = Gesture.Pan()
    // Vertical drags move the sheet; horizontal ones belong to the content.
    // The pair is [lower bound, upper bound] — it must straddle zero, or the
    // gesture handler throws on mount.
    .activeOffsetY([-8, 8])
    .failOffsetX([-12, 12])
    .onStart(() => {
      'worklet';
      if (closing.get() === 1) {
        return;
      }
      dragStart.set(translate.get());
    })
    .onUpdate(event => {
      'worklet';
      if (closing.get() === 1) {
        return;
      }
      // Downward only: the sheet has no detents to expand into.
      translate.set(Math.max(0, dragStart.get() + event.translationY));
    })
    .onEnd(event => {
      'worklet';
      if (closing.get() === 1) {
        return;
      }
      const released = Math.max(0, dragStart.get() + event.translationY);
      if (released > DISMISS_DISTANCE || event.velocityY > DISMISS_VELOCITY) {
        if (guarded.get()) {
          // Guarded: settle back and let the owner decide.
          translate.set(withTiming(0, { duration: motion.state, easing: EASE_SHEET }));
          scheduleOnRN(askToClose);
          return;
        }
        closing.set(1);
        // The sheet finishes its own exit here: the parent flips `visible`
        // in the same beat and must not start a second animation. Exit past
        // the keyboard lift so an IME-up swipe stays continuous.
        translate.set(
          withTiming(
            windowHeight + keyboardHeight.get(),
            { duration, easing: EASE_SHEET },
            done => {
              if (done) {
                scheduleOnRN(finishDismiss);
              }
            },
          ),
        );
        scheduleOnRN(closeFromGesture);
        return;
      }
      // A short drag settles back instead of closing.
      translate.set(withTiming(0, { duration: motion.state, easing: EASE_SHEET }));
    });

  // Rightward dismiss (opt-in): claims only clearly horizontal movement
  // (activeOffsetX + failOffsetY), so the list inside keeps vertical
  // scrolling and row taps are untouched. The drag drives one progress
  // value (translateX); drift, sink, fade and shrink all derive from it
  // in sheetStyle, so the sheet sinks as the finger moves right and the
  // same motion reverses on settle-back or runs to completion on dismiss.
  const settleRight = (velocityX: number) => {
    'worklet';
    translateX.set(
      reduceMotion ? 0 : withSpring(0, { damping: 26, stiffness: 260, velocity: velocityX }),
    );
  };
  const panRight = Gesture.Pan()
    .enabled(swipeRightToDismiss)
    .activeOffsetX(12)
    .failOffsetY([-16, 16])
    .onUpdate(event => {
      'worklet';
      if (closing.get() === 1) {
        return;
      }
      translateX.set(sheetSwipeRightOffset(event.translationX));
    })
    .onEnd(event => {
      'worklet';
      if (closing.get() === 1) {
        return;
      }
      if (shouldDismissSheetRight(event.translationX, event.velocityX)) {
        if (guarded.get()) {
          settleRight(event.velocityX);
          scheduleOnRN(askToClose);
          return;
        }
        closing.set(1);
        // Keep sinking from wherever the finger left it: animate the
        // progress to full, which carries the sheet down off the bottom
        // while it fades, instead of sliding it sideways.
        translateX.set(
          withTiming(
            sheetSwipeRightFullDistance(windowWidth),
            { duration, easing: EASE_SHEET },
            done => {
              if (done) {
                scheduleOnRN(finishDismiss);
              }
            },
          ),
        );
        scheduleOnRN(closeFromGesture);
        return;
      }
      settleRight(event.velocityX);
    })
    .onFinalize((event, success) => {
      'worklet';
      // Cancelled mid-drag: spring back instead of parking sunk.
      if (!success && closing.get() !== 1 && translateX.get() > 0) {
        settleRight(event.velocityX);
      }
    });

  const scrimStyle = useAnimatedStyle(() => ({
    opacity: Math.min(
      1,
      Math.max(
        0,
        1 -
          translate.get() / Math.max(1, windowHeight * 0.4) -
          sheetSwipeRightProgress(translateX.get(), windowWidth),
      ),
    ),
  }));
  const sheetStyle = useAnimatedStyle(() => ({
    opacity: sheetSwipeRightOpacity(translateX.get(), windowWidth),
    transform: [
      { translateX: sheetSwipeRightDrift(translateX.get()) },
      {
        // Lift while the sheet is on screen — including during its exit,
        // so the animation absorbs the keyboard offset instead of snapping.
        // A rightward swipe adds its sink on top of the resting place.
        translateY:
          translate.get() -
          (translate.get() < windowHeight ? keyboardHeight.get() : 0) +
          sheetSwipeRightSink(translateX.get(), windowWidth, windowHeight),
      },
      { scale: sheetSwipeRightScale(translateX.get(), windowWidth) },
    ],
  }));

  if (!mounted) {
    return null;
  }

  const bottomInset = Math.max(insets.bottom, 12) + 8;
  // On a wide window the sheet keeps a phone-like width, centred, instead of
  // stretching edge to edge; at full width it clears landscape side insets.
  const capped = sheetWidth(windowWidth);
  const sheetFrame =
    capped === null
      ? { paddingLeft: insets.left, paddingRight: insets.right }
      : {
          width: capped,
          alignSelf: 'center' as const,
          borderLeftWidth: StyleSheet.hairlineWidth,
          borderRightWidth: StyleSheet.hairlineWidth,
        };
  // Never taller than the space left above the IME, or the lifted sheet's
  // header would be pushed off the top of the window.
  const sheetMaxHeight = Math.max(160, Math.min(windowHeight * 0.9, windowHeight - keyboardJs));
  // Until the header is measured, reserve the grabber plus a title line.
  const measuredHeader = headerHeight > 0 ? headerHeight : 60;
  const bodyMaxHeight = Math.max(160, sheetMaxHeight - measuredHeader - bottomInset);
  const content =
    typeof children === 'function' ? children({ maxHeight: bodyMaxHeight }) : children;
  const body = scroll ? (
    <ScrollView
      style={{ height: contentHeight > 0 ? Math.min(contentHeight, bodyMaxHeight) : undefined }}
      onContentSizeChange={(_width, height) => setContentHeight(height)}
      showsVerticalScrollIndicator={false}
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      bounces={false}
    >
      {content}
    </ScrollView>
  ) : (
    content
  );

  return (
    <Modal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      // Hardware back reaches the sheet, not the screen behind it.
      onRequestClose={requestClose}
      onShow={onShow}
    >
      {/* A Modal is its own native root on Android; the drag needs a root
          view inside it, not the one behind the modal. It is also the modal
          boundary for VoiceOver: the scrim's dismiss button stays reachable,
          and the escape gesture (two-finger Z) closes the sheet. */}
      <GestureHandlerRootView
        style={styles.root}
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
      >
        <Animated.View style={[StyleSheet.absoluteFill, scrimStyle]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={dismissLabel}
            style={[StyleSheet.absoluteFill, { backgroundColor: t.scrim }]}
            onPress={requestClose}
            testID={testID ? `${testID}-scrim` : undefined}
          />
        </Animated.View>

        <GestureDetector gesture={panRight}>
          <Animated.View
            testID={testID}
            style={[
              sheetStyle,
              sheetFrame,
              {
                maxHeight: sheetMaxHeight,
              },
            ]}
          >
            <MaterialSurface
              style={[
                styles.sheet,
                continuousCorners,
                {
                  paddingBottom: bottomInset,
                  maxHeight: sheetMaxHeight,
                },
              ]}
              fallbackStyle={{
                backgroundColor: t.groupedBg,
                borderColor: t.borderSubtle,
              }}
            >
              <GestureDetector gesture={pan}>
                <View
                  style={styles.headerBlock}
                  onLayout={event => setHeaderHeight(event.nativeEvent.layout.height)}
                >
                  <View style={styles.grabberZone}>
                    {grabber ? (
                      <View style={[styles.grabber, { backgroundColor: t.textPlaceholder }]} />
                    ) : null}
                  </View>
                  {title ? (
                    <View style={styles.header}>
                      <View style={styles.headerText}>
                        <Text
                          accessibilityRole="header"
                          style={[styles.title, { color: t.textPrimary }]}
                          numberOfLines={2}
                        >
                          {title}
                        </Text>
                        {subtitle ? (
                          <Text
                            style={[styles.subtitle, { color: t.textSecondary }]}
                            numberOfLines={2}
                          >
                            {subtitle}
                          </Text>
                        ) : null}
                      </View>
                      {headerAction}
                    </View>
                  ) : null}
                </View>
              </GestureDetector>
              {body}
            </MaterialSurface>
          </Animated.View>
        </GestureDetector>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    borderTopWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  headerBlock: {
    // Drag handle: the only part of the sheet that pans, so content keeps
    // its own scrolling.
    paddingBottom: 4,
  },
  grabberZone: {
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  grabber: {
    width: 36,
    height: 5,
    borderRadius: 3,
    opacity: 0.5,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingHorizontal: 20,
    paddingBottom: 10,
  },
  headerText: {
    flex: 1,
    gap: 2,
  },
  title: {
    ...typeScale.headline,
  },
  subtitle: {
    ...typeScale.footnote,
  },
});
