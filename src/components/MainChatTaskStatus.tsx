import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeOut, useReducedMotion } from 'react-native-reanimated';

import { useI18n } from '@/i18n/I18nProvider';
import { GlassSurface } from '@/platform/glass';
import { Check, CirclePause } from '@/platform/icons';
import { continuousCorners, layout, typeScale, useTokens } from '@/theme';
import {
  advancePhaseTimer,
  createTaskPhaseTimer,
  mainTaskStatus,
  TASK_FINISH_LINGER_MS,
  taskPhaseTimerView,
  type MainTaskStepState,
} from '@/utils/main-task-status';

/**
 * The current main-chat task as visible steps — assign, execute, finish —
 * Muse-style, in a centred glass capsule sized to its content. Each step
 * carries its own elapsed time underneath (ticking while it runs, frozen
 * once it ends); when the reply lands the capsule shows every step done
 * with the total for a short linger, then hides. One message is one
 * routed task; the capsule names its stage instead of leaving the user
 * to guess from a spinner. Hidden when idle with an empty queue.
 */
export function MainChatTaskStatus({
  routing,
  busy,
  waiting,
  queued,
  held,
  parallel = 0,
  notice,
  onVisibilityChange,
}: {
  routing: boolean;
  busy: boolean;
  waiting: boolean;
  queued: number;
  held: boolean;
  /** In-flight subtasks of a parallel group (alpha.33 summary). */
  parallel?: number;
  /**
   * Transient notice / connection issue. While the capsule owns the
   * header status slot it rides the capsule's trailing line instead of
   * a separate chip row above it (alpha.36 merge).
   */
  notice?: string | null;
  /** Lets the header hide its idle status row while the capsule shows. */
  onVisibilityChange?: (visible: boolean) => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const reduceMotion = useReducedMotion();
  const { width } = useWindowDimensions();
  const status = mainTaskStatus({ routing, busy, waiting, queued, held });
  const phase = status.phase;
  // Starts empty; the phase effect below stamps the first observation
  // (including a task already running on mount) on mount.
  const [clock, setClock] = useState(() => ({ now: 0, timer: createTaskPhaseTimer() }));
  const { now, timer } = clock;

  // The timer is driven purely by observed phase changes; the props
  // carry no timestamps, so this component is the clock's only source.
  // Stamping the transition is synchronising with that external clock,
  // which is the effect's job here.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- phase-transition timestamp
    setClock(prev => {
      const at = Date.now();
      return { now: at, timer: advancePhaseTimer(prev.timer, phase, at) };
    });
  }, [phase]);

  const running = timer.phase !== null;
  useEffect(() => {
    if (!running) {
      return;
    }
    const interval = setInterval(() => {
      setClock(prev => ({ ...prev, now: Date.now() }));
    }, 1000);
    return () => {
      clearInterval(interval);
    };
  }, [running]);

  // After the finish linger runs out, re-render once so the capsule
  // hides even though no prop changed.
  const finishedAt = timer.finishedAt;
  useEffect(() => {
    if (finishedAt === null || running) {
      return;
    }
    const remaining = finishedAt + TASK_FINISH_LINGER_MS - Date.now();
    if (remaining <= 0) {
      return;
    }
    const timeout = setTimeout(() => {
      setClock(prev => ({ ...prev, now: Date.now() }));
    }, remaining);
    return () => {
      clearTimeout(timeout);
    };
  }, [finishedAt, running]);

  const view = taskPhaseTimerView(timer, now);
  const visible = status.visible || view.shouldShow;
  useEffect(() => {
    onVisibilityChange?.(visible);
  }, [visible, onVisibilityChange]);
  if (!visible) {
    return null;
  }
  // Past the linger the capsule can still be up for the queue alone;
  // then the finished task's times no longer belong on it.
  const showTimer = view.shouldShow;
  const completed = view.completed && showTimer;
  const stepState = (state: MainTaskStepState): MainTaskStepState => (completed ? 'done' : state);

  const step = (state: MainTaskStepState, label: string, elapsed: string) => (
    <View style={styles.step}>
      <View style={styles.stepHead}>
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
      <Text
        style={[
          styles.stepElapsed,
          { color: state === 'active' || state === 'waiting' ? t.textPrimary : t.textSecondary },
        ]}
        numberOfLines={1}
      >
        {elapsed}
      </Text>
    </View>
  );

  // No executor name: the conversation's route chip already names the
  // expert; repeating it here only added noise.
  const trailing = [
    showTimer && view.totalLabel !== null ? strings.mainChat.taskTotal(view.totalLabel) : null,
    parallel > 1 ? strings.mainChat.taskParallel(parallel) : null,
    queued > 0 ? strings.mainChat.taskQueued(queued) : null,
    held ? strings.mainChat.taskHeld : null,
    notice ?? null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Animated.View
      testID="main-chat-task-status"
      entering={reduceMotion ? undefined : FadeIn.duration(180)}
      exiting={reduceMotion ? undefined : FadeOut.duration(140)}
      accessibilityLabel={[
        completed
          ? strings.mainChat.taskFinish
          : phase === 'assign'
            ? strings.mainChat.routing
            : phase === 'execute'
              ? strings.mainChat.taskExecute
              : phase === 'waiting'
                ? strings.mainChat.statusWaitingGeneric
                : null,
        trailing || null,
      ]
        .filter(Boolean)
        .join(' · ')}
      style={[styles.capsuleWrap, { width: Math.min(380, width * 0.92) }]}
    >
      <GlassSurface
        glassStyle="regular"
        style={[styles.capsule, { borderColor: t.borderSubtle }]}
        fallbackStyle={{ borderColor: t.borderSubtle }}
      >
        <View style={styles.steps}>
          {step(
            stepState(status.assign),
            strings.mainChat.taskAssign,
            showTimer ? view.assignLabel : '--',
          )}
          <View style={[styles.connector, { backgroundColor: t.borderSubtle }]} />
          {step(
            stepState(status.execute),
            strings.mainChat.taskExecute,
            showTimer ? view.executeLabel : '--',
          )}
          <View style={[styles.connector, { backgroundColor: t.borderSubtle }]} />
          {step(
            stepState(status.finish),
            strings.mainChat.taskFinish,
            showTimer ? view.finishLabel : '--',
          )}
        </View>
        {trailing ? (
          <Text style={[styles.trailing, { color: t.textSecondary }]} numberOfLines={1}>
            {trailing}
          </Text>
        ) : null}
      </GlassSurface>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  capsuleWrap: {
    alignSelf: 'center',
    marginHorizontal: layout.screenMargin,
    // Sits in the header's status slot (alpha.36): tight to the title,
    // the idle chip row it replaces had the same small gap.
    marginTop: 4,
  },
  capsule: {
    borderWidth: StyleSheet.hairlineWidth,
    // Squircle, not a full pill: with the elapsed row (and sometimes a
    // trailing line) a 999 radius pinches the ends around the text.
    borderRadius: 26,
    ...continuousCorners,
    paddingHorizontal: 18,
    paddingVertical: 9,
    alignItems: 'center',
    gap: 3,
  },
  steps: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    alignSelf: 'stretch',
    gap: 8,
  },
  // Equal columns: each stage gets the same width whatever its label or
  // elapsed text, so the three heads and times sit on one grid.
  step: {
    flex: 1,
    alignItems: 'center',
    gap: 1,
  },
  stepHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 18,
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
    includeFontPadding: false,
    textAlign: 'center',
  },
  stepElapsed: {
    ...typeScale.caption2,
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
    textAlign: 'center',
    alignSelf: 'stretch',
    height: typeScale.caption2.lineHeight,
  },
  connector: {
    width: 14,
    height: StyleSheet.hairlineWidth,
    // Centre on the step head row (18pt mark), not the whole column.
    marginTop: 9,
    flexShrink: 0,
  },
  trailing: {
    ...typeScale.caption1,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
    maxWidth: '100%',
  },
});
