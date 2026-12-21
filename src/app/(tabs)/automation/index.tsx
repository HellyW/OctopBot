import { Alert, RefreshControl, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useCallback, useRef, useState, useEffect } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useFocusEffect } from 'expo-router';
import { CalendarClock } from '@/platform/icons';

import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { useTabBarFootprint } from '@/platform/tab-bar';
import { ActionSheet } from '@/platform/action-sheet';
import { AgentAvatar } from '@/components/AgentAvatar';
import { ListGroup, ListRow } from '@/components/List';
import { EmptyState, LoadErrorState, RefreshNotice, SkeletonList } from '@/components/ListStates';
import { PressableHighlight } from '@/components/PressableHighlight';
import { AgentsApi } from '@/core/api/agents';
import { CronApi } from '@/core/api/knowledge';
import { classifyLoadError, type LoadErrorKind } from '@/core/api/load-error';
import { lastRunOutcome, routineScheduleText } from '@/core/schedule/trigger-text';
import type { AgentSummary, CronJob } from '@/core/api/types';
import { createRequestSequence } from '@/core/request-sequence';
import { cacheScope } from '@/core/data-cache';
import { useAuth } from '@/features/auth';
import { readDataCache, writeDataCache } from '@/platform/data-cache';
import { useAppShell } from '@/features/app-shell';
import { putChatHandoff } from '@/features/chat-handoff';
import { seedCronDetail } from '@/features/cron-handoff';
import { RoutineBuilderSheet } from '@/features/RoutineBuilderSheet';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import {
  continuousCorners,
  layout,
  radius,
  typeScale,
  useTokens,
  useReadableGutters,
} from '@/theme';
import { pickSuggestedRoutines, resolveTaskExamples } from '@/utils/quick-prompts';
import { reinsertJob } from '@/utils/routine-edit';

const MAX_SUGGESTED_ROUTINES = 3;

type RowStatusKind = 'started' | 'runFailed' | 'toggleFailed' | 'deleteFailed';

interface AgentCrons {
  agent: AgentSummary;
  jobs: CronJob[];
  examples: string[];
}

/**
 * 自动化 — the cron roster grouped by expert, with live enable/disable
 * toggles, run-now/delete on long-press, a routine builder behind the
 * header's +, and the server's per-expert routine suggestions for experts
 * that have no jobs yet (a tap drafts the schedule in a chat — natural
 * language routines are created conversationally, not parsed here).
 */
