import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';

import { shouldOpenDrawer } from '@/utils/drawer-gesture';

/** Width of the invisible leading-edge strip that catches the open swipe. */
const EDGE_WIDTH = 24;

/**
 * Rightward swipe from the leading edge opens the drawer, the way the
 * menu button does. Rendered only on section roots (no back gesture to
 * steal there) and only while the drawer is closed. The strip itself is
 * transparent and passes taps through by only claiming horizontal pans:
 * vertical scrolls fail the gesture and keep scrolling.
 */
export function DrawerEdgeGesture({ onOpen }: { onOpen: () => void }) {
  const pan = useMemo(
    () =>
      Gesture.Pan()
        // Rightward only, and early enough to feel attached to the finger.
        .activeOffsetX(10)
        .failOffsetY([-16, 16])
        .onEnd(event => {
          'worklet';
          if (shouldOpenDrawer(event.translationX, event.velocityX)) {
            scheduleOnRN(onOpen);
          }
        }),
    [onOpen],
  );

  return (
    <GestureDetector gesture={pan}>
      <View style={styles.edge} testID="drawer-edge-gesture" />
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
