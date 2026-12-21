import { useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { useRouter } from 'expo-router';

import {
  Bell,
  Eye,
  Globe,
  MessageSquare,
  MessagesSquare,
  KeyRound,
  Mic,
  Phone,
  ScanFace,
  Sparkles,
  Trash2,
} from '@/platform/icons';
import { MainChatAvatar } from '@/components/MainChatAvatar';
import { SettingsRow, SettingsSection, SettingsSwitchRow } from '@/components/Settings';
import { formatFileSize } from '@/core/chat/chat-files';
import { useAppLock } from '@/features/app-lock-context';
import type { AppRelease } from '@/core/update-check';
import { checkForUpdate, downloadUrlFor } from '@/platform/app-update';
import { expoSecureStorage } from '@/platform/secure-store';
import { useChatPreferences } from '@/features/chat-preferences-context';
import { useVoiceCallSettings } from '@/features/voice-call-settings-context';
import { useNotifications } from '@/features/notifications-context';
import { stopReadAloud } from '@/features/read-aloud';
import {
  BROWSER_STT,
  SettingsIconTile,
  SettingsPage,
  useAgents,
  useVoiceState,
} from '@/features/settings-shared';
import { useI18n, localeNames } from '@/i18n/I18nProvider';
import { formatAppVersion } from '@/platform/app-version';
import { haptics } from '@/platform/haptics';
import { openAppPage, openAppSettings } from '@/platform/linking';
import { clearLocalCache, localCacheSize } from '@/platform/local-cache';
import { needsBackgroundExemption } from '@/platform/notifications';
import { voiceCallAudioSupported } from '@/platform/voice-call-audio';
import { palettes, useTheme, useTokens } from '@/theme';

const PROJECT_URL = 'https://github.com/HellyW/OctopBot';
const ACKNOWLEDGED_UPDATE_KEY = 'update.acknowledgedTag';
const REPORT_URL = `${PROJECT_URL}/issues/new`;

/**
 * Settings root, iOS Settings style: a short inset-grouped list ordered by
 * how often each thing is touched — 主聊 and 通知 first with their switches
 * inline, then 通用 / 语音 / 安全与存储 / 关于. Anything with a list of
 * choices behind it (appearance, language, chat, the main-chat expert and
 * avatar, speech input) is one disclosure row carrying its current value,
 * pushing a subpage; the long expert rosters never unroll here.
 * Opened from the drawer or 我的; not a tab.
 */
export function SettingsScreen() {
  const tokens = useTokens();
  const { mode } = useTheme();
  const { localeMode, t: strings } = useI18n();
  const chatPreferences = useChatPreferences();
  const callSettings = useVoiceCallSettings();
  const agents = useAgents();
  const { cloudStt, activeVoice } = useVoiceState();
  const {
    enabled: notificationsEnabled,
    setEnabled: setNotificationsEnabled,
    permission,
    requestPermission,
    refreshPermission,
  } = useNotifications();
  const router = useRouter();
  const [cacheSize, setCacheSize] = useState<number | null>(() => localCacheSize());
  const appLock = useAppLock();
  const [updateState, setUpdateState] = useState<
    | { kind: 'idle' }
    | { kind: 'checking' }
    | { kind: 'latest' }
    | { kind: 'failed' }
    | { kind: 'update'; release: AppRelease }
  >({ kind: 'idle' });
  // On only when the user wants notifications AND the OS will deliver them.
  const notificationsOn = notificationsEnabled && permission === 'granted';
  const showNotificationsSystem = notificationsEnabled && permission === 'denied';
  const showBackground = needsBackgroundExemption && notificationsOn;
  const showVoice = cloudStt.length > 0 || voiceCallAudioSupported;

  // The permission state may have changed since the last visit (system
  // settings return, first push ask) — re-read on entry.
  useEffect(() => {
    void refreshPermission();
  }, [refreshPermission]);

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

  const browserColors = { toolbar: tokens.bg, controls: tokens.accent };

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

  // Icon-tile colors: system colors from tokens, palette accents (light
  // variant, so the white glyph keeps its contrast in both modes) for the
  // rest — the iOS Settings tile palette, nothing hardcoded.
  const paletteTile = (id: string) =>
    palettes.find(p => p.id === id)?.accent.light ?? tokens.accent;

  // Current-value summaries for the disclosure rows.
  const pinnedExpert = agents.find(a => a.agent_id === chatPreferences.mainChatExpertId);
  const avatarChoice = chatPreferences.mainChatAvatar;
  const avatarExpert =
    avatarChoice.kind === 'expert'
      ? agents.find(a => a.agent_id === avatarChoice.expertId)
      : undefined;
  const avatarValue =
    avatarChoice.kind === 'default'
      ? strings.settings.mainChatAvatarDefault
      : avatarChoice.kind === 'photo'
        ? strings.settings.mainChatAvatarPhotoCurrent
        : avatarExpert?.name;
  const appearanceValue =
    mode === 'system'
      ? strings.settings.modeSystem
      : mode === 'light'
        ? strings.settings.modeLight
        : strings.settings.modeDark;
  const languageValue =
    localeMode === 'system' ? strings.settings.languageSystem : localeNames[localeMode];
  const voiceInputValue =
    (activeVoice.stt || BROWSER_STT) === BROWSER_STT
      ? strings.settings.voiceSystem
      : (cloudStt.find(p => p.name === activeVoice.stt)?.note?.trim() ?? activeVoice.stt);

  return (
    <SettingsPage title={strings.settings.title}>
      <SettingsSection
        title={strings.settings.mainChatTitle}
        footer={strings.settings.mainChatFooter}
      >
        <SettingsSwitchRow
          title={strings.settings.mainChatEnabled}
          leading={<SettingsIconTile icon={MessagesSquare} color={tokens.brand} />}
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
              title={strings.settings.mainChatExpert}
              leading={<SettingsIconTile icon={Sparkles} color={paletteTile('violet')} />}
              value={pinnedExpert?.name ?? strings.settings.mainChatExpertAuto}
              disclosure
              testID="settings-main-chat-expert"
              onPress={() => router.push('/settings/main-chat-expert')}
            />
            <SettingsRow
              title={strings.settings.mainChatAvatar}
              leading={
                <MainChatAvatar
                  choice={avatarChoice}
                  title={strings.mainChat.title}
                  pinnedExpert={
                    avatarExpert
                      ? {
                          name: avatarExpert.name,
                          iconName: avatarExpert.icon_name,
                          iconUrl: avatarExpert.icon_url,
                          color: avatarExpert.color,
                        }
                      : null
                  }
                  size={29}
                  fallbackTextSecondary={tokens.textSecondary}
                />
              }
              value={avatarValue}
              disclosure
              last
              testID="settings-main-chat-avatar"
              onPress={() => router.push('/settings/main-chat-avatar')}
            />
          </>
        ) : null}
      </SettingsSection>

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
          leading={<SettingsIconTile icon={Bell} color={tokens.danger} />}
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

      <SettingsSection title={strings.settings.general}>
        <SettingsRow
          title={strings.settings.appearance}
          leading={<SettingsIconTile icon={Eye} color={tokens.controlTint} />}
          value={appearanceValue}
          disclosure
          testID="settings-appearance"
          onPress={() => router.push('/settings/appearance')}
        />
        <SettingsRow
          title={strings.settings.language}
          leading={<SettingsIconTile icon={Globe} color={paletteTile('cyan')} />}
          value={languageValue}
          disclosure
          testID="settings-language"
          onPress={() => router.push('/settings/language')}
        />
        <SettingsRow
          title={strings.settings.chatTitle}
          leading={<SettingsIconTile icon={MessageSquare} color={tokens.switchOn} />}
          value={strings.settings.textSizeNames[chatPreferences.textSize]}
          disclosure
          last
          testID="settings-chat"
          onPress={() => router.push('/settings/chat')}
        />
      </SettingsSection>

      {showVoice ? (
        <SettingsSection title={strings.settings.voiceTitle}>
          {cloudStt.length > 0 ? (
            <SettingsRow
              title={strings.settings.voiceInput}
              leading={<SettingsIconTile icon={Mic} color={paletteTile('rose')} />}
              value={voiceInputValue}
              disclosure
              last={!voiceCallAudioSupported}
              testID="settings-voice-input"
              onPress={() => router.push('/settings/voice-input')}
            />
          ) : null}
          {voiceCallAudioSupported ? (
            <SettingsRow
              title={strings.call.settingsTitle}
              leading={<SettingsIconTile icon={Phone} color={tokens.switchOn} />}
              value={callSettings.keyHint ? strings.call.modeOwnKey : strings.call.modeNone}
              disclosure
              last
              testID="settings-voice-call"
              onPress={() => router.push('/voice-call')}
            />
          ) : null}
        </SettingsSection>
      ) : null}

      <SettingsSection
        title={strings.settings.securityStorageTitle}
        footer={`${
          appLock.available === false
            ? strings.settings.biometricUnavailable
            : strings.settings.biometricLockFooter
        }\n${strings.settings.clearCacheFooter}`}
      >
        <SettingsSwitchRow
          title={strings.settings.biometricLock}
          leading={<SettingsIconTile icon={ScanFace} color={paletteTile('emerald')} />}
          value={appLock.enabled}
          onValueChange={toggleBiometricLock}
          testID="settings-biometric-lock"
        />
        <SettingsRow
          title={strings.settings.vaultTitle}
          leading={<SettingsIconTile icon={KeyRound} color={paletteTile('amber')} />}
          disclosure
          testID="settings-vault"
          onPress={() => router.push('/settings/vault')}
        />
        <SettingsRow
          title={strings.settings.clearCache}
          leading={<SettingsIconTile icon={Trash2} color={paletteTile('ink')} />}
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
          testID="settings-check-update"
          onPress={() => void runUpdateCheck()}
        />
        <SettingsRow
          title={strings.settings.connectionDiagnostics}
          disclosure
          testID="settings-diagnostics"
          onPress={() => router.push('/connection')}
        />
        <SettingsRow
          title={strings.settings.projectPage}
          disclosure
          testID="settings-project-page"
          onPress={() => openAppPage(PROJECT_URL, browserColors)}
        />
        <SettingsRow
          title={strings.settings.reportProblem}
          disclosure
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
    </SettingsPage>
  );
}
