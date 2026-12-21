import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeOut, useReducedMotion } from 'react-native-reanimated';

import { useI18n } from '@/i18n/I18nProvider';
import { GlassSurface } from '@/platform/glass';
import { Check, CirclePause } from '@/platform/icons';
import { continuousCorners, layout, typeScale, useTokens } from '@/theme';
import {
  advancePhaseTimer,
  advanceStableTaskPhase,
  createStableTaskPhase,
  createTaskPhaseTimer,
  mainTaskStatus,
  mainTaskStatusForPhase,
  stableTaskPhaseDeadline,
  TASK_FINISH_LINGER_MS,
  taskPhaseTimerView,
  type MainTaskStepState,
} from '@/utils/main-task-status';

/**
 * The current main-chat task as visible steps — assign, execute, finish —
 * in a small centred glass capsule, one line, no elapsed times
 * (alpha.37 minimal redesign). When the reply lands the capsule shows
 * every step done for a short linger, then hides. Hidden when idle
 * with an empty queue.
 */
export function MainChatTaskStatus({
  routing,
  busy,
  waiting,
  queued,
  held,
  notice,
}: {
  routing: boolean;
  busy: boolean;
  waiting: boolean;
  queued: number;
  held: boolean;
  /**
   * Transient notice / connection issue. While the capsule owns the
   * header status slot it rides the capsule's trailing line instead of
   * a separate chip row above it (alpha.36 merge).
   */
  notice?: string | null;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const reduceMotion = useReducedMotion();
  const { width } = useWindowDimensions();
  const observed = mainTaskStatus({ routing, busy, waiting, queued, held }).phase;
  // Monotonic stabilization (alpha.57): raw signals flicker under
  // parallel dispatch and reconcile (busy drops for a beat, a second
  // task routes behind a running one). Forward phases apply at once;
  // backward/terminal ones must persist past the debounce, so the
  // capsule never flashes 回复完成 or jumps back to 分配专家 mid-task.
  const [stable, setStable] = useState(createStableTaskPhase);
  const observedRef = useRef(observed);
  useEffect(() => {
    observedRef.current = observed;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- phase stabilizer feed
    setStable(prev => advanceStableTaskPhase(prev, observed, Date.now()));
  }, [observed]);
  const deadline = stableTaskPhaseDeadline(stable);
  useEffect(() => {
    if (deadline === null) {
      return;
    }
    const timeout = setTimeout(
      () => {
        setStable(prev => advanceStableTaskPhase(prev, observedRef.current, Date.now()));
      },
      Math.max(0, deadline - Date.now()),
    );
    return () => {
      clearTimeout(timeout);
    };
  }, [deadline]);
  const status = mainTaskStatusForPhase(stable.phase, queued, held);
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
  // Wilson (alpha.49): the capsule owns the title slot permanently —
  // idle shows the idle state, work morphs it through the phases.
  const idle = !status.visible && !view.shouldShow;
  // Past the linger the capsule can still be up for the queue alone;
  // then the finished task's times no longer belong on it.
  const showTimer = view.shouldShow;
  const completed = view.completed && showTimer;
  const stepState = (state: MainTaskStepState): MainTaskStepState => (completed ? 'done' : state);

  const step = (state: MainTaskStepState, label: string) => (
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
    </View>
  );

  // No executor name: the conversation's route chip already names the
  // expert; repeating it here only added noise.
  const trailing = [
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
        idle
          ? strings.mainChat.statusIdle
          : completed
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
      style={[styles.capsuleWrap, { maxWidth: width * 0.92 }]}
    >
      <GlassSurface
        glassStyle="regular"
        style={[styles.capsule, { borderColor: t.borderSubtle }]}
        fallbackStyle={{ borderColor: t.borderSubtle }}
      >
        {idle ? (
          <View style={styles.steps}>
            <View style={[styles.idleDot, { backgroundColor: t.success }]} />
            <Text style={[styles.stepLabel, { color: t.textSecondary }]}>
              {strings.mainChat.statusIdle}
            </Text>
          </View>
        ) : (
        <View style={styles.steps}>
          {step(stepState(status.assign), strings.mainChat.taskAssign)}
          <View style={[styles.connector, { backgroundColor: t.borderSubtle }]} />
          {step(stepState(status.execute), strings.mainChat.taskExecute)}
          <View style={[styles.connector, { backgroundColor: t.borderSubtle }]} />
          {step(stepState(status.finish), strings.mainChat.taskFinish)}
        </View>
        )}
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
    // Full pill: one line only now (alpha.37 minimal capsule).
    borderRadius: 20,
    ...continuousCorners,
    paddingHorizontal: 14,
    paddingVertical: 6,
    alignItems: 'center',
    gap: 3,
  },
  steps: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  step: {
    alignItems: 'center',
  },
  stepHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 16,
    gap: 4,
  },
  stepMark: {
    width: 16,
    height: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  spinner: {
    transform: [{ scale: 0.55 }],
  },
  idleDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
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
  connector: {
    width: 10,
    height: StyleSheet.hairlineWidth,
    flexShrink: 0,
  },
  trailing: {
    ...typeScale.caption1,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
    maxWidth: '100%',
  },
});
