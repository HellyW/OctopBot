import { isSpaceExpertName } from '@/core/space-expert';
import { useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';

import { SettingsRow, SettingsSection } from '@/components/Settings';
import { TextPromptSheet } from '@/components/TextPromptSheet';
import { cacheScope } from '@/core/data-cache';
import {
  parseLessons,
  ROUTING_LESSONS_KEY,
  serializeLessons,
  type RoutingLesson,
} from '@/core/routing-lessons';
import {
  parseShadowState,
  ROUTING_SHADOW_KEY,
  routingQualitySummary,
  type RoutingQualitySummary,
} from '@/core/routing-shadow';
import {
  feedbackSummary,
  parseExpertProfiles,
  parseFeedbackStats,
  serializeExpertProfiles,
  type ExpertProfile,
} from '@/core/routing-strategy';
import {
  forgetClassifierExpert,
  isClassifierExpertName,
  readClassifierExpertRecord,
  readRoleSeedRecord,
  seedExpertRole,
  type ClassifierExpertRecord,
} from '@/features/main-chat';
import { roleSeedCurrent, type MainChatRole } from '@/core/main-chat-roles';
import type { AgentSummary } from '@/core/api/types';
import { useAuth } from '@/features/auth';
import { useChatPreferences } from '@/features/chat-preferences-context';
import { SettingsPage, useAgents } from '@/features/settings-shared';
import { useI18n } from '@/i18n/I18nProvider';
import { readDataCache, writeDataCache } from '@/platform/data-cache';
import { haptics } from '@/platform/haptics';
import { layout, typeScale, useTokens } from '@/theme';

/** data-cache key the main chat writes routing feedback stats under. */
const FEEDBACK_STATS_KEY = 'routing-feedback-stats';
const EXPERT_PROFILES_KEY = 'routing-expert-profiles';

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
  const { baseUrl, user, httpClient, token } = useAuth();
  // null until the cache read lands, so the empty state never flashes
  // ahead of real data.
  const [feedback, setFeedback] = useState<FeedbackRow[] | null>(null);
  const [classifier, setClassifier] = useState<ClassifierExpertRecord | null>(null);
  const [quality, setQuality] = useState<RoutingQualitySummary | null>(null);
  const [lessons, setLessons] = useState<RoutingLesson[]>([]);
  const [profiles, setProfiles] = useState<ExpertProfile[]>([]);
  const [editingLesson, setEditingLesson] = useState<RoutingLesson | null>(null);
  const scope = cacheScope(baseUrl, user?.id ?? null);
  const [seedState, setSeedState] = useState<
    Partial<Record<MainChatRole, 'seeding' | 'seeded' | 'pending'>>
  >({});
  const pickRole = (role: MainChatRole, agent: AgentSummary | null) => {
    haptics.selection();
    if (role === 'entry') chatPreferences.update({ mainChatExpertId: agent?.agent_id ?? null });
    if (role === 'classifier')
      chatPreferences.update({ mainChatClassifierExpertId: agent?.agent_id ?? null });
    if (role === 'space')
      chatPreferences.update({ mainChatSpaceExpertId: agent?.agent_id ?? null });
    if (!agent) return;
    // Capability transfer (alpha.84): skill pack + memory digest into
    // the expert's long-term memory; status shown under the picker.
    setSeedState(prev => ({ ...prev, [role]: 'seeding' }));
    void seedExpertRole(
      { http: httpClient, baseUrl: baseUrl ?? '', scope, token: () => token },
      role,
      agent,
    )
      .then(ok => setSeedState(prev => ({ ...prev, [role]: ok ? 'seeded' : 'pending' })))
      .catch(() => setSeedState(prev => ({ ...prev, [role]: 'pending' })));
  };
  useEffect(() => {
    if (!scope) return;
    let cancelled = false;
    void (async () => {
      const roles: [MainChatRole, string | null][] = [
        ['entry', chatPreferences.mainChatExpertId],
        ['classifier', chatPreferences.mainChatClassifierExpertId],
        ['space', chatPreferences.mainChatSpaceExpertId],
      ];
      for (const [role, agentId] of roles) {
        if (!agentId) continue;
        const record = await readRoleSeedRecord(scope, role);
        if (!cancelled && roleSeedCurrent(record, agentId)) {
          setSeedState(prev => ({ ...prev, [role]: 'seeded' }));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // Seed status refreshes when a role assignment changes.
  }, [
    scope,
    chatPreferences.mainChatExpertId,
    chatPreferences.mainChatClassifierExpertId,
    chatPreferences.mainChatSpaceExpertId,
  ]);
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
    void readDataCache<unknown>(scope, ROUTING_SHADOW_KEY)
      .then(raw => {
        if (!cancelled) setQuality(routingQualitySummary(parseShadowState(raw)));
      })
      .catch(() => {
        if (!cancelled) setQuality(routingQualitySummary(parseShadowState(null)));
      });
    void readDataCache<unknown>(scope, ROUTING_LESSONS_KEY)
      .then(raw => {
        if (!cancelled) setLessons(parseLessons(raw));
      })
      .catch(() => undefined);
    void readDataCache<unknown>(scope, EXPERT_PROFILES_KEY)
      .then(raw => {
        if (!cancelled) setProfiles(Object.values(parseExpertProfiles(raw)));
      })
      .catch(() => undefined);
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
          onPress={() => pickRole('entry', null)}
        />
        {agents
          .filter(agent => !isClassifierExpertName(agent.name) && !isSpaceExpertName(agent.name))
          .map((agent, index, visible) => (
            <SettingsRow
              key={agent.agent_id}
              title={agent.name}
              selected={chatPreferences.mainChatExpertId === agent.agent_id}
              last={index === visible.length - 1}
              testID={`settings-main-chat-expert-${agent.agent_id}`}
              onPress={() => pickRole('entry', agent)}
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
      <RolePickerSection
        title={strings.settings.classifierRoleTitle}
        footer={strings.settings.classifierRoleHint}
        autoTitle={strings.settings.classifierRoleAuto}
        agents={agents}
        selectedId={chatPreferences.mainChatClassifierExpertId}
        seedState={seedState.classifier}
        testIDPrefix="settings-classifier-role"
        onPick={agent => pickRole('classifier', agent)}
      />
      <RolePickerSection
        title={strings.settings.spaceRoleTitle}
        footer={strings.settings.spaceRoleHint}
        autoTitle={strings.settings.spaceRoleAuto}
        agents={agents}
        selectedId={chatPreferences.mainChatSpaceExpertId}
        seedState={seedState.space}
        testIDPrefix="settings-space-role"
        onPick={agent => pickRole('space', agent)}
      />
      {scope && quality ? (
        <SettingsSection
          title={strings.settings.routingQualityTitle}
          footer={strings.settings.routingQualityFooter}
        >
          {quality.decisions === 0 ? (
            <FeedbackEmptyRow text={strings.settings.routingQualityEmpty} />
          ) : (
            <InfoRow
              title={strings.settings.routingQualityDecisions(quality.decisions)}
              detail={[
                quality.cascadeRate !== null
                  ? strings.settings.routingQualityCascade(Math.round(quality.cascadeRate * 100))
                  : null,
                quality.classifierRate !== null
                  ? strings.settings.routingQualityClassifier(
                      Math.round(quality.classifierRate * 100),
                    )
                  : null,
                quality.contextRate !== null
                  ? strings.settings.routingQualityContext(Math.round(quality.contextRate * 100))
                  : null,
                quality.rightRate !== null
                  ? strings.settings.routingQualityRightRate(
                      Math.round(quality.rightRate * 100),
                      quality.judged,
                    )
                  : null,
                strings.settings.routingQualityThresholds(
                  quality.thresholds.minScore.toFixed(2),
                  quality.thresholds.minMargin.toFixed(2),
                ),
              ]
                .filter(Boolean)
                .join(' · ')}
              last
              testID="settings-routing-quality"
            />
          )}
        </SettingsSection>
      ) : null}
      {scope ? (
        <SettingsSection
          title={strings.settings.routingLessonsTitle}
          footer={strings.settings.routingLessonsFooter}
        >
          {lessons.length === 0 ? (
            <FeedbackEmptyRow text={strings.settings.routingLessonsEmpty} />
          ) : (
            lessons.map((lesson, index) => (
              <InfoRow
                key={lesson.id}
                title={`${lesson.sceneText || lesson.keywords.join(' ')} ${strings.settings.routingLessonTo(lesson.toAgentName)}`}
                detail={[
                  lesson.reason,
                  lesson.hits > 1 ? strings.settings.routingLessonHits(lesson.hits) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                last={index === lessons.length - 1}
                testID={`settings-routing-lesson-${lesson.id}`}
                actions={[
                  {
                    label: strings.settings.routingMemoryEdit,
                    onPress: () => setEditingLesson(lesson),
                  },
                  {
                    label: strings.settings.routingMemoryDelete,
                    destructive: true,
                    onPress: () =>
                      Alert.alert(
                        strings.settings.routingLessonDeleteTitle,
                        strings.settings.routingLessonDeleteMessage,
                        [
                          { text: strings.common.cancel, style: 'cancel' },
                          {
                            text: strings.settings.routingMemoryDelete,
                            style: 'destructive',
                            onPress: () => {
                              const next = lessons.filter(row => row.id !== lesson.id);
                              setLessons(next);
                              void writeDataCache(
                                scope,
                                ROUTING_LESSONS_KEY,
                                serializeLessons(next),
                              );
                            },
                          },
                        ],
                      ),
                  },
                ]}
              />
            ))
          )}
        </SettingsSection>
      ) : null}
      {scope && profiles.length > 0 ? (
        <SettingsSection title={strings.settings.routingProfilesTitle}>
          {profiles.map((profile, index) => {
            const agent = agents.find(row => row.agent_id === profile.agentId);
            return (
              <InfoRow
                key={profile.agentId}
                title={agent?.name ?? profile.agentId}
                detail={[
                  profile.remitDescription
                    ? strings.settings.routingProfileRemit(profile.remitDescription)
                    : null,
                  profile.keywords.length
                    ? strings.settings.routingProfileKeywords(
                        profile.keywords.slice(0, 8).join('、'),
                      )
                    : null,
                ]
                  .filter(Boolean)
                  .join('\n')}
                last={index === profiles.length - 1}
                testID={`settings-routing-profile-${profile.agentId}`}
                actions={[
                  {
                    label: strings.settings.routingMemoryDelete,
                    destructive: true,
                    onPress: () =>
                      Alert.alert(
                        strings.settings.routingProfileDeleteTitle,
                        strings.settings.routingProfileDeleteMessage,
                        [
                          { text: strings.common.cancel, style: 'cancel' },
                          {
                            text: strings.settings.routingMemoryDelete,
                            style: 'destructive',
                            onPress: () => {
                              const next = profiles.filter(row => row.agentId !== profile.agentId);
                              setProfiles(next);
                              void writeDataCache(
                                scope,
                                EXPERT_PROFILES_KEY,
                                serializeExpertProfiles(
                                  Object.fromEntries(next.map(row => [row.agentId, row])),
                                ),
                              );
                            },
                          },
                        ],
                      ),
                  },
                ]}
              />
            );
          })}
        </SettingsSection>
      ) : null}
      <TextPromptSheet
        visible={editingLesson !== null}
        title={strings.settings.routingLessonEdit}
        message={strings.settings.routingLessonEditHint}
        defaultValue={editingLesson?.reason ?? ''}
        submitLabel={strings.settings.routingMemorySave}
        cancelLabel={strings.common.cancel}
        dismissLabel={strings.common.close}
        testID="settings-routing-lesson-edit"
        onClose={() => setEditingLesson(null)}
        onSubmit={value => {
          if (!scope || !editingLesson) return;
          const next = lessons.map(row =>
            row.id === editingLesson.id ? { ...row, reason: value.slice(0, 300) } : row,
          );
          setLessons(next);
          void writeDataCache(scope, ROUTING_LESSONS_KEY, serializeLessons(next));
        }}
      />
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

function RolePickerSection({
  title,
  footer,
  autoTitle,
  agents,
  selectedId,
  seedState,
  testIDPrefix,
  onPick,
}: {
  title: string;
  footer: string;
  autoTitle: string;
  agents: AgentSummary[];
  selectedId: string | null;
  seedState?: 'seeding' | 'seeded' | 'pending';
  testIDPrefix: string;
  onPick: (agent: AgentSummary | null) => void;
}) {
  const { t: strings } = useI18n();
  const visible = agents.filter(
    agent => !isClassifierExpertName(agent.name) && !isSpaceExpertName(agent.name),
  );
  return (
    <SettingsSection title={title} footer={footer}>
      <SettingsRow
        title={autoTitle}
        selected={selectedId === null || !agents.some(a => a.agent_id === selectedId)}
        testID={`${testIDPrefix}-auto`}
        onPress={() => onPick(null)}
      />
      {visible.map(agent => (
        <SettingsRow
          key={agent.agent_id}
          title={agent.name}
          selected={selectedId === agent.agent_id}
          testID={`${testIDPrefix}-${agent.agent_id}`}
          onPress={() => onPick(agent)}
        />
      ))}
      {selectedId && seedState ? (
        <SettingsRow
          title={
            seedState === 'seeded'
              ? strings.settings.roleSeeded
              : seedState === 'seeding'
                ? strings.settings.roleSeeding
                : strings.settings.roleSeedPending
          }
          last
          testID={`${testIDPrefix}-seed-state`}
        />
      ) : null}
    </SettingsSection>
  );
}

/** Info row with optional text actions (alpha.49 memory management). */
function InfoRow({
  title,
  detail,
  last,
  testID,
  actions = [],
}: {
  title: string;
  detail: string;
  last: boolean;
  testID: string;
  actions?: { label: string; destructive?: boolean; onPress: () => void }[];
}) {
  const tokens = useTokens();
  return (
    <View testID={testID} style={styles.row}>
      <View
        style={[
          styles.rowContent,
          { borderBottomColor: tokens.separator },
          last ? styles.rowContentLast : null,
        ]}
      >
        <Text style={[styles.rowTitle, { color: tokens.textBody }]}>{title}</Text>
        {detail ? (
          <Text style={[styles.rowDetail, { color: tokens.textSecondary }]}>{detail}</Text>
        ) : null}
        {actions.length ? (
          <View style={styles.actions}>
            {actions.map(action => (
              <Pressable
                key={action.label}
                accessibilityRole="button"
                accessibilityLabel={action.label}
                hitSlop={8}
                onPress={action.onPress}
              >
                <Text
                  style={[
                    styles.actionText,
                    { color: action.destructive ? tokens.danger : tokens.accent },
                  ]}
                >
                  {action.label}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    </View>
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
  actions: { flexDirection: 'row', gap: 16, paddingTop: 2 },
  actionText: { ...typeScale.footnote, fontWeight: '600' },
  rowHint: {
    ...typeScale.footnote,
    fontWeight: '500',
  },
});
