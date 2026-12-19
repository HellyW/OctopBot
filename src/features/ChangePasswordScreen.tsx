import { useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Eye, EyeOff } from '@/platform/icons';

import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { IconButton } from '@/components/IconButton';
import { PressableScale } from '@/components/PressableScale';
import { FORM_MAX_WIDTH } from '@/core/adaptive-layout';
import {
  checkNewPassword,
  classifyPasswordChangeError,
  type NewPasswordProblem,
  type PasswordChangeFailure,
} from '@/core/auth-errors';
import { useAuth } from '@/features/auth';
import { useI18n } from '@/i18n/I18nProvider';
import type { Dict } from '@/i18n/strings';
import { haptics } from '@/platform/haptics';
import { KeyboardAwareScrollView } from '@/platform/keyboard';
import {
  continuousCorners,
  layout,
  radius,
  typeScale,
  useTokens,
  useReadableGutters,
} from '@/theme';

function problemMessage(
  problem: NewPasswordProblem | PasswordChangeFailure,
  strings: Dict,
): string {
  switch (problem) {
    case 'same_as_old':
      return strings.password.sameAsOld;
    case 'too_short':
      return strings.password.tooShort;
    case 'needs_letter_and_digit':
      return strings.password.needsLetterAndDigit;
    case 'bad_old':
      return strings.password.badOld;
    case 'too_weak':
      return strings.password.tooWeak;
    case 'not_set':
      return strings.password.notSet;
    case 'unknown':
      return strings.password.failed;
  }
}

type PasswordField = 'old' | 'new' | 'confirm';

