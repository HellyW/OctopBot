import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, useReducedMotion } from 'react-native-reanimated';

import { useI18n } from '@/i18n/I18nProvider';
import { Check, CirclePause } from '@/platform/icons';
import { continuousCorners, layout, radius, typeScale, useTokens } from '@/theme';
import { mainTaskStatus, taskElapsedLabel, type MainTaskStepState } from '@/utils/main-task-status';

/**
 * The current main-chat task as visible steps — assign, execute, finish —
 * Muse-style, with the queue behind it and elapsed time. One message is
 * one routed task; the card names its stage instead of leaving the user
 * to guess from a spinner. Hidden when idle with an empty queue.
 */
export function MainChatTaskStatus({
  routing,
  busy,
  waiting,
  queued,
  held,
  executorName,
}: {
  routing: boolean;
  busy: boolean;
  waiting: boolean;
  queued: number;
  held: boolean;
  executorName: string | null;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const reduceMotion = useReducedMotion();
  const status = mainTaskStatus({ routing, busy, waiting, queued, held });
  const [now, setNow] = useState(() => Date.now());
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const active = routing || busy || waiting;

  useEffect(() => {
    if (!active) {
      return;
    }
    const start = Date.now();
    const timer = setInterval(() => {
      setStartedAt(prev => prev ?? start);
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
      setStartedAt(null);
    };
  }, [active]);

  if (!status.visible) {
    return null;
  }

  const step = (state: MainTaskStepState, label: string) => (
    <View style={styles.step}>
      <View
        style={[
          styles.stepMark,
          {
            backgroundColor:
              state === 'done'
                ? t.success
                : state === 'waiting'
                  ? t.danger
                  : state === 'active'
                    ? t.accentSoft
                    : t.surface,
          },
        ]}
      >
        {state === 'done' ? (
          <Check size={11} color={t.textInverse} />
        ) : state === 'waiting' ? (
          <CirclePause size={12} color={t.textInverse} />
        ) : state === 'active' ? (
          <ActivityIndicator size="small" color={t.accent} style={styles.spinner} />
        ) : (
          <View style={[styles.pendingDot, { backgroundColor: t.textSecondary }]} />
        )}
      </View>
      <Text
        style={[
          styles.stepLabel,
          {
            color: state === 'pending' ? t.textSecondary : t.textPrimary,
            fontWeight: state === 'active' || state === 'waiting' ? '600' : '400',
          },
        ]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </View>
  );

  const trailing = [
    executorName && (busy || waiting) ? executorName : null,
    queued > 0 ? strings.mainChat.taskQueued(queued) : null,
    held ? strings.mainChat.taskHeld : null,
    startedAt !== null && (routing || busy || waiting) ? taskElapsedLabel(startedAt, now) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Animated.View
      testID="main-chat-task-status"
      entering={reduceMotion ? undefined : FadeIn.duration(180)}
      exiting={reduceMotion ? undefined : FadeOut.duration(140)}
      accessibilityLabel={trailing}
      style={[styles.card, { backgroundColor: t.surface, borderColor: t.borderSubtle }]}
    >
      <View style={styles.steps}>
        {step(status.assign, strings.mainChat.taskAssign)}
        <View style={[styles.connector, { backgroundColor: t.borderSubtle }]} />
        {step(status.execute, strings.mainChat.taskExecute)}
        <View style={[styles.connector, { backgroundColor: t.borderSubtle }]} />
        {step(status.finish, strings.mainChat.taskFinish)}
      </View>
      {trailing ? (
        <Text style={[styles.trailing, { color: t.textSecondary }]} numberOfLines={1}>
          {trailing}
        </Text>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: layout.screenMargin,
    marginTop: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card,
    ...continuousCorners,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  steps: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
  },
  step: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  stepMark: {
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  spinner: {
    transform: [{ scale: 0.55 }],
  },
  pendingDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    opacity: 0.6,
  },
  stepLabel: {
    ...typeScale.footnote,
  },
  connector: {
    width: 14,
    height: StyleSheet.hairlineWidth,
  },
  trailing: {
    ...typeScale.footnote,
    flex: 1,
    textAlign: 'right',
  },
});
