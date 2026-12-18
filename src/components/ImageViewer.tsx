import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Alert, Modal, StyleSheet, View, useWindowDimensions } from 'react-native';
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
import { Share as ShareIcon, X } from 'lucide-react-native';

import { fileErrorMessage, type ViewerImage } from '@/components/ChatFiles';
import { PressableScale } from '@/components/PressableScale';
import { useI18n } from '@/i18n/I18nProvider';
import { shareFile } from '@/platform/file-opener';
import { GlassGroup, GlassSurface } from '@/platform/glass';
import { haptics } from '@/platform/haptics';
import { RemoteImage } from '@/platform/remote-image';
import { EASE_OUT, layout, motion, useTokens } from '@/theme';

/** Deepest zoom, and the step a double tap jumps to. */
const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.5;
/** Drag (pt) or flick speed (pt/s) past which a release closes the viewer. */
const DISMISS_DISTANCE = 120;
const DISMISS_VELOCITY = 900;
/** Pan modes, decided when a one-finger drag starts. */
const PAN_NONE = 0;
const PAN_MOVE = 1;
const PAN_DISMISS = 2;

/** Settle with no overshoot (a zoom landing on a chosen scale). */
const SETTLE = { duration: 400, dampingRatio: 1 } as const;
/** Snap a dragged picture back inside the frame. */
const REPOSITION = { duration: 400, dampingRatio: 0.8 } as const;
/** The picture leaving with the finger, like a sheet. */
const DISMISS = { duration: 300, dampingRatio: 0.8 } as const;

/** Keeps a zoomed picture's edges from being dragged past the screen's. */
function clampOffset(value: number, scale: number, size: number): number {
  'worklet';
  return Math.min(
    Math.max(0, (size * scale - size) / 2),
    Math.max(-Math.max(0, (size * scale - size) / 2), value),
  );
}

/**
 * Full-screen picture, as in Photos: pinch or double-tap to zoom, drag a
 * zoomed picture to look around, drag down (or up) to close. Reduce Motion
 * drops the travel and keeps the fade.
 *
 * Opening a photo is occasional. The motion is spatial: the picture stays
 * under the fingers, and leaving follows the flick. Finger-driven settles
 * are springs; the open and the close button fade on an ease-out.
 */
