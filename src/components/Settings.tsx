import { StyleSheet, Switch, Text, View } from 'react-native';
import { Check, ChevronRight, Minus, Plus } from '@/platform/icons';
import type { ReactNode } from 'react';

import { IconButton } from '@/components/IconButton';
import { PressableHighlight } from '@/components/PressableHighlight';
import {
  continuousCorners,
  layout,
  radius,
  typeScale,
  useAccessibilityTextSize,
  useTokens,
} from '@/theme';

/**
 * iOS inset-grouped settings anatomy (HIG "Lists and tables"):
 *
 * - `SettingsSection` — footnote label above a rounded card on `surface`
 * - `SettingsRow`     — 44pt+ row: title, optional trailing value, and a
 *                       checkmark (selection) or chevron (navigation);
 *                       separators inset to the text edge
 *
 * All colors arrive via tokens — nothing is hardcoded here.
 */
export function SettingsSection({
  title,
  footer,
  footerTone = 'plain',
  children,
}: {
  title?: string;
  footer?: string;
  /** `danger` for a footer that reports a failed action. */
  footerTone?: 'plain' | 'danger';
  children: ReactNode;
}) {
  const t = useTokens();
  return (
    <View style={styles.section}>
      {title ? (
        <Text accessibilityRole="header" style={[styles.sectionLabel, { color: t.textTertiary }]}>
          {title}
        </Text>
      ) : null}
      <View style={[styles.group, { backgroundColor: t.surface, borderColor: t.borderSubtle }]}>
        {children}
      </View>
      {footer ? (
        <Text
          accessibilityLiveRegion={footerTone === 'danger' ? 'polite' : undefined}
          style={[
            styles.sectionFooter,
            { color: footerTone === 'danger' ? t.danger : t.textTertiary },
          ]}
        >
          {footer}
        </Text>
      ) : null}
    </View>
  );
}

interface SettingsRowProps {
  title: string;
  /**
   * Leading glyph column (the iOS Settings icon tile, an avatar, …). When
   * present the separator insets to the text edge, past the glyph, the way
   * iOS draws it; without it the row is unchanged.
   */
  leading?: ReactNode;
  /** Trailing secondary text (current value). */
  value?: string;
  /** Selection lists: shows a trailing checkmark and reports `selected`. */
  selected?: boolean;
  /** Navigation rows: shows a trailing chevron. */
  disclosure?: boolean;
  /** Destructive action: centered title in the danger color. */
  destructive?: boolean;
  /**
   * Action row (e.g. Run now): accent, semibold title so it reads as a
   * command rather than a value, also under the monochrome ink palette.
   */
  action?: boolean;
  /** Pending or unavailable: not tappable, title receded. */
  disabled?: boolean;
  /** The last row of a group draws no separator. */
  last?: boolean;
  onPress?: () => void;
  testID?: string;
}

export function SettingsRow({
  title,
  leading,
  value,
  selected,
  disclosure,
  destructive,
  action,
  disabled,
  last,
  onPress,
  testID,
}: SettingsRowProps) {
  const t = useTokens();
  const isChoice = selected !== undefined;
  // At accessibility sizes the value moves under the title (iOS Settings).
  const stacked = useAccessibilityTextSize() && !!value;
  const titleColor = disabled
    ? t.textTertiary
    : destructive
      ? t.danger
      : action
        ? t.accent
        : t.textBody;
  const a11y = {
    accessibilityRole: isChoice
      ? ('radio' as const)
      : onPress
        ? ('button' as const)
        : ('text' as const),
    accessibilityState: isChoice ? { selected, disabled } : disabled ? { disabled } : undefined,
    accessibilityLabel: value ? `${title}, ${value}` : title,
    testID,
  };

  const body = (
    <View style={styles.rowOuter}>
      {leading}
      <View
        style={[
          styles.rowContent,
          { borderBottomColor: t.separator },
          last ? styles.rowBodyLast : null,
        ]}
      >
        <View style={stacked ? styles.rowTextStacked : styles.rowText}>
          <Text
            style={[
              styles.rowTitle,
              { color: titleColor },
              destructive ? styles.rowTitleCentered : null,
              action ? styles.rowTitleAction : null,
            ]}
          >
            {title}
          </Text>
          {value ? (
            <Text
              style={[
                styles.rowValue,
                stacked ? styles.rowValueStacked : null,
                { color: t.textSecondary },
              ]}
              numberOfLines={stacked ? undefined : 1}
              ellipsizeMode="middle"
            >
              {value}
            </Text>
          ) : null}
        </View>
        {selected ? <Check size={17} strokeWidth={2.5} color={t.controlTint} /> : null}
        {disclosure ? <ChevronRight size={14} strokeWidth={2.5} color={t.textTertiary} /> : null}
      </View>
    </View>
  );

  // An info-only row is a plain element: a disabled Pressable would make
  // screen readers announce it as dimmed.
  if (!onPress) {
    return (
      <View accessible {...a11y} style={styles.row}>
        {body}
      </View>
    );
  }
  return (
    <PressableHighlight
      {...a11y}
      disabled={disabled === true}
      highlightInset="inset"
      highlightRadius={radius.field}
      onPress={onPress}
      style={styles.row}
    >
      {body}
    </PressableHighlight>
  );
}

/**
 * Toggle row: same anatomy as `SettingsRow`, trailing `Switch` instead of
 * a value/chevron. Switch colors follow the Automation job-row idiom.
 */
