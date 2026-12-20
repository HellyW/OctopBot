import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import {
  Activity,
  Bell,
  CalendarDays,
  ChevronRight,
  Clipboard,
  HeartPulse,
  Image as ImageIcon,
  ListChecks,
  MapPin,
  MessageSquare,
  Phone,
  Users,
  type LucideIcon,
} from '@/platform/icons';

import { PressableHighlight } from '@/components/PressableHighlight';
import { PressableScale } from '@/components/PressableScale';
import { localDeviceProtocolEnabled, serverDevicePresenceSeen } from '@/core/device-protocol';
import { formatDeviceToolCall } from '@/core/device-tool-summary';
import { consentedDeviceTools, dispatchDeviceTool } from '@/core/device-tools';
import { useCalendarSync } from '@/features/calendar-sync-context';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { openAppSettings } from '@/platform/linking';
import { useTabBarFootprint } from '@/platform/tab-bar';
import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { buildDeviceTools } from '@/platform/device-tools';
import { telephony } from '@/platform/telephony';
import { recordDeviceCall, useLastDeviceCall } from '@/store/device-call-log-store';
import { useDeviceToolsStore } from '@/store/device-tools-store';
import { useSessionSocketStore } from '@/store/session-socket-store';
import {
  continuousCorners,
  layout,
  radius,
  typeScale,
  useTokens,
  useReadableGutters,
} from '@/theme';

/**
 * Connect apps — per-capability consent for the device tools this phone
 * advertises to the user's experts (from any client). Nothing is synced or
 * uploaded: reads happen on demand, writes/actions confirm in conversation,
 * and dial/compose hand off to the OS. The switch is the consent gate; the
 * OS permission is recovered in Settings when denied.
 */
interface ConsentCardProps {
  icon: LucideIcon;
  name: string;
  scope: string;
  value: boolean;
  onToggle: (next: boolean) => void;
  deniedLabel?: string;
  testID: string;
}

/** One capability card: icon, name, scope, consent switch, denied recovery. */
function ConsentCard({
  icon: Icon,
  name,
  scope,
  value,
  onToggle,
  deniedLabel,
  testID,
}: ConsentCardProps) {
  const tokens = useTokens();
  return (
    <View
      style={[styles.card, { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle }]}
      testID={`${testID}-card`}
    >
      <View style={styles.cardHeader}>
        <View style={[styles.cardIcon, { backgroundColor: tokens.accentSoft }]}>
          <Icon size={20} color={tokens.accent} />
        </View>
        <View style={styles.cardTitles}>
          <Text style={[styles.cardName, { color: tokens.textPrimary }]}>{name}</Text>
          <Text style={[styles.cardScope, { color: tokens.textSecondary }]}>{scope}</Text>
        </View>
        <Switch
          accessibilityRole="switch"
          accessibilityLabel={name}
          accessibilityHint={scope}
          value={value}
          onValueChange={onToggle}
          trackColor={{ true: tokens.switchOn, false: tokens.fill }}
          thumbColor={tokens.switchThumb}
          ios_backgroundColor={tokens.fill}
          testID={`${testID}-switch`}
        />
      </View>
      {value && deniedLabel ? (
        <PressableHighlight
          accessibilityRole="button"
          accessibilityLabel={deniedLabel}
          testID={`${testID}-denied`}
          highlightInset="flush"
          highlightRadius={radius.field}
          style={styles.syncRow}
          onPress={() => openAppSettings()}
        >
          <Text style={[styles.syncMeta, { color: tokens.danger }]}>{deniedLabel}</Text>
          <ChevronRight size={16} color={tokens.textPlaceholder} />
        </PressableHighlight>
      ) : null}
    </View>
  );
}

/** One label/value line in the self-check status card. */
function StatusRow({ label, value, testID }: { label: string; value: string; testID: string }) {
  const tokens = useTokens();
  return (
    <View style={styles.statusRow} testID={testID}>
      <Text style={[styles.statusLabel, { color: tokens.textSecondary }]}>{label}</Text>
      <Text style={[styles.statusValue, { color: tokens.textPrimary }]}>{value}</Text>
    </View>
  );
}

