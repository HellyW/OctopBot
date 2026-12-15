import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';
import { CircleAlert, CirclePause } from 'lucide-react-native';

import { PressableScale } from '@/components/PressableScale';
import { describeStartError, isAgentBlocked, type AgentRuntimePhase } from '@/core/agent-runtime';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { continuousCorners, layout, motion, radius, typeScale, useTokens } from '@/theme';

const ENTER = FadeIn.duration(motion.state);

/**
 * Sits above the composer while the open expert cannot take a turn: what is
 * wrong, the server's reason for a failed start, and Start / Retry for those
 * allowed to. Renders nothing while the expert runs.
 */
export function AgentRuntimeBanner({
  agentName,
  phase,
  lastError,
  canManage,
  actionError,
  onStart,
}: {
  agentName: string;
  phase: AgentRuntimePhase;
  lastError: string | null;
  canManage: boolean;
  actionError: string | null;
  onStart: () => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const reduceMotion = useReducedMotion();
  if (!isAgentBlocked(phase)) {
    return null;
  }
  const copy = strings.expertRuntime;
  const pending = phase === 'starting' || phase === 'stopping';
  const failed = phase === 'failed';
  const title =
    phase === 'starting'
      ? copy.startingTitle
      : phase === 'stopping'
        ? copy.stoppingTitle
        : failed
          ? copy.failedTitle
          : copy.stoppedTitle;
  const detail = pending
    ? null
    : failed && lastError
      ? (describeStartError(lastError, copy.startErrors) ?? copy.startHint)
      : canManage
        ? copy.startHint
        : copy.ownerOnlyHint;
  const showAction = canManage && !pending;

  return (
    <Animated.View
      entering={reduceMotion ? undefined : ENTER}
      accessibilityLiveRegion="polite"
      testID="expert-runtime-banner"
      style={[styles.card, { backgroundColor: t.surface, borderColor: t.borderSubtle }]}
    >
      <View style={styles.glyph}>
        {pending ? (
          <ActivityIndicator color={t.textSecondary} />
        ) : failed ? (
          <CircleAlert size={20} color={t.danger} />
        ) : (
          <CirclePause size={20} color={t.textSecondary} />
        )}
      </View>
      <View style={styles.text} accessible>
        <Text style={[styles.title, { color: t.textPrimary }]}>{title}</Text>
        {detail ? (
          <Text
            style={[styles.detail, { color: t.textSecondary }]}
            numberOfLines={3}
            testID="expert-runtime-detail"
          >
            {detail}
          </Text>
        ) : null}
        {actionError ? (
          <Text style={[styles.detail, { color: t.danger }]}>{actionError}</Text>
        ) : null}
      </View>
      {showAction ? (
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={copy.startA11y(agentName)}
          testID="expert-runtime-start"
          onPress={() => {
            haptics.impact();
            onStart();
          }}
          style={[styles.action, { backgroundColor: t.accentSoft }]}
        >
          <Text style={[styles.actionLabel, { color: t.accent }]}>
            {failed ? copy.retry : copy.start}
          </Text>
        </PressableScale>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 8,
    paddingVertical: 10,
    paddingLeft: 14,
    paddingRight: 10,
    borderRadius: radius.card,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
  },
  glyph: {
    width: 22,
    alignItems: 'center',
  },
  text: {
    flex: 1,
    gap: 2,
  },
  title: {
    ...typeScale.subheadline,
    fontWeight: '600',
  },
  detail: {
    ...typeScale.footnote,
  },
  action: {
    minHeight: layout.hitTarget,
    minWidth: layout.hitTarget,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
    borderRadius: layout.hitTarget / 2,
    ...continuousCorners,
  },
  actionLabel: {
    ...typeScale.subheadline,
    fontWeight: '600',
  },
});