export default function AutomationScreen() {
  const tokens = useTokens();
  const { t: strings, locale } = useI18n();
  const { openDrawer } = useAppShell();
  const { httpClient, user, ready, baseUrl } = useAuth();
  const router = useRouter();
  const tabBarFootprint = useTabBarFootprint();
  const gutters = useReadableGutters();
  const [roster, setRoster] = useState<AgentCrons[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  // True once a load has succeeded; until then an empty roster means
  // "not loaded yet" (or failed), never "no routines".
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<LoadErrorKind | null>(null);
  // Focus, pull-to-refresh and a failed delete all reload; only the newest
  // reply may replace the roster.
  const [requests] = useState(createRequestSequence);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [jobActions, setJobActions] = useState<{ agent: AgentSummary; job: CronJob } | null>(null);
  // Last row action outcome (run now, or a failed toggle or delete), sticky
  // until fresh data supersedes it — a timed flash would be invisible to slow
  // assistive tech (and slow automation). Haptics are never the only feedback.
  const [rowStatus, setRowStatus] = useState<{ id: string; kind: RowStatusKind } | null>(null);
  // Jobs whose run-now request is in flight: one run per tap, since a second
  // request would start a second model turn.
  const [startingIds, setStartingIds] = useState<ReadonlySet<string>>(() => new Set());
  // Server timezone the schedules run in, for the builder's note.
  const [timezone, setTimezone] = useState<string | null>(null);

  // One source of truth; the roster and the suggestions are views of it, so
  // an optimistic delete can never clobber fresher state or strand an
  // expert that just lost its last job.
  const sections = roster.filter(s => s.jobs.length > 0);
  const suggestions = roster.filter(s => s.jobs.length === 0 && s.examples.length > 0);
  const suggestedRows = pickSuggestedRoutines(suggestions, MAX_SUGGESTED_ROUTINES);

  const rosterRef = useRef<AgentCrons[]>([]);
  const lastAlertRef = useRef(0);
  const loadRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const load = useCallback(() => {
    if (!ready || !user) {
      return Promise.resolve();
    }
    const scope = cacheScope(baseUrl, user.id);
    if (scope && rosterRef.current.length === 0) {
      void readDataCache<AgentCrons[]>(scope, 'automation').then(cached => {
        if (cached && cached.length > 0 && rosterRef.current.length === 0) {
          rosterRef.current = cached;
          setRoster(cached);
          setLoaded(true);
        }
      });
    }
    const ticket = requests.begin();
    return (async () => {
      try {
        const agentsApi = new AgentsApi(httpClient);
        const cronApi = new CronApi(httpClient);
        const [agents, settings] = await Promise.all([
          agentsApi.list(),
          cronApi.settings().catch(() => null),
        ]);
        const withJobs = await Promise.all(
          agents.map(async agent => {
            // A failed job list fails the load: treating it as "no jobs"
            // would hide that expert's routines and offer suggestions in
            // their place. Suggestions are decoration and may fail alone.
            const [jobs, welcome] = await Promise.all([
              cronApi.list(agent.agent_id),
              agentsApi.welcome(agent.agent_id).catch(() => null),
            ]);
            return {
              agent,
              jobs,
              examples: resolveTaskExamples(welcome?.task_examples ?? null, locale),
            };
          }),
        );
        if (!ticket.isLatest()) {
          return;
        }
        // Fresh server data supersedes any sticky row status.
        setRowStatus(null);
        setTimezone(settings?.timezone ?? null);
        rosterRef.current = withJobs;
        setRoster(withJobs);
        if (scope) {
          void writeDataCache(scope, 'automation', withJobs);
        }
        setLoaded(true);
        setLoadError(null);
      } catch (error) {
        // Keep the previous list on refresh failures; the notice says so.
        if (ticket.isLatest()) {
          setLoadError(classifyLoadError(error));
          const now = Date.now();
          if (rosterRef.current.length > 0 && now - lastAlertRef.current > 60_000) {
            lastAlertRef.current = now;
            Alert.alert(strings.loadError.title, strings.loadError.refreshFailed, [
              { text: strings.common.cancel, style: 'cancel' },
              { text: strings.loadError.retry, onPress: () => void loadRef.current() },
            ]);
          }
        }
      }
    })();
  }, [ready, user, httpClient, locale, requests, baseUrl, strings]);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  const retry = () => {
    setLoadError(null);
    void load();
  };

  // Focus, not just mount: a routine created conversationally in the chat
  // tab must be visible when the user comes back here.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const toggle = (agentId: string, job: CronJob, next: boolean) => {
    // Optimistic flip; revert on failure. Functional updates so a concurrent
    // load/create cannot be clobbered by a stale snapshot.
    const flip = (enabled: boolean) => (prev: AgentCrons[]) =>
      prev.map(s =>
        s.agent.agent_id === agentId
          ? { ...s, jobs: s.jobs.map(j => (j.id === job.id ? { ...j, enabled } : j)) }
          : s,
      );
    setRoster(flip(next));
    if (rowStatus?.id === job.id) {
      setRowStatus(null);
    }
    void new CronApi(httpClient).update(agentId, job.id, { enabled: next }).catch(() => {
      haptics.notify('error');
      setRoster(flip(!next));
      setRowStatus({ id: job.id, kind: 'toggleFailed' });
    });
  };

  const setStarting = (id: string, starting: boolean) => {
    setStartingIds(prev => {
      const nextIds = new Set(prev);
      if (starting) {
        nextIds.add(id);
      } else {
        nextIds.delete(id);
      }
      return nextIds;
    });
  };

  const runNow = (agentId: string, job: CronJob) => {
    if (startingIds.has(job.id)) {
      return;
    }
    setStarting(job.id, true);
    void new CronApi(httpClient)
      .runNow(agentId, job.id)
      .then(() => {
        haptics.impact();
        setRowStatus({ id: job.id, kind: 'started' });
      })
      .catch(() => {
        haptics.notify('error');
        setRowStatus({ id: job.id, kind: 'runFailed' });
      })
      .finally(() => {
        setStarting(job.id, false);
      });
  };

  const removeJob = (agentId: string, job: CronJob) => {
    // Where the row sat, so a failed delete puts it back in place.
    const position =
      roster.find(s => s.agent.agent_id === agentId)?.jobs.findIndex(j => j.id === job.id) ?? -1;
    // Functional update: the confirmation dialog can outlive a refresh, so
    // apply the delete to the latest roster, not a render-time snapshot.
    // An expert whose last job is deleted drops out of the roster view and
    // resurfaces under "Suggested routines" automatically (derived above).
    setRoster(prev =>
      prev.map(s =>
        s.agent.agent_id === agentId ? { ...s, jobs: s.jobs.filter(j => j.id !== job.id) } : s,
      ),
    );
    void new CronApi(httpClient)
      .remove(agentId, job.id)
      .then(() => haptics.impact())
      .catch(() => {
        // Put the row back and say why on it; a reload here would clear the
        // status line along with the stale data.
        haptics.notify('error');
        setRoster(prev =>
          prev.map(s =>
            s.agent.agent_id === agentId && !s.jobs.some(j => j.id === job.id)
              ? { ...s, jobs: reinsertJob(s.jobs, job, position) }
              : s,
          ),
        );
        setRowStatus({ id: job.id, kind: 'deleteFailed' });
      });
  };

  const confirmRemoveJob = (agentId: string, job: CronJob) => {
    Alert.alert(strings.automation.deleteTitle, strings.automation.deleteBody, [
      { text: strings.common.cancel, style: 'cancel' },
      {
        text: strings.automation.delete,
        style: 'destructive',
        onPress: () => removeJob(agentId, job),
      },
    ]);
  };

  // Suggested routines are natural-language schedules ("Every day at 09:00,
  // …") — the expert creates the cron conversationally, so a tap drafts the
  // sentence in a new chat instead of parsing it client-side.
  const draftRoutine = (agent: AgentSummary, text: string) => {
    const handoff = putChatHandoff(text, [], 'draft');
    router.push({
      pathname: '/chat/[threadId]',
      params: { threadId: 'new', agent: agent.agent_id, title: agent.name, handoff },
    });
  };

  // Rows and the action sheet truncate visually — a hard string slice reads
  // as a complete sentence with no sign it continues.
  const jobTitle = (job: CronJob): string =>
    job.name && job.name.trim().length > 0 ? job.name : job.prompt;

  const statusText = (kind: RowStatusKind): string => {
    switch (kind) {
      case 'started':
        return strings.automation.runNowStarted;
      case 'runFailed':
        return strings.automation.runNowFailed;
      case 'toggleFailed':
        return strings.automation.toggleFailed;
      case 'deleteFailed':
        return strings.automation.deleteFailed;
    }
  };

  // A pending or failed row action, when there is one to report.
  const rowNotice = (job: CronJob): { text: string; failed: boolean } | null => {
    if (startingIds.has(job.id)) {
      return { text: strings.automation.runNowStarting, failed: false };
    }
    if (rowStatus?.id === job.id) {
      return { text: statusText(rowStatus.kind), failed: rowStatus.kind !== 'started' };
    }
    return null;
  };

  // The schedule in words (the server sends no next-run time), plus a note
  // when the last run failed.
  const scheduleLine = (job: CronJob): string => {
    const schedule = routineScheduleText(job.trigger, {
      ...strings.automation.schedule,
      intervalEvery: strings.automation.intervalEvery,
    });
    return lastRunOutcome(job.last_status) === 'error'
      ? `${schedule} · ${strings.automation.lastRunFailed}`
      : schedule;
  };

  return (
    <View style={[styles.screen, { backgroundColor: tokens.groupedBg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader
          title={strings.automation.title}
          onMenu={openDrawer}
          onCompose={() => setBuilderOpen(true)}
          composeLabel={strings.automation.newRoutine}
          composeSymbol="newRoutine"
        />
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={[styles.content, gutters, { paddingBottom: tabBarFootprint }]}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void load().finally(() => setRefreshing(false));
              }}
            />
          }
        >
          {!loaded && loadError === null ? <SkeletonList rows={3} /> : null}
          {!loaded && loadError !== null ? (
            <LoadErrorState
              title={strings.automation.errorTitle}
              error={loadError}
              onRetry={retry}
              retryTestID="automation-retry"
            />
          ) : null}
          {loaded && loadError !== null ? (
            <RefreshNotice
              onRetry={() => {
                setRefreshing(true);
                void load().finally(() => setRefreshing(false));
              }}
              testID="automation-refresh-failed"
            />
          ) : null}
          {sections.map(({ agent, jobs }) => (
            <View key={agent.agent_id} style={styles.section}>
              <View style={styles.sectionHead}>
                <AgentAvatar
                  name={agent.name}
                  iconName={agent.icon_name}
                  iconUrl={agent.icon_url}
                  color={agent.color}
                  size={20}
                  fallbackTextSecondary={tokens.textSecondary}
                />
                <Text
                  accessibilityRole="header"
                  style={[styles.sectionTitle, { color: tokens.textPrimary }]}
                  numberOfLines={1}
                  ellipsizeMode="tail"
                >
                  {agent.name}
                </Text>
              </View>
              <View
                style={[
                  styles.group,
                  { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
                ]}
              >
                {jobs.map((job, index) => {
                  const name = job.name && job.name.trim().length > 0 ? job.name : job.prompt;
                  const notice = rowNotice(job);
                  return (
                    <View
                      key={job.id}
                      testID={`automation-job-${job.id}`}
                      style={[
                        styles.jobRow,
                        { borderBottomColor: tokens.separator },
                        index === jobs.length - 1 ? styles.jobRowLast : null,
                      ]}
                    >
                      <PressableHighlight
                        accessibilityRole="button"
                        accessibilityHint={strings.automation.jobActionsHint}
                        highlightInset="flush"
                        highlightRadius={radius.field}
                        style={styles.jobMeta}
                        onPress={() => {
                          haptics.selection();
                          seedCronDetail(agent, job);
                          router.push({
                            pathname: '/automation/[cronId]',
                            params: { cronId: job.id, agentId: agent.agent_id },
                          });
                        }}
                        onLongPress={() => {
                          haptics.impact('medium');
                          setJobActions({ agent, job });
                        }}
                      >
                        <Text
                          style={[styles.jobName, { color: tokens.textBody }]}
                          numberOfLines={1}
                        >
                          {name}
                        </Text>
                        <Text
                          accessibilityLiveRegion={notice ? 'polite' : undefined}
                          style={[
                            styles.jobTrigger,
                            { color: notice?.failed ? tokens.danger : tokens.textTertiary },
                          ]}
                          numberOfLines={1}
                        >
                          {notice ? notice.text : scheduleLine(job)}
                        </Text>
                      </PressableHighlight>
                      <Switch
                        accessibilityLabel={name}
                        value={job.enabled}
                        onValueChange={next => {
                          haptics.selection();
                          toggle(agent.agent_id, job, next);
                        }}
                        trackColor={{ true: tokens.switchOn, false: tokens.fill }}
                        thumbColor={tokens.switchThumb}
                        ios_backgroundColor={tokens.fill}
                      />
                    </View>
                  );
                })}
              </View>
            </View>
          ))}
          {loaded && sections.length === 0 ? (
            <EmptyState
              icon={<CalendarClock size={26} color={tokens.textTertiary} />}
              title={strings.automation.emptyTitle}
              hint={strings.automation.emptyHint}
              inline={suggestedRows.length > 0}
              action={{
                label: strings.automation.newRoutine,
                onPress: () => setBuilderOpen(true),
                testID: 'automation-create-empty',
              }}
            />
          ) : null}
          {loaded && suggestedRows.length > 0 ? (
            <View style={styles.section} testID="automation-suggested">
              <Text
                accessibilityRole="header"
                style={[styles.sectionTitle, { color: tokens.textPrimary }]}
              >
                {strings.automation.suggestedTitle}
              </Text>
              <ListGroup footer={strings.automation.suggestedHint}>
                {suggestedRows.map(({ agent, text, exampleIndex }, rowIndex, rows) => (
                  <ListRow
                    key={`${agent.agent_id}-${exampleIndex}`}
                    title={agent.name}
                    subtitle={text}
                    leading={
                      <AgentAvatar
                        name={agent.name}
                        iconName={agent.icon_name}
                        iconUrl={agent.icon_url}
                        color={agent.color}
                        size={20}
                        fallbackTextSecondary={tokens.textSecondary}
                      />
                    }
                    onPress={() => draftRoutine(agent, text)}
                    testID={`automation-suggestion-${agent.agent_id}-${exampleIndex}`}
                    last={rowIndex === rows.length - 1}
                  />
                ))}
              </ListGroup>
            </View>
          ) : null}
        </ScrollView>
      </SafeAreaView>

      <RoutineBuilderSheet
        visible={builderOpen}
        onClose={() => setBuilderOpen(false)}
        agents={roster.map(s => s.agent)}
        timezone={timezone}
        onCreated={() => {
          void load();
        }}
      />

      <ActionSheet
        visible={jobActions !== null}
        title={jobActions ? jobTitle(jobActions.job) : ''}
        items={[
          // Hidden while that job's run is starting, so it cannot fire twice.
          ...(jobActions && startingIds.has(jobActions.job.id)
            ? []
            : [
                {
                  label: strings.automation.runNow,
                  onPress: () => {
                    if (jobActions) {
                      runNow(jobActions.agent.agent_id, jobActions.job);
                    }
                  },
                },
              ]),
          {
            label: strings.automation.delete,
            destructive: true,
            onPress: () => {
              if (jobActions) {
                confirmRemoveJob(jobActions.agent.agent_id, jobActions.job);
              }
            },
          },
        ]}
        cancelLabel={strings.common.cancel}
        dismissLabel={strings.a11y.closeSheet}
        onClose={() => setJobActions(null)}
        testID="routine-actions"
      />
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
  section: {
    gap: 8,
  },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 2,
  },
  sectionTitle: {
    ...typeScale.subheadline,
    fontWeight: '600',
    flexShrink: 1,
  },
  group: {
    borderRadius: radius.card,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    paddingLeft: layout.screenMargin,
  },
  jobRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 60,
    paddingRight: layout.screenMargin,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  jobRowLast: {
    borderBottomWidth: 0,
  },
  jobMeta: {
    flex: 1,
    gap: 2,
    justifyContent: 'center',
    minHeight: 44,
    borderRadius: radius.field,
    ...continuousCorners,
    paddingHorizontal: 8,
    marginLeft: -8,
    paddingVertical: 4,
  },
  jobName: {
    ...typeScale.body,
  },
  jobTrigger: {
    ...typeScale.footnote,
  },
});
