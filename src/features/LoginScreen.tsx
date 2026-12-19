import { ActivityIndicator, Alert, Image, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';
import { ChevronLeft, Eye, EyeOff } from '@/platform/icons';

import { IconButton } from '@/components/IconButton';
import { PressableHighlight } from '@/components/PressableHighlight';
import { PressableScale } from '@/components/PressableScale';
import { FORM_MAX_WIDTH } from '@/core/adaptive-layout';
import { AuthApi } from '@/core/api/auth';
import type { CaptchaConfig, MfaChallenge } from '@/core/api/types';
import { OctopApiError } from '@/core/api/errors';
import { defaultMfaStep, knownMfaMethods, type MfaStep } from '@/core/auth/mfa';
import { captchaNeedsToken } from '@/core/captcha/widget';
import { classifyHealthFailure, isHealthPayload } from '@/core/api/health-probe';
import { HttpClient } from '@/core/api/http';
import {
  baseUrlCandidates,
  cleartextAckStorageKey,
  firstReachableBaseUrl,
  isCleartext,
  lastUsernameStorageKey,
  serverHost,
} from '@/core/api/urls';
import {
  parseServerList,
  removeServer,
  serializeServerList,
  upsertServer,
  type ServerEntry,
} from '@/core/servers';
import { type SecureStorage } from '@/platform/secure-storage';
import { LoginCaptcha, type LoginCaptchaHandle } from '@/features/LoginCaptcha';
import { LoginFlowError, MfaRequiredError, useAuth } from '@/features/auth';
import { useI18n } from '@/i18n/I18nProvider';
import type { Dict } from '@/i18n/strings';
import { ActionSheet } from '@/platform/action-sheet';
import { haptics } from '@/platform/haptics';
import { INPUT_TEXT_METRICS } from '@/platform/font-metrics';
import { classifyFetchFailure } from '@/platform/network-failure';
import { KeyboardAwareScrollView } from '@/platform/keyboard';
import {
  EASE_OUT,
  continuousCorners,
  layout,
  motion,
  radius,
  typeScale,
  useReadableGutters,
  useTheme,
} from '@/theme';

type Step = 'server' | 'credentials' | 'mfa';

const STEP_ENTER = FadeIn.duration(motion.state).easing(EASE_OUT);

// Ink is baked per theme: dark ink on light backgrounds, white ink on dark.
const BRAND_LOGO = {
  light: require('@/assets/images/logo_horizontal_dark.png'),
  dark: require('@/assets/images/logo_horizontal_white.png'),
} as const;
const BRAND_LOGO_WIDTH = 180;
const BRAND_LOGO_HEIGHT = Math.round((BRAND_LOGO_WIDTH * 289) / 753);

/** Health probe client: no session, no token, no renewal. */
function probeClient(baseUrl: string): HttpClient {
  return new HttpClient({
    baseUrl,
    getToken: () => Promise.resolve(null),
    onTokenRenewed: () => Promise.resolve(),
    onUnauthorized: () => undefined,
  });
}

/** Copy for a failed sign-in; a lockout names the wait when the server does. */
function loginErrorMessage(error: unknown, strings: Dict): string {
  if (!(error instanceof LoginFlowError)) {
    return strings.login.errors.unknown;
  }
  if (error.code === 'locked' && error.minutes !== null) {
    return strings.login.errors.lockedMinutes(error.minutes);
  }
  return strings.login.errors[error.code];
}

/**
 * Sign-in in two steps, matching how a self-hosted server is actually set up:
 *
 * 1. the server address — Next checks the connection before anything else is
 *    asked for, so an unreachable host is diagnosed before a password is typed;
 * 2. username and password — the address is already known and tested, shown
 *    above the fields with a way back to step 1.
 *
 * No marketing copy on either step: the screen says what to enter, what is
 * happening, and what went wrong.
 */
export function LoginScreen({ storage }: { storage?: SecureStorage }) {
  const { tokens, resolvedMode } = useTheme();
  const { t: strings } = useI18n();
  const { login, completeMfa, baseUrl, sessionExpired, clearSessionExpired } = useAuth();
  const reduceMotion = useReducedMotion();
  const gutters = useReadableGutters({ margin: 24, maxWidth: FORM_MAX_WIDTH });
  const usernameRef = useRef<ComponentRef<typeof TextInput>>(null);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);
  const captchaRef = useRef<LoginCaptchaHandle>(null);

  // A known server means the address step is already done.
  const [step, setStep] = useState<Step>(baseUrl ? 'credentials' : 'server');
  const [url, setUrl] = useState(baseUrl ?? '');
  const [history, setHistory] = useState<ServerEntry[]>([]);
  const [recentActions, setRecentActions] = useState<ServerEntry | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [captcha, setCaptcha] = useState<{
    epoch: number;
    url: string;
    config: CaptchaConfig;
  } | null>(null);
  const [captchaErrorEpoch, setCaptchaErrorEpoch] = useState<number | null>(null);
  const [captchaReadyKey, setCaptchaReadyKey] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);
  const [captchaEpoch, setCaptchaEpoch] = useState(0);
  const [mfa, setMfa] = useState<MfaChallenge | null>(null);
  const [mfaStep, setMfaStep] = useState<MfaStep>('totp');
  const [mfaCode, setMfaCode] = useState('');

  const captchaConfig =
    step === 'credentials' && captcha && captcha.epoch === captchaEpoch && captcha.url === url
      ? captcha.config
      : null;
  const captchaKey = captchaConfig
    ? `${url}:${captchaEpoch}:${captchaReset}:${captchaConfig.provider}:${captchaConfig.site_key ?? ''}`
    : '';
  const captchaReady = captchaReadyKey === captchaKey && captchaKey !== '';
  const captchaError =
    step === 'credentials' && captchaErrorEpoch === captchaEpoch && captchaConfig === null;

  const onCaptchaReady = useCallback(
    (ready: boolean) => {
      setCaptchaReadyKey(ready ? captchaKey : null);
    },
    [captchaKey],
  );

  useEffect(() => {
    if (step !== 'credentials') {
      return;
    }
    let cancelled = false;
    const epoch = captchaEpoch;
    const requestUrl = url;
    void new AuthApi(probeClient(requestUrl))
      .captcha()
      .then(config => {
        if (!cancelled) {
          setCaptchaErrorEpoch(null);
          setCaptcha({
            epoch,
            url: requestUrl,
            config: config.provider ? config : { provider: 'slider' },
          });
        }
      })
      .catch((e: unknown) => {
        if (cancelled) {
          return;
        }
        // Older servers have no captcha route; the slider is the default there.
        if (e instanceof OctopApiError && e.status === 404) {
          setCaptchaErrorEpoch(null);
          setCaptcha({ epoch, url: requestUrl, config: { provider: 'slider' } });
          return;
        }
        setCaptchaErrorEpoch(epoch);
      });
    return () => {
      cancelled = true;
    };
  }, [step, url, captchaEpoch]);

  useEffect(() => {
    if (!storage) {
      return;
    }
    let cancelled = false;
    void storage
      .get('servers.history')
      .then(raw => {
        if (!cancelled) {
          setHistory(parseServerList(raw));
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [storage]);

  // The last account that signed in to this server is prefilled, and the
  // password field takes focus; otherwise the username field does. Prefill
  // runs once per server, so coming back from the second-factor step keeps
  // the username the user typed.
  const prefilledUrlRef = useRef<string | null>(null);
  useEffect(() => {
    if (step !== 'credentials') {
      return;
    }
    if (!storage || prefilledUrlRef.current === url) {
      usernameRef.current?.focus();
      return;
    }
    let cancelled = false;
    void storage
      .get(lastUsernameStorageKey(url))
      .catch(() => null)
      .then(stored => {
        if (cancelled) {
          return;
        }
        prefilledUrlRef.current = url;
        if (stored) {
          setUsername(stored);
          passwordRef.current?.focus();
        } else {
          usernameRef.current?.focus();
        }
      });
    return () => {
      cancelled = true;
    };
  }, [step, url, storage]);

  const rememberUsername = (name: string) => {
    if (!storage || !name) {
      return;
    }
    void storage.set(lastUsernameStorageKey(url), name).catch(() => undefined);
  };

  const rememberServer = (base: string) => {
    if (!storage) {
      return;
    }
    void storage
      .get('servers.history')
      .then(raw => {
        const list = upsertServer(parseServerList(raw), base);
        setHistory(list);
        return storage.set('servers.history', serializeServerList(list));
      })
      .catch(() => undefined);
  };

  const forgetServer = (targetUrl: string) => {
    haptics.impact();
    setHistory(prev => removeServer(prev, targetUrl));
    if (!storage) {
      return;
    }
    void storage
      .get('servers.history')
      .then(raw => {
        const list = removeServer(parseServerList(raw), targetUrl);
        setHistory(list);
        return storage.set('servers.history', serializeServerList(list));
      })
      .catch(() => undefined);
  };

  /**
   * Step 1: normalize, probe the server, then move on. Without a typed scheme
   * https is tried first and plain http only when https cannot connect; an
   * http result goes through the cleartext warning before credentials are sent.
   */
  const next = async (raw: string = url) => {
    if (checking) {
      return;
    }
    setError(null);
    let candidates: string[];
    try {
      candidates = baseUrlCandidates(raw.trim());
    } catch {
      setError(strings.login.errors.invalid_url);
      return;
    }
    setChecking(true);
    try {
      let healthBody: unknown;
      const base = await firstReachableBaseUrl(candidates, async candidate => {
        healthBody = await new AuthApi(probeClient(candidate)).health();
        return healthBody;
      });
      // Something answered, but not with Octop's JSON (a router page, a
      // captive portal, another web app on that port).
      if (!isHealthPayload(healthBody)) {
        haptics.notify('error');
        setError(strings.login.notOctop(serverHost(base)));
        return;
      }
      haptics.notify('success');
      setUrl(base);
      rememberServer(base);
      if (sessionExpired) {
        clearSessionExpired();
      }
      setStep('credentials');
    } catch (e) {
      haptics.notify('error');
      const kind = classifyHealthFailure(e);
      if (kind === 'network') {
        // A browser reports CORS and a dead host the same way; ask the
        // platform which one it is so the copy can name the actual problem.
        const failure = await classifyFetchFailure(`${candidates[0]}/api/health`);
        setError(strings.login.errors[failure]);
      } else if (kind === 'not_octop') {
        // The host answered, so the spelling is fine — the port or path is not.
        setError(strings.login.notOctop(serverHost(candidates[0])));
      } else if (kind === 'server_error' || (e instanceof OctopApiError && e.status >= 500)) {
        setError(strings.login.errors.unavailable);
      } else {
        setError(strings.login.errors.invalid_url);
      }
    } finally {
      setChecking(false);
    }
  };

  const submit = () => {
    if (busy || !captchaConfig || !captchaReady) {
      return;
    }
    setError(null);
    const user = username.trim();
    const run = () => {
      setBusy(true);
      void (async () => {
        try {
          const captchaResult = await captchaRef.current?.getToken();
          if (captchaResult?.dismissed) {
            return;
          }
          const token = captchaResult?.token;
          if (captchaConfig && captchaNeedsToken(captchaConfig.provider) && !token) {
            haptics.notify('error');
            setError(strings.login.errors.captcha_failed);
            setCaptchaReset(key => key + 1);
            return;
          }
          await login(url, user, password, token);
          rememberUsername(user);
          haptics.notify('success');
        } catch (e: unknown) {
          if (e instanceof MfaRequiredError) {
            setMfa(e.challenge);
            setMfaStep(defaultMfaStep(e.challenge.methods));
            setMfaCode('');
            setError(null);
            setCaptchaReset(key => key + 1);
            setStep('mfa');
            return;
          }
          haptics.notify('error');
          if (
            e instanceof LoginFlowError &&
            (e.code === 'captcha_failed' || e.code === 'captcha' || e.code === 'bad_credentials')
          ) {
            setCaptchaReset(key => key + 1);
          }
          setError(loginErrorMessage(e, strings));
        } finally {
          setBusy(false);
        }
      })();
    };
    if (!isCleartext(url)) {
      run();
      return;
    }
    // Cleartext sends credentials unencrypted — a warning, so an alert is right.
    setBusy(true);
    void (async () => {
      const key = cleartextAckStorageKey(url);
      let acknowledged = false;
      if (storage) {
        try {
          acknowledged = (await storage.get(key)) === '1';
        } catch {
          acknowledged = false;
        }
      }
      if (acknowledged) {
        run();
        return;
      }
      setBusy(false);
      Alert.alert(strings.login.cleartextTitle, strings.login.cleartextMessage, [
        { text: strings.login.cancel, style: 'cancel' },
        {
          text: strings.login.cleartextContinue,
          onPress: () => {
            void (async () => {
              if (storage) {
                try {
                  await storage.set(key, '1');
                } catch {
                  // Persistence failure must not block the explicit continue.
                }
              }
              run();
            })();
          },
        },
      ]);
    })();
  };

  const backToServer = () => {
    if (busy) {
      return;
    }
    setError(null);
    setPassword('');
    setMfa(null);
    setStep('server');
  };

  const backToCredentials = () => {
    if (busy) {
      return;
    }
    setError(null);
    setMfa(null);
    setMfaCode('');
    setStep('credentials');
  };

  const submitMfa = () => {
    if (busy || !mfa || mfaStep === 'passkey' || !mfaCode.trim()) {
      return;
    }
    setError(null);
    setBusy(true);
    const method = mfaStep === 'recovery' ? 'recovery' : 'totp';
    void completeMfa(url, mfa.mfa_token, method, mfaCode.trim())
      .then(() => {
        rememberUsername(username.trim());
        haptics.notify('success');
      })
      .catch((e: unknown) => {
        haptics.notify('error');
        setError(
          e instanceof LoginFlowError ? strings.login.errors[e.code] : strings.login.errors.unknown,
        );
      })
      .finally(() => setBusy(false));
  };

  const canSignIn = Boolean(username.trim() && password && captchaConfig && captchaReady && !busy);
  const mfaMethods = mfa ? knownMfaMethods(mfa.methods) : [];

  const displayError = error ?? (sessionExpired ? strings.login.errors.session_expired : null);
  const stepEntering = reduceMotion ? undefined : STEP_ENTER;

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: tokens.bg }}>
      <KeyboardAwareScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[styles.content, gutters]}
        keyboardShouldPersistTaps="handled"
        bottomOffset={24}
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
      >
        <View
          accessible
          accessibilityRole="header"
          accessibilityLabel={strings.appName}
          style={styles.brand}
        >
          <Image source={BRAND_LOGO[resolvedMode]} style={styles.brandLogo} resizeMode="contain" />
        </View>

        {step === 'mfa' && mfa ? (
          <Animated.View key="mfa" entering={stepEntering} style={styles.form}>
            <View style={styles.stepHead}>
              <IconButton
                label={strings.login.mfaBack}
                testID="login-mfa-back"
                onPress={backToCredentials}
              >
                <ChevronLeft size={26} color={tokens.textBody} />
              </IconButton>
              <Text style={[styles.serverValue, { color: tokens.textSecondary }]} numberOfLines={1}>
                {mfa.user_hint || url}
              </Text>
            </View>
            <Text
              accessibilityRole="header"
              style={[styles.title, styles.titleInset, { color: tokens.textPrimary }]}
            >
              {strings.login.mfaTitle}
            </Text>
            <Text style={[styles.subtitle, { color: tokens.textSecondary }]}>
              {mfaStep === 'passkey'
                ? strings.login.mfaHintPasskey
                : mfaStep === 'recovery'
                  ? strings.login.mfaHintRecovery
                  : strings.login.mfaHintTotp}
            </Text>
            {mfaStep === 'passkey' ? (
              <Text style={[typeScale.subheadline, { color: tokens.textSecondary }]}>
                {strings.login.mfaPasskeyUnavailable}
              </Text>
            ) : (
              <>
                <Text style={[styles.label, { color: tokens.textSecondary }]}>
                  {mfaStep === 'recovery' ? strings.login.mfaRecovery : strings.login.mfaCode}
                </Text>
                <TextInput
                  {...INPUT_TEXT_METRICS}
                  value={mfaCode}
                  onChangeText={setMfaCode}
                  testID="login-mfa-code"
                  accessibilityLabel={
                    mfaStep === 'recovery' ? strings.login.mfaRecovery : strings.login.mfaCode
                  }
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoFocus
                  keyboardType={mfaStep === 'totp' ? 'number-pad' : 'default'}
                  autoComplete={mfaStep === 'totp' ? 'one-time-code' : 'off'}
                  textContentType={mfaStep === 'totp' ? 'oneTimeCode' : 'none'}
                  returnKeyType="go"
                  onSubmitEditing={submitMfa}
                  selectionColor={tokens.controlTint}
                  style={[
                    styles.field,
                    {
                      backgroundColor: tokens.overlaySubtle,
                      borderColor: tokens.borderStrong,
                      color: tokens.textBody,
                    },
                  ]}
                />
                <PressableScale
                  accessibilityRole="button"
                  accessibilityLabel={busy ? strings.login.mfaVerifying : strings.login.mfaVerify}
                  accessibilityState={{ busy, disabled: busy || !mfaCode.trim() }}
                  testID="login-mfa-submit"
                  disabled={busy || !mfaCode.trim()}
                  dimWhenDisabled={false}
                  onPress={submitMfa}
                  style={[
                    styles.primary,
                    {
                      backgroundColor: !mfaCode.trim() || busy ? tokens.fill : tokens.accent,
                    },
                  ]}
                >
                  {busy ? <ActivityIndicator size="small" color={tokens.textSecondary} /> : null}
                  <Text
                    style={[
                      styles.primaryText,
                      {
                        color: !mfaCode.trim() || busy ? tokens.textTertiary : tokens.textInverse,
                      },
                    ]}
                  >
                    {busy ? strings.login.mfaVerifying : strings.login.mfaVerify}
                  </Text>
                </PressableScale>
              </>
            )}
            {displayError ? (
              <Text
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
                style={[styles.error, { color: tokens.danger }]}
              >
                {displayError}
              </Text>
            ) : null}
            {mfaMethods.includes('totp') && mfaStep !== 'totp' ? (
              <PressableScale
                accessibilityRole="button"
                accessibilityLabel={strings.login.mfaUseTotp}
                scaleTo={1}
                dimTo={0.6}
                onPress={() => {
                  setMfaStep('totp');
                  setMfaCode('');
                  setError(null);
                }}
                style={styles.secondary}
              >
                <Text style={[styles.secondaryText, { color: tokens.accent }]}>
                  {strings.login.mfaUseTotp}
                </Text>
              </PressableScale>
            ) : null}
            {mfaMethods.includes('recovery') && mfaStep !== 'recovery' ? (
              <PressableScale
                accessibilityRole="button"
                accessibilityLabel={strings.login.mfaUseRecovery}
                scaleTo={1}
                dimTo={0.6}
                onPress={() => {
                  setMfaStep('recovery');
                  setMfaCode('');
                  setError(null);
                }}
                style={styles.secondary}
              >
                <Text style={[styles.secondaryText, { color: tokens.accent }]}>
                  {strings.login.mfaUseRecovery}
                </Text>
              </PressableScale>
            ) : null}
            {mfaMethods.includes('webauthn') && mfaStep !== 'passkey' ? (
              <PressableScale
                accessibilityRole="button"
                accessibilityLabel={strings.login.mfaUsePasskey}
                scaleTo={1}
                dimTo={0.6}
                onPress={() => {
                  setMfaStep('passkey');
                  setMfaCode('');
                  setError(null);
                }}
                style={styles.secondary}
              >
                <Text style={[styles.secondaryText, { color: tokens.accent }]}>
                  {strings.login.mfaUsePasskey}
                </Text>
              </PressableScale>
            ) : null}
          </Animated.View>
        ) : step === 'server' ? (
          <Animated.View key="server" entering={stepEntering} style={styles.form}>
            <Text accessibilityRole="header" style={[styles.title, { color: tokens.textPrimary }]}>
              {strings.login.serverTitle}
            </Text>
            <Text style={[styles.subtitle, { color: tokens.textSecondary }]}>
              {strings.login.serverSubtitle}
            </Text>

            <TextInput
              {...INPUT_TEXT_METRICS}
              value={url}
              onChangeText={text => {
                setUrl(text);
                setError(null);
              }}
              testID="login-url"
              accessibilityLabel={strings.login.serverUrl}
              placeholder={strings.login.serverPlaceholder}
              placeholderTextColor={tokens.textPlaceholder}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              autoComplete="url"
              textContentType="URL"
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => void next()}
              autoFocus
              selectionColor={tokens.controlTint}
              style={[
                styles.field,
                {
                  backgroundColor: tokens.overlaySubtle,
                  borderColor: url.trim() ? tokens.borderStrong : tokens.borderSubtle,
                  color: tokens.textBody,
                },
              ]}
            />

            {/* Directly under the field so the keyboard never covers it. */}
            {displayError ? (
              <Text
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
                style={[styles.error, { color: tokens.danger }]}
              >
                {displayError}
              </Text>
            ) : null}

            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={checking ? strings.login.checking : strings.login.next}
              accessibilityState={{ busy: checking, disabled: !url.trim() || checking }}
              testID="login-next"
              disabled={!url.trim() || checking}
              dimWhenDisabled={false}
              onPress={() => void next()}
              style={[
                styles.primary,
                {
                  // An inactive control reads as inactive by fill, not by
                  // fading the accent into an unreadable gray.
                  backgroundColor: !url.trim() || checking ? tokens.fill : tokens.accent,
                },
              ]}
            >
              {checking ? <ActivityIndicator size="small" color={tokens.textSecondary} /> : null}
              <Text
                style={[
                  styles.primaryText,
                  { color: !url.trim() || checking ? tokens.textTertiary : tokens.textInverse },
                ]}
              >
                {checking ? strings.login.checking : strings.login.next}
              </Text>
            </PressableScale>

            {history.length > 0 ? (
              <View style={styles.recent}>
                <Text style={[styles.sectionLabel, { color: tokens.textTertiary }]}>
                  {strings.login.recent}
                </Text>
                <View
                  style={[
                    styles.recentCard,
                    continuousCorners,
                    { backgroundColor: tokens.surface },
                  ]}
                >
                  {history.slice(0, 3).map((entry, index, list) => (
                    <PressableHighlight
                      key={entry.url}
                      accessibilityRole="button"
                      accessibilityLabel={entry.label ?? entry.url}
                      accessibilityHint={strings.login.recentActionsHint}
                      testID={`login-recent-${index}`}
                      highlightInset="inset"
                      highlightRadius={radius.field}
                      onPress={() => {
                        setUrl(entry.url);
                        setError(null);
                        void next(entry.url);
                      }}
                      onLongPress={() => {
                        haptics.impact('medium');
                        setRecentActions(entry);
                      }}
                      style={[
                        styles.recentRow,
                        index < list.length - 1
                          ? { borderBottomWidth: StyleSheet.hairlineWidth }
                          : null,
                        index < list.length - 1 ? { borderBottomColor: tokens.separator } : null,
                      ]}
                    >
                      <Text
                        style={[styles.recentLabel, { color: tokens.textBody }]}
                        numberOfLines={1}
                      >
                        {entry.label ?? entry.url}
                      </Text>
                      {entry.label ? (
                        <Text
                          style={[styles.recentUrl, { color: tokens.textTertiary }]}
                          numberOfLines={1}
                          ellipsizeMode="middle"
                        >
                          {entry.url}
                        </Text>
                      ) : null}
                    </PressableHighlight>
                  ))}
                </View>
              </View>
            ) : null}
          </Animated.View>
        ) : (
          <Animated.View key="credentials" entering={stepEntering} style={styles.form}>
            <View style={styles.stepHead}>
              <IconButton label={strings.login.back} testID="login-back" onPress={backToServer}>
                <ChevronLeft size={26} color={tokens.textBody} />
              </IconButton>
              <Text style={[styles.serverValue, { color: tokens.textSecondary }]} numberOfLines={1}>
                {url}
              </Text>
            </View>

            <Text
              accessibilityRole="header"
              style={[styles.title, styles.titleInset, { color: tokens.textPrimary }]}
            >
              {strings.login.credentialsTitle}
            </Text>
            <Text style={[styles.subtitle, { color: tokens.textSecondary }]}>
              {strings.login.credentialsSubtitle}
            </Text>

            <Text style={[styles.label, { color: tokens.textSecondary }]}>
              {strings.login.username}
            </Text>
            <TextInput
              {...INPUT_TEXT_METRICS}
              ref={usernameRef}
              value={username}
              onChangeText={setUsername}
              testID="login-username"
              accessibilityLabel={strings.login.username}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="username"
              textContentType="username"
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => passwordRef.current?.focus()}
              selectionColor={tokens.controlTint}
              style={[
                styles.field,
                {
                  backgroundColor: tokens.overlaySubtle,
                  borderColor: tokens.borderStrong,
                  color: tokens.textBody,
                },
              ]}
            />

            <Text style={[styles.label, { color: tokens.textSecondary }]}>
              {strings.login.password}
            </Text>
            <View style={styles.fieldWrap}>
              <TextInput
                {...INPUT_TEXT_METRICS}
                ref={passwordRef}
                value={password}
                onChangeText={setPassword}
                testID="login-password"
                accessibilityLabel={strings.login.password}
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="current-password"
                textContentType="password"
                returnKeyType="go"
                onSubmitEditing={submit}
                selectionColor={tokens.controlTint}
                style={[
                  styles.field,
                  styles.fieldWithIcon,
                  {
                    backgroundColor: tokens.overlaySubtle,
                    borderColor: tokens.borderStrong,
                    color: tokens.textBody,
                  },
                ]}
              />
              <View style={styles.fieldIcon}>
                <IconButton
                  label={showPassword ? strings.a11y.hidePassword : strings.a11y.showPassword}
                  testID="login-toggle-password"
                  onPress={() => setShowPassword(v => !v)}
                >
                  {showPassword ? (
                    <EyeOff width={20} height={20} color={tokens.textTertiary} />
                  ) : (
                    <Eye width={20} height={20} color={tokens.textTertiary} />
                  )}
                </IconButton>
              </View>
            </View>

            {captchaConfig ? (
              <LoginCaptcha
                key={captchaKey}
                ref={captchaRef}
                config={captchaConfig}
                baseUrl={url}
                onReadyChange={onCaptchaReady}
              />
            ) : captchaError ? (
              <View>
                <Text accessibilityRole="alert" style={[styles.error, { color: tokens.danger }]}>
                  {strings.login.captchaLoadFailed}
                </Text>
                <PressableScale
                  accessibilityRole="button"
                  accessibilityLabel={strings.login.captchaRetry}
                  testID="login-captcha-retry"
                  scaleTo={1}
                  dimTo={0.6}
                  onPress={() => setCaptchaEpoch(epoch => epoch + 1)}
                  style={styles.secondary}
                >
                  <Text style={[styles.secondaryText, { color: tokens.accent }]}>
                    {strings.login.captchaRetry}
                  </Text>
                </PressableScale>
              </View>
            ) : (
              <Text style={[typeScale.footnote, { color: tokens.textTertiary }]}>
                {strings.login.captchaLoading}
              </Text>
            )}

            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={busy ? strings.login.signingIn : strings.login.signIn}
              accessibilityState={{ busy, disabled: !canSignIn }}
              testID="login-submit"
              disabled={!canSignIn}
              dimWhenDisabled={false}
              onPress={submit}
              style={[styles.primary, { backgroundColor: canSignIn ? tokens.accent : tokens.fill }]}
            >
              {busy ? (
                <ActivityIndicator
                  size="small"
                  color={canSignIn ? tokens.textInverse : tokens.textSecondary}
                />
              ) : null}
              <Text
                style={[
                  styles.primaryText,
                  { color: canSignIn ? tokens.textInverse : tokens.textTertiary },
                ]}
              >
                {busy ? strings.login.signingIn : strings.login.signIn}
              </Text>
            </PressableScale>

            {displayError ? (
              <Text
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
                style={[styles.error, { color: tokens.danger }]}
              >
                {displayError}
              </Text>
            ) : null}

            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={strings.login.changeServer}
              testID="login-change-server"
              scaleTo={1}
              dimTo={0.6}
              onPress={backToServer}
              style={styles.secondary}
            >
              <Text style={[styles.secondaryText, { color: tokens.accent }]}>
                {strings.login.changeServer}
              </Text>
            </PressableScale>
          </Animated.View>
        )}
      </KeyboardAwareScrollView>

      <ActionSheet
        visible={recentActions !== null}
        title={recentActions ? (recentActions.label ?? recentActions.url) : ''}
        items={[
          {
            label: strings.login.removeRecent,
            destructive: true,
            onPress: () => {
              if (recentActions) {
                forgetServer(recentActions.url);
              }
            },
          },
        ]}
        cancelLabel={strings.login.cancel}
        dismissLabel={strings.a11y.closeSheet}
        onClose={() => setRecentActions(null)}
        testID="login-recent-actions"
      />
    </SafeAreaView>
  );
}

