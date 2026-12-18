import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, ZoomIn, useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PressableHighlight } from '@/components/PressableHighlight';
import { GlassSurface } from '@/platform/glass';
import { haptics } from '@/platform/haptics';
import { EASE_OUT, continuousCorners, layout, motion, radius, typeScale, useTokens } from '@/theme';

export interface OverflowMenuItem {
  label: string;
  onPress: () => void;
  destructive?: boolean;
}

interface OverflowMenuProps {
  visible: boolean;
  items: OverflowMenuItem[];
  onClose: () => void;
  /** Accessibility label for the dismiss layer. */
  dismissLabel: string;
}

const SCRIM_ENTER = FadeIn.duration(motion.press).easing(EASE_OUT);
const SCRIM_EXIT = FadeOut.duration(motion.press).easing(EASE_OUT);
const CARD_ENTER_REDUCED = FadeIn.duration(motion.press).easing(EASE_OUT);
const CARD_ENTER = ZoomIn.duration(motion.state)
  .easing(EASE_OUT)
  .withInitialValues({ transform: [{ scale: 0.94 }] });

// Header bar ≈ 52pt; sit the menu just under the kebab.
const HEADER_OFFSET = 52;

/**
 * Header overflow menu — a compact card anchored under the kebab, not a
 * system alert/action sheet. Transparent dismiss layer, surface card with
 * soft lift; enters with a short fade+scale from the trailing corner.
 */
export function OverflowMenu({ visible, items, onClose, dismissLabel }: OverflowMenuProps) {
  const t = useTokens();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();

  if (items.length === 0) {
    return null;
  }

  const top = insets.top + HEADER_OFFSET;
  // Match AppHeader's trailing inset so the card lines up with the kebab.
  const trailing = layout.screenMargin - (layout.hitTarget - 20) / 2;

  const cardEntering = reduceMotion ? CARD_ENTER_REDUCED : CARD_ENTER;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.root} pointerEvents="box-none">
        <Animated.View entering={SCRIM_ENTER} exiting={SCRIM_EXIT} style={StyleSheet.absoluteFill}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={dismissLabel}
            style={styles.dismiss}
            onPress={onClose}
          />
        </Animated.View>

        <Animated.View
          entering={cardEntering}
          style={[
            styles.cardWrap,
            {
              top,
              right: trailing,
            },
          ]}
        >
          <GlassSurface
            glassStyle="regular"
            style={[styles.card, continuousCorners]}
            fallbackStyle={{
              backgroundColor: t.surface,
              borderColor: t.borderSubtle,
              shadowColor: t.shadow,
            }}
          >
            {items.map((item, index) => {
              const last = index === items.length - 1;
              return (
                <PressableHighlight
                  key={item.label}
                  accessibilityRole="button"
                  accessibilityLabel={item.label}
                  highlightInset="inset"
                  highlightRadius={radius.pill}
                  style={[
                    styles.row,
                    !last
                      ? {
                          borderBottomWidth: StyleSheet.hairlineWidth,
                          borderBottomColor: t.separator,
                        }
                      : null,
                  ]}
                  onPress={() => {
                    haptics.selection();
                    onClose();
                    // Defer so the menu can start dismissing before navigation.
                    requestAnimationFrame(() => {
                      item.onPress();
                    });
                  }}
                >
                  <Text
                    style={[styles.rowLabel, { color: item.destructive ? t.danger : t.textBody }]}
                    numberOfLines={1}
                  >
                    {item.label}
                  </Text>
                </PressableHighlight>
              );
            })}
          </GlassSurface>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  dismiss: {
    ...StyleSheet.absoluteFill,
    // Catch taps without a heavy modal scrim — this is chrome, not a dialog.
    backgroundColor: 'transparent',
  },
  cardWrap: {
    position: 'absolute',
  },
  card: {
    minWidth: 180,
    maxWidth: 260,
    borderRadius: radius.input,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    // Soft lift; elevation is static (animating it re-renders Android shadows).
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 1,
    shadowRadius: 24,
    elevation: 8,
  },
  row: {
    minHeight: layout.rowMinHeight,
    paddingHorizontal: 16,
    paddingVertical: 12,
    justifyContent: 'center',
  },
  rowLabel: {
    ...typeScale.body,
  },
});
