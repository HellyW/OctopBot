import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Copy, Trash2, Zap } from '@/platform/icons';

import { PressableHighlight } from '@/components/PressableHighlight';
import { PressableScale } from '@/components/PressableScale';
import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { copyText } from '@/platform/clipboard';
import { HttpClient } from '@/core/api/http';
import { OctopApiError } from '@/core/api/errors';
import { classifyHealthFailure, isHealthPayload } from '@/core/api/health-probe';
import {
  clearConnectionEvents,
  formatConnectionEvent,
  logConnection,
  recentConnectionEvents,
  type ConnectionEvent,
} from '@/core/connection-log';
import { useAuth } from '@/features/auth';
import { useI18n } from '@/i18n/I18nProvider';
import { CODE_FONT } from '@/theme/code-font';
import {
  continuousCorners,
  layout,
  radius,
  typeScale,
  useTokens,
  useReadableGutters,
} from '@/theme';

const HEALTH_TIMEOUT_MS = 10_000;

/** Plain outcome of the last manual test, shown next to the button. */
type Verdict = { kind: 'reachable'; ms: number } | { kind: 'unreachable' } | { kind: 'error' };

/**
 * Connection diagnostics: the recent socket/HTTP transitions, newest first,
 * as plain monospace lines the user can copy into a bug report. The log is
 * a bounded in-memory ring (see `core/connection-log.ts`) and never holds
 * message content, tokens or server addresses. A manual health probe gives
 * the user a way to re-run the connection test after fixing network or
 * server problems without signing out.
 */
