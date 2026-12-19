import { StyleSheet, Text, View } from 'react-native';
import Animated, { useReducedMotion } from 'react-native-reanimated';
import { CloudOff } from '@/platform/icons';
import type { ReactNode } from 'react';

import { PressableScale } from '@/components/PressableScale';
import type { LoadErrorKind } from '@/core/api/load-error';
import { useI18n } from '@/i18n/I18nProvider';
import { continuousCorners, layout, radius, typeScale, useTokens } from '@/theme';

/**
 * Empty state: a quiet glyph, one line saying what is missing, one line
 * saying how to change that. Never a bare dash or a blank screen.
 */
export function EmptyState({
  icon,
  title,
  hint,
  action,
  inline = false,
}: {
  icon?: ReactNode;
  title: string;
  hint?: string;
  /** A way out, e.g. "Try again" on a failed load. */
  action?: { label: string; onPress: () => void; testID?: string };
  /** Sits under other content instead of standing alone on an empty screen. */
  inline?: boolean;
}) {
  const t = useTokens();
  return (
    <View style={[styles.empty, inline ? styles.emptyInline : null]}>
      {icon ? <View style={[styles.emptyIcon, { backgroundColor: t.fill }]}>{icon}</View> : null}
      <Text style={[styles.emptyTitle, { color: t.textPrimary }]}>{title}</Text>
      {hint ? <Text style={[styles.emptyHint, { color: t.textSecondary }]}>{hint}</Text> : null}
      {action ? (
        <PressableScale
          accessibilityRole="button"
          testID={action.testID}
          onPress={action.onPress}
          style={[styles.emptyAction, { backgroundColor: t.fill }]}
        >
          <Text style={[styles.emptyActionLabel, { color: t.textPrimary }]}>{action.label}</Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

/**
 * A first load that failed: says what could not load, why in one short
 * line, and offers a retry — never the "nothing here" empty state, which
 * would tell the reader their data is gone.
 */
export function LoadErrorState({
  title,
  error,
  onRetry,
  retryTestID,
  inline = false,
}: {
  title: string;
  error: LoadErrorKind;
  onRetry: () => void;
  retryTestID?: string;
  inline?: boolean;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  return (
    <EmptyState
      icon={<CloudOff size={34} color={t.textSecondary} />}
      title={title}
      hint={strings.loadError.reasons[error]}
      action={{ label: strings.loadError.retry, onPress: onRetry, testID: retryTestID }}
      inline={inline}
    />
  );
}

/**
 * A refresh that failed while data is already on screen: the data stays,
 * and this one-line notice above it says it may be out of date.
 */
export function RefreshNotice({ onRetry, testID }: { onRetry: () => void; testID?: string }) {
  const t = useTokens();
  const { t: strings } = useI18n();
  return (
    <View
      testID={testID}
      style={[styles.notice, { backgroundColor: t.fill }]}
      accessibilityLiveRegion="polite"
    >
      <CloudOff size={16} color={t.textSecondary} />
      <Text style={[styles.noticeText, { color: t.textSecondary }]}>
        {strings.loadError.refreshFailed}
      </Text>
      <PressableScale
        accessibilityRole="button"
        testID={testID ? `${testID}-retry` : undefined}
        onPress={onRetry}
        style={styles.noticeAction}
      >
        <Text style={[styles.noticeActionLabel, { color: t.controlTint }]}>
          {strings.loadError.retry}
        </Text>
      </PressableScale>
    </View>
  );
}

// Slow opacity pulse; under Reduce Motion the skeleton stays still instead
// of looping (accessibility.md › Motion — an infinite pulse never stops).
const pulse = {
  animationName: {
    from: { opacity: 1 },
    to: { opacity: 0.45 },
  },
  animationDuration: 900,
  animationIterationCount: 'infinite',
  animationDirection: 'alternate',
  animationTimingFunction: 'ease-in-out',
} as const;

/**
 * Placeholder rows shown while a list loads — the same footprint as the
 * real rows (avatar + two text lines), so content does not jump on arrival.
 */
export function SkeletonList({ rows = 4 }: { rows?: number }) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const reduceMotion = useReducedMotion();
  return (
    <Animated.View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={strings.common.loading}
      style={[styles.skeletonList, reduceMotion ? null : pulse]}
    >
      {Array.from({ length: rows }, (_, index) => (
        <View key={index} style={[styles.skeletonRow, { backgroundColor: t.surface }]}>
          <View style={[styles.skeletonAvatar, { backgroundColor: t.fill }]} />
          <View style={styles.skeletonLines}>
            <View
              style={[styles.skeletonLine, styles.skeletonLineShort, { backgroundColor: t.fill }]}
            />
            <View style={[styles.skeletonLine, { backgroundColor: t.fill }]} />
          </View>
        </View>
      ))}
    </Animated.View>
  );
}

/**
 * Placeholder transcript while a conversation's history loads: a prompt
 * bubble on the trailing edge and a few answer lines below it, the shape the
 * real rows take, so the thread does not read as empty.
 */
export function ChatSkeleton({ testID }: { testID?: string }) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const reduceMotion = useReducedMotion();
  return (
    <Animated.View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={strings.common.loading}
      testID={testID}
      style={[styles.chatSkeleton, reduceMotion ? null : pulse]}
    >
      {[0, 1].map(index => (
        <View key={index} style={styles.chatSkeletonExchange}>
          <View style={[styles.chatSkeletonBubble, { backgroundColor: t.fill }]} />
          <View style={styles.chatSkeletonLines}>
            <View style={[styles.skeletonLine, { backgroundColor: t.fill }]} />
            <View style={[styles.skeletonLine, { backgroundColor: t.fill }]} />
            <View
              style={[styles.skeletonLine, styles.skeletonLineShort, { backgroundColor: t.fill }]}
            />
          </View>
        </View>
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  empty: {
    alignItems: 'center',
    marginTop: 96,
    gap: 6,
    paddingHorizontal: 32,
  },
  emptyInline: {
    marginTop: 24,
    marginBottom: 8,
  },
  emptyIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  emptyTitle: {
    ...typeScale.headline,
    textAlign: 'center',
  },
  emptyHint: {
    ...typeScale.subheadline,
    textAlign: 'center',
  },
  emptyAction: {
    marginTop: 14,
    minHeight: layout.hitTarget,
    justifyContent: 'center',
    paddingHorizontal: 20,
    borderRadius: layout.hitTarget / 2,
    ...continuousCorners,
  },
  emptyActionLabel: {
    ...typeScale.subheadline,
    fontWeight: '600',
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: layout.hitTarget,
    paddingLeft: 14,
    borderRadius: radius.card,
    ...continuousCorners,
  },
  noticeText: {
    ...typeScale.footnote,
    flex: 1,
    paddingVertical: 8,
  },
  noticeAction: {
    minHeight: layout.hitTarget,
    minWidth: layout.hitTarget,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  noticeActionLabel: {
    ...typeScale.subheadline,
    fontWeight: '600',
  },
  skeletonList: {
    gap: 12,
  },
  skeletonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: radius.card,
    ...continuousCorners,
    padding: 14,
  },
  skeletonAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
  },
  skeletonLines: {
    flex: 1,
    gap: 8,
  },
  skeletonLine: {
    height: 12,
    borderRadius: 6,
    width: '80%',
  },
  skeletonLineShort: {
    width: '45%',
  },
  chatSkeleton: {
    gap: 28,
  },
  chatSkeletonExchange: {
    gap: 16,
  },
  chatSkeletonBubble: {
    alignSelf: 'flex-end',
    width: '55%',
    height: 40,
    borderRadius: radius.card,
    ...continuousCorners,
  },
  chatSkeletonLines: {
    gap: 10,
  },
});