/** Local wall-clock rendering; no Intl dependency (Hermes-safe). */
function formatCallTime(at: number): string {
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function ConnectAppsScreen() {
  const tokens = useTokens();
  const { t: strings } = useI18n();
  const router = useRouter();
  const tabBarFootprint = useTabBarFootprint();
  const gutters = useReadableGutters();
  const {
    consent,
    setConsent,
    permission,
    contactsPermission,
    smsPermission,
    locationPermission,
    photosPermission,
    healthPermission,
    remindersPermission,
    notifyPermission,
    calendars,
  } = useCalendarSync();

  const toggle = useCallback(
    (patch: Parameters<typeof setConsent>[0]) => {
      haptics.selection();
      setConsent(patch);
    },
    [setConsent],
  );

  // Fork extension: self-check panel. Presence is a plain module flag (not
  // reactive), so re-read it on a slow tick while this screen is mounted.
  const socketStatus = useSessionSocketStore(s => s.status);
  const lastCall = useLastDeviceCall();
  const [, setPresenceTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setPresenceTick(tick => tick + 1), 2000);
    return () => clearInterval(timer);
  }, []);
  const consentedCount = useMemo(
    () => consentedDeviceTools(buildDeviceTools(), consent).length,
    [consent],
  );
  const socketLabel = {
    idle: strings.connectApps.selfCheckSocketIdle,
    connecting: strings.connectApps.selfCheckSocketConnecting,
    open: strings.connectApps.selfCheckSocketOpen,
    reconnecting: strings.connectApps.selfCheckSocketReconnecting,
    closed: strings.connectApps.selfCheckSocketClosed,
    unauthorized: strings.connectApps.selfCheckSocketUnauthorized,
  }[socketStatus];

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);

  // One-tap test: clipboard.read through the exact formal local path —
  // consent-filtered registry, enqueueLocal approval card (presented by
  // the app-level banner, threadId null), then dispatchDeviceTool. The
  // clipboard content itself is never shown or logged, only its length.
  const runSelfTest = useCallback(async () => {
    if (!consent.clipboard || testing) {
      return;
    }
    haptics.selection();
    setTesting(true);
    setTestResult(null);
    try {
      const tools = consentedDeviceTools(buildDeviceTools(), consent);
      const tool = tools.find(candidate => candidate.name === 'clipboard.read');
      if (!tool) {
        const error = 'unknown device tool: clipboard.read';
        recordDeviceCall('clipboard.read', false, error);
        setTestResult(strings.connectApps.selfCheckFailed(error));
        return;
      }
      if (tool.requiresConfirmation) {
        const card = formatDeviceToolCall(tool.name, {}, strings.deviceTools.card);
        const approved = await useDeviceToolsStore.getState().enqueueLocal({
          callId: `self-check-${Date.now()}`,
          name: tool.name,
          input: {},
          summary: card.summary,
          detail: card.detail,
          threadId: null,
          agentId: null,
        });
        if (!approved) {
          recordDeviceCall(tool.name, false, strings.deviceTools.cancelled);
          setTestResult(strings.connectApps.selfCheckFailed(strings.deviceTools.cancelled));
          return;
        }
      }
      const outcome = await dispatchDeviceTool(tools, tool.name, {});
      if (outcome.ok) {
        const text = (outcome.output as { text?: unknown } | null)?.text;
        const chars = typeof text === 'string' ? text.length : 0;
        recordDeviceCall(tool.name, true, strings.connectApps.selfCheckClipboardChars(chars));
        setTestResult(strings.connectApps.selfCheckPassed(chars));
      } else {
        recordDeviceCall(tool.name, false, outcome.error);
        setTestResult(strings.connectApps.selfCheckFailed(outcome.error));
      }
    } finally {
      setTesting(false);
    }
  }, [consent, strings, testing]);

  return (
    <View style={[styles.screen, { backgroundColor: tokens.groupedBg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader title={strings.connectApps.title} onBack={() => router.back()} />
        <ScrollView
          contentContainerStyle={[styles.content, gutters, { paddingBottom: tabBarFootprint + 24 }]}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
        >
          {/* Fork extension: connection self-check status + one-tap test */}
          <View
            style={[
              styles.card,
              { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
            ]}
            testID="connect-self-check-card"
          >
            <View style={styles.cardHeader}>
              <View style={[styles.cardIcon, { backgroundColor: tokens.accentSoft }]}>
                <Activity size={20} color={tokens.accent} />
              </View>
              <View style={styles.cardTitles}>
                <Text style={[styles.cardName, { color: tokens.textPrimary }]}>
                  {strings.connectApps.selfCheckTitle}
                </Text>
              </View>
            </View>
            <StatusRow
              label={strings.connectApps.selfCheckLocalProtocol}
              value={
                localDeviceProtocolEnabled()
                  ? strings.connectApps.selfCheckOn
                  : strings.connectApps.selfCheckOff
              }
              testID="connect-self-check-protocol"
            />
            <StatusRow
              label={strings.connectApps.selfCheckConsentedTools}
              value={strings.connectApps.selfCheckToolCount(consentedCount)}
              testID="connect-self-check-consented"
            />
            <StatusRow
              label={strings.connectApps.selfCheckSocket}
              value={socketLabel}
              testID="connect-self-check-socket"
            />
            <StatusRow
              label={strings.connectApps.selfCheckServerPresence}
              value={
                serverDevicePresenceSeen()
                  ? strings.connectApps.selfCheckPresenceSeen
                  : strings.connectApps.selfCheckPresenceNotSeen
              }
              testID="connect-self-check-presence"
            />
            <StatusRow
              label={strings.connectApps.selfCheckLastCall}
              value={
                lastCall
                  ? `${lastCall.name} · ${formatCallTime(lastCall.at)} · ${
                      lastCall.ok
                        ? strings.connectApps.selfCheckCallOk
                        : strings.connectApps.selfCheckCallFailed
                    }${lastCall.detail ? ` · ${lastCall.detail}` : ''}`
                  : strings.connectApps.selfCheckNoCall
              }
              testID="connect-self-check-last-call"
            />
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={strings.connectApps.selfCheckTest}
              accessibilityState={{ disabled: !consent.clipboard || testing }}
              disabled={!consent.clipboard || testing}
              testID="connect-self-check-test"
              style={[styles.testButton, { backgroundColor: tokens.accent }]}
              onPress={() => void runSelfTest()}
            >
              <Text style={[styles.testButtonLabel, { color: tokens.textInverse }]}>
                {testing ? strings.connectApps.selfCheckTesting : strings.connectApps.selfCheckTest}
              </Text>
            </PressableScale>
            {!consent.clipboard ? (
              <Text style={[styles.hint, { color: tokens.textTertiary }]}>
                {strings.connectApps.selfCheckTestHint}
              </Text>
            ) : null}
            {testResult ? (
              <Text
                style={[styles.hint, { color: tokens.textSecondary }]}
                testID="connect-self-check-result"
              >
                {testResult}
              </Text>
            ) : null}
          </View>

          {/* Calendar — read + create, on demand */}
          <View
            style={[
              styles.card,
              { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
            ]}
            testID="connect-calendar-card"
          >
            <View style={styles.cardHeader}>
              <View style={[styles.cardIcon, { backgroundColor: tokens.accentSoft }]}>
                <CalendarDays size={20} color={tokens.accent} />
              </View>
              <View style={styles.cardTitles}>
                <Text style={[styles.cardName, { color: tokens.textPrimary }]}>
                  {strings.connectApps.calendar}
                </Text>
                <Text style={[styles.cardScope, { color: tokens.textSecondary }]}>
                  {strings.connectApps.calendarScope}
                </Text>
              </View>
              <Switch
                accessibilityRole="switch"
                accessibilityLabel={strings.connectApps.calendar}
                accessibilityHint={strings.connectApps.calendarScope}
                value={consent.calendar}
                onValueChange={next => toggle({ calendar: next })}
                trackColor={{ true: tokens.switchOn, false: tokens.fill }}
                thumbColor={tokens.switchThumb}
                ios_backgroundColor={tokens.fill}
                testID="connect-calendar-switch"
              />
            </View>
            {consent.calendar && permission === 'denied' ? (
              <PressableHighlight
                accessibilityRole="button"
                accessibilityLabel={strings.connectApps.denied}
                testID="connect-calendar-denied"
                highlightInset="flush"
                highlightRadius={radius.field}
                style={styles.syncRow}
                onPress={() => openAppSettings()}
              >
                <Text style={[styles.syncMeta, { color: tokens.danger }]}>
                  {strings.connectApps.denied}
                </Text>
                <ChevronRight size={16} color={tokens.textPlaceholder} />
              </PressableHighlight>
            ) : null}
            {consent.calendar && permission === 'granted' && calendars.length === 0 ? (
              <Text
                style={[styles.hint, { color: tokens.textTertiary }]}
                testID="connect-calendar-none"
              >
                {strings.settings.calendarSyncNone}
              </Text>
            ) : null}
          </View>

          {/* Contacts — read on demand */}
          <View
            style={[
              styles.card,
              { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
            ]}
            testID="connect-contacts-card"
          >
            <View style={styles.cardHeader}>
              <View style={[styles.cardIcon, { backgroundColor: tokens.accentSoft }]}>
                <Users size={20} color={tokens.accent} />
              </View>
              <View style={styles.cardTitles}>
                <Text style={[styles.cardName, { color: tokens.textPrimary }]}>
                  {strings.connectApps.contacts}
                </Text>
                <Text style={[styles.cardScope, { color: tokens.textSecondary }]}>
                  {strings.connectApps.contactsScope}
                </Text>
              </View>
              <Switch
                accessibilityRole="switch"
                accessibilityLabel={strings.connectApps.contacts}
                accessibilityHint={strings.connectApps.contactsScope}
                value={consent.contacts}
                onValueChange={next => toggle({ contacts: next })}
                trackColor={{ true: tokens.switchOn, false: tokens.fill }}
                thumbColor={tokens.switchThumb}
                ios_backgroundColor={tokens.fill}
                testID="connect-contacts-switch"
              />
            </View>
            {consent.contacts && contactsPermission === 'denied' ? (
              <PressableHighlight
                accessibilityRole="button"
                accessibilityLabel={strings.connectApps.denied}
                testID="connect-contacts-denied"
                highlightInset="flush"
                highlightRadius={radius.field}
                style={styles.syncRow}
                onPress={() => openAppSettings()}
              >
                <Text style={[styles.syncMeta, { color: tokens.danger }]}>
                  {strings.connectApps.denied}
                </Text>
                <ChevronRight size={16} color={tokens.textPlaceholder} />
              </PressableHighlight>
            ) : null}
          </View>

          {/* SMS — read on demand, send after the in-conversation card */}
          {telephony.supported ? (
            <View
              style={[
                styles.card,
                { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
              ]}
              testID="connect-sms-card"
            >
              <View style={styles.cardHeader}>
                <View style={[styles.cardIcon, { backgroundColor: tokens.accentSoft }]}>
                  <MessageSquare size={20} color={tokens.accent} />
                </View>
                <View style={styles.cardTitles}>
                  <Text style={[styles.cardName, { color: tokens.textPrimary }]}>
                    {strings.connectApps.sms}
                  </Text>
                  <Text style={[styles.cardScope, { color: tokens.textSecondary }]}>
                    {strings.connectApps.smsScope}
                  </Text>
                </View>
                <Switch
                  accessibilityRole="switch"
                  accessibilityLabel={strings.connectApps.sms}
                  accessibilityHint={strings.connectApps.smsScope}
                  value={consent.sms}
                  onValueChange={next => toggle({ sms: next })}
                  trackColor={{ true: tokens.switchOn, false: tokens.fill }}
                  thumbColor={tokens.switchThumb}
                  ios_backgroundColor={tokens.fill}
                  testID="connect-sms-switch"
                />
              </View>
              {consent.sms && smsPermission === 'denied' ? (
                <PressableHighlight
                  accessibilityRole="button"
                  accessibilityLabel={strings.connectApps.denied}
                  testID="connect-sms-denied"
                  highlightInset="flush"
                  highlightRadius={radius.field}
                  style={styles.syncRow}
                  onPress={() => openAppSettings()}
                >
                  <Text style={[styles.syncMeta, { color: tokens.danger }]}>
                    {strings.connectApps.denied}
                  </Text>
                  <ChevronRight size={16} color={tokens.textPlaceholder} />
                </PressableHighlight>
              ) : null}
            </View>
          ) : null}

          <View
            style={[
              styles.card,
              { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
            ]}
            testID="connect-reminders-card"
          >
            <View style={styles.cardHeader}>
              <View style={[styles.cardIcon, { backgroundColor: tokens.accentSoft }]}>
                <ListChecks size={20} color={tokens.accent} />
              </View>
              <View style={styles.cardTitles}>
                <Text style={[styles.cardName, { color: tokens.textPrimary }]}>
                  {strings.connectApps.reminders}
                </Text>
                <Text style={[styles.cardScope, { color: tokens.textSecondary }]}>
                  {strings.connectApps.remindersScope}
                </Text>
              </View>
              <Switch
                accessibilityRole="switch"
                accessibilityLabel={strings.connectApps.reminders}
                accessibilityHint={strings.connectApps.remindersScope}
                value={consent.reminders}
                onValueChange={next => toggle({ reminders: next })}
                trackColor={{ true: tokens.switchOn, false: tokens.fill }}
                thumbColor={tokens.switchThumb}
                ios_backgroundColor={tokens.fill}
                testID="connect-reminders-switch"
              />
            </View>
            {consent.reminders && remindersPermission === 'denied' ? (
              <PressableHighlight
                accessibilityRole="button"
                accessibilityLabel={strings.connectApps.denied}
                testID="connect-reminders-denied"
                highlightInset="flush"
                highlightRadius={radius.field}
                style={styles.syncRow}
                onPress={() => openAppSettings()}
              >
                <Text style={[styles.syncMeta, { color: tokens.danger }]}>
                  {strings.connectApps.denied}
                </Text>
                <ChevronRight size={16} color={tokens.textPlaceholder} />
              </PressableHighlight>
            ) : null}
          </View>

          <View
            style={[
              styles.card,
              { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
            ]}
            testID="connect-notify-card"
          >
            <View style={styles.cardHeader}>
              <View style={[styles.cardIcon, { backgroundColor: tokens.accentSoft }]}>
                <Bell size={20} color={tokens.accent} />
              </View>
              <View style={styles.cardTitles}>
                <Text style={[styles.cardName, { color: tokens.textPrimary }]}>
                  {strings.connectApps.notify}
                </Text>
                <Text style={[styles.cardScope, { color: tokens.textSecondary }]}>
                  {strings.connectApps.notifyScope}
                </Text>
              </View>
              <Switch
                accessibilityRole="switch"
                accessibilityLabel={strings.connectApps.notify}
                accessibilityHint={strings.connectApps.notifyScope}
                value={consent.notify}
                onValueChange={next => toggle({ notify: next })}
                trackColor={{ true: tokens.switchOn, false: tokens.fill }}
                thumbColor={tokens.switchThumb}
                ios_backgroundColor={tokens.fill}
                testID="connect-notify-switch"
              />
            </View>
            {consent.notify && notifyPermission === 'denied' ? (
              <PressableHighlight
                accessibilityRole="button"
                accessibilityLabel={strings.connectApps.denied}
                testID="connect-notify-denied"
                highlightInset="flush"
                highlightRadius={radius.field}
                style={styles.syncRow}
                onPress={() => openAppSettings()}
              >
                <Text style={[styles.syncMeta, { color: tokens.danger }]}>
                  {strings.connectApps.denied}
                </Text>
                <ChevronRight size={16} color={tokens.textPlaceholder} />
              </PressableHighlight>
            ) : null}
          </View>

          <View
            style={[
              styles.card,
              { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
            ]}
            testID="connect-clipboard-card"
          >
            <View style={styles.cardHeader}>
              <View style={[styles.cardIcon, { backgroundColor: tokens.accentSoft }]}>
                <Clipboard size={20} color={tokens.accent} />
              </View>
              <View style={styles.cardTitles}>
                <Text style={[styles.cardName, { color: tokens.textPrimary }]}>
                  {strings.connectApps.clipboard}
                </Text>
                <Text style={[styles.cardScope, { color: tokens.textSecondary }]}>
                  {strings.connectApps.clipboardScope}
                </Text>
              </View>
              <Switch
                accessibilityRole="switch"
                accessibilityLabel={strings.connectApps.clipboard}
                accessibilityHint={strings.connectApps.clipboardScope}
                value={consent.clipboard}
                onValueChange={next => toggle({ clipboard: next })}
                trackColor={{ true: tokens.switchOn, false: tokens.fill }}
                thumbColor={tokens.switchThumb}
                ios_backgroundColor={tokens.fill}
                testID="connect-clipboard-switch"
              />
            </View>
          </View>

          {/* Location / photos / health — sensitive reads, approved per call */}
          <ConsentCard
            icon={MapPin}
            name={strings.connectApps.location}
            scope={strings.connectApps.locationScope}
            value={consent.location}
            onToggle={next => toggle({ location: next })}
            deniedLabel={locationPermission === 'denied' ? strings.connectApps.denied : undefined}
            testID="connect-location"
          />
          <ConsentCard
            icon={ImageIcon}
            name={strings.connectApps.photos}
            scope={strings.connectApps.photosScope}
            value={consent.photos}
            onToggle={next => toggle({ photos: next })}
            deniedLabel={photosPermission === 'denied' ? strings.connectApps.denied : undefined}
            testID="connect-photos"
          />
          <ConsentCard
            icon={HeartPulse}
            name={strings.connectApps.health}
            scope={strings.connectApps.healthScope}
            value={consent.health}
            onToggle={next => toggle({ health: next })}
            deniedLabel={healthPermission === 'denied' ? strings.connectApps.denied : undefined}
            testID="connect-health"
          />

          {/* Phone & mail — confirmed in conversation, direct or OS hand-off */}
          <View
            style={[
              styles.card,
              { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
            ]}
            testID="connect-phone-card"
          >
            <View style={styles.cardHeader}>
              <View style={[styles.cardIcon, { backgroundColor: tokens.accentSoft }]}>
                <Phone size={20} color={tokens.accent} />
              </View>
              <View style={styles.cardTitles}>
                <Text style={[styles.cardName, { color: tokens.textPrimary }]}>
                  {strings.connectApps.phone}
                </Text>
                <Text style={[styles.cardScope, { color: tokens.textSecondary }]}>
                  {strings.connectApps.phoneScope}
                </Text>
              </View>
              <Switch
                accessibilityRole="switch"
                accessibilityLabel={strings.connectApps.phone}
                accessibilityHint={strings.connectApps.phoneScope}
                value={consent.actions}
                onValueChange={next => toggle({ actions: next })}
                trackColor={{ true: tokens.switchOn, false: tokens.fill }}
                thumbColor={tokens.switchThumb}
                ios_backgroundColor={tokens.fill}
                testID="connect-actions-switch"
              />
            </View>
          </View>
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  safe: {
    flex: 1,
  },
  content: {
    paddingHorizontal: layout.screenMargin,
    paddingTop: 8,
    gap: 16,
  },
  card: {
    borderRadius: radius.card,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 12,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  cardIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitles: {
    flex: 1,
    gap: 2,
  },
  cardName: {
    ...typeScale.body,
    fontWeight: '600',
  },
  cardScope: {
    ...typeScale.footnote,
  },
  syncRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: layout.hitTarget,
    borderRadius: radius.field,
    ...continuousCorners,
    paddingHorizontal: 8,
    gap: 8,
  },
  syncMeta: {
    ...typeScale.footnote,
    flex: 1,
    textAlign: 'right',
  },
  hint: {
    ...typeScale.footnote,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  statusLabel: {
    ...typeScale.footnote,
    flexShrink: 0,
  },
  statusValue: {
    ...typeScale.footnote,
    flex: 1,
    textAlign: 'right',
  },
  testButton: {
    minHeight: layout.hitTarget,
    borderRadius: radius.field,
    ...continuousCorners,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  testButtonLabel: {
    ...typeScale.body,
    fontWeight: '600',
    textAlign: 'center',
  },
});
