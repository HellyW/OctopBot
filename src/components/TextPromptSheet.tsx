import { type ComponentRef, useRef, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import { BottomSheet } from '@/components/BottomSheet';
import { PressableScale } from '@/components/PressableScale';
import { INPUT_TEXT_METRICS } from '@/platform/font-metrics';
import { continuousCorners, layout, radius, typeScale, useTokens } from '@/theme';

export interface TextPromptProps {
  visible: boolean;
  /** What is being named, e.g. "Rename conversation". */
  title: string;
  /** Optional explanatory line under the title. */
  message?: string;
  /** Text the field starts with each time the prompt opens. */
  defaultValue: string;
  placeholder?: string;
  submitLabel: string;
  cancelLabel: string;
  dismissLabel: string;
  /** Called with the trimmed text; never with an empty string. */
  onSubmit: (value: string) => void;
  onClose: () => void;
  testID?: string;
}

/**
 * One-line text prompt drawn as a bottom sheet: a field, then Cancel and the
 * confirming action. It is the fallback for targets without a system text
 * alert; iOS presents `Alert.prompt` instead (see `platform/text-prompt`).
 */
export function TextPromptSheet({
  visible,
  title,
  message,
  defaultValue,
  placeholder,
  submitLabel,
  cancelLabel,
  dismissLabel,
  onSubmit,
  onClose,
  testID,
}: TextPromptProps) {
  const t = useTokens();
  const [value, setValue] = useState(defaultValue);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const [wasVisible, setWasVisible] = useState(visible);
  // Start from the current value on every open, not from the last edit.
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) {
      setValue(defaultValue);
    }
  }

  const trimmed = value.trim();
  const canSubmit = trimmed.length > 0;
  const submit = () => {
    if (!canSubmit) {
      return;
    }
    onClose();
    onSubmit(trimmed);
  };

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      dismissLabel={dismissLabel}
      title={title}
      subtitle={message}
      // Focus once the modal is on screen: an autoFocus that runs before it is
      // presented draws a caret without taking the keyboard, which then
      // stays with whatever field had it before.
      onShow={() => inputRef.current?.focus()}
      testID={testID}
    >
      <View style={styles.body}>
        <TextInput
          ref={inputRef}
          {...INPUT_TEXT_METRICS}
          style={[styles.field, continuousCorners, { backgroundColor: t.fill, color: t.textBody }]}
          value={value}
          onChangeText={next => setValue(next.replace(/[\r\n]+/g, ' '))}
          placeholder={placeholder}
          placeholderTextColor={t.textPlaceholder}
          selectionColor={t.controlTint}
          accessibilityLabel={title}
          selectTextOnFocus
          multiline={false}
          numberOfLines={1}
          returnKeyType="done"
          submitBehavior="blurAndSubmit"
          onSubmitEditing={submit}
          testID={testID ? `${testID}-input` : undefined}
        />
        <View style={styles.actions}>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={cancelLabel}
            style={[styles.button, { backgroundColor: t.fill }]}
            onPress={onClose}
            testID={testID ? `${testID}-cancel` : undefined}
          >
            <Text style={[styles.buttonLabel, { color: t.textBody }]}>{cancelLabel}</Text>
          </PressableScale>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={submitLabel}
            accessibilityState={{ disabled: !canSubmit }}
            disabled={!canSubmit}
            style={[
              styles.button,
              { backgroundColor: t.accent },
              !canSubmit ? styles.buttonDisabled : null,
            ]}
            onPress={submit}
            testID={testID ? `${testID}-submit` : undefined}
          >
            <Text style={[styles.buttonLabel, styles.submitLabel, { color: t.textInverse }]}>
              {submitLabel}
            </Text>
          </PressableScale>
        </View>
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: layout.screenMargin,
    paddingTop: 4,
    gap: 16,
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
  actions: {
    flexDirection: 'row',
    gap: 12,
  },
  button: {
    flex: 1,
    borderRadius: radius.card,
    ...continuousCorners,
    minHeight: layout.hitTarget,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  buttonDisabled: {
    opacity: 0.4,
  },
  buttonLabel: {
    ...typeScale.body,
  },
  submitLabel: {
    fontWeight: '600',
  },
});
