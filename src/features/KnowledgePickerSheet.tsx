import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { BookOpen } from '@/platform/icons';

import { BottomSheet } from '@/components/BottomSheet';
import { ListGroup, ListRow } from '@/components/List';
import { PressableScale } from '@/components/PressableScale';
import { SearchField } from '@/components/SearchField';
import { filterKnowledgeBases } from '@/core/composer/knowledge-choice';
import type { KnowledgeChoiceState } from '@/features/useKnowledgeChoice';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { layout, typeScale, useTokens } from '@/theme';

/** Lists longer than this get a search field. */
const SEARCH_THRESHOLD = 8;

/**
 * Knowledge bases for this conversation's turns. Several can be on at
 * once, so a tap toggles the row and the sheet stays open until Done.
 */
export function KnowledgePickerSheet({
  visible,
  onClose,
  state,
}: {
  visible: boolean;
  onClose: () => void;
  state: KnowledgeChoiceState;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const [query, setQuery] = useState('');
  const selected = state.selected ?? [];
  const bases = filterKnowledgeBases(state.bases, query);

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      onDismissed={() => setQuery('')}
      dismissLabel={strings.a11y.closeSheet}
      title={strings.composer.knowledgeTitle}
      subtitle={strings.composer.knowledgeHint}
      headerAction={
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={strings.composer.done}
          testID="knowledge-sheet-done"
          style={styles.done}
          onPress={onClose}
        >
          <Text style={[styles.doneLabel, { color: t.accent }]}>{strings.composer.done}</Text>
        </PressableScale>
      }
      scroll
      testID="knowledge-sheet"
    >
      <View style={styles.body}>
        {state.bases.length > SEARCH_THRESHOLD ? (
          <SearchField
            value={query}
            onChangeText={setQuery}
            placeholder={strings.composer.knowledgeSearch}
            clearLabel={strings.composer.modelSearchClear}
            testID="knowledge-search"
          />
        ) : null}
        {bases.length > 0 ? (
          <ListGroup>
            {bases.map((base, index) => {
              const id = base.knowledge_base_id;
              return (
                <ListRow
                  key={id}
                  title={base.name}
                  subtitle={
                    state.defaultOpenIds.includes(id)
                      ? strings.composer.knowledgeDefaultOn
                      : base.description || undefined
                  }
                  leading={<BookOpen size={20} color={t.textSecondary} />}
                  selected={selected.includes(id)}
                  last={index === bases.length - 1}
                  testID={`knowledge-option-${id}`}
                  onPress={() => {
                    haptics.selection();
                    state.toggle(id);
                  }}
                />
              );
            })}
          </ListGroup>
        ) : (
          <Text style={[styles.empty, { color: t.textSecondary }]}>
            {strings.composer.knowledgeEmpty}
          </Text>
        )}
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    gap: 16,
    paddingHorizontal: layout.screenMargin,
    paddingTop: 4,
    paddingBottom: 8,
  },
  done: {
    minHeight: layout.hitTarget,
    minWidth: layout.hitTarget,
    alignItems: 'flex-end',
    justifyContent: 'center',
    // The header row reserves 10pt below the title; centre the label on it.
    marginTop: -12,
  },
  doneLabel: {
    ...typeScale.body,
    fontWeight: '600',
  },
  empty: {
    ...typeScale.subheadline,
    textAlign: 'center',
    paddingVertical: 24,
  },
});
