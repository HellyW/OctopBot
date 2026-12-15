import { useEffect, useState, type ReactNode } from 'react';
import {
  Keyboard,
  ScrollView,
  type ScrollViewProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type SharedValue,
} from 'react-native-reanimated';

import { keyboardInset } from '@/utils/keyboard-inset';

/**
 * HarmonyOS keyboard capability implementation built on RN-core `Keyboard`
 * events (since `react-native-keyboard-controller` has no RNOH native module).
 */
export function KeyboardProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

/**
 * The height the keyboard covers right now, in points.
 */
export function useKeyboardHeight(): SharedValue<number> {
  const height = useSharedValue(0);

  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', event => {
      height.set(event.endCoordinates?.height ?? 0);
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      height.set(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [height]);

  return height;
}

interface KeyboardInsetViewProps {
  restingInset?: number;
  gap?: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}

export function KeyboardInsetView({
  restingInset = 0,
  gap = 0,
  style,
  children,
}: KeyboardInsetViewProps) {
  const keyboardHeight = useKeyboardHeight();

  const insetStyle = useAnimatedStyle(() => ({
    paddingBottom: keyboardInset(keyboardHeight.get(), restingInset, gap),
  }));

  return <Animated.View style={[style, insetStyle]}>{children}</Animated.View>;
}

export function dismissKeyboard(): void {
  Keyboard.dismiss();
}

export interface KeyboardAwareScrollViewProps extends ScrollViewProps {
  bottomOffset?: number;
}

export function KeyboardAwareScrollView({
  bottomOffset: _bottomOffset,
  children,
  ...props
}: KeyboardAwareScrollViewProps) {
  return <ScrollView {...props}>{children}</ScrollView>;
}

export interface KeyboardStateSnapshot {
  height: number;
  isVisible: boolean;
}

export function useKeyboardState<T>(selector: (state: KeyboardStateSnapshot) => T): T {
  const [snapshot, setSnapshot] = useState<KeyboardStateSnapshot>(() => ({
    height: 0,
    isVisible: false,
  }));

  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', event => {
      const nextHeight = event.endCoordinates?.height ?? 0;
      setSnapshot({ height: nextHeight, isVisible: nextHeight > 0 });
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      setSnapshot({ height: 0, isVisible: false });
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  return selector(snapshot);
}
