import { SettingsRow, SettingsSection } from '@/components/Settings';
import { BROWSER_STT, SettingsPage, useVoiceState } from '@/features/settings-shared';
import { useI18n } from '@/i18n/I18nProvider';

/**
 * 设置 → 语音输入: on-device system recognition, or a cloud provider on
 * the user's server (admin-only to change, as the footer says).
 */
export function SettingsVoiceInputScreen() {
  const { t: strings } = useI18n();
  const { cloudStt, activeVoice, canEditVoice, setActiveStt } = useVoiceState();

  return (
    <SettingsPage title={strings.settings.voiceInput}>
      <SettingsSection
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
          last={cloudStt.length === 0}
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
    </SettingsPage>
  );
}
