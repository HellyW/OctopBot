import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Check } from '@/platform/icons';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, useRouter } from 'expo-router';

import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { PressableScale } from '@/components/PressableScale';
import { MainChatAvatar } from '@/components/MainChatAvatar';
import { SegmentedControl } from '@/components/SegmentedControl';
import { SettingsRow, SettingsSection, SettingsSwitchRow } from '@/components/Settings';
import { ttsRouteFor, VoiceApi } from '@/core/api/voice';
import { formatFileSize } from '@/core/chat/chat-files';
import {
  CHAT_TEXT_SIZES,
  SPEECH_SPEEDS,
  type ChatTextSize,
  type SpeechSpeed,
} from '@/core/chat-preferences';
import type { ActiveVoice, AgentSummary, VoiceProvider } from '@/core/api/types';
import { fetchAgents, useAuth } from '@/features/auth';
import { useAppLock } from '@/features/app-lock-context';
import type { AppRelease } from '@/core/update-check';
import { checkForUpdate, downloadUrlFor } from '@/platform/app-update';
import { expoSecureStorage } from '@/platform/secure-store';
import { useChatPreferences } from '@/features/chat-preferences-context';
import { pickAvatarImage } from '@/platform/media-picker';
import { useVoiceCallSettings } from '@/features/voice-call-settings-context';
import { useNotifications } from '@/features/notifications-context';
import { stopReadAloud } from '@/features/read-aloud';
import {
  useGatedLoad,
  useTransitionGate,
  type TransitionAwareNavigation,
} from '@/features/use-transition-gate';
import { useI18n, localeNames, type Locale, type UserLocaleMode } from '@/i18n/I18nProvider';
import { formatAppVersion } from '@/platform/app-version';
import { haptics } from '@/platform/haptics';
import { isAudioPlayerAvailable } from '@/platform/audio-player';
import { openAppPage, openAppSettings } from '@/platform/linking';
import { clearLocalCache, localCacheSize } from '@/platform/local-cache';
import { needsBackgroundExemption } from '@/platform/notifications';
import { voiceCallAudioSupported } from '@/platform/voice-call-audio';
import { layout, palettes, typeScale, useTheme, useTokens, useReadableGutters } from '@/theme';
import { isLightColor } from '@/utils/color';
import type { UserThemeMode } from '@/theme/ThemeProvider';

const LOCALES = Object.keys(localeNames) as Locale[];
const BROWSER_STT = 'browser';
const SWATCH = 28;
const SWATCH_RING = 40;
const PROJECT_URL = 'https://github.com/HellyW/OctopBot';
const ACKNOWLEDGED_UPDATE_KEY = 'update.acknowledgedTag';
const REPORT_URL = `${PROJECT_URL}/issues/new`;

function supportsStt(provider: VoiceProvider): boolean {
  return provider.enabled && (provider.capability === 'stt' || provider.capability === 'both');
}

/**
 * App preferences — appearance, language, chat, optional STT chooser, licences.
 * Opened from the drawer or 我的; not a tab.
 */
