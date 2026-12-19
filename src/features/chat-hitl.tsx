import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ChevronDown, ShieldCheck } from '@/platform/icons';

import { Collapsible } from '@/components/Collapsible';
import { PressableScale } from '@/components/PressableScale';
import type { HitlArgRow, HitlCallView } from '@/core/chat/hitl-view';
import type { HitlSessionChoice, HitlSessionPolicy } from '@/core/chat/hitl-policy';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { CODE_FONT } from '@/theme/code-font';
import { continuousCorners, layout, radius, typeScale, useTheme } from '@/theme';

/** Lines of one argument before it is cut; the full value sits in Details. */
const ARG_LINES = 6;

function ArgRows({
  rows,
  labelled,
  testID,
}: {
  rows: HitlArgRow[];
  labelled: boolean;
  testID?: string;
}) {
  const { tokens } = useTheme();
  const { t: strings } = useI18n();
  return (
    <View
      testID={testID}
      style={[
        styles.argBox,
        { backgroundColor: tokens.overlaySubtle, borderColor: tokens.borderSubtle },
      ]}
    >
      {rows.map(row => (
        <View key={row.key} style={styles.argRow}>
          {labelled ? (
            <Text style={[styles.argLabel, { color: tokens.textTertiary }]} numberOfLines={1}>
              {strings.chat.hitlArgLabels[row.key] ?? row.key}
            </Text>
          ) : null}
          <Text
            selectable
            numberOfLines={ARG_LINES}
            style={[styles.argValue, { color: tokens.textBody, fontFamily: CODE_FONT }]}
          >
            {row.value}
          </Text>
        </View>
      ))}
    </View>
  );
}

/**
 * One paused tool call: its localized name, the tool's own explanation, the
 * arguments that say what will happen, and the rest behind a disclosure.
 */
export function HitlCallSummary({
  call,
  toolLabel,
}: {
  call: HitlCallView;
  toolLabel: (name: string) => string;
}) {
  const { tokens } = useTheme();
  const { t: strings } = useI18n();
  const [open, setOpen] = useState(false);
  const idSuffix = call.actionIndex ?? 'legacy';
  return (
    <View style={styles.call}>
      <Text style={[styles.toolName, { color: tokens.textPrimary }]}>{toolLabel(call.name)}</Text>
      {call.description ? (
        <Text style={[styles.description, { color: tokens.textSecondary }]}>
          {call.description}
        </Text>
      ) : null}
      {call.primary.length > 0 ? (
        <ArgRows
          rows={call.primary}
          labelled={call.primary.length > 1}
          testID={`hitl-args-${idSuffix}`}
        />
      ) : null}
      {call.extra.length > 0 ? (
        <>
          <PressableScale
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            testID={`hitl-details-${idSuffix}`}
            scaleTo={0.98}
            onPress={() => {
              haptics.selection();
              setOpen(value => !value);
            }}
            style={styles.detailsToggle}
          >
            <Text style={[styles.detailsLabel, { color: tokens.accent }]}>
              {open ? strings.chat.hitlHideDetails : strings.chat.hitlShowDetails}
            </Text>
            <View style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}>
              <ChevronDown size={16} color={tokens.accent} />
            </View>
          </PressableScale>
          <Collapsible expanded={open}>
            <ArgRows rows={call.extra} labelled />
          </Collapsible>
        </>
      ) : null}
    </View>
  );
}

/**
 * The four answers of a tool approval: once, these tools for the chat, every
 * tool for the chat, or no. Shown only when the server keeps a chat policy.
 */
