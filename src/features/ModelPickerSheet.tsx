import { useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Cpu, Sparkles } from '@/platform/icons';

import { BottomSheet } from '@/components/BottomSheet';
import { ListGroup, ListRow } from '@/components/List';
import { PressableScale } from '@/components/PressableScale';
import { SearchField } from '@/components/SearchField';
import { SegmentedControl } from '@/components/SegmentedControl';
import type { ReasoningMode } from '@/core/api/types';
import {
  filterModels,
  isAlwaysReasoning,
  modelRef,
  reasoningEfforts,
  reasoningModes,
  reasoningOf,
} from '@/core/composer/model-choice';
import type { ModelChoiceState } from '@/features/useModelChoice';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { continuousCorners, layout, radius, typeScale, useTokens } from '@/theme';

/** Catalogs longer than this get a search field. */
const SEARCH_THRESHOLD = 8;

/**
 * Model + thinking sheet for one conversation. Thinking settings for the
 * current model sit on top (they are adjusted in place); picking a model
 * applies it and closes the sheet, like a system picker list.
 */
export function ModelPickerSheet({
  visible,
  onClose,
  state,
}: {
  visible: boolean;
  onClose: () => void;
  state: ModelChoiceState;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const [query, setQuery] = useState('');
  const { catalog, choice } = state;
  const selected = choice?.model ?? null;
  const capability = reasoningOf(catalog, selected);
  const modes = reasoningModes(capability);
  const efforts = reasoningEfforts(capability);
  const models = filterModels(catalog, query);
  const showAuto =
    !query.trim() || strings.composer.modelAuto.toLowerCase().includes(query.trim().toLowerCase());

  const modeLabel = (mode: ReasoningMode) =>
    mode === 'auto'
      ? strings.composer.reasoningAuto
      : mode === 'enabled'
        ? strings.composer.reasoningOn
        : strings.composer.reasoningOff;

  const effortOff = choice?.reasoningMode === 'disabled';

  const pick = (ref: string | null) => {
    haptics.selection();
    if (ref !== selected) {
      state.selectModel(ref);
    }
    onClose();
  };

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      onDismissed={() => setQuery('')}
      dismissLabel={strings.a11y.closeSheet}
      title={strings.composer.modelTitle}
      subtitle={strings.composer.modelHint}
      headerAction={
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={strings.composer.done}
          testID="model-sheet-done"
          style={styles.done}
          onPress={onClose}
        >
          <Text style={[styles.doneLabel, { color: t.accent }]}>{strings.composer.done}</Text>
        </PressableScale>
      }
      scroll
      testID="model-sheet"
    >
      <View style={styles.body}>
        {isAlwaysReasoning(capability) ? (
          <ListGroup header={strings.composer.thinkingTitle}>
            <ListRow title={strings.composer.reasoningAlways} selected last />
          </ListGroup>
        ) : null}
        {(modes.length > 0 || efforts.length > 0) && choice ? (
          <View style={styles.section}>
            <Text accessibilityRole="header" style={[styles.header, { color: t.textTertiary }]}>
              {strings.composer.thinkingTitle}
            </Text>
            <View
              style={[
                styles.card,
                continuousCorners,
                { backgroundColor: t.surface, borderColor: t.borderSubtle },
              ]}
            >
              {modes.length > 0 ? (
                <View style={styles.control}>
                  <Text style={[styles.controlLabel, { color: t.textSecondary }]}>
                    {strings.composer.reasoningMode}
                  </Text>
                  <SegmentedControl
                    options={modes.map(mode => ({ id: mode, label: modeLabel(mode) }))}
                    value={choice.reasoningMode}
                    onChange={state.selectMode}
                    accessibilityLabel={strings.composer.reasoningMode}
                  />
                </View>
              ) : null}
              {modes.length > 0 && efforts.length > 0 ? (
                <View style={[styles.cardSeparator, { backgroundColor: t.separator }]} />
              ) : null}
              {efforts.length > 0 ? (
                // Effort means nothing while thinking is off: it stays visible
                // (the choice is kept) but recedes and stops taking taps.
                <View
                  style={[styles.control, effortOff ? styles.controlOff : null]}
                  pointerEvents={effortOff ? 'none' : 'auto'}
                  accessibilityElementsHidden={effortOff}
                  importantForAccessibility={effortOff ? 'no-hide-descendants' : 'auto'}
                  testID="reasoning-effort"
                >
                  <Text style={[styles.controlLabel, { color: t.textSecondary }]}>
                    {strings.composer.reasoningEffort}
                  </Text>
                  <SegmentedControl
                    options={efforts.map(effort => ({ id: effort, label: effortLabel(effort) }))}
                    value={choice.reasoningEffort ?? efforts[0]}
                    onChange={effort => {
                      haptics.selection();
                      state.selectEffort(effort);
                    }}
                    accessibilityLabel={strings.composer.reasoningEffort}
                  />
                </View>
              ) : null}
            </View>
          </View>
        ) : null}
        {catalog.length > SEARCH_THRESHOLD ? (
          <SearchField
            value={query}
            onChangeText={setQuery}
            placeholder={strings.composer.modelSearch}
            clearLabel={strings.composer.modelSearchClear}
            testID="model-search"
          />
        ) : null}
        {showAuto || models.length > 0 ? (
          <ListGroup header={capability ? strings.composer.modelList : undefined}>
            {showAuto ? (
              <ListRow
                title={strings.composer.modelAuto}
                subtitle={strings.composer.modelAutoHint}
                leading={
                  <ModelTile selected={selected === null}>
                    {color => <Sparkles size={18} color={color} />}
                  </ModelTile>
                }
                selected={selected === null}
                last={models.length === 0}
                testID="model-option-auto"
                onPress={() => pick(null)}
              />
            ) : null}
            {models.map((model, index) => {
              const ref = modelRef(model);
              return (
                <ListRow
                  key={ref}
                  title={model.name || model.model}
                  subtitle={model.provider_name}
                  leading={
                    <ModelTile selected={selected === ref}>
                      {color => <Cpu size={18} color={color} />}
                    </ModelTile>
                  }
                  selected={selected === ref}
                  last={index === models.length - 1}
                  testID={`model-option-${ref}`}
                  onPress={() => pick(ref)}
                />
              );
            })}
          </ListGroup>
        ) : (
          <Text style={[styles.empty, { color: t.textSecondary }]}>
            {strings.composer.modelEmpty}
          </Text>
        )}
      </View>
    </BottomSheet>
  );
}

