import { useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Pencil, Plus, Trash2 } from '@/platform/icons';

import { BottomSheet } from '@/components/BottomSheet';
import { IconButton } from '@/components/IconButton';
import { PressableScale } from '@/components/PressableScale';
import { filterTemplates, type PromptTemplate } from '@/core/prompt-templates';
import { promptTemplates, usePromptTemplates } from '@/features/prompt-templates';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { continuousCorners, layout, radius, typeScale, useTokens } from '@/theme';

/**
 * The `/` recall panel above the composer: matching templates, tap to fill.
 * The last row opens the manager (add / edit / delete).
 */
export function PromptTemplatePanel({
  query,
  onPick,
}: {
  query: string;
  onPick: (template: PromptTemplate) => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const templates = usePromptTemplates();
  const [managerOpen, setManagerOpen] = useState(false);
  const matches = filterTemplates(templates, query);

  return (
    <View
      testID="prompt-template-panel"
      style={[styles.panel, { borderColor: t.borderSubtle, backgroundColor: t.surface }]}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
        style={styles.panelScroll}
      >
        {matches.length === 0 ? (
          <Text style={[styles.empty, { color: t.textSecondary }]}>
            {templates.length === 0 ? strings.prompts.emptyHint : strings.prompts.noMatch}
          </Text>
        ) : (
          matches.map(template => (
            <PressableScale
              key={template.id}
              accessibilityRole="button"
              accessibilityLabel={template.title}
              testID={`prompt-template-${template.id}`}
              onPress={() => {
                haptics.selection();
                onPick(template);
              }}
              style={styles.row}
            >
              <Text numberOfLines={1} style={[styles.rowTitle, { color: t.textPrimary }]}>
                {template.title}
              </Text>
              <Text numberOfLines={1} style={[styles.rowBody, { color: t.textSecondary }]}>
                {template.body}
              </Text>
            </PressableScale>
          ))
        )}
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={strings.prompts.manage}
          testID="prompt-template-manage"
          onPress={() => setManagerOpen(true)}
          style={styles.row}
        >
          <Text style={[styles.manage, { color: t.accent }]}>{strings.prompts.manage}</Text>
        </PressableScale>
      </ScrollView>
      <PromptTemplateManager visible={managerOpen} onClose={() => setManagerOpen(false)} />
    </View>
  );
}

/** Add / edit / delete templates; changes persist through the store. */
export function PromptTemplateManager({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const templates = usePromptTemplates();
  const [editing, setEditing] = useState<PromptTemplate | null>(null);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');

  const startEdit = (template: PromptTemplate | null) => {
    setEditing(template);
    setAdding(template === null);
    setTitle(template?.title ?? '');
    setBody(template?.body ?? '');
  };
  const formOpen = adding || editing !== null;
  const canSave = title.trim().length > 0 && body.trim().length > 0;
  const save = () => {
    if (!canSave) {
      return;
    }
    promptTemplates.upsert({ id: editing?.id, title, body });
    haptics.notify('success');
    setAdding(false);
    setEditing(null);
  };

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      dismissLabel={strings.a11y.closeSheet}
      title={strings.prompts.title}
      subtitle={strings.prompts.hint}
      scroll
      testID="prompt-template-manager"
    >
      {formOpen ? (
        <View style={styles.form}>
          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder={strings.prompts.titlePlaceholder}
            placeholderTextColor={t.textPlaceholder}
            selectionColor={t.controlTint}
            accessibilityLabel={strings.prompts.titlePlaceholder}
            testID="prompt-template-title"
            style={[styles.field, { color: t.textBody, backgroundColor: t.fill }]}
          />
          <TextInput
            value={body}
            onChangeText={setBody}
            placeholder={strings.prompts.bodyPlaceholder}
            placeholderTextColor={t.textPlaceholder}
            selectionColor={t.controlTint}
            accessibilityLabel={strings.prompts.bodyPlaceholder}
            testID="prompt-template-body"
            multiline
            style={[styles.field, styles.bodyField, { color: t.textBody, backgroundColor: t.fill }]}
          />
          <View style={styles.formActions}>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={strings.common.cancel}
              onPress={() => {
                setAdding(false);
                setEditing(null);
              }}
              style={styles.action}
            >
              <Text style={[styles.actionLabel, { color: t.textSecondary }]}>
                {strings.common.cancel}
              </Text>
            </PressableScale>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={strings.prompts.save}
              testID="prompt-template-save"
              disabled={!canSave}
              onPress={save}
              style={[styles.action, { opacity: canSave ? 1 : 0.4 }]}
            >
              <Text style={[styles.actionLabel, { color: t.accent }]}>{strings.prompts.save}</Text>
            </PressableScale>
          </View>
        </View>
      ) : (
        <View>
          {templates.length === 0 ? (
            <Text style={[styles.empty, { color: t.textSecondary }]}>{strings.prompts.empty}</Text>
          ) : (
            templates.map(template => (
              <View key={template.id} style={styles.managerRow}>
                <View style={styles.managerText}>
                  <Text numberOfLines={1} style={[styles.rowTitle, { color: t.textPrimary }]}>
                    {template.title}
                  </Text>
                  <Text numberOfLines={2} style={[styles.rowBody, { color: t.textSecondary }]}>
                    {template.body}
                  </Text>
                </View>
                <IconButton
                  label={strings.prompts.edit}
                  testID={`prompt-template-edit-${template.id}`}
                  size={36}
                  onPress={() => startEdit(template)}
                >
                  <Pencil size={18} color={t.textSecondary} />
                </IconButton>
                <IconButton
                  label={strings.prompts.delete}
                  testID={`prompt-template-delete-${template.id}`}
                  size={36}
                  onPress={() => {
                    haptics.impact('light');
                    promptTemplates.remove(template.id);
                  }}
                >
                  <Trash2 size={18} color={t.danger} />
                </IconButton>
              </View>
            ))
          )}
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={strings.prompts.add}
            testID="prompt-template-add"
            onPress={() => startEdit(null)}
            style={styles.addRow}
          >
            <Plus size={18} color={t.accent} />
            <Text style={[styles.manage, { color: t.accent }]}>{strings.prompts.add}</Text>
          </PressableScale>
        </View>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  panel: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  panelScroll: {
    maxHeight: 264,
  },
  row: {
    minHeight: layout.hitTarget,
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  rowTitle: {
    ...typeScale.body,
    fontWeight: '600',
  },
  rowBody: {
    ...typeScale.footnote,
  },
  empty: {
    ...typeScale.footnote,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  manage: {
    ...typeScale.body,
    fontWeight: '600',
  },
  managerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: layout.hitTarget,
    paddingHorizontal: 16,
    paddingVertical: 6,
    gap: 4,
  },
  managerText: {
    flex: 1,
  },
  addRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: layout.hitTarget,
    paddingHorizontal: 16,
  },
  form: {
    paddingHorizontal: 16,
    paddingBottom: 12,
    gap: 10,
  },
  field: {
    ...typeScale.body,
    ...continuousCorners,
    borderRadius: radius.input,
    minHeight: layout.hitTarget,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  bodyField: {
    minHeight: 96,
    textAlignVertical: 'top',
  },
  formActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  action: {
    minHeight: layout.hitTarget,
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  actionLabel: {
    ...typeScale.body,
    fontWeight: '600',
  },
});
