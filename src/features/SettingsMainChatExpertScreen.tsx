import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { SettingsRow, SettingsSection } from '@/components/Settings';
import { cacheScope } from '@/core/data-cache';
import { feedbackSummary, parseFeedbackStats } from '@/core/routing-strategy';
import {
  forgetClassifierExpert,
  isClassifierExpertName,
  readClassifierExpertRecord,
  type ClassifierExpertRecord,
} from '@/features/main-chat';
import { useAuth } from '@/features/auth';
import { useChatPreferences } from '@/features/chat-preferences-context';
import { SettingsPage, useAgents } from '@/features/settings-shared';
import { useI18n } from '@/i18n/I18nProvider';
import { readDataCache } from '@/platform/data-cache';
import { haptics } from '@/platform/haptics';
import { layout, typeScale, useTokens } from '@/theme';

/** data-cache key the main chat writes routing feedback stats under. */
const FEEDBACK_STATS_KEY = 'routing-feedback-stats';

type FeedbackRow = ReturnType<typeof feedbackSummary>[number];

/**
 * 设置 → 默认主聊专家: automatic routing, or one expert pinned as the
 * main chat's router and fallback answerer. Below the picker, the
 * 分配反馈 section summarises how routing has actually gone per expert
 * (right/wrong taps and reassignments recorded on this device), so a
 * remit that keeps missing can be spotted and reworded.
 */
export function SettingsMainChatExpertScreen() {
  const { t: strings } = useI18n();
  const chatPreferences = useChatPreferences();
  const agents = useAgents();
  const { baseUrl, user } = useAuth();
  // null until the cache read lands, so the empty state never flashes
  // ahead of real data.
  const [feedback, setFeedback] = useState<FeedbackRow[] | null>(null);
  const [classifier, setClassifier] = useState<ClassifierExpertRecord | null>(null);
  const scope = cacheScope(baseUrl, user?.id ?? null);
  // Signed out (no scope) there is nothing recorded to show.
  const shownFeedback = scope ? feedback : [];

  useEffect(() => {
    if (!scope) {
      return;
    }
    let cancelled = false;
    void readClassifierExpertRecord(scope).then(row => {
      if (!cancelled) setClassifier(row);
    });
    void readDataCache<unknown>(scope, FEEDBACK_STATS_KEY)
      .then(raw => {
        if (!cancelled) {
          setFeedback(feedbackSummary(parseFeedbackStats(raw)));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFeedback([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [scope]);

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
        {agents
          .filter(agent => !isClassifierExpertName(agent.name))
          .map((agent, index, visible) => (
          <SettingsRow
            key={agent.agent_id}
            title={agent.name}
            selected={chatPreferences.mainChatExpertId === agent.agent_id}
            last={index === visible.length - 1}
            testID={`settings-main-chat-expert-${agent.agent_id}`}
            onPress={() => {
              haptics.selection();
              chatPreferences.update({ mainChatExpertId: agent.agent_id });
            }}
          />
        ))}
      </SettingsSection>
      <SettingsSection
        title={strings.settings.classifierExpertTitle}
        footer={strings.settings.classifierExpertFooter}
      >
        <SettingsRow
          title={
            classifier
              ? strings.settings.classifierExpertBody(classifier.name)
              : strings.settings.classifierExpertNone
          }
          testID="settings-classifier-expert"
        />
        <SettingsRow
          title={strings.settings.classifierExpertRebuild}
          last
          testID="settings-classifier-expert-rebuild"
          onPress={() => {
            haptics.selection();
            void forgetClassifierExpert(scope).then(() => setClassifier(null));
          }}
        />
      </SettingsSection>
      {shownFeedback !== null ? (
        <SettingsSection
          title={strings.settings.routingFeedbackTitle}
          footer={strings.settings.routingFeedbackFooter}
        >
          {shownFeedback.length === 0 ? (
            <FeedbackEmptyRow text={strings.settings.routingFeedbackEmpty} />
          ) : (
            shownFeedback.map((row, index) => (
              <FeedbackStatsRow
                key={row.agentId}
                row={row}
                last={index === shownFeedback.length - 1}
              />
            ))
          )}
        </SettingsSection>
      ) : null}
    </SettingsPage>
  );
}

/** One expert's routing record: name, right rate with its sample size,
 *  how often work was reassigned away, and a remit hint when that keeps
 *  happening. Info-only, so a plain accessible element, not a button. */
function FeedbackStatsRow({ row, last }: { row: FeedbackRow; last: boolean }) {
  const { t: strings } = useI18n();
  const tokens = useTokens();
  const detail =
    row.judged > 0 && row.rightRate !== null
      ? `${strings.settings.routingFeedbackRightRate(
          Math.round(row.rightRate * 100),
          row.judged,
        )} · ${strings.settings.routingFeedbackReassigned(row.reassignedFrom)}`
      : `${strings.settings.routingFeedbackNoJudgement} · ${strings.settings.routingFeedbackReassigned(row.reassignedFrom)}`;
  const hint = row.needsRemitHint ? strings.settings.routingFeedbackRemitHint : null;
  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={[row.agentName, detail, hint].filter(Boolean).join(', ')}
      testID={`settings-routing-feedback-${row.agentId}`}
      style={styles.row}
    >
      <View
        style={[
          styles.rowContent,
          { borderBottomColor: tokens.separator },
          last ? styles.rowContentLast : null,
        ]}
      >
        <Text style={[styles.rowTitle, { color: tokens.textBody }]}>{row.agentName}</Text>
        <Text style={[styles.rowDetail, { color: tokens.textSecondary }]}>{detail}</Text>
        {hint ? <Text style={[styles.rowHint, { color: tokens.accent }]}>{hint}</Text> : null}
      </View>
    </View>
  );
}

function FeedbackEmptyRow({ text }: { text: string }) {
  const tokens = useTokens();
  return (
    <View
      accessible
      accessibilityRole="text"
      testID="settings-routing-feedback-empty"
      style={styles.row}
    >
      <View style={[styles.rowContent, styles.rowContentLast]}>
        <Text style={[styles.rowDetail, { color: tokens.textSecondary }]}>{text}</Text>
      </View>
    </View>
  );
}

// Mirrors the SettingsRow anatomy (inset separator, 44pt minimum) for
// rows that carry a detail line under the title.
const styles = StyleSheet.create({
  row: {
    paddingLeft: layout.screenMargin,
  },
  rowContent: {
    minHeight: layout.rowMinHeight,
    justifyContent: 'center',
    gap: 2,
    paddingRight: layout.screenMargin,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowContentLast: {
    borderBottomWidth: 0,
  },
  rowTitle: {
    ...typeScale.body,
  },
  rowDetail: {
    ...typeScale.footnote,
  },
  rowHint: {
    ...typeScale.footnote,
    fontWeight: '500',
  },
});