/** `high` → `High`: efforts come from the catalog as lowercase ids. */
export function effortLabel(effort: string): string {
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

/** Rounded glyph tile in the leading column; the picked row's tile is tinted. */
function ModelTile({
  selected,
  children,
}: {
  selected: boolean;
  children: (color: string) => ReactNode;
}) {
  const t = useTokens();
  return (
    <View
      style={[
        styles.tile,
        continuousCorners,
        { backgroundColor: selected ? t.accentSoft : t.fill },
      ]}
    >
      {children(selected ? t.accent : t.textSecondary)}
    </View>
  );
}

const styles = StyleSheet.create({
  body: {
    gap: 16,
    paddingHorizontal: layout.screenMargin,
    paddingTop: 4,
    paddingBottom: 8,
  },
  section: {
    gap: 6,
  },
  card: {
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  control: {
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 12,
  },
  controlOff: {
    opacity: 0.4,
  },
  controlLabel: {
    ...typeScale.footnote,
    fontWeight: '600',
    paddingHorizontal: 4,
  },
  cardSeparator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 16,
  },
  tile: {
    width: 36,
    height: 36,
    borderRadius: radius.field,
    alignItems: 'center',
    justifyContent: 'center',
  },
  header: {
    ...typeScale.footnote,
    paddingHorizontal: layout.screenMargin,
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