export function ImageViewer({ image, onClose }: { image: ViewerImage; onClose: () => void }) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  const [sharing, setSharing] = useState(false);

  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const offsetX = useSharedValue(0);
  const offsetY = useSharedValue(0);
  const savedX = useSharedValue(0);
  const savedY = useSharedValue(0);
  const originX = useSharedValue(0);
  const originY = useSharedValue(0);
  const dismissY = useSharedValue(0);
  const panMode = useSharedValue(PAN_NONE);
  const pinching = useSharedValue(0);
  const reduced = useSharedValue(reduceMotion ? 1 : 0);
  // 0 → 1 on open; back to 0 on close. Everything fades with it.
  const presence = useSharedValue(reduceMotion ? 1 : 0);
  const closing = useSharedValue(0);

  useEffect(() => {
    reduced.set(reduceMotion ? 1 : 0);
  }, [reduceMotion, reduced]);

  useEffect(() => {
    if (!reduceMotion) {
      presence.set(withTiming(1, { duration: motion.state, easing: EASE_OUT }));
    }
  }, [presence, reduceMotion]);

  const close = useCallback(() => {
    if (closing.get() === 1) {
      return;
    }
    closing.set(1);
    if (reduceMotion) {
      onClose();
      return;
    }
    presence.set(
      withTiming(0, { duration: motion.state, easing: EASE_OUT }, done => {
        if (done) {
          scheduleOnRN(onClose);
        }
      }),
    );
  }, [closing, onClose, presence, reduceMotion]);

  const finishDismiss = useCallback(() => {
    onClose();
  }, [onClose]);

  const signalDismiss = useCallback(() => {
    haptics.impact('light');
  }, []);

  const pinch = useMemo(
    () =>
      Gesture.Pinch()
        .onStart(event => {
          'worklet';
          pinching.set(1);
          // A two-finger touch is a zoom, never a dismissal.
          panMode.set(PAN_NONE);
          dismissY.set(reduced.get() === 1 ? 0 : withSpring(0, SETTLE));
          savedScale.set(scale.get());
          savedX.set(offsetX.get());
          savedY.set(offsetY.get());
          originX.set(event.focalX - width / 2);
          originY.set(event.focalY - height / 2);
        })
        .onUpdate(event => {
          'worklet';
          // A little give below 1× so the pinch feels elastic; it settles back.
          const next = Math.min(MAX_SCALE, Math.max(0.8, savedScale.get() * event.scale));
          const ratio = next / savedScale.get();
          // Keep the point under the fingers where it is.
          offsetX.set(originX.get() - (originX.get() - savedX.get()) * ratio);
          offsetY.set(originY.get() - (originY.get() - savedY.get()) * ratio);
          scale.set(next);
        })
        .onEnd(() => {
          'worklet';
          pinching.set(0);
          const instant = reduced.get() === 1;
          if (scale.get() <= 1) {
            scale.set(instant ? 1 : withSpring(1, SETTLE));
            offsetX.set(instant ? 0 : withSpring(0, SETTLE));
            offsetY.set(instant ? 0 : withSpring(0, SETTLE));
            savedScale.set(1);
            return;
          }
          const s = scale.get();
          offsetX.set(
            instant
              ? clampOffset(offsetX.get(), s, width)
              : withSpring(clampOffset(offsetX.get(), s, width), REPOSITION),
          );
          offsetY.set(
            instant
              ? clampOffset(offsetY.get(), s, height)
              : withSpring(clampOffset(offsetY.get(), s, height), REPOSITION),
          );
          savedScale.set(s);
        }),
    [
      dismissY,
      height,
      offsetX,
      offsetY,
      originX,
      originY,
      panMode,
      pinching,
      reduced,
      savedScale,
      savedX,
      savedY,
      scale,
      width,
    ],
  );

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .maxPointers(1)
        .onStart(() => {
          'worklet';
          if (pinching.get() === 1 || closing.get() === 1) {
            panMode.set(PAN_NONE);
            return;
          }
          savedX.set(offsetX.get());
          savedY.set(offsetY.get());
          panMode.set(scale.get() > 1.01 ? PAN_MOVE : PAN_DISMISS);
        })
        .onUpdate(event => {
          'worklet';
          if (pinching.get() === 1) {
            return;
          }
          if (panMode.get() === PAN_MOVE) {
            const s = scale.get();
            offsetX.set(clampOffset(savedX.get() + event.translationX, s, width));
            offsetY.set(clampOffset(savedY.get() + event.translationY, s, height));
          } else if (panMode.get() === PAN_DISMISS) {
            dismissY.set(event.translationY);
          }
        })
        .onEnd(event => {
          'worklet';
          const mode = panMode.get();
          panMode.set(PAN_NONE);
          if (mode !== PAN_DISMISS) {
            return;
          }
          const travelled = Math.abs(event.translationY);
          if (travelled > DISMISS_DISTANCE || Math.abs(event.velocityY) > DISMISS_VELOCITY) {
            closing.set(1);
            scheduleOnRN(signalDismiss);
            const direction = event.translationY < 0 ? -1 : 1;
            if (reduced.get() === 1) {
              scheduleOnRN(finishDismiss);
              return;
            }
            dismissY.set(
              withSpring(direction * height, { ...DISMISS, velocity: event.velocityY }, done => {
                if (done) {
                  scheduleOnRN(finishDismiss);
                }
              }),
            );
            return;
          }
          dismissY.set(
            reduced.get() === 1 ? 0 : withSpring(0, { ...REPOSITION, velocity: event.velocityY }),
          );
        }),
    [
      closing,
      dismissY,
      finishDismiss,
      height,
      offsetX,
      offsetY,
      panMode,
      pinching,
      reduced,
      savedX,
      savedY,
      scale,
      signalDismiss,
      width,
    ],
  );

  const doubleTap = useMemo(
    () =>
      Gesture.Tap()
        .numberOfTaps(2)
        .onStart(event => {
          'worklet';
          const instant = reduced.get() === 1;
          if (scale.get() > 1.01) {
            scale.set(instant ? 1 : withSpring(1, SETTLE));
            offsetX.set(instant ? 0 : withSpring(0, SETTLE));
            offsetY.set(instant ? 0 : withSpring(0, SETTLE));
            savedScale.set(1);
            return;
          }
          // Zoom in on the tapped point.
          const x = clampOffset(
            -(event.x - width / 2) * (DOUBLE_TAP_SCALE - 1),
            DOUBLE_TAP_SCALE,
            width,
          );
          const y = clampOffset(
            -(event.y - height / 2) * (DOUBLE_TAP_SCALE - 1),
            DOUBLE_TAP_SCALE,
            height,
          );
          scale.set(instant ? DOUBLE_TAP_SCALE : withSpring(DOUBLE_TAP_SCALE, SETTLE));
          offsetX.set(instant ? x : withSpring(x, SETTLE));
          offsetY.set(instant ? y : withSpring(y, SETTLE));
          savedScale.set(DOUBLE_TAP_SCALE);
        }),
    [height, offsetX, offsetY, reduced, savedScale, scale, width],
  );

  const gestures = useMemo(
    () => Gesture.Simultaneous(pinch, pan, doubleTap),
    [doubleTap, pan, pinch],
  );

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: presence.get() * (1 - Math.min(Math.abs(dismissY.get()) / (height * 0.6), 0.8)),
  }));
  const pictureStyle = useAnimatedStyle(() => ({
    opacity: presence.get(),
    transform: [
      { translateX: offsetX.get() },
      { translateY: offsetY.get() + dismissY.get() },
      { scale: scale.get() },
    ],
  }));
  // Controls step aside while the picture is being dragged away.
  const chromeStyle = useAnimatedStyle(() => ({
    opacity: presence.get() * (1 - Math.min(Math.abs(dismissY.get()) / 60, 1)),
  }));

  const source = image.source;
  const share = () => {
    if (!source || sharing) {
      return;
    }
    haptics.selection();
    setSharing(true);
    void shareFile(source)
      .catch((cause: unknown) => {
        Alert.alert(strings.chat.fileOpenFailed, fileErrorMessage(cause, strings));
      })
      .finally(() => setSharing(false));
  };

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={close}>
      {/* A Modal is its own native root on Android; gestures need one inside it. */}
      <GestureHandlerRootView style={styles.root}>
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: t.mediaBackdrop }, backdropStyle]}
        />
        {/* Gestures sit on an untransformed layer, so focal points and tap
            positions are screen coordinates whatever the zoom. */}
        <GestureDetector gesture={gestures}>
          <View style={StyleSheet.absoluteFill} collapsable={false} testID="image-viewer">
            <Animated.View style={[StyleSheet.absoluteFill, pictureStyle]}>
              <RemoteImage
                uri={image.uri}
                headers={image.headers}
                accessibilityLabel={image.label}
                contentFit="contain"
                style={styles.picture}
              />
            </Animated.View>
          </View>
        </GestureDetector>
        <Animated.View
          pointerEvents="box-none"
          style={[styles.chrome, { top: insets.top + 4 }, chromeStyle]}
        >
          <GlassGroup spacing={8} style={styles.chromeRow}>
            <ViewerButton label={strings.common.close} testID="image-viewer-close" onPress={close}>
              <X size={22} color={t.mediaControl} strokeWidth={2.2} />
            </ViewerButton>
            {source ? (
              <ViewerButton
                label={strings.chat.imageShare}
                testID="image-viewer-share"
                disabled={sharing}
                onPress={share}
              >
                <ShareIcon size={20} color={t.mediaControl} strokeWidth={2.2} />
              </ViewerButton>
            ) : null}
          </GlassGroup>
        </Animated.View>
      </GestureHandlerRootView>
    </Modal>
  );
}

/** A 44pt round control on a dimmed disc, legible over any picture. */
function ViewerButton({
  label,
  testID,
  disabled,
  onPress,
  children,
}: {
  label: string;
  testID: string;
  disabled?: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  const t = useTokens();
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled === true }}
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      scaleTo={0.9}
      dimTo={0.7}
    >
      <GlassSurface
        glassStyle="clear"
        interactive
        style={styles.button}
        fallbackStyle={{ backgroundColor: t.mediaControlFill }}
      >
        <View pointerEvents="none">{children}</View>
      </GlassSurface>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  picture: {
    width: '100%',
    height: '100%',
  },
  chrome: {
    position: 'absolute',
    left: 12,
    right: 12,
  },
  chromeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  button: {
    width: layout.hitTarget,
    height: layout.hitTarget,
    borderRadius: layout.hitTarget / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
