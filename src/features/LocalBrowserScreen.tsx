import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { IconButton } from '@/components/IconButton';
import {
  buildVaultFillScript,
  credentialMatchesPage,
  findCredentialForPage,
  hostOfOrigin,
  normalizeBrowserInput,
  normalizeVaultOrigin,
  parseVaultFillMessage,
  type VaultCredential,
} from '@/core/vault';
import { VaultCredentialCard } from '@/features/vault-credential-card';
import { useI18n } from '@/i18n/I18nProvider';
import { biometricAuth } from '@/platform/biometric';
import { ChevronLeft, ChevronRight, KeyRound, Lock, RotateCw, X } from '@/platform/icons';
import {
  LocalBrowser,
  type LocalBrowserHandle,
  type LocalBrowserNavState,
} from '@/platform/local-browser';
import { TOP_EDGES } from '@/platform/screen-header';
import { listVaultCredentials } from '@/platform/vault-store';
import { continuousCorners, radius, typeScale, useTokens } from '@/theme';

const START_URL = 'https://duckduckgo.com/';

/**
 * Phone browser: pages run in a WebView on this device, so logins and
 * cookies stay on the phone. The key button fills a saved credential
 * locally — biometric check first, exact-origin match re-checked
 * against the page's current URL at fill time — or offers the save
 * card when the site has none yet. Nothing here talks to the Octop
 * server; an expert can at most learn that a fill happened.
 */
