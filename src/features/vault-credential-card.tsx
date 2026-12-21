import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { validateCredentialInput } from '@/core/vault';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { saveVaultCredential } from '@/platform/vault-store';
import { continuousCorners, radius, typeScale, useTokens } from '@/theme';

/**
 * The "password card": a native form the user types a site credential
 * into. The values go straight to on-device secure storage — they are
 * never put in a chat message, never sent to the server, and the
 * password field is cleared from state as soon as the save lands.
 */
export function VaultCredentialCard({
  fixedOrigin,
  onSaved,
  onCancel,
}: {
  /** When set (saving from the browser), the site is locked to this origin. */
  fixedOrigin?: string;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const tokens = useTokens();
  const { t: strings } = useI18n();
  const [site, setSite] = useState(fixedOrigin ?? '');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const invalid = validateCredentialInput({ origin: site, username, password });
    if (invalid) {
      setError(
        invalid === 'origin'
          ? strings.vault.invalidOrigin
          : invalid === 'username'
            ? strings.vault.invalidUsername
            : strings.vault.invalidPassword,
      );
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await saveVaultCredential({ origin: site, username, password });
      setPassword('');
      if (!saved) {
        setError(strings.vault.saveFailed);
        return;
      }
      haptics.notify('success');
      onSaved();
    } catch {
      setPassword('');
      setError(strings.vault.saveFailed);
    } finally {
      setSaving(false);
    }
  };

  const field = (
    label: string,
    value: string,
    onChangeText: (next: string) => void,
    options: { placeholder?: string; secure?: boolean; editable?: boolean; testID: string },
  ) => (
    <View style={styles.field}>
      <Text style={[styles.label, { color: tokens.textSecondary }]}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={options.placeholder}
        placeholderTextColor={tokens.textTertiary}
        secureTextEntry={options.secure}
        editable={options.editable !== false}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete={options.secure ? 'password' : 'username'}
        testID={options.testID}
        style={[
          styles.input,
          continuousCorners,
          {
            backgroundColor: tokens.fill,
            color: tokens.textBody,
            opacity: options.editable === false ? 0.6 : 1,
          },
        ]}
      />
    </View>
  );

  return (
    <View
      style={[styles.card, continuousCorners, { backgroundColor: tokens.surface }]}
      testID="vault-credential-card"
    >
      <Text style={[styles.title, { color: tokens.textBody }]}>{strings.vault.saveCardTitle}</Text>
      <Text style={[styles.hint, { color: tokens.textSecondary }]}>
        {strings.vault.saveCardHint}
      </Text>
      {field(strings.vault.site, site, setSite, {
        placeholder: strings.vault.sitePlaceholder,
        editable: !fixedOrigin,
        testID: 'vault-site',
      })}
      {field(strings.vault.username, username, setUsername, { testID: 'vault-username' })}
      {field(strings.vault.password, password, setPassword, {
        secure: true,
        testID: 'vault-password',
      })}
      {error ? (
        <Text accessibilityLiveRegion="polite" style={[styles.error, { color: tokens.danger }]}>
          {error}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          onPress={onCancel}
          style={[styles.button, styles.buttonQuiet, continuousCorners]}
          testID="vault-cancel"
        >
          <Text style={[styles.buttonText, { color: tokens.textSecondary }]}>
            {strings.vault.cancel}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={saving}
          onPress={() => void save()}
          style={[
            styles.button,
            continuousCorners,
            { backgroundColor: tokens.accent, opacity: saving ? 0.5 : 1 },
          ]}
          testID="vault-save"
        >
          <Text style={[styles.buttonText, { color: tokens.onControl }]}>{strings.vault.save}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.actionCard, padding: 16, gap: 12 },
  title: { ...typeScale.headline },
  hint: { ...typeScale.footnote },
  field: { gap: 6 },
  label: { ...typeScale.footnote, fontWeight: '600' },
  input: {
    ...typeScale.body,
    borderRadius: radius.field,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  error: { ...typeScale.footnote },
  actions: { flexDirection: 'row', gap: 12, marginTop: 4 },
  button: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.field,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  buttonQuiet: {},
  buttonText: { ...typeScale.callout, fontWeight: '600' },
});
