import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeOut, useReducedMotion } from 'react-native-reanimated';

import { useI18n } from '@/i18n/I18nProvider';
import { GlassSurface } from '@/platform/glass';
import { Check, CirclePause } from '@/platform/icons';
import { continuousCorners, layout, typeScale, useTokens } from '@/theme';
import type { ParallelTaskView } from '@/core/main-chat-parallel';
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
  parallel = 0,
  tasks = [],
  onCancelTask,
  onSupplementTask,
  onOpenTask,
  notice,
  onVisibilityChange,
}: {
  routing: boolean;
  busy: boolean;
  waiting: boolean;
  queued: number;
  held: boolean;
  /** In-flight parallel tasks (alpha.45). */
  parallel?: number;
  /** Per-task rows: expert, phase, cancel / insert-supplement. */
  tasks?: ParallelTaskView[];
  onCancelTask?: (entryId: string) => void;
  onSupplementTask?: (entryId: string) => void;
  /** Jump to the task's expert conversation (alpha.49 task board). */
  onOpenTask?: (task: ParallelTaskView) => void;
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
  const [boardOpen, setBoardOpen] = useState(false);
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
      style={[styles.capsuleWrap, { maxWidth: width * 0.92 }]}
    >
      <GlassSurface
        glassStyle="regular"
        style={[styles.capsule, { borderColor: t.borderSubtle }]}
        fallbackStyle={{ borderColor: t.borderSubtle }}
      >
        <View style={styles.steps}>
          {step(stepState(status.assign), strings.mainChat.taskAssign)}
          <View style={[styles.connector, { backgroundColor: t.borderSubtle }]} />
          {step(stepState(status.execute), strings.mainChat.taskExecute)}
          <View style={[styles.connector, { backgroundColor: t.borderSubtle }]} />
          {step(stepState(status.finish), strings.mainChat.taskFinish)}
        </View>
        {trailing ? (
          <Text style={[styles.trailing, { color: t.textSecondary }]} numberOfLines={1}>
            {trailing}
          </Text>
        ) : null}
        {tasks.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={boardOpen ? strings.mainChat.taskBoardCollapse : strings.mainChat.taskBoardExpand}
            accessibilityState={{ expanded: boardOpen }}
            hitSlop={8}
            testID="main-chat-task-board-toggle"
            onPress={() => setBoardOpen(open => !open)}
          >
            <Text style={[styles.taskAction, { color: t.accent }]}>
              {`${strings.mainChat.taskBoardTitle(tasks.length)} ${boardOpen ? '▴' : '▾'}`}
            </Text>
          </Pressable>
        ) : null}
        {boardOpen && tasks.length > 0 ? (
          <ScrollView
            style={styles.board}
            showsVerticalScrollIndicator={false}
            nestedScrollEnabled
            testID="main-chat-task-board"
          >
            {tasks.map(task => (
              <View key={task.entryId} style={styles.taskRow}>
                <Text style={[styles.taskText, { color: t.textSecondary }]} numberOfLines={2}>
                  {`${task.agentName || strings.mainChat.taskRoutingShort} · ${
                    task.status === 'routing'
                      ? strings.mainChat.taskRoutingShort
                      : task.status === 'waiting'
                        ? strings.mainChat.taskWaitingThread
                        : strings.mainChat.taskRunningShort
                  }${task.threadTitle ? ` · ${task.threadTitle}` : ''} · ${task.userText}`}
                </Text>
                {onOpenTask && task.agentId && task.threadId ? (
                  <Pressable accessibilityRole="button" accessibilityLabel={strings.mainChat.taskOpenThread} hitSlop={8} onPress={() => onOpenTask(task)}>
                    <Text style={[styles.taskAction, { color: t.accent }]}>{strings.mainChat.taskOpenThread}</Text>
                  </Pressable>
                ) : null}
                {onSupplementTask && task.agentName ? (
                  <Pressable accessibilityRole="button" accessibilityLabel={strings.mainChat.taskSupplement} hitSlop={8} onPress={() => onSupplementTask(task.entryId)}>
                    <Text style={[styles.taskAction, { color: t.accent }]}>{strings.mainChat.taskSupplement}</Text>
                  </Pressable>
                ) : null}
                {onCancelTask ? (
                  <Pressable accessibilityRole="button" accessibilityLabel={strings.mainChat.taskCancel} hitSlop={8} onPress={() => onCancelTask(task.entryId)}>
                    <Text style={[styles.taskAction, { color: t.danger }]}>{strings.mainChat.taskCancel}</Text>
                  </Pressable>
                ) : null}
              </View>
            ))}
          </ScrollView>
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
  board: {
    maxHeight: 220,
    alignSelf: 'stretch',
  },
  taskRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    maxWidth: '100%',
  },
  taskText: {
    ...typeScale.caption1,
    flexShrink: 1,
  },
  taskAction: {
    ...typeScale.caption1,
    fontWeight: '600',
  },
  trailing: {
    ...typeScale.caption1,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
    maxWidth: '100%',
  },
});
