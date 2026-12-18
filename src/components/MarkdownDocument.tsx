import { useMemo } from 'react';
import { StyleSheet, Text } from 'react-native';
import Markdown from 'react-native-markdown-display';

import { createMarkdownParser, useMarkdownRules } from '@/components/MarkdownRules';
import { useI18n } from '@/i18n/I18nProvider';
import { confirmOpenHttpUrl } from '@/platform/linking';
import { continuousCorners, radius, typeScale, useTokens } from '@/theme';

/** Bare URLs read as links, as in chat replies; TeX math renders too. */
const markdownParser = createMarkdownParser();

/**
 * A whole document (knowledge preview) drawn with the chat's Markdown
 * pieces — code fences, inline code and scrollable tables — and the same
 * token typography. `plain` keeps the text literal but shares the look.
 */
export function MarkdownDocument({ text, format }: { text: string; format: 'markdown' | 'plain' }) {
  const tokens = useTokens();
  const { t: strings } = useI18n();

  const mdStyles = useMemo(
    () => ({
      body: { color: tokens.textBody, ...typeScale.reading },
      paragraph: { marginTop: 0, marginBottom: 12 },
      strong: { color: tokens.textPrimary, fontWeight: '600' as const },
      em: { color: tokens.textBody },
      link: { color: tokens.accent },
      bullet_text_icon: { color: tokens.textSecondary },
      bullet_list: { marginTop: 0, marginBottom: 12 },
      ordered_list: { marginTop: 0, marginBottom: 12 },
      blockquote: {
        backgroundColor: tokens.overlaySubtle,
        borderLeftColor: tokens.borderStrong,
        borderLeftWidth: 3,
        borderRadius: radius.chip,
        paddingHorizontal: 12,
        paddingVertical: 6,
      },
      blockquote_text: { color: tokens.textSecondary },
      heading1: { color: tokens.textPrimary, ...typeScale.title2, marginTop: 18, marginBottom: 8 },
      heading2: { color: tokens.textPrimary, ...typeScale.title3, marginTop: 14, marginBottom: 8 },
      heading3: {
        color: tokens.textPrimary,
        ...typeScale.headline,
        marginTop: 12,
        marginBottom: 6,
      },
      hr: { backgroundColor: tokens.borderSubtle, height: 1 },
      // Same table anatomy as chat: cells size to content and MarkdownTable
      // scrolls sideways when the grid is wider than the screen.
      table: {
        borderColor: tokens.borderStrong,
        borderWidth: StyleSheet.hairlineWidth,
        borderRadius: radius.pill,
        ...continuousCorners,
        alignSelf: 'flex-start' as const,
        overflow: 'hidden' as const,
      },
      thead: {},
      tbody: {},
      tr: {
        borderColor: tokens.borderStrong,
        borderBottomWidth: StyleSheet.hairlineWidth,
        flexDirection: 'row' as const,
        alignItems: 'stretch' as const,
      },
      th: {
        flex: 0,
        minWidth: 96,
        maxWidth: 280,
        paddingHorizontal: 10,
        paddingVertical: 8,
        backgroundColor: tokens.overlaySubtle,
      },
      td: { flex: 0, minWidth: 96, maxWidth: 280, paddingHorizontal: 10, paddingVertical: 8 },
      th_text: {
        color: tokens.textPrimary,
        ...typeScale.subheadline,
        fontWeight: '600' as const,
        flexShrink: 1,
      },
      td_text: { color: tokens.textBody, ...typeScale.subheadline, flexShrink: 1 },
    }),
    [tokens],
  );

  const mdRules = useMarkdownRules({ selectableText: true });

  // Plain text bypasses the parser: even a paragraph-only Markdown pass
  // strips each line's indentation and collapses blank lines.
  if (format === 'plain') {
    return (
      <Text selectable style={mdStyles.body}>
        {text}
      </Text>
    );
  }

  const onLinkPress = (url: string) =>
    confirmOpenHttpUrl(url, {
      title: strings.chat.openLinkTitle,
      message: strings.chat.openLinkMessage,
      cancel: strings.common.cancel,
      open: strings.chat.openLinkConfirm,
    });

  return (
    <Markdown
      style={mdStyles}
      rules={mdRules}
      onLinkPress={onLinkPress}
      markdownit={markdownParser}
    >
      {text}
    </Markdown>
  );
}
