import { Alert, StyleSheet, Text, View } from 'react-native';

import { MainChatAvatar } from '@/components/MainChatAvatar';
import { SettingsRow, SettingsSection } from '@/components/Settings';
import { useChatPreferences } from '@/features/chat-preferences-context';
import { SettingsPage, useAgents } from '@/features/settings-shared';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { pickAvatarImage } from '@/platform/media-picker';
import { typeScale, useTokens } from '@/theme';

/**
 * 设置 → 主聊头像: the octopus, a photo from the library, or an expert's
 * avatar, with a live preview at the top of the list.
 */
export function SettingsMainChatAvatarScreen() {
  const tokens = useTokens();
  const { t: strings } = useI18n();
  const chatPreferences = useChatPreferences();
  const agents = useAgents();

  const pinnedExpert = (() => {
    const choice = chatPreferences.mainChatAvatar;
    const pinned =
      choice.kind === 'expert' ? agents.find(a => a.agent_id === choice.expertId) : undefined;
    return pinned
      ? {
          name: pinned.name,
          iconName: pinned.icon_name,
          iconUrl: pinned.icon_url,
          color: pinned.color,
        }
      : null;
  })();

  return (
    <SettingsPage title={strings.settings.mainChatAvatar}>
      <SettingsSection>
        <View style={styles.avatarPreview}>
          <MainChatAvatar
            choice={chatPreferences.mainChatAvatar}
            title={strings.mainChat.title}
            pinnedExpert={pinnedExpert}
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
          last={agents.length === 0}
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
      </SettingsSection>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  avatarPreview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
});
