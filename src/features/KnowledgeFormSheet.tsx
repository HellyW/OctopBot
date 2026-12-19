import { useRef, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import { BottomSheet } from '@/components/BottomSheet';
import { PressableScale } from '@/components/PressableScale';
import {
  KNOWLEDGE_NAME_MAX,
  knowledgeNameProblem,
  type KnowledgeNameKind,
} from '@/core/knowledge/names';
import { useI18n } from '@/i18n/I18nProvider';
import { INPUT_TEXT_METRICS } from '@/platform/font-metrics';
import { haptics } from '@/platform/haptics';
import { continuousCorners, layout, radius, typeScale, useTokens } from '@/theme';

export interface KnowledgeFormSheetProps {
  visible: boolean;
  onClose: () => void;
  /** Fired once the sheet has left the screen — the time to push a screen. */
  onDismissed?: () => void;
  title: string;
  /** Which server limit the name is checked against before it is sent. */
  nameKind: KnowledgeNameKind;
  namePlaceholder?: string;
  /** Prefilled name, e.g. the current one for a rename. */
  initialName?: string;
  /** Optional second field: a base description or a note's body. */
  body?: { label: string; placeholder: string; tall?: boolean };
  submitLabel: string;
  busyLabel: string;
  /**
   * Performs the change. Resolves to a message to show in the sheet, or
   * `null` on success (the sheet closes).
   */
  onSubmit: (name: string, body: string) => Promise<string | null>;
  testID: string;
}

/**
 * One short form for every knowledge write that needs typing: create a base,
 * rename a base or document, write a note. The owner remounts it (a fresh
 * `key`) for each opening, so the fields always start from `initialName`.
 */
export function KnowledgeFormSheet({
  visible,
  onClose,
  onDismissed,
  title,
  nameKind,
  namePlaceholder,
  initialName = '',
  body,
  submitLabel,
  busyLabel,
  onSubmit,
  testID,
}: KnowledgeFormSheetProps) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const [name, setName] = useState(initialName);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // Bumped on dismiss so a reply cannot land in a sheet that already closed.
  const requestToken = useRef(0);

  const dismiss = () => {
    requestToken.current += 1;
    setBusy(false);
    onClose();
  };

  const submit = async () => {
    if (busy) {
      return;
    }
    const problem = knowledgeNameProblem(name, nameKind);
    if (problem) {
      haptics.notify('warning');
      setMessage(
        problem === 'tooLong'
          ? strings.knowledge.nameProblem.tooLong(KNOWLEDGE_NAME_MAX[nameKind])
          : strings.knowledge.nameProblem[problem],
      );
      return;
    }
    const token = (requestToken.current += 1);
    setBusy(true);
    setMessage(null);
    const failure = await onSubmit(name.trim(), text);
    if (requestToken.current !== token) {
      return;
    }
    setBusy(false);
    if (failure) {
      haptics.notify('error');
      setMessage(failure);
      return;
    }
    haptics.notify('success');
    dismiss();
  };

  const canSubmit = !busy && name.trim().length > 0;

  return (
    <BottomSheet
      visible={visible}
      onClose={dismiss}
      onDismissed={onDismissed}
      dismissLabel={strings.a11y.closeSheet}
      title={title}
      scroll
      testID={testID}
    >
      <View style={styles.body}>
        <Text style={[styles.label, { color: t.textSecondary }]}>
          {strings.knowledge.nameLabel}
        </Text>
        <TextInput
          {...INPUT_TEXT_METRICS}
          style={[styles.field, continuousCorners, { backgroundColor: t.fill, color: t.textBody }]}
          accessibilityLabel={strings.knowledge.nameLabel}
          placeholder={namePlaceholder}
          placeholderTextColor={t.textPlaceholder}
          selectionColor={t.controlTint}
          value={name}
          onChangeText={value => {
            setName(value.replace(/[\r\n]+/g, ''));
            setMessage(null);
          }}
          editable={!busy}
          autoFocus
          selectTextOnFocus={initialName.length > 0}
          multiline={false}
          numberOfLines={1}
          returnKeyType={body ? 'next' : 'done'}
          submitBehavior={body ? 'submit' : 'blurAndSubmit'}
          onSubmitEditing={body ? undefined : () => void submit()}
          testID={`${testID}-name`}
        />

        {body ? (
          <>
            <Text style={[styles.label, { color: t.textSecondary }]}>{body.label}</Text>
            <TextInput
              style={[
                styles.area,
                body.tall ? styles.areaTall : null,
                continuousCorners,
                { backgroundColor: t.fill, color: t.textBody },
              ]}
              accessibilityLabel={body.label}
              placeholder={body.placeholder}
              placeholderTextColor={t.textPlaceholder}
              selectionColor={t.controlTint}
              value={text}
              onChangeText={setText}
              editable={!busy}
              multiline
              testID={`${testID}-body`}
            />
          </>
        ) : null}

        {message ? (
          <Text
            accessibilityLiveRegion="polite"
            style={[styles.error, { color: t.danger }]}
            testID={`${testID}-error`}
          >
            {message}
          </Text>
        ) : null}

        <PressableScale
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSubmit, busy }}
          disabled={!canSubmit}
          style={[styles.submit, { backgroundColor: t.accent }, !canSubmit ? styles.dim : null]}
          onPress={() => void submit()}
          testID={`${testID}-submit`}
        >
          <Text style={[styles.submitLabel, { color: t.textInverse }]}>
            {busy ? busyLabel : submitLabel}
          </Text>
        </PressableScale>
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: layout.screenMargin,
    paddingBottom: 8,
    gap: 12,
  },
  label: {
    ...typeScale.footnote,
    marginTop: 8,
  },
  field: {
    ...typeScale.body,
    // A set lineHeight clips text and caret in single-line fields.
    lineHeight: undefined,
    borderRadius: radius.card,
    paddingHorizontal: 14,
    paddingVertical: 8,
    minHeight: layout.hitTarget,
    textAlignVertical: 'center',
  },
  area: {
    ...typeScale.body,
    borderRadius: radius.card,
    minHeight: 96,
    paddingHorizontal: 14,
    paddingVertical: 10,
    textAlignVertical: 'top',
  },
  areaTall: {
    minHeight: 180,
  },
  error: {
    ...typeScale.footnote,
  },
  submit: {
    borderRadius: radius.card,
    ...continuousCorners,
    minHeight: layout.hitTarget,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  dim: {
    opacity: 0.4,
  },
  submitLabel: {
    ...typeScale.body,
    fontWeight: '600',
  },
});