export function SettingsScreen() {
  const tokens = useTokens();
  const { mode, setMode, resolvedMode, paletteId, setPaletteId } = useTheme();
  const { locale, localeMode, setLocaleMode, t: strings } = useI18n();
  const { user, httpClient } = useAuth();
  const chatPreferences = useChatPreferences();
  const callSettings = useVoiceCallSettings();
  const {
    enabled: notificationsEnabled,
    setEnabled: setNotificationsEnabled,
    permission,
    requestPermission,
    refreshPermission,
  } = useNotifications();
  const router = useRouter();
  const navigation = useNavigation<TransitionAwareNavigation>();
  const insets = useSafeAreaInsets();
  const gutters = useReadableGutters();
  // The voice-provider fetch waits out the push so a fast LAN reply can
  // never land its render mid-transition.
  const { waitSettled } = useTransitionGate(navigation);

  const [voiceProviders, setVoiceProviders] = useState<VoiceProvider[]>([]);
  // Roster for the default main-chat expert picker.
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  useEffect(() => {
    if (!user) {
      return;
    }
    let cancelled = false;
    void fetchAgents(httpClient, user)
      .then(rows => {
        if (!cancelled) {
          setAgents(rows);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [httpClient, user]);
  const [activeVoice, setActiveVoice] = useState<ActiveVoice>({
    stt: BROWSER_STT,
    tts: BROWSER_STT,
  });
  // Read-aloud settings only mean something where the server can speak.
  const [canSpeak, setCanSpeak] = useState(false);
  const [cacheSize, setCacheSize] = useState<number | null>(() => localCacheSize());
  const appLock = useAppLock();
  const [updateState, setUpdateState] = useState<
    | { kind: 'idle' }
    | { kind: 'checking' }
    | { kind: 'latest' }
    | { kind: 'failed' }
    | { kind: 'update'; release: AppRelease }
  >({ kind: 'idle' });
  const canEditVoice = Boolean(user?.permissions?.includes('voice'));
  // On only when the user wants notifications AND the OS will deliver them.
  const notificationsOn = notificationsEnabled && permission === 'granted';
  const showNotificationsSystem = notificationsEnabled && permission === 'denied';
  const showBackground = needsBackgroundExemption && notificationsOn;

  // The permission state may have changed since the last visit (system
  // settings return, first push ask) — re-read on entry.
  useEffect(() => {
    void refreshPermission();
  }, [refreshPermission]);

  const refreshVoice = useCallback(
    async (isCancelled?: () => boolean) => {
      const api = new VoiceApi(httpClient);
      try {
        const [providers, active] = await Promise.all([api.listProviders(), api.getActive()]);
        if (isCancelled?.()) {
          return;
        }
        setVoiceProviders(providers);
        setActiveVoice(active);
        setCanSpeak(ttsRouteFor(active) !== null && isAudioPlayerAvailable());
      } catch {
        if (isCancelled?.()) {
          return;
        }
        setVoiceProviders([]);
        setCanSpeak(false);
      }
    },
    [httpClient],
  );

  useGatedLoad(waitSettled, !!user, refreshVoice);

  const cloudStt = useMemo(
    () =>
      voiceProviders.filter(
        p => supportsStt(p) && p.kind !== BROWSER_STT && p.name !== BROWSER_STT,
      ),
    [voiceProviders],
  );

  const setActiveStt = async (name: string) => {
    if (!canEditVoice || name === (activeVoice.stt || BROWSER_STT)) {
      return;
    }
    haptics.selection();
    try {
      const next = await new VoiceApi(httpClient).setActive({ stt: name });
      setActiveVoice(next);
    } catch {
      Alert.alert(strings.voice.errorTitle, strings.voice.activeUpdateFailed);
    }
  };

  const setNotifications = (next: boolean) => {
    haptics.selection();
    setNotificationsEnabled(next);
    if (!next || permission === 'granted') {
      return;
    }
    if (permission === 'undetermined') {
      // The system prompt decides; a denial leaves the switch off and the
      // settings row below as the way back.
      void requestPermission();
      return;
    }
    // Denied: only system settings can change it — ask before leaving.
    Alert.alert(
      strings.settings.notificationsDeniedTitle,
      strings.settings.notificationsDeniedMessage,
      [
        { text: strings.common.cancel, style: 'cancel' },
        { text: strings.settings.notificationsOpenSettings, onPress: () => openAppSettings() },
      ],
    );
  };

  const clearCache = () => {
    Alert.alert(
      strings.settings.clearCacheConfirmTitle,
      strings.settings.clearCacheConfirmMessage,
      [
        { text: strings.common.cancel, style: 'cancel' },
        {
          text: strings.settings.clearCacheConfirm,
          style: 'destructive',
          onPress: () => {
            // A clip being read lives in the cache: stop it before it goes.
            stopReadAloud();
            clearLocalCache();
            haptics.notify('success');
            setCacheSize(localCacheSize());
          },
        },
      ],
    );
  };

  const toggleBiometricLock = (next: boolean) => {
    haptics.selection();
    void appLock.setEnabled(next).then(ok => {
      if (!ok) {
        Alert.alert(strings.settings.securityTitle, strings.settings.biometricEnableFailed);
      }
    });
  };

  const runUpdateCheck = async () => {
    if (updateState.kind === 'checking') {
      return;
    }
    if (updateState.kind === 'update') {
      // Second tap downloads; remembering the tag stops re-prompting for
      // the same daily build.
      void expoSecureStorage
        .set(ACKNOWLEDGED_UPDATE_KEY, updateState.release.tag)
        .catch(() => undefined);
      openAppPage(downloadUrlFor(updateState.release), browserColors);
      return;
    }
    setUpdateState({ kind: 'checking' });
    try {
      const acknowledged = await expoSecureStorage.get(ACKNOWLEDGED_UPDATE_KEY);
      const verdict = await checkForUpdate(acknowledged);
      if (verdict.status === 'update') {
        haptics.notify('success');
        setUpdateState({ kind: 'update', release: verdict.release });
      } else {
        setUpdateState({ kind: 'latest' });
      }
    } catch {
      setUpdateState({ kind: 'failed' });
    }
  };

  const browserColors = { toolbar: tokens.bg, controls: tokens.accent };

  const themeModes: { id: UserThemeMode; label: string }[] = [
    { id: 'system', label: strings.settings.modeSystem },
    { id: 'light', label: strings.settings.modeLight },
    { id: 'dark', label: strings.settings.modeDark },
  ];

  const textSizes: { id: ChatTextSize; label: string }[] = CHAT_TEXT_SIZES.map(id => ({
    id,
    label: strings.settings.textSizeNames[id],
  }));

  const speechSpeeds: { id: SpeechSpeed; label: string }[] = SPEECH_SPEEDS.map(id => ({
    id,
    label: strings.settings.speechSpeedNames[id],
  }));

  const languageModes: { id: UserLocaleMode; label: string; value?: string }[] = [
    {
      id: 'system',
      label: strings.settings.languageSystem,
      value: localeMode === 'system' ? localeNames[locale] : undefined,
    },
    ...LOCALES.map(id => ({ id, label: localeNames[id] })),
  ];

  // The root stack is anchored on the tabs, so there is always a screen to
  // go back to — a deep link lands on top of the chat home.
  const goBack = () => {
    router.back();
  };

  return (
    <View style={[styles.screen, { backgroundColor: tokens.groupedBg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader title={strings.settings.title} onBack={goBack} />
        <ScrollView
          contentContainerStyle={[styles.content, gutters, { paddingBottom: insets.bottom + 24 }]}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
        >
          <SettingsSection title={strings.settings.appearance}>
            <View style={styles.controlRow}>
              <SegmentedControl
                options={themeModes}
                value={mode}
                onChange={setMode}
                accessibilityLabel={strings.settings.appearance}
              />
            </View>
          </SettingsSection>

          <SettingsSection
            title={strings.settings.palette}
            footer={strings.settings.paletteCurrent(
              strings.settings.paletteNames[paletteId] ?? paletteId,
            )}
          >
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel={strings.settings.palette}
              style={styles.swatchRow}
            >
              {palettes.map(p => {
                const active = paletteId === p.id;
                return (
                  <PressableScale
                    key={p.id}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={strings.settings.paletteNames[p.id] ?? p.name}
                    testID={`palette-${p.id}`}
                    hitSlop={(layout.hitTarget - SWATCH_RING) / 2}
                    scaleTo={0.92}
                    dimTo={0.75}
                    style={styles.swatchRing}
                    onPress={() => {
                      if (!active) {
                        haptics.selection();
                        setPaletteId(p.id);
                      }
                    }}
                  >
                    <View
                      style={[
                        styles.swatch,
                        {
                          backgroundColor: p.accent[resolvedMode],
                          borderColor: tokens.borderStrong,
                        },
                      ]}
                    >
                      {/* A check, not a ring: on the ink palette a ring and the
                          fill are the same near-black and read as one blob.
                          The glyph flips to stay readable on light palettes. */}
                      {active ? (
                        <Check
                          size={16}
                          strokeWidth={3}
                          color={
                            isLightColor(p.accent[resolvedMode])
                              ? tokens.textPrimary
                              : tokens.textInverse
                          }
                        />
                      ) : null}
                    </View>
                  </PressableScale>
                );
              })}
            </View>
          </SettingsSection>

          <SettingsSection title={strings.settings.language}>
            {languageModes.map((option, index) => (
              <SettingsRow
                key={option.id}
                title={option.label}
                value={option.value}
                selected={localeMode === option.id}
                last={index === languageModes.length - 1}
                testID={`locale-${option.id}`}
                onPress={() => {
                  if (localeMode !== option.id) {
                    haptics.selection();
                    setLocaleMode(option.id);
                  }
                }}
              />
            ))}
          </SettingsSection>

          <SettingsSection title={strings.settings.chatTitle} footer={strings.settings.chatFooter}>
            <SettingsSwitchRow
              title={strings.settings.replyHaptics}
              value={chatPreferences.replyHaptics}
              onValueChange={next => {
                haptics.selection();
                chatPreferences.update({ replyHaptics: next });
              }}
              testID="settings-reply-haptics"
            />
            <SettingsSwitchRow
              title={strings.settings.expandThinking}
              value={chatPreferences.expandThinking}
              onValueChange={next => {
                haptics.selection();
                chatPreferences.update({ expandThinking: next });
              }}
              last
              testID="settings-expand-thinking"
            />
          </SettingsSection>

          <SettingsSection
            title={strings.settings.mainChatTitle}
            footer={
              chatPreferences.mainChatEnabled
                ? `${strings.settings.mainChatFooter}\n${strings.settings.mainChatExpert}：${strings.settings.mainChatExpertHint}`
                : strings.settings.mainChatFooter
            }
          >
            <SettingsSwitchRow
              title={strings.settings.mainChatEnabled}
              value={chatPreferences.mainChatEnabled}
              onValueChange={next => {
                haptics.selection();
                chatPreferences.update({ mainChatEnabled: next });
              }}
              last={!chatPreferences.mainChatEnabled}
              testID="settings-main-chat-enabled"
            />
            {chatPreferences.mainChatEnabled ? (
              <>
                <SettingsRow
                  title={strings.settings.mainChatExpertAuto}
                  selected={
                    chatPreferences.mainChatExpertId === null ||
                    !agents.some(a => a.agent_id === chatPreferences.mainChatExpertId)
                  }
                  testID="settings-main-chat-expert-auto"
                  onPress={() => {
                    haptics.selection();
                    chatPreferences.update({ mainChatExpertId: null });
                  }}
                />
                {agents.map(agent => (
                  <SettingsRow
                    key={agent.agent_id}
                    title={agent.name}
                    selected={chatPreferences.mainChatExpertId === agent.agent_id}
                    testID={`settings-main-chat-expert-${agent.agent_id}`}
                    onPress={() => {
                      haptics.selection();
                      chatPreferences.update({ mainChatExpertId: agent.agent_id });
                    }}
                  />
                ))}
                <View style={styles.avatarPreview}>
                  <MainChatAvatar
                    choice={chatPreferences.mainChatAvatar}
                    title={strings.mainChat.title}
                    executor={(() => {
                      const fallback =
                        agents.find(a => a.agent_id === chatPreferences.mainChatExpertId) ??
                        agents.find(a => a.agent_id === 'main') ??
                        agents[0];
                      return fallback
                        ? {
                            name: fallback.name,
                            iconName: fallback.icon_name,
                            iconUrl: fallback.icon_url,
                            color: fallback.color,
                          }
                        : null;
                    })()}
                    pinnedExpert={(() => {
                      const choice = chatPreferences.mainChatAvatar;
                      const pinned =
                        choice.kind === 'expert'
                          ? agents.find(a => a.agent_id === choice.expertId)
                          : undefined;
                      return pinned
                        ? {
                            name: pinned.name,
                            iconName: pinned.icon_name,
                            iconUrl: pinned.icon_url,
                            color: pinned.color,
                          }
                        : null;
                    })()}
                    size={44}
                    fallbackTextSecondary={tokens.textSecondary}
                  />
                  <Text style={[typeScale.body, { color: tokens.textBody }]}>
                    {strings.settings.mainChatAvatar}
                  </Text>
                </View>
                <SettingsRow
                  title={strings.settings.mainChatAvatarDefault}
                  selected={chatPreferences.mainChatAvatar.kind === 'default'}
                  testID="settings-main-chat-avatar-default"
                  onPress={() => {
                    haptics.selection();
                    chatPreferences.update({ mainChatAvatar: { kind: 'default' } });
                  }}
                />
                <SettingsRow
                  title={strings.settings.mainChatAvatarPhoto}
                  value={
                    chatPreferences.mainChatAvatar.kind === 'photo'
                      ? strings.settings.mainChatAvatarPhotoCurrent
                      : undefined
                  }
                  selected={chatPreferences.mainChatAvatar.kind === 'photo'}
                  testID="settings-main-chat-avatar-photo"
                  onPress={() => {
                    haptics.selection();
                    void pickAvatarImage()
                      .then(uri => {
                        if (uri) {
                          chatPreferences.update({ mainChatAvatar: { kind: 'photo', uri } });
                        }
                      })
                      .catch(() => {
                        Alert.alert(strings.settings.mainChatAvatarFailed);
                      });
                  }}
                />
                {agents.map((agent, index) => (
                  <SettingsRow
                    key={`avatar-${agent.agent_id}`}
                    title={strings.settings.mainChatAvatarExpert(agent.name)}
                    selected={
                      chatPreferences.mainChatAvatar.kind === 'expert' &&
                      chatPreferences.mainChatAvatar.expertId === agent.agent_id
                    }
                    last={index === agents.length - 1}
                    testID={`settings-main-chat-avatar-${agent.agent_id}`}
                    onPress={() => {
                      haptics.selection();
                      chatPreferences.update({
                        mainChatAvatar: { kind: 'expert', expertId: agent.agent_id },
                      });
                    }}
                  />
                ))}
              </>
            ) : null}
          </SettingsSection>

          <SettingsSection
            title={strings.settings.textSize}
            footer={strings.settings.textSizeFooter}
          >
            <View style={styles.controlRow} testID="settings-text-size">
              <SegmentedControl
                options={textSizes}
                value={chatPreferences.textSize}
                onChange={textSize => chatPreferences.update({ textSize })}
                accessibilityLabel={strings.settings.textSize}
              />
            </View>
          </SettingsSection>

          {canSpeak ? (
            <SettingsSection
              title={strings.settings.readAloudTitle}
              footer={strings.settings.readAloudFooter}
            >
              <SettingsSwitchRow
                title={strings.settings.readRepliesAloud}
                value={chatPreferences.readRepliesAloud}
                onValueChange={next => {
                  haptics.selection();
                  chatPreferences.update({ readRepliesAloud: next });
                }}
                testID="settings-read-replies"
              />
              <View style={styles.controlRow} testID="settings-speech-speed">
                <SegmentedControl
                  options={speechSpeeds}
                  value={chatPreferences.speechSpeed}
                  onChange={speechSpeed => chatPreferences.update({ speechSpeed })}
                  accessibilityLabel={strings.settings.speechSpeed}
                />
              </View>
            </SettingsSection>
          ) : null}

          <SettingsSection
            title={strings.settings.notificationsTitle}
            footer={
              needsBackgroundExemption
                ? `${strings.settings.notificationsFooter}\n${strings.settings.notificationsBackgroundHint}`
                : strings.settings.notificationsFooter
            }
          >
            <SettingsSwitchRow
              title={strings.settings.notificationsAllow}
              value={notificationsOn}
              onValueChange={setNotifications}
              last={!showNotificationsSystem && !showBackground}
              testID="settings-notifications"
            />
            {showNotificationsSystem ? (
              <SettingsRow
                title={strings.settings.notificationsSystem}
                disclosure
                last={!showBackground}
                testID="settings-notifications-system"
                onPress={() => openAppSettings()}
              />
            ) : null}
            {showBackground ? (
              // Reply notifications need the process alive in the background;
              // ROMs that freeze backgrounded apps can only be lifted here.
              <SettingsRow
                title={strings.settings.backgroundSettings}
                disclosure
                last
                testID="settings-background"
                onPress={() => openAppSettings()}
              />
            ) : null}
          </SettingsSection>

          {cloudStt.length > 0 ? (
            <SettingsSection
              title={strings.settings.voiceInput}
              footer={
                canEditVoice
                  ? strings.settings.voiceFooter
                  : `${strings.settings.voiceFooter}\n${strings.settings.voiceAdminOnly}`
              }
            >
              <SettingsRow
                title={strings.settings.voiceSystem}
                selected={(activeVoice.stt || BROWSER_STT) === BROWSER_STT}
                disabled={!canEditVoice}
                testID="stt-browser"
                onPress={canEditVoice ? () => void setActiveStt(BROWSER_STT) : undefined}
              />
              {cloudStt.map((provider, index) => (
                <SettingsRow
                  key={provider.id}
                  title={provider.note?.trim() || provider.name}
                  selected={activeVoice.stt === provider.name}
                  last={index === cloudStt.length - 1}
                  disabled={!canEditVoice}
                  testID={`stt-${provider.name}`}
                  onPress={canEditVoice ? () => void setActiveStt(provider.name) : undefined}
                />
              ))}
            </SettingsSection>
          ) : null}

          {voiceCallAudioSupported ? (
            <SettingsSection>
              <SettingsRow
                title={strings.call.settingsTitle}
                value={callSettings.keyHint ? strings.call.modeOwnKey : strings.call.modeNone}
                disclosure
                last
                testID="settings-voice-call"
                onPress={() => router.push('/voice-call')}
              />
            </SettingsSection>
          ) : null}

          <SettingsSection
            title={strings.settings.securityTitle}
            footer={
              appLock.available === false
                ? strings.settings.biometricUnavailable
                : strings.settings.biometricLockFooter
            }
          >
            <SettingsSwitchRow
              title={strings.settings.biometricLock}
              value={appLock.enabled}
              onValueChange={toggleBiometricLock}
              last
              testID="settings-biometric-lock"
            />
          </SettingsSection>

          <SettingsSection
            title={strings.settings.storageTitle}
            footer={strings.settings.clearCacheFooter}
          >
            <SettingsRow
              title={strings.settings.clearCache}
              value={cacheSize ? formatFileSize(cacheSize) : undefined}
              action
              last
              testID="settings-clear-cache"
              onPress={clearCache}
            />
          </SettingsSection>

          <SettingsSection title={strings.settings.about}>
            <SettingsRow
              title={strings.settings.version}
              value={formatAppVersion()}
              last={false}
              testID="settings-version"
            />
            <SettingsRow
              title={
                updateState.kind === 'update'
                  ? strings.settings.updateAvailable(updateState.release.tag)
                  : strings.settings.checkUpdate
              }
              value={
                updateState.kind === 'checking'
                  ? strings.settings.checkingUpdate
                  : updateState.kind === 'latest'
                    ? strings.settings.updateLatest
                    : updateState.kind === 'failed'
                      ? strings.settings.updateFailed
                      : updateState.kind === 'update'
                        ? strings.settings.updateDownload
                        : undefined
              }
              disclosure
              last={false}
              testID="settings-check-update"
              onPress={() => void runUpdateCheck()}
            />
            <SettingsRow
              title={strings.settings.connectionDiagnostics}
              disclosure
              last={false}
              testID="settings-diagnostics"
              onPress={() => router.push('/connection')}
            />
            <SettingsRow
              title={strings.settings.projectPage}
              disclosure
              last={false}
              testID="settings-project-page"
              onPress={() => openAppPage(PROJECT_URL, browserColors)}
            />
            <SettingsRow
              title={strings.settings.reportProblem}
              disclosure
              last={false}
              testID="settings-report-problem"
              onPress={() => openAppPage(REPORT_URL, browserColors)}
            />
            <SettingsRow
              title={strings.settings.licenses}
              disclosure
              last
              testID="settings-licenses"
              onPress={() => router.push('/licenses')}
            />
          </SettingsSection>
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
    gap: 24,
  },
  controlRow: {
    padding: 12,
  },
  avatarPreview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  swatchRow: {
    flexDirection: 'row',
    // Seven fixed rings do not fit a narrow phone in one row — wrap instead
    // of overflowing the card (layout.md › Best practices).
    flexWrap: 'wrap',
    justifyContent: 'flex-start',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  swatchRing: {
    width: SWATCH_RING,
    height: SWATCH_RING,
    borderRadius: SWATCH_RING / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatch: {
    width: SWATCH,
    height: SWATCH,
    borderRadius: SWATCH / 2,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
