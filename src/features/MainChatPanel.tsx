import { ScrollView, StyleSheet, Text, View } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';

import { MainChatAvatar } from '@/components/MainChatAvatar';
import { SettingsRow, SettingsSection, SettingsSwitchRow } from '@/components/Settings';
import { SidePanel, sidePanelContentStyle } from '@/components/SidePanel';
import type { AgentSummary } from '@/core/api/types';
import { useChatPreferences } from '@/features/chat-preferences-context';
import { SettingsIconTile } from '@/features/settings-shared';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { MessagesSquare, Sparkles } from '@/platform/icons';
import { palettes, typeScale, useTokens } from '@/theme';

interface MainChatPanelProps {
  /** Requested state; the panel animates toward it. */
  visible: boolean;
  /** Open fraction shared with the chat swipe and the main surface. */
  progress: SharedValue<number>;
  /** Full expert roster, for the current-value summaries. */
  agents: AgentSummary[];
  onClose: () => void;
  /** Fired once the close animation has finished — the parent unmounts. */
  onDismissed: () => void;
  /** Opens 设置 → 默认主聊专家. */
  onOpenExpert: () => void;
  /** Opens 设置 → 主聊头像. */
  onOpenAvatar: () => void;
}

/**
 * Right-side panel for the main chat, pulled in by the same leftward
 * swipe that shows the expert profile on a plain conversation. The
 * main chat is not an expert, so this is its own configuration —
 * whether the one main chat is on, its avatar, and its default
 * expert — mirroring 设置 → 主聊, never an expert's settings.
 */
export function MainChatPanel({
  visible,
  progress,
  agents,
  onClose,
  onDismissed,
  onOpenExpert,
  onOpenAvatar,
}: MainChatPanelProps) {
  const tokens = useTokens();
  const { t: strings } = useI18n();
  const chatPreferences = useChatPreferences();
  const enabled = chatPreferences.mainChatEnabled;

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
        : (avatarExpert?.name ?? strings.settings.mainChatAvatarDefault);
  const violetTile = palettes.find(p => p.id === 'violet')?.accent.light ?? tokens.accent;

  return (
    <SidePanel
      visible={visible}
      progress={progress}
      onClose={onClose}
      onDismissed={onDismissed}
      closeLabel={strings.mainChatPanel.close}
      scrimTestID="main-chat-panel-scrim"
    >
      <ScrollView
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={sidePanelContentStyle}
      >
        <View style={styles.identity}>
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
            size={72}
            fallbackTextSecondary={tokens.textSecondary}
          />
          <Text style={[styles.name, { color: tokens.textPrimary }]}>
            {strings.settings.mainChatTitle}
          </Text>
          <Text style={[styles.hint, { color: tokens.textSecondary }]}>
            {strings.mainChat.hint}
          </Text>
        </View>
        <SettingsSection footer={strings.settings.mainChatFooter}>
          <SettingsSwitchRow
            title={strings.settings.mainChatEnabled}
            leading={<SettingsIconTile icon={MessagesSquare} color={tokens.brand} />}
            value={enabled}
            onValueChange={next => {
              haptics.selection();
              chatPreferences.update({ mainChatEnabled: next });
            }}
            testID="main-chat-panel-enabled"
          />
          <SettingsRow
            title={strings.settings.mainChatExpert}
            leading={<SettingsIconTile icon={Sparkles} color={violetTile} />}
            value={pinnedExpert?.name ?? strings.settings.mainChatExpertAuto}
            disclosure
            disabled={!enabled}
            testID="main-chat-panel-expert"
            onPress={onOpenExpert}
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
            disabled={!enabled}
            last
            testID="main-chat-panel-avatar"
            onPress={onOpenAvatar}
          />
        </SettingsSection>
      </ScrollView>
    </SidePanel>
  );
}

const styles = StyleSheet.create({
  identity: {
    alignItems: 'center',
    gap: 8,
    paddingBottom: 4,
  },
  name: {
    ...typeScale.title2,
    fontWeight: '700',
  },
  hint: {
    ...typeScale.subheadline,
    textAlign: 'center',
  },
});
