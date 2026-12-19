import { StyleSheet, Text, View } from 'react-native';
import { ListTodo } from '@/platform/icons';

import { PressableScale } from '@/components/PressableScale';
import { continuousCorners, layout, radius, typeScale, useTokens } from '@/theme';

/**
 * Plan mode wrote a plan and is waiting: run it now (switches the
 * conversation to Craft) or keep refining it in Plan mode.
 */
export function PlanReadyCard({
  title,
  body,
  executeLabel,
  keepEditingLabel,
  onExecute,
  onKeepEditing,
  disabled = false,
}: {
  title: string;
  body: string;
  executeLabel: string;
  keepEditingLabel: string;
  onExecute: () => void;
  onKeepEditing: () => void;
  /** While a turn runs the plan cannot be started. */
  disabled?: boolean;
}) {
  const t = useTokens();
  return (
    <View
      testID="plan-ready-card"
      style={[
        styles.card,
        { backgroundColor: t.surface, borderColor: t.borderSubtle, shadowColor: t.shadowSoft },
      ]}
    >
      <View style={styles.titleRow}>
        <View style={[styles.iconWrap, { backgroundColor: t.accentSoft }]}>
          <ListTodo size={16} color={t.accent} />
        </View>
        <Text accessibilityRole="header" style={[styles.title, { color: t.textPrimary }]}>
          {title}
        </Text>
      </View>
      <Text style={[styles.body, { color: t.textSecondary }]}>{body}</Text>
      <View style={styles.actions}>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={executeLabel}
          accessibilityState={{ disabled }}
          disabled={disabled}
          testID="plan-execute"
          onPress={onExecute}
          style={[styles.button, { backgroundColor: t.accent, opacity: disabled ? 0.4 : 1 }]}
        >
          <Text style={[styles.buttonLabel, { color: t.textInverse }]} numberOfLines={1}>
            {executeLabel}
          </Text>
        </PressableScale>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={keepEditingLabel}
          testID="plan-keep-editing"
          onPress={onKeepEditing}
          style={[styles.button, { backgroundColor: t.fill }]}
        >
          <Text style={[styles.buttonLabel, { color: t.textBody }]} numberOfLines={1}>
            {keepEditingLabel}
          </Text>
        </PressableScale>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: 8,
    padding: 14,
    borderRadius: radius.card,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 1,
    shadowRadius: 20,
    elevation: 1,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconWrap: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    ...typeScale.headline,
    flexShrink: 1,
  },
  body: {
    ...typeScale.subheadline,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 4,
  },
  button: {
    minHeight: layout.hitTarget,
    paddingHorizontal: 16,
    borderRadius: layout.hitTarget / 2,
    ...continuousCorners,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonLabel: {
    ...typeScale.subheadline,
    fontWeight: '600',
  },
});
