import { StyleSheet, View } from 'react-native';

import { SegmentedControl } from '@/components/SegmentedControl';
import { SettingsSection, SettingsSwitchRow } from '@/components/Settings';
import {
  CHAT_TEXT_SIZES,
  SPEECH_SPEEDS,
  type ChatTextSize,
  type SpeechSpeed,
} from '@/core/chat-preferences';
import { useChatPreferences } from '@/features/chat-preferences-context';
import { SettingsPage, useVoiceState } from '@/features/settings-shared';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';

/**
 * 设置 → 对话: reply haptics, thinking expansion, message text size, and
 * read-aloud (only where the server can speak).
 */
export function SettingsChatScreen() {
  const { t: strings } = useI18n();
  const chatPreferences = useChatPreferences();
  const { canSpeak } = useVoiceState();

  const textSizes: { id: ChatTextSize; label: string }[] = CHAT_TEXT_SIZES.map(id => ({
    id,
    label: strings.settings.textSizeNames[id],
  }));

  const speechSpeeds: { id: SpeechSpeed; label: string }[] = SPEECH_SPEEDS.map(id => ({
    id,
    label: strings.settings.speechSpeedNames[id],
  }));

  return (
    <SettingsPage title={strings.settings.chatTitle}>
      <SettingsSection footer={strings.settings.chatFooter}>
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

      <SettingsSection title={strings.settings.textSize} footer={strings.settings.textSizeFooter}>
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
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  controlRow: {
    padding: 12,
  },
});
