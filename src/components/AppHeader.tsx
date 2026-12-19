import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ChevronLeft, MessageSquarePlus, Phone, EllipsisVertical, Menu } from '@/platform/icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ReactNode } from 'react';

import { IconButton } from '@/components/IconButton';
import { LogoHeader } from '@/components/icons';
import { OverflowMenu, type OverflowMenuItem } from '@/components/OverflowMenu';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { layout, typeScale, useReadableGutters, useTokens } from '@/theme';

interface AppHeaderProps {
  /** Center content: app logo (default) or title + optional subtitle. */
  title?: string;
  subtitle?: string;
  onMenu?: () => void;
  /** Pushed screens pass this: a back chevron replaces the menu button. */
  onBack?: () => void;
  /**
   * Custom overflow presenter. Prefer `moreItems` — the kebab stays hidden
   * until one of these is passed with real actions.
   */
  onMore?: () => void;
  /** Overflow actions. The kebab is shown only when this list is non-empty. */
  moreItems?: OverflowMenuItem[];
  /** Trailing primary action, e.g. a new conversation in this expert. */
  onCompose?: () => void;
  /** Screen-reader label for the trailing action when it is not "new
   * conversation" (e.g. the routine builder). */
  composeLabel?: string;
  /** Glyph for the trailing action; keep it consistent with composeLabel. */
  composeIcon?: ReactNode;
  /** Phone button ahead of the other trailing actions (a voice call). */
  onCall?: () => void;
  callLabel?: string;
}

/**
 * Mobile header per design: hamburger / centered logo-or-title / kebab.
 * The 20pt glyphs keep the design's 16pt optical margin but sit in 44pt
 * touch frames (HIG); the bar grows with Dynamic Type instead of clipping.
 *
 * The trailing kebab is omitted until a screen has real overflow actions.
 */
export function AppHeader({
  title,
  subtitle,
  onMenu,
  onBack,
  onMore,
  moreItems,
  onCompose,
  composeLabel,
  composeIcon,
  onCall,
  callLabel,
}: AppHeaderProps) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const insets = useSafeAreaInsets();
  const [menuOpen, setMenuOpen] = useState(false);

  const items = moreItems ?? [];
  const showMore = Boolean(onMore) || items.length > 0;
  // Every trailing button past the first gets a spacer beside the leading
  // one, so the title stays centered.
  const trailingCount = [onCall, showMore || undefined, onCompose].filter(Boolean).length;
  const spacers = Math.max(0, trailingCount - 1);

  const openMore = () => {
    if (onMore) {
      onMore();
      return;
    }
    haptics.selection();
    setMenuOpen(true);
  };

  return (
    <View
      style={[
        styles.header,
        // Bar buttons stay at the window edges (not the reading column) but
        // clear a landscape cutout or side navigation bar.
        { paddingLeft: BAR_INSET + insets.left, paddingRight: BAR_INSET + insets.right },
      ]}
    >
      <View style={styles.side}>
        {onBack ? (
          <IconButton label={strings.a11y.back} testID="header-back" onPress={onBack}>
            <ChevronLeft size={26} color={t.textBody} />
          </IconButton>
        ) : (
          <IconButton label={strings.a11y.menu} testID="header-menu" onPress={onMenu}>
            <Menu size={20} color={t.textBody} />
          </IconButton>
        )}
        {Array.from({ length: spacers }, (_, index) => (
          <View key={index} style={styles.trailingSpacer} />
        ))}
      </View>

      {title ? (
        <View style={styles.titleStack}>
          <Text
            accessibilityRole="header"
            style={[styles.title, { color: t.textPrimary }]}
            numberOfLines={1}
            maxFontSizeMultiplier={1.4}
          >
            {title}
          </Text>
          {subtitle ? (
            <Text
              style={[styles.subtitle, { color: t.textTertiary }]}
              numberOfLines={1}
              maxFontSizeMultiplier={1.4}
            >
              {subtitle}
            </Text>
          ) : null}
        </View>
      ) : (
        <View accessible accessibilityRole="header" accessibilityLabel={strings.appName}>
          <LogoHeader width={60} height={20} color={t.textBody} />
        </View>
      )}

      {trailingCount > 0 ? (
        <View style={styles.side}>
          {onCall ? (
            <IconButton
              label={callLabel ?? strings.call.start}
              testID="header-call"
              onPress={onCall}
            >
              <Phone size={20} color={t.textBody} />
            </IconButton>
          ) : null}
          {showMore ? (
            <IconButton label={strings.a11y.more} testID="header-more" onPress={openMore}>
              <EllipsisVertical size={20} color={t.textBody} />
            </IconButton>
          ) : null}
          {onCompose ? (
            <IconButton
              label={composeLabel ?? strings.a11y.compose}
              testID="header-compose"
              onPress={onCompose}
            >
              {composeIcon ?? <MessageSquarePlus size={21} color={t.textBody} />}
            </IconButton>
          ) : null}
        </View>
      ) : (
        // Same footprint as the button, so the title stays centered.
        <View style={styles.trailingSpacer} />
      )}

      {items.length > 0 ? (
        <OverflowMenu
          visible={menuOpen}
          items={items}
          dismissLabel={strings.a11y.closeMenu}
          onClose={() => {
            setMenuOpen(false);
          }}
        />
      ) : null}
    </View>
  );
}

// Glyph (20) centered in a 44pt frame leaves 12pt inside the frame, so a
// 4pt bar inset lands the glyph edge on the 16pt screen margin.
const BAR_INSET = layout.screenMargin - (layout.hitTarget - 20) / 2;

/**
 * Large title for a top-level screen (toolbars.md › "Use a large title to
 * help people stay oriented"). It sits below the compact bar, left aligned
 * on the screen margin, and names the section the tab already points at —
 * the same pairing iOS uses between a tab item and its screen title.
 */
export function LargeTitle({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  const t = useTokens();
  // Lines up with the content column below it on wide windows.
  const gutters = useReadableGutters();
  return (
    <View style={[styles.largeTitleRow, gutters]}>
      <View style={styles.largeTitleText}>
        <Text
          accessibilityRole="header"
          style={[styles.largeTitle, { color: t.textPrimary }]}
          // Two lines so Larger Text wraps the title instead of truncating
          // it (typography.md › "Keep text truncation to a minimum").
          numberOfLines={2}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text style={[styles.largeTitleSubtitle, { color: t.textSecondary }]} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {action}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: BAR_INSET,
    paddingVertical: 4,
    gap: 8,
  },
  titleStack: {
    flex: 1,
    alignItems: 'center',
  },
  side: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  trailingSpacer: {
    width: layout.hitTarget,
    height: layout.hitTarget,
  },
  title: {
    ...typeScale.headline,
  },
  subtitle: {
    ...typeScale.footnote,
  },
  largeTitleRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 12,
    paddingHorizontal: layout.screenMargin,
    paddingTop: 4,
    paddingBottom: 10,
  },
  largeTitleText: {
    flex: 1,
    gap: 2,
  },
  largeTitle: {
    ...typeScale.largeTitle,
  },
  largeTitleSubtitle: {
    ...typeScale.footnote,
  },
});