export function LocalBrowserScreen() {
  const tokens = useTokens();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t: strings } = useI18n();
  const params = useLocalSearchParams<{ url?: string }>();
  const startUrl = normalizeBrowserInput(params.url ?? '') ?? START_URL;

  const browserRef = useRef<LocalBrowserHandle | null>(null);
  const [targetUrl, setTargetUrl] = useState(startUrl);
  const [navigationKey, setNavigationKey] = useState(0);
  const [nav, setNav] = useState<LocalBrowserNavState>({
    url: startUrl,
    title: '',
    canGoBack: false,
    canGoForward: false,
    loading: true,
  });
  const [address, setAddress] = useState(startUrl);
  const [editingAddress, setEditingAddress] = useState(false);
  const [credentials, setCredentials] = useState<VaultCredential[]>([]);
  const [showSaveCard, setShowSaveCard] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const reloadCredentials = useCallback(async () => {
    setCredentials(await listVaultCredentials().catch(() => []));
  }, []);

  useEffect(() => {
    let cancelled = false;
    listVaultCredentials()
      .then(rows => {
        if (!cancelled) setCredentials(rows);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const currentOrigin = normalizeVaultOrigin(nav.url);
  const matched = findCredentialForPage(credentials, nav.url);

  const go = () => {
    const next = normalizeBrowserInput(address);
    if (!next) return;
    setEditingAddress(false);
    setNotice(null);
    setTargetUrl(next);
    setNavigationKey(key => key + 1);
  };

  const fill = async () => {
    if (!matched) {
      setShowSaveCard(true);
      return;
    }
    const available = await biometricAuth.isAvailable();
    if (available) {
      const result = await biometricAuth.authenticate(
        strings.vault.fillPrompt,
        strings.common.cancel,
      );
      if (result !== 'success') return;
    }
    // Re-check against the live URL: a redirect between tap and auth
    // must not inherit the fill.
    if (!credentialMatchesPage(matched, nav.url)) {
      setNotice(strings.vault.fillRefused);
      return;
    }
    browserRef.current?.injectJavaScript(buildVaultFillScript(matched));
  };

  const onMessage = (data: string) => {
    const status = parseVaultFillMessage(data);
    if (!status) return;
    setNotice(
      status === 'filled'
        ? strings.vault.filled
        : status === 'no-form'
          ? strings.vault.fillNoForm
          : status === 'no-username'
            ? strings.vault.fillNoUsername
            : strings.vault.fillFailed,
    );
  };

  return (
    <View style={[styles.screen, { backgroundColor: tokens.bg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <View style={[styles.toolbar, { borderBottomColor: tokens.separator }]}>
          <IconButton
            label={strings.common.close}
            testID="local-browser-close"
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/settings'))}
          >
            <X size={20} color={tokens.textBody} />
          </IconButton>
          <View style={[styles.addressBar, continuousCorners, { backgroundColor: tokens.fill }]}>
            {currentOrigin ? <Lock size={13} color={tokens.textSecondary} /> : null}
            <TextInput
              value={editingAddress ? address : (hostOfOrigin(nav.url) ?? nav.url)}
              onChangeText={setAddress}
              onFocus={() => {
                setAddress(nav.url);
                setEditingAddress(true);
              }}
              onBlur={() => setEditingAddress(false)}
              onSubmitEditing={go}
              placeholder={strings.vault.addressPlaceholder}
              placeholderTextColor={tokens.textTertiary}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
              selectTextOnFocus
              testID="local-browser-address"
              style={[styles.addressInput, { color: tokens.textBody }]}
            />
          </View>
          <IconButton
            label={strings.vault.go}
            testID="local-browser-reload"
            onPress={() => browserRef.current?.reload()}
          >
            <RotateCw size={18} color={tokens.textBody} />
          </IconButton>
        </View>
        <View style={styles.webWrap}>
          <LocalBrowser
            ref={browserRef}
            initialUrl={targetUrl}
            navigationKey={navigationKey}
            onNavState={state => {
              setNav(state);
              if (!editingAddress) {
                setAddress(state.url);
              }
            }}
            onMessage={onMessage}
            onError={() => setNotice(strings.vault.loadFailed)}
          />
          {showSaveCard && currentOrigin ? (
            <View style={[styles.cardOverlay, { paddingBottom: insets.bottom + 12 }]}>
              <VaultCredentialCard
                fixedOrigin={currentOrigin}
                onCancel={() => setShowSaveCard(false)}
                onSaved={() => {
                  setShowSaveCard(false);
                  setNotice(strings.vault.saved);
                  void reloadCredentials();
                }}
              />
            </View>
          ) : null}
        </View>
        {notice ? (
          <Text
            accessibilityLiveRegion="polite"
            style={[styles.notice, { color: tokens.textSecondary, backgroundColor: tokens.fill }]}
          >
            {notice}
          </Text>
        ) : null}
        <View
          style={[
            styles.bottomBar,
            { borderTopColor: tokens.separator, paddingBottom: insets.bottom + 4 },
          ]}
        >
          <IconButton
            label={strings.a11y.back}
            disabled={!nav.canGoBack}
            testID="local-browser-back"
            onPress={() => browserRef.current?.goBack()}
          >
            <ChevronLeft size={22} color={nav.canGoBack ? tokens.textBody : tokens.textTertiary} />
          </IconButton>
          <IconButton
            label={strings.vault.go}
            disabled={!nav.canGoForward}
            testID="local-browser-forward"
            onPress={() => browserRef.current?.goForward()}
          >
            <ChevronRight
              size={22}
              color={nav.canGoForward ? tokens.textBody : tokens.textTertiary}
            />
          </IconButton>
          <Pressable
            accessibilityRole="button"
            onPress={() => void fill()}
            style={[styles.fillButton, continuousCorners, { backgroundColor: tokens.accent }]}
            testID="local-browser-fill"
          >
            <KeyRound size={17} color={tokens.onControl} />
            <Text style={[styles.fillText, { color: tokens.onControl }]}>
              {matched ? strings.vault.fill : strings.vault.saveForSite}
            </Text>
          </Pressable>
        </View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safe: { flex: 1 },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  addressBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: radius.field,
    paddingHorizontal: 10,
    minHeight: 40,
  },
  addressInput: { ...typeScale.subheadline, flex: 1, paddingVertical: 8 },
  webWrap: { flex: 1 },
  cardOverlay: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 0,
  },
  notice: {
    ...typeScale.footnote,
    textAlign: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  bottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingTop: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  fillButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 44,
    borderRadius: radius.field,
    marginLeft: 8,
  },
  fillText: { ...typeScale.callout, fontWeight: '600' },
});