export function ConnectionDiagnosticsScreen() {
  const tokens = useTokens();
  const { t: strings } = useI18n();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const gutters = useReadableGutters();
  const { baseUrl } = useAuth();
  const [events, setEvents] = useState<readonly ConnectionEvent[]>(() => recentConnectionEvents());
  const [copied, setCopied] = useState(false);
  const [testing, setTesting] = useState(false);
  const [verdict, setVerdict] = useState<Verdict | null>(null);

  // The screen stays mounted while sockets transition — keep the list live.
  useEffect(() => {
    const timer = setInterval(() => setEvents(recentConnectionEvents()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const lines = useMemo(() => [...events].reverse(), [events]);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/settings');
    }
  };

  const copy = useCallback(async () => {
    const text = lines.map(formatConnectionEvent).join('\n');
    if (await copyText(text)) {
      setCopied(true);
    }
  }, [lines]);

  // The same anonymous health check the sign-in screen runs, recorded with
  // its round-trip time so a flaky network shows up as numbers, not vibes.
  // The result is added to the log rather than replacing it: the history
  // before the test is what a bug report needs.
  const testConnection = useCallback(async () => {
    if (!baseUrl || testing) {
      return;
    }
    setTesting(true);
    setVerdict(null);
    const started = Date.now();
    const client = new HttpClient({
      baseUrl,
      getToken: async () => null,
      onTokenRenewed: async () => undefined,
      onUnauthorized: () => undefined,
      timeoutMs: HEALTH_TIMEOUT_MS,
    });
    try {
      const health: unknown = await client.get('/api/health', { anonymous: true });
      const ms = Date.now() - started;
      const ok = isHealthPayload(health);
      logConnection({
        socket: 'http',
        status: ok ? 'ok' : 'error',
        detail: ok ? `GET /api/health · ${ms}ms` : `GET /api/health · not JSON · ${ms}ms`,
      });
      setVerdict(ok ? { kind: 'reachable', ms } : { kind: 'error' });
    } catch (error) {
      const reason = error instanceof OctopApiError ? error.message : String(error);
      logConnection({
        socket: 'http',
        status: 'error',
        detail: `GET /api/health · ${reason} · ${Date.now() - started}ms`,
      });
      setVerdict(
        classifyHealthFailure(error) === 'network' ? { kind: 'unreachable' } : { kind: 'error' },
      );
    } finally {
      setTesting(false);
      setEvents(recentConnectionEvents());
    }
  }, [baseUrl, testing]);

  const canTest = Boolean(baseUrl) && !testing;
  const hasLines = lines.length > 0;
  // Disabled actions read as inactive by ink, like the sign-in buttons.
  const inactiveInk = tokens.textTertiary;
  const verdictText =
    verdict === null
      ? null
      : verdict.kind === 'reachable'
        ? strings.settings.testReachable(verdict.ms)
        : verdict.kind === 'unreachable'
          ? strings.settings.testUnreachable
          : strings.settings.testServerError;

  return (
    <View
      style={[styles.screen, { backgroundColor: tokens.groupedBg }]}
      testID="connection-diagnostics"
    >
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader title={strings.settings.connectionDiagnostics} onBack={goBack} />
        <ScrollView
          contentContainerStyle={[styles.content, gutters, { paddingBottom: insets.bottom + 24 }]}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
        >
          <Text style={[styles.hint, { color: tokens.textSecondary }]}>
            {strings.settings.connectionDiagnosticsHint}
          </Text>
          <View style={styles.actions}>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={strings.settings.testConnection}
              accessibilityState={{ busy: testing, disabled: !canTest }}
              disabled={!canTest}
              onPress={() => void testConnection()}
              style={[
                styles.action,
                { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
              ]}
              testID="diagnostics-test"
            >
              {testing ? (
                <ActivityIndicator size="small" color={tokens.accent} />
              ) : (
                <Zap size={16} color={baseUrl ? tokens.accent : inactiveInk} />
              )}
              <Text
                style={[styles.actionLabel, { color: baseUrl ? tokens.textPrimary : inactiveInk }]}
              >
                {testing ? strings.settings.testingConnection : strings.settings.testConnection}
              </Text>
            </PressableScale>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={strings.settings.copyDiagnostics}
              accessibilityState={{ disabled: !hasLines }}
              disabled={!hasLines}
              onPress={() => void copy()}
              style={[
                styles.action,
                { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
              ]}
              testID="diagnostics-copy"
            >
              <Copy size={16} color={hasLines ? tokens.accent : inactiveInk} />
              <Text
                style={[styles.actionLabel, { color: hasLines ? tokens.textPrimary : inactiveInk }]}
              >
                {copied ? strings.settings.diagnosticsCopied : strings.settings.copyDiagnostics}
              </Text>
            </PressableScale>
            <PressableHighlight
              accessibilityRole="button"
              accessibilityLabel={strings.settings.clearDiagnostics}
              accessibilityState={{ disabled: !hasLines }}
              disabled={!hasLines}
              highlightInset="flush"
              highlightRadius={radius.input}
              onPress={() => {
                clearConnectionEvents();
                setEvents(recentConnectionEvents());
              }}
              style={[
                styles.action,
                { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
              ]}
              testID="diagnostics-clear"
            >
              <Trash2 size={16} color={hasLines ? tokens.textSecondary : inactiveInk} />
              <Text
                style={[
                  styles.actionLabel,
                  { color: hasLines ? tokens.textSecondary : inactiveInk },
                ]}
              >
                {strings.settings.clearDiagnostics}
              </Text>
            </PressableHighlight>
          </View>
          {verdictText ? (
            <Text
              accessibilityLiveRegion="polite"
              testID="diagnostics-verdict"
              style={[
                styles.verdict,
                { color: verdict?.kind === 'reachable' ? tokens.textPrimary : tokens.danger },
              ]}
            >
              {verdictText}
            </Text>
          ) : null}
          {lines.length === 0 ? (
            <Text style={[styles.empty, { color: tokens.textPlaceholder }]}>
              {strings.settings.diagnosticsEmpty}
            </Text>
          ) : (
            <View
              style={[
                styles.log,
                { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
              ]}
            >
              {lines.map((event, index) => (
                <Text
                  key={`${event.t}-${index}`}
                  selectable
                  style={[styles.line, { color: tokens.textBody, fontFamily: CODE_FONT }]}
                >
                  {formatConnectionEvent(event)}
                </Text>
              ))}
            </View>
          )}
        </ScrollView>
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
    gap: 16,
  },
  hint: { ...typeScale.footnote },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: layout.hitTarget,
    paddingHorizontal: 14,
    borderRadius: radius.input,
    borderWidth: StyleSheet.hairlineWidth,
    ...continuousCorners,
  },
  actionLabel: { ...typeScale.subheadline, fontWeight: '500' },
  verdict: { ...typeScale.subheadline, fontWeight: '500' },
  empty: { ...typeScale.footnote, textAlign: 'center', paddingVertical: 24 },
  log: {
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    ...continuousCorners,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
  },
  line: { ...typeScale.caption1 },
});