/** Account password update — pushed from 我的. */
export function ChangePasswordScreen() {
  const tokens = useTokens();
  const { t: strings } = useI18n();
  const { changePassword } = useAuth();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const gutters = useReadableGutters({ maxWidth: FORM_MAX_WIDTH });

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Each field has its own eye, as on sign-in.
  const [shown, setShown] = useState<Record<PasswordField, boolean>>({
    old: false,
    new: false,
    confirm: false,
  });
  const newRef = useRef<ComponentRef<typeof TextInput>>(null);
  const confirmRef = useRef<ComponentRef<typeof TextInput>>(null);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/me');
    }
  };

  // Same field anatomy as the sign-in screen: tinted fill, 1pt border,
  // 52pt minimum so the row grows with Dynamic Type.
  const fieldStyle = [
    styles.field,
    styles.fieldWithIcon,
    {
      color: tokens.textBody,
      backgroundColor: tokens.overlaySubtle,
      borderColor: tokens.borderStrong,
    },
  ];

  const submit = async () => {
    // Validation lands inline under the fields, like sign-in — an alert
    // would interrupt for something the form itself can say (feedback.md).
    // Same rules as the server, so most rejections never need a round trip.
    const problem = checkNewPassword(newPassword, oldPassword);
    if (problem) {
      setError(problemMessage(problem, strings));
      return;
    }
    if (newPassword !== confirm) {
      setError(strings.password.mismatch);
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await changePassword(oldPassword, newPassword);
      haptics.notify('success');
      Alert.alert(strings.password.title, strings.password.success, [
        { text: strings.common.ok, onPress: goBack },
      ]);
    } catch (cause) {
      haptics.notify('error');
      setError(problemMessage(classifyPasswordChangeError(cause), strings));
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = oldPassword.length > 0 && newPassword.length > 0 && confirm.length > 0 && !busy;

  const visibilityToggle = (field: PasswordField) => (
    <View style={styles.fieldIcon}>
      <IconButton
        label={shown[field] ? strings.a11y.hidePassword : strings.a11y.showPassword}
        testID={`password-${field}-toggle`}
        onPress={() => setShown(prev => ({ ...prev, [field]: !prev[field] }))}
      >
        {shown[field] ? (
          <EyeOff width={20} height={20} color={tokens.textTertiary} />
        ) : (
          <Eye width={20} height={20} color={tokens.textTertiary} />
        )}
      </IconButton>
    </View>
  );

  return (
    <View style={[styles.screen, { backgroundColor: tokens.groupedBg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader title={strings.password.title} onBack={goBack} />
        <KeyboardAwareScrollView
          contentContainerStyle={[styles.content, gutters, { paddingBottom: insets.bottom + 24 }]}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={[styles.label, { color: tokens.textTertiary }]}>
            {strings.password.oldPassword}
          </Text>
          <View style={styles.fieldWrap}>
            <TextInput
              value={oldPassword}
              onChangeText={text => {
                setOldPassword(text);
                setError(null);
              }}
              secureTextEntry={!shown.old}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="current-password"
              textContentType="password"
              accessibilityLabel={strings.password.oldPassword}
              testID="password-old"
              autoFocus
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => newRef.current?.focus()}
              style={fieldStyle}
            />
            {visibilityToggle('old')}
          </View>
          <Text style={[styles.label, { color: tokens.textTertiary }]}>
            {strings.password.newPassword}
          </Text>
          <View style={styles.fieldWrap}>
            <TextInput
              ref={newRef}
              value={newPassword}
              onChangeText={text => {
                setNewPassword(text);
                setError(null);
              }}
              secureTextEntry={!shown.new}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="new-password"
              textContentType="newPassword"
              accessibilityLabel={strings.password.newPassword}
              testID="password-new"
              accessibilityHint={strings.password.rule}
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => confirmRef.current?.focus()}
              style={fieldStyle}
            />
            {visibilityToggle('new')}
          </View>
          <Text style={[styles.hint, { color: tokens.textTertiary }]}>{strings.password.rule}</Text>
          <Text style={[styles.label, { color: tokens.textTertiary }]}>
            {strings.password.confirmPassword}
          </Text>
          <View style={styles.fieldWrap}>
            <TextInput
              ref={confirmRef}
              value={confirm}
              onChangeText={text => {
                setConfirm(text);
                setError(null);
              }}
              secureTextEntry={!shown.confirm}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="new-password"
              textContentType="newPassword"
              accessibilityLabel={strings.password.confirmPassword}
              testID="password-confirm"
              returnKeyType="done"
              onSubmitEditing={() => {
                if (canSubmit) {
                  void submit();
                }
              }}
              style={fieldStyle}
            />
            {visibilityToggle('confirm')}
          </View>
          {error ? (
            <Text
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              style={[styles.error, { color: tokens.danger }]}
            >
              {error}
            </Text>
          ) : null}
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={strings.password.submit}
            accessibilityState={{ busy, disabled: !canSubmit }}
            testID="password-submit"
            disabled={!canSubmit}
            dimWhenDisabled={false}
            scaleTo={0.98}
            style={[
              styles.submit,
              // An inactive control reads as inactive by fill, not by
              // fading the accent into an unreadable gray (as on sign-in).
              { backgroundColor: canSubmit ? tokens.accent : tokens.fill },
            ]}
            onPress={() => void submit()}
          >
            {busy ? (
              <ActivityIndicator color={tokens.textSecondary} />
            ) : (
              <Text
                style={[
                  styles.submitLabel,
                  { color: canSubmit ? tokens.textInverse : tokens.textTertiary },
                ]}
              >
                {strings.password.submit}
              </Text>
            )}
          </PressableScale>
        </KeyboardAwareScrollView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safe: { flex: 1 },
  content: {
    paddingHorizontal: layout.screenMargin,
    paddingTop: 8,
    gap: 8,
  },
  label: {
    ...typeScale.footnote,
    marginTop: 12,
  },
  field: {
    ...typeScale.body,
    // A set lineHeight clips the caret in single-line iOS fields.
    lineHeight: undefined,
    minHeight: 52,
    borderWidth: 1,
    borderRadius: radius.input,
    ...continuousCorners,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  fieldWrap: {
    justifyContent: 'center',
  },
  fieldWithIcon: {
    paddingRight: 46,
  },
  fieldIcon: {
    position: 'absolute',
    right: 2,
    top: 0,
    bottom: 0,
    justifyContent: 'center',
  },
  hint: {
    ...typeScale.footnote,
  },
  error: {
    ...typeScale.footnote,
    marginTop: 4,
  },
  submit: {
    marginTop: 24,
    minHeight: layout.hitTarget,
    borderRadius: radius.input,
    ...continuousCorners,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitLabel: {
    ...typeScale.headline,
  },
});