export function HitlSessionChoices({
  toolCount,
  showReject,
  onApprove,
  onSession,
  onReject,
}: {
  toolCount: number;
  showReject: boolean;
  onApprove: () => void;
  onSession: (choice: HitlSessionChoice) => void;
  onReject: () => void;
}) {
  const { tokens } = useTheme();
  const { t: strings } = useI18n();
  const secondary = { backgroundColor: tokens.overlaySubtle, borderColor: tokens.borderSubtle };
  return (
    <View style={styles.choices}>
      <PressableScale
        accessibilityRole="button"
        testID="hitl-approve-once"
        onPress={onApprove}
        style={[styles.choice, { backgroundColor: tokens.accent, borderColor: tokens.accent }]}
      >
        <Text style={[styles.choiceLabel, { color: tokens.textInverse }]}>
          {strings.chat.hitlApproveOnce}
        </Text>
      </PressableScale>
      <PressableScale
        accessibilityRole="button"
        testID="hitl-allow-tools"
        onPress={() => onSession('allow_tools')}
        style={[styles.choice, secondary]}
      >
        <Text style={[styles.choiceLabel, { color: tokens.textPrimary }]}>
          {toolCount > 1 ? strings.chat.hitlAllowTools : strings.chat.hitlAllowTool}
        </Text>
      </PressableScale>
      <PressableScale
        accessibilityRole="button"
        testID="hitl-allow-all"
        onPress={() => onSession('allow_all')}
        style={[styles.choice, secondary]}
      >
        <Text style={[styles.choiceLabel, { color: tokens.textPrimary }]}>
          {strings.chat.hitlAllowAll}
        </Text>
      </PressableScale>
      {showReject ? (
        <PressableScale
          accessibilityRole="button"
          testID="hitl-reject"
          onPress={onReject}
          style={[styles.choice, secondary]}
        >
          <Text style={[styles.choiceLabel, { color: tokens.danger }]}>
            {strings.chat.hitlReject}
          </Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

/**
 * A quiet line above the composer while the chat skips tool confirmations,
 * with the one control that turns them back on.
 */
export function HitlPolicyNotice({
  policy,
  resetting,
  onReset,
}: {
  policy: HitlSessionPolicy;
  resetting: boolean;
  onReset: () => void;
}) {
  const { tokens } = useTheme();
  const { t: strings } = useI18n();
  const text =
    policy.mode === 'allow_all'
      ? strings.chat.hitlPolicyAllowAll
      : policy.mode === 'smart'
        ? strings.chat.hitlPolicySmart
        : strings.chat.hitlPolicyAllowTools(policy.tools?.length ?? 0);
  return (
    <View style={styles.notice} testID="hitl-policy-notice">
      <ShieldCheck size={16} color={tokens.textTertiary} />
      <Text style={[styles.noticeText, { color: tokens.textSecondary }]} numberOfLines={2}>
        {text}
      </Text>
      <PressableScale
        accessibilityRole="button"
        accessibilityState={{ disabled: resetting, busy: resetting }}
        testID="hitl-policy-reset"
        disabled={resetting}
        dimTo={0.6}
        onPress={onReset}
        style={styles.noticeAction}
      >
        <Text
          style={[
            styles.noticeActionLabel,
            { color: resetting ? tokens.textTertiary : tokens.accent },
          ]}
        >
          {strings.chat.hitlPolicyReset}
        </Text>
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  call: { gap: 6 },
  toolName: { ...typeScale.headline },
  description: { ...typeScale.subheadline },
  argBox: {
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: radius.field,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
  },
  argRow: { gap: 2 },
  argLabel: { ...typeScale.caption1 },
  argValue: { ...typeScale.footnote },
  detailsToggle: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: layout.hitTarget,
  },
  detailsLabel: { ...typeScale.subheadline, fontWeight: '600' },
  choices: { gap: 8 },
  choice: {
    minHeight: layout.hitTarget,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: radius.pill,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  choiceLabel: { ...typeScale.headline, textAlign: 'center' },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 4,
  },
  noticeText: { ...typeScale.footnote, flex: 1 },
  noticeAction: {
    minHeight: layout.hitTarget,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  noticeActionLabel: { ...typeScale.footnote, fontWeight: '600' },
});
