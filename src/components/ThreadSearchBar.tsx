import { StyleSheet, Text, View } from 'react-native';
import { ChevronDown, ChevronUp, X } from 'lucide-react-native';

import { IconButton } from '@/components/IconButton';
import { SearchField } from '@/components/SearchField';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { layout, typeScale, useTokens } from '@/theme';

/**
 * Find-in-conversation bar: query field, match count, prev/next, close.
 * The snippet under the field shows the current match in context with the
 * matched text highlighted (the transcript row highlights too).
 */
export function ThreadSearchBar({
  query,
  onQueryChange,
  current,
  total,
  snippet,
  onStep,
  onClose,
}: {
  query: string;
  onQueryChange: (query: string) => void;
  /** 0-based current match; -1 when none. */
  current: number;
  total: number;
  snippet: [string, string, string] | null;
  onStep: (direction: 1 | -1) => void;
  onClose: () => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const hasQuery = query.trim().length > 0;
  return (
    <View
      testID="thread-search-bar"
      style={[styles.bar, { backgroundColor: t.surface, borderColor: t.borderSubtle }]}
    >
      <View style={styles.row}>
        <View style={styles.field}>
          <SearchField
            value={query}
            onChangeText={onQueryChange}
            placeholder={strings.threadSearch.placeholder}
            clearLabel={strings.threadSearch.clear}
            testID="thread-search-input"
            autoFocus
          />
        </View>
        <Text
          testID="thread-search-count"
          accessibilityLiveRegion="polite"
          style={[styles.count, { color: t.textSecondary }]}
        >
          {hasQuery
            ? total > 0
              ? strings.threadSearch.count(current + 1, total)
              : strings.threadSearch.noResults
            : ''}
        </Text>
        <IconButton
          label={strings.threadSearch.previous}
          testID="thread-search-prev"
          size={36}
          disabled={total === 0}
          onPress={() => {
            haptics.selection();
            onStep(-1);
          }}
        >
          <ChevronUp size={20} color={total === 0 ? t.textTertiary : t.textPrimary} />
        </IconButton>
        <IconButton
          label={strings.threadSearch.next}
          testID="thread-search-next"
          size={36}
          disabled={total === 0}
          onPress={() => {
            haptics.selection();
            onStep(1);
          }}
        >
          <ChevronDown size={20} color={total === 0 ? t.textTertiary : t.textPrimary} />
        </IconButton>
        <IconButton
          label={strings.threadSearch.close}
          testID="thread-search-close"
          size={36}
          onPress={onClose}
        >
          <X size={20} color={t.textPrimary} />
        </IconButton>
      </View>
      {snippet ? (
        <Text numberOfLines={1} style={[styles.snippet, { color: t.textSecondary }]}>
          {snippet[0]}
          <Text style={[styles.hit, { backgroundColor: t.accentSoft, color: t.textPrimary }]}>
            {snippet[1]}
          </Text>
          {snippet[2]}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 4,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: layout.hitTarget,
    gap: 2,
  },
  field: {
    flex: 1,
  },
  count: {
    ...typeScale.footnote,
    minWidth: 52,
    textAlign: 'center',
  },
  snippet: {
    ...typeScale.footnote,
    paddingHorizontal: 4,
  },
  hit: {
    fontWeight: '700',
  },
});