const FIELD_HEIGHT = layout.hitTarget;
const PRIMARY_HEIGHT = 46;

const styles = StyleSheet.create({
  content: {
    flexGrow: 1,
    paddingHorizontal: 24,
    paddingTop: 64,
    paddingBottom: 24,
  },
  brand: {
    alignItems: 'center',
    alignSelf: 'center',
  },
  brandLogo: {
    width: BRAND_LOGO_WIDTH,
    height: BRAND_LOGO_HEIGHT,
  },
  form: {
    marginTop: 40,
    gap: 12,
  },
  title: {
    ...typeScale.title2,
    marginBottom: 8,
  },
  subtitle: {
    ...typeScale.subheadline,
    marginBottom: 8,
  },
  titleInset: {
    marginLeft: 0,
    marginTop: 8,
  },
  stepHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginLeft: -10,
  },
  serverValue: {
    ...typeScale.footnote,
    flexShrink: 1,
  },
  label: {
    ...typeScale.footnote,
    fontWeight: '500',
  },
  field: {
    // minHeight, not height: the field grows with Dynamic Type.
    minHeight: FIELD_HEIGHT,
    borderRadius: radius.input,
    ...continuousCorners,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 8,
    ...typeScale.body,
    // A set lineHeight clips the caret in single-line iOS fields.
    lineHeight: undefined,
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
  primary: {
    flexDirection: 'row',
    gap: 8,
    minHeight: PRIMARY_HEIGHT,
    borderRadius: radius.input,
    ...continuousCorners,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  primaryText: {
    ...typeScale.headline,
  },
  secondary: {
    alignSelf: 'center',
    minHeight: layout.hitTarget,
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  secondaryText: {
    ...typeScale.subheadline,
    fontWeight: '500',
  },
  error: {
    ...typeScale.footnote,
  },
  recent: {
    marginTop: 16,
    gap: 6,
  },
  sectionLabel: {
    ...typeScale.footnote,
  },
  recentCard: {
    borderRadius: radius.card,
    overflow: 'hidden',
  },
  recentRow: {
    minHeight: layout.rowMinHeight,
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 2,
  },
  recentLabel: {
    ...typeScale.body,
  },
  recentUrl: {
    ...typeScale.caption1,
  },
});
