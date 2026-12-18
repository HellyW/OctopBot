import { useEffect, useMemo, useRef } from 'react';
import {
  BackHandler,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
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

import { AgentAvatar } from '@/components/AgentAvatar';
import { drawerWidth } from '@/core/adaptive-layout';
import type { AgentSummary } from '@/core/api/types';
import { useI18n } from '@/i18n/I18nProvider';
import { EASE_SHEET, layout, motion, radius, typeScale, useTokens } from '@/theme';
import { DRAWER_SPRING, drawerDragProgress, sidePanelSnapTarget } from '@/utils/drawer-gesture';

interface ExpertPanelProps {
  /** Requested state; the panel animates toward it. */
  visible: boolean;
  /** Open fraction shared with the chat swipe and the main surface. */
  progress: SharedValue<number>;
  /** The current conversation's expert; fields degrade gracefully. */
  agent: AgentSummary;
  onClose: () => void;
  /** Fired once the close animation has finished — the parent unmounts. */
  onDismissed: () => void;
  /** Opens the full expert detail/settings screen. */
  onOpenDetail: () => void;
}

/**
 * Right-side expert profile panel, the mirror of the left drawer: a
 * leftward swipe on the conversation pulls it in following the finger,
 * release snaps by position and velocity, and a rightward swipe, scrim
 * tap, Android back or the VoiceOver escape gesture closes it. Mutually
 * exclusive with the drawer (the shell enforces it).
 */
export function ExpertPanel({
  visible,
  progress,
  agent,
  onClose,
  onDismissed,
  onOpenDetail,
}: ExpertPanelProps) {
  const t = useTokens();
  const { t: strings } = useI18n();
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
  // fail into the profile scroll.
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

  const rows: { label: string; value: string }[] = [];
  if (agent.default_model) {
    rows.push({ label: strings.expertPanel.model, value: agent.default_model });
  }
  if (agent.state) {
    rows.push({ label: strings.expertPanel.status, value: agent.state });
  }
  if (agent.persona_mbti) {
    rows.push({ label: strings.expertPanel.persona, value: agent.persona_mbti });
  }
  if (agent.bridge_connection_name) {
    rows.push({ label: strings.expertPanel.source, value: agent.bridge_connection_name });
  }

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
              accessibilityLabel={strings.expertPanel.close}
              testID="expert-panel-scrim"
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
                backgroundColor: t.bg,
                borderLeftColor: t.borderSubtle,
                width: panelWidth,
                paddingRight: insets.right,
                paddingTop: Math.max(40, insets.top + 8),
                paddingBottom: Math.max(20, insets.bottom + 16),
              },
              panelStyle,
            ]}
          >
            <ScrollView
              showsVerticalScrollIndicator={false}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.content}
            >
              <AgentAvatar
                name={agent.name}
                iconName={agent.icon_name}
                iconUrl={agent.icon_url}
                color={agent.color}
                size={72}
                fallbackTextSecondary={t.textSecondary}
              />
              <Text style={[styles.name, { color: t.textPrimary }]}>{agent.name}</Text>
              {agent.description ? (
                <Text style={[styles.description, { color: t.textSecondary }]}>
                  {agent.description}
                </Text>
              ) : null}
              {rows.length > 0 ? (
                <View style={[styles.card, { backgroundColor: t.overlaySubtle }]}>
                  {rows.map((row, index) => (
                    <View
                      key={row.label}
                      style={[
                        styles.row,
                        index > 0 && {
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: t.borderSubtle,
                        },
                      ]}
                    >
                      <Text style={[styles.rowLabel, { color: t.textSecondary }]}>{row.label}</Text>
                      <Text style={[styles.rowValue, { color: t.textPrimary }]} numberOfLines={2}>
                        {row.value}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}
              {agent.welcome_message ? (
                <Text style={[styles.welcome, { color: t.textSecondary }]}>
                  {agent.welcome_message}
                </Text>
              ) : null}
              <Pressable
                onPress={onOpenDetail}
                accessibilityRole="button"
                accessibilityLabel={strings.expertPanel.openDetail}
                style={[styles.detailButton, { backgroundColor: t.accentSoft }]}
              >
                <Text style={[styles.detailLabel, { color: t.accent }]}>
                  {strings.expertPanel.openDetail}
                </Text>
              </Pressable>
            </ScrollView>
          </Animated.View>
        </View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    right: 0,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  content: {
    paddingHorizontal: layout.screenMargin + 4,
    gap: 12,
  },
  name: {
    ...typeScale.title2,
    fontWeight: '700',
  },
  description: {
    ...typeScale.body,
  },
  card: {
    borderRadius: radius.card,
    paddingHorizontal: 16,
  },
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
    paddingVertical: 10,
  },
  rowLabel: {
    ...typeScale.subheadline,
  },
  rowValue: {
    ...typeScale.subheadline,
    fontWeight: '600',
    flexShrink: 1,
    textAlign: 'right',
  },
  welcome: {
    ...typeScale.subheadline,
  },
  detailButton: {
    minHeight: 44,
    borderRadius: radius.card,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  detailLabel: {
    ...typeScale.body,
    fontWeight: '600',
  },
});
