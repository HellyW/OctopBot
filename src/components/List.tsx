import { StyleSheet, Text, View } from 'react-native';
import { Check, ChevronRight } from 'lucide-react-native';
import type { ReactNode } from 'react';

import { PressableHighlight } from '@/components/PressableHighlight';
import { GlassSurface } from '@/platform/glass';
import { continuousCorners, layout, radius, typeScale, useTokens } from '@/theme';

/** Leading glyph column width; separators indent to the text edge past it. */
const LEADING_INSET = 60;

/**
 * Inset-grouped list, per the iOS grouped style: one rounded card on the
 * surface color with the shared hairline container edge (the bg/surface
 * delta alone is too quiet to carry the card), hairline separators between
 * rows, an optional section header and footer carrying the explanation.
 * Same anatomy as SettingsSection — one card idiom across the app.
 */
export function ListGroup({
  header,
  footer,
  children,
}: {
  header?: string;
  footer?: string;
  children: ReactNode;
}) {
  const t = useTokens();
  return (
    <View style={styles.group}>
      {header ? (
        <Text accessibilityRole="header" style={[styles.header, { color: t.textTertiary }]}>
          {header}
        </Text>
      ) : null}
      <GlassSurface
        glassStyle="regular"
        style={[styles.card, continuousCorners]}
        fallbackStyle={{ backgroundColor: t.surface, borderColor: t.borderSubtle }}
      >
        {children}
      </GlassSurface>
      {footer ? <Text style={[styles.footer, { color: t.textTertiary }]}>{footer}</Text> : null}
    </View>
  );
}

interface ListRowProps {
  title: string;
  subtitle?: string;
  /** Avatar or icon shown in the leading column. */
  leading?: ReactNode;
  /** Trailing secondary text, e.g. a status word. */
  value?: string;
  /** Short trailing caption, e.g. where a remote expert lives. */
  tag?: string;
  /** Trailing element before the chevron, e.g. a status dot and label. */
  accessory?: ReactNode;
  /** Navigation row: a disclosure chevron. */
  disclosure?: boolean;
  /** Choice row: a checkmark when selected (lists-and-tables.md › Best practices). */
  selected?: boolean;
  /** Destructive action: title in the danger color. */
  destructive?: boolean;
  /** Unavailable row: text and leading glyph recede to the disabled tint. */
  muted?: boolean;
  /** The last row of the group draws no separator. */
  last?: boolean;
  onPress?: () => void;
  testID?: string;
  accessibilityHint?: string;
  /**
   * A second action on the row (e.g. a trailing info button in `accessory`).
   * A screen reader reads the row as one element, so the same action is
   * offered through its actions rotor.
   */
  secondaryAction?: { label: string; onPress: () => void };
}

/**
 * One list row. Selection shows a checkmark rather than only a highlight, so
 * the current choice is visible after the tap as well as during it; controls
 * stay at least one 44pt target tall whatever the content.
 */
export function ListRow({
  title,
  subtitle,
  leading,
  value,
  tag,
  accessory,
  disclosure,
  selected,
  destructive,
  muted,
  last,
  onPress,
  testID,
  accessibilityHint,
  secondaryAction,
}: ListRowProps) {
  const t = useTokens();
  const isChoice = selected !== undefined;

  const a11y = {
    accessibilityRole: isChoice
      ? ('radio' as const)
      : onPress
        ? ('button' as const)
        : ('text' as const),
    accessibilityState: isChoice ? { selected } : undefined,
    accessibilityLabel: [title, tag, value].filter(Boolean).join(', '),
    accessibilityHint,
    accessibilityActions: secondaryAction
      ? [{ name: 'secondary', label: secondaryAction.label }]
      : undefined,
    onAccessibilityAction: secondaryAction
      ? (event: { nativeEvent: { actionName: string } }) => {
          if (event.nativeEvent.actionName === 'secondary') {
            secondaryAction.onPress();
          }
        }
      : undefined,
    testID,
  };
  const body = (
    <>
      <View style={styles.rowBody}>
        {leading ? (
          <View style={[styles.leading, muted ? styles.mutedLeading : null]}>{leading}</View>
        ) : null}
        <View style={styles.text}>
          <Text
            style={[
              styles.title,
              { color: destructive ? t.danger : muted ? t.textTertiary : t.textBody },
            ]}
            numberOfLines={1}
          >
            {title}
          </Text>
          {subtitle ? (
            <Text
              // A muted row is still tappable, so its subtitle keeps the
              // readable secondary tint; the recede comes from the title
              // and the dimmed leading glyph, not from 30% text.
              style={[styles.subtitle, { color: t.textSecondary }]}
              numberOfLines={2}
            >
              {subtitle}
            </Text>
          ) : null}
        </View>
        {tag ? (
          <Text style={[styles.tag, { color: t.textTertiary }]} numberOfLines={1}>
            {tag}
          </Text>
        ) : null}
        {value ? (
          <Text style={[styles.value, { color: t.textSecondary }]} numberOfLines={1}>
            {value}
          </Text>
        ) : null}
        {accessory}
        {selected ? <Check size={20} strokeWidth={2.5} color={t.accent} /> : null}
        {disclosure ? <ChevronRight size={18} color={t.textPlaceholder} /> : null}
      </View>
      {last ? null : (
        <View
          style={[
            styles.separator,
            {
              backgroundColor: t.separator,
              marginLeft: leading ? LEADING_INSET : layout.screenMargin,
            },
          ]}
        />
      )}
    </>
  );

  // An info-only row is a plain element: a disabled Pressable would make
  // screen readers announce it as dimmed.
  if (!onPress) {
    return (
      <View accessible {...a11y}>
        {body}
      </View>
    );
  }
  return (
    <PressableHighlight
      {...a11y}
      highlightInset="inset"
      highlightRadius={radius.field}
      onPress={onPress}
    >
      {body}
    </PressableHighlight>
  );
}

const styles = StyleSheet.create({
  group: {
    gap: 6,
  },
  header: {
    ...typeScale.footnote,
    paddingHorizontal: layout.screenMargin,
  },
  footer: {
    ...typeScale.footnote,
    paddingHorizontal: layout.screenMargin,
  },
  card: {
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  rowBody: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: layout.rowMinHeight,
    paddingHorizontal: layout.screenMargin,
    paddingVertical: 10,
  },
  leading: {
    width: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mutedLeading: {
    opacity: 0.45,
  },
  text: {
    flex: 1,
    gap: 2,
  },
  title: {
    ...typeScale.body,
  },
  subtitle: {
    ...typeScale.footnote,
  },
  value: {
    ...typeScale.body,
    flexShrink: 1,
  },
  tag: {
    ...typeScale.caption1,
    flexShrink: 1,
    // A long link name truncates instead of squeezing the title away.
    maxWidth: '40%',
  },
  separator: {
    height: StyleSheet.hairlineWidth,
  },
});
