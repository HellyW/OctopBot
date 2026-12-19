import { useCallback } from 'react';
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import {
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
import { useCalendarSync } from '@/features/calendar-sync-context';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { openAppSettings } from '@/platform/linking';
import { useTabBarFootprint } from '@/platform/tab-bar';
import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { telephony } from '@/platform/telephony';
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

  return (
    <View style={[styles.screen, { backgroundColor: tokens.groupedBg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader title={strings.connectApps.title} onBack={() => router.back()} />
        <ScrollView
          contentContainerStyle={[styles.content, gutters, { paddingBottom: tabBarFootprint + 24 }]}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
        >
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
});