export function SettingsSwitchRow({
  title,
  leading,
  subtitle,
  value,
  onValueChange,
  last = false,
  testID,
}: {
  title: string;
  /** Leading glyph column, as on `SettingsRow`. */
  leading?: ReactNode;
  /** A short line under the title saying what the switch does. */
  subtitle?: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
  /** The last row of a group draws no separator (mirrors `SettingsRow`). */
  last?: boolean;
  testID?: string;
}) {
  const t = useTokens();
  return (
    <View style={styles.row} testID={testID}>
      <View style={styles.rowOuter}>
        {leading}
        <View
          style={[
            styles.rowContent,
            { borderBottomColor: t.separator },
            last ? styles.rowBodyLast : null,
          ]}
        >
          {subtitle ? (
            <View style={styles.switchText}>
              <Text style={[styles.rowTitle, { color: t.textBody }]}>{title}</Text>
              <Text style={[styles.rowSubtitle, { color: t.textSecondary }]}>{subtitle}</Text>
            </View>
          ) : (
            <Text style={[styles.rowTitle, { color: t.textBody }]}>{title}</Text>
          )}
          <Switch
            accessibilityRole="switch"
            accessibilityLabel={title}
            accessibilityHint={subtitle}
            value={value}
            onValueChange={onValueChange}
            trackColor={{ true: t.switchOn, false: t.fill }}
            thumbColor={t.switchThumb}
            ios_backgroundColor={t.fill}
            testID={testID ? `${testID}-switch` : undefined}
          />
        </View>
      </View>
    </View>
  );
}

/**
 * Stepper row: title, current value, then − / + buttons (44pt targets).
 * Screen readers get one adjustable element — swipe up / down steps it —
 * instead of two unlabeled glyphs.
 */
export function SettingsStepperRow({
  title,
  value,
  onDecrement,
  onIncrement,
  canDecrement = true,
  canIncrement = true,
  decrementLabel,
  incrementLabel,
  last = false,
  testID,
}: {
  title: string;
  value: string;
  onDecrement: () => void;
  onIncrement: () => void;
  canDecrement?: boolean;
  canIncrement?: boolean;
  decrementLabel: string;
  incrementLabel: string;
  last?: boolean;
  testID?: string;
}) {
  const t = useTokens();
  return (
    <View
      style={styles.row}
      testID={testID}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={title}
      accessibilityValue={{ text: value }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={event => {
        if (event.nativeEvent.actionName === 'increment' && canIncrement) {
          onIncrement();
        } else if (event.nativeEvent.actionName === 'decrement' && canDecrement) {
          onDecrement();
        }
      }}
    >
      <View
        style={[
          styles.rowBody,
          styles.stepperBody,
          { borderBottomColor: t.separator },
          last ? styles.rowBodyLast : null,
        ]}
      >
        <Text
          style={[styles.rowTitle, styles.stepperTitle, { color: t.textBody }]}
          numberOfLines={2}
        >
          {title}
        </Text>
        <Text style={[styles.stepperValue, { color: t.textSecondary }]} numberOfLines={1}>
          {value}
        </Text>
        <IconButton
          label={decrementLabel}
          onPress={onDecrement}
          disabled={!canDecrement}
          size={36}
          testID={testID ? `${testID}-minus` : undefined}
        >
          <Minus size={18} color={canDecrement ? t.accent : t.textPlaceholder} />
        </IconButton>
        <IconButton
          label={incrementLabel}
          onPress={onIncrement}
          disabled={!canIncrement}
          size={36}
          testID={testID ? `${testID}-plus` : undefined}
        >
          <Plus size={18} color={canIncrement ? t.accent : t.textPlaceholder} />
        </IconButton>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: 6,
  },
  sectionLabel: {
    ...typeScale.footnote,
    paddingHorizontal: layout.screenMargin,
  },
  sectionFooter: {
    ...typeScale.footnote,
    paddingHorizontal: layout.screenMargin,
  },
  group: {
    borderRadius: radius.card,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  row: {
    paddingLeft: layout.screenMargin,
  },
  rowDisabled: {
    opacity: 0.45,
  },
  rowBody: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: layout.rowMinHeight,
    paddingRight: layout.screenMargin,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowBodyLast: {
    borderBottomWidth: 0,
  },
  // Leading glyph + content: the separator lives on the content, so it
  // insets to the text edge when a glyph column is present.
  rowOuter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  rowContent: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: layout.rowMinHeight,
    paddingRight: layout.screenMargin,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowText: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  rowTextStacked: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    ...typeScale.body,
    flexShrink: 1,
    flexGrow: 1,
  },
  rowSubtitle: {
    ...typeScale.footnote,
  },
  switchText: {
    flex: 1,
    gap: 2,
  },
  rowTitleCentered: {
    textAlign: 'center',
    fontWeight: '500',
  },
  rowTitleAction: {
    fontWeight: '600',
  },
  stepperTitle: {
    // Value and buttons keep their size; a long title wraps instead.
    flexShrink: 1,
  },
  stepperBody: {
    gap: 4,
    paddingVertical: 4,
  },
  stepperValue: {
    ...typeScale.body,
    fontVariant: ['tabular-nums'],
    marginRight: 4,
  },
  rowValue: {
    ...typeScale.body,
    flexShrink: 1,
    textAlign: 'right',
  },
  rowValueStacked: {
    textAlign: 'auto',
  },
});
