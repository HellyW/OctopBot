import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';

import { AgentAvatar } from '@/components/AgentAvatar';
import { SidePanel, sidePanelContentStyle } from '@/components/SidePanel';
import type { AgentSummary } from '@/core/api/types';
import { useI18n } from '@/i18n/I18nProvider';
import { radius, typeScale, useTokens } from '@/theme';

interface ExpertPanelProps {
  /** Requested state; the panel animates toward it. */
  visible: boolean;
  /** Open fraction shared with the chat swipe and the main surface. */
  progress: SharedValue<number>;
  /** The current conversation's expert; fields degrade gracefully. */
  agent: AgentSummary;
  onClose: () => void;
  /** Fired once the close animation has finished — the parent unmounts. */
  onDismissed: () => void;
  /** Opens the full expert detail/settings screen. */
  onOpenDetail: () => void;
}

/**
 * Right-side expert profile panel for a plain conversation: who this
 * expert is, with a way into its full settings. The main chat shows
 * its own configuration panel instead (MainChatPanel) — never this.
 */
export function ExpertPanel({
  visible,
  progress,
  agent,
  onClose,
  onDismissed,
  onOpenDetail,
}: ExpertPanelProps) {
  const t = useTokens();
  const { t: strings } = useI18n();

  const rows: { label: string; value: string }[] = [];
  if (agent.default_model) {
    rows.push({ label: strings.expertPanel.model, value: agent.default_model });
  }
  if (agent.state) {
    rows.push({ label: strings.expertPanel.status, value: agent.state });
  }
  if (agent.persona_mbti) {
    rows.push({ label: strings.expertPanel.persona, value: agent.persona_mbti });
  }
  if (agent.bridge_connection_name) {
    rows.push({ label: strings.expertPanel.source, value: agent.bridge_connection_name });
  }

  return (
    <SidePanel
      visible={visible}
      progress={progress}
      onClose={onClose}
      onDismissed={onDismissed}
      closeLabel={strings.expertPanel.close}
      scrimTestID="expert-panel-scrim"
    >
      <ScrollView
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={sidePanelContentStyle}
      >
        <AgentAvatar
          name={agent.name}
          iconName={agent.icon_name}
          iconUrl={agent.icon_url}
          color={agent.color}
          size={72}
          fallbackTextSecondary={t.textSecondary}
        />
        <Text style={[styles.name, { color: t.textPrimary }]}>{agent.name}</Text>
        {agent.description ? (
          <Text style={[styles.description, { color: t.textSecondary }]}>{agent.description}</Text>
        ) : null}
        {rows.length > 0 ? (
          <View style={[styles.card, { backgroundColor: t.surface }]}>
            {rows.map((row, index) => (
              <View
                key={row.label}
                style={[
                  styles.row,
                  index > 0 && {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: t.borderSubtle,
                  },
                ]}
              >
                <Text style={[styles.rowLabel, { color: t.textSecondary }]}>{row.label}</Text>
                <Text style={[styles.rowValue, { color: t.textPrimary }]} numberOfLines={2}>
                  {row.value}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        {agent.welcome_message ? (
          <Text style={[styles.welcome, { color: t.textSecondary }]}>{agent.welcome_message}</Text>
        ) : null}
        <Pressable
          onPress={onOpenDetail}
          accessibilityRole="button"
          accessibilityLabel={strings.expertPanel.openDetail}
          style={[styles.detailButton, { backgroundColor: t.controlTint }]}
        >
          <Text style={[styles.detailLabel, { color: t.onControl }]}>
            {strings.expertPanel.openDetail}
          </Text>
        </Pressable>
      </ScrollView>
    </SidePanel>
  );
}

const styles = StyleSheet.create({
  name: {
    ...typeScale.title2,
    fontWeight: '700',
  },
  description: {
    ...typeScale.body,
  },
  card: {
    borderRadius: radius.card,
    paddingHorizontal: 16,
  },
  row: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
    paddingVertical: 10,
  },
  rowLabel: {
    ...typeScale.subheadline,
  },
  rowValue: {
    ...typeScale.subheadline,
    fontWeight: '600',
    flexShrink: 1,
    textAlign: 'right',
  },
  welcome: {
    ...typeScale.subheadline,
  },
  detailButton: {
    minHeight: 44,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  detailLabel: {
    ...typeScale.body,
    fontWeight: '600',
  },
});
