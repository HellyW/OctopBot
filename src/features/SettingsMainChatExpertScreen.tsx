import { SettingsRow, SettingsSection } from '@/components/Settings';
import { useChatPreferences } from '@/features/chat-preferences-context';
import { SettingsPage, useAgents } from '@/features/settings-shared';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';

/**
 * 设置 → 默认主聊专家: automatic routing, or one expert pinned as the
 * main chat's router and fallback answerer.
 */
export function SettingsMainChatExpertScreen() {
  const { t: strings } = useI18n();
  const chatPreferences = useChatPreferences();
  const agents = useAgents();

  return (
    <SettingsPage title={strings.settings.mainChatExpert}>
      <SettingsSection footer={strings.settings.mainChatExpertHint}>
        <SettingsRow
          title={strings.settings.mainChatExpertAuto}
          selected={
            chatPreferences.mainChatExpertId === null ||
            !agents.some(a => a.agent_id === chatPreferences.mainChatExpertId)
          }
          last={agents.length === 0}
          testID="settings-main-chat-expert-auto"
          onPress={() => {
            haptics.selection();
            chatPreferences.update({ mainChatExpertId: null });
          }}
        />
        {agents.map((agent, index) => (
          <SettingsRow
            key={agent.agent_id}
            title={agent.name}
            selected={chatPreferences.mainChatExpertId === agent.agent_id}
            last={index === agents.length - 1}
            testID={`settings-main-chat-expert-${agent.agent_id}`}
            onPress={() => {
              haptics.selection();
              chatPreferences.update({ mainChatExpertId: agent.agent_id });
            }}
          />
        ))}
      </SettingsSection>
    </SettingsPage>
  );
}
