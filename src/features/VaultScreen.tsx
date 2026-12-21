import { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';

import { SettingsRow, SettingsSection } from '@/components/Settings';
import { summarizeCredential, type VaultCredentialSummary } from '@/core/vault';
import { SettingsPage } from '@/features/settings-shared';
import { VaultCredentialCard } from '@/features/vault-credential-card';
import { useI18n } from '@/i18n/I18nProvider';
import { biometricAuth } from '@/platform/biometric';
import { Globe, KeyRound, Lock } from '@/platform/icons';
import { deleteVaultCredential, listVaultCredentials } from '@/platform/vault-store';
import { continuousCorners, radius, typeScale, useTokens } from '@/theme';

/**
 * Password vault: credentials saved on this phone only. The list shows
 * site + username, never a password; viewing the list asks for
 * biometrics when the device has them. Tapping an entry opens the site
 * in the phone browser, where fill happens locally after another
 * biometric check.
 */
export function VaultScreen() {
  const tokens = useTokens();
  const router = useRouter();
  const { t: strings } = useI18n();
  const [unlocked, setUnlocked] = useState(false);
  // null = first list read still in flight; the empty state must not
  // flash before it lands and tell the reader their vault is empty.
  const [summaries, setSummaries] = useState<VaultCredentialSummary[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const credentials = await listVaultCredentials().catch(() => []);
    setSummaries(credentials.map(summarizeCredential));
  }, []);

  const unlock = useCallback(async () => {
    const available = await biometricAuth.isAvailable();
    if (!available) {
      setUnlocked(true);
      return;
    }
    const result = await biometricAuth.authenticate(
      strings.vault.unlockPrompt,
      strings.common.cancel,
    );
    if (result === 'success' || result === 'unavailable') {
      setUnlocked(true);
    }
  }, [strings]);

  useEffect(() => {
    let cancelled = false;
    biometricAuth
      .isAvailable()
      .then(async available => {
        if (!available) return 'unavailable' as const;
        return biometricAuth.authenticate(strings.vault.unlockPrompt, strings.common.cancel);
      })
      .then(result => {
        if (!cancelled && (result === 'success' || result === 'unavailable')) {
          setUnlocked(true);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // Mount-only: the unlock prompt fires once on entry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!unlocked) return;
    let cancelled = false;
    listVaultCredentials()
      .then(rows => {
        if (!cancelled) setSummaries(rows.map(summarizeCredential));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [unlocked]);

  const confirmDelete = (summary: VaultCredentialSummary) => {
    Alert.alert(strings.vault.deleteTitle, strings.vault.deleteMessage, [
      { text: strings.common.cancel, style: 'cancel' },
      {
        text: strings.vault.delete,
        style: 'destructive',
        onPress: () => {
          void deleteVaultCredential(summary.id)
            .then(reload)
            .catch(() => undefined);
        },
      },
    ]);
  };

  return (
    <SettingsPage title={strings.vault.title}>
      <Text style={[styles.intro, { color: tokens.textSecondary }]}>{strings.vault.intro}</Text>
      {!unlocked ? (
        <View style={[styles.locked, continuousCorners, { backgroundColor: tokens.surface }]}>
          <Lock size={28} color={tokens.textSecondary} />
          <Text style={[styles.lockedText, { color: tokens.textBody }]}>
            {strings.vault.locked}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => void unlock()}
            style={[styles.unlockButton, continuousCorners, { backgroundColor: tokens.accent }]}
            testID="vault-unlock"
          >
            <Text style={[styles.unlockText, { color: tokens.onControl }]}>
              {strings.vault.unlock}
            </Text>
          </Pressable>
        </View>
      ) : (
        <>
          <SettingsSection>
            <SettingsRow
              title={strings.vault.localBrowser}
              leading={<Globe size={20} color={tokens.accent} />}
              disclosure
              testID="vault-open-browser"
              onPress={() => router.push('/local-browser')}
            />
            <SettingsRow
              title={strings.vault.add}
              leading={<KeyRound size={20} color={tokens.accent} />}
              disclosure
              last
              testID="vault-add"
              onPress={() => setAdding(true)}
            />
          </SettingsSection>
          {adding ? (
            <VaultCredentialCard
              onCancel={() => setAdding(false)}
              onSaved={() => {
                setAdding(false);
                setNotice(strings.vault.saved);
                void reload();
              }}
            />
          ) : null}
          {notice ? (
            <Text
              accessibilityLiveRegion="polite"
              style={[styles.notice, { color: tokens.accent }]}
            >
              {notice}
            </Text>
          ) : null}
          {summaries === null ? null : summaries.length === 0 && !adding ? (
            <View style={styles.empty}>
              <Text style={[styles.emptyTitle, { color: tokens.textBody }]}>
                {strings.vault.empty}
              </Text>
              <Text style={[styles.emptyHint, { color: tokens.textSecondary }]}>
                {strings.vault.emptyHint}
              </Text>
            </View>
          ) : (
            <SettingsSection>
              {summaries.map((summary, index) => (
                <SettingsRow
                  key={summary.id}
                  title={summary.host}
                  value={summary.username}
                  disclosure
                  last={index === summaries.length - 1}
                  testID={`vault-entry-${summary.id}`}
                  onPress={() =>
                    router.push({
                      pathname: '/local-browser',
                      params: { url: summary.origin },
                    })
                  }
                />
              ))}
            </SettingsSection>
          )}
          {(summaries ?? []).map(summary => (
            <Pressable
              key={`delete-${summary.id}`}
              accessibilityRole="button"
              accessibilityLabel={`${strings.vault.delete} ${summary.host}`}
              onPress={() => confirmDelete(summary)}
              style={styles.deleteRow}
              testID={`vault-delete-${summary.id}`}
            >
              <Text style={[styles.deleteText, { color: tokens.danger }]}>
                {strings.vault.delete} · {summary.host}
              </Text>
            </Pressable>
          ))}
        </>
      )}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  intro: { ...typeScale.footnote, marginBottom: 16 },
  locked: {
    borderRadius: radius.actionCard,
    padding: 24,
    alignItems: 'center',
    gap: 12,
  },
  lockedText: { ...typeScale.headline },
  unlockButton: {
    minHeight: 44,
    borderRadius: radius.field,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  unlockText: { ...typeScale.callout, fontWeight: '600' },
  notice: { ...typeScale.footnote, marginBottom: 12 },
  empty: { alignItems: 'center', gap: 6, paddingVertical: 32 },
  emptyTitle: { ...typeScale.headline },
  emptyHint: { ...typeScale.footnote, textAlign: 'center' },
  deleteRow: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  deleteText: { ...typeScale.subheadline },
});
