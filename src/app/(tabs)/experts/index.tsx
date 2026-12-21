import { Alert, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Info, Search, UserPlus, Users } from '@/platform/icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useCallback, useMemo, useRef, useState, useEffect } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';

import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { useTabBarFootprint } from '@/platform/tab-bar';
import { AgentAvatar } from '@/components/AgentAvatar';
import { IconButton } from '@/components/IconButton';
import { ListGroup, ListRow } from '@/components/List';
import { EmptyState, LoadErrorState, RefreshNotice, SkeletonList } from '@/components/ListStates';
import { SearchField } from '@/components/SearchField';
import { agentRuntimePhase, describeStartError } from '@/core/agent-runtime';
import type { AgentSummary } from '@/core/api/types';
import { classifyLoadError, type LoadErrorKind } from '@/core/api/load-error';
import { createRequestSequence } from '@/core/request-sequence';
import { cacheScope } from '@/core/data-cache';
import { fetchAgents, useAuth } from '@/features/auth';
import { readDataCache, writeDataCache } from '@/platform/data-cache';
import { useAppShell } from '@/features/app-shell';
import { requestChatHomeAgent } from '@/features/chat-entry';
import { ExpertCreateSheet } from '@/features/ExpertCreateSheet';
import { writeLastAgentId } from '@/features/last-agent-store';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { layout, useTokens, useReadableGutters } from '@/theme';
import { groupExpertsByConnection } from '@/core/bridge/roster';
import { filterAgents } from '@/utils/filter-agents';
import { remoteExpertTag } from '@/utils/remote-expert';

/**
 * 专家 — the live expert roster as an inset-grouped list: avatar, name,
 * description and runtime state per row, filtered by the search field above
 * it. Each row opens a chat with that expert.
 */
export default function ExpertsScreen() {
  const tokens = useTokens();
  const { t: strings } = useI18n();
  const { openDrawer } = useAppShell();
  const { httpClient, user, ready, baseUrl } = useAuth();
  const router = useRouter();
  const tabBarFootprint = useTabBarFootprint();
  const gutters = useReadableGutters();
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<LoadErrorKind | null>(null);
  const [query, setQuery] = useState('');
  const [requests] = useState(createRequestSequence);
  const [createOpen, setCreateOpen] = useState(false);

  const agentsRef = useRef<AgentSummary[]>([]);
  const lastAlertRef = useRef(0);
  const loadRef = useRef<() => void>(() => undefined);
  const load = useCallback(() => {
    if (!ready || !user) {
      return;
    }
    const scope = cacheScope(baseUrl, user.id);
    // Cached roster first (no blank/skeleton on reopen), network replaces it.
    if (scope && agentsRef.current.length === 0) {
      void readDataCache<AgentSummary[]>(scope, 'experts').then(cached => {
        if (cached && cached.length > 0 && agentsRef.current.length === 0) {
          agentsRef.current = cached;
          setAgents(cached);
          setLoaded(true);
        }
      });
    }
    const ticket = requests.begin();
    void fetchAgents(httpClient, user)
      .then(next => {
        if (ticket.isLatest()) {
          agentsRef.current = next;
          setAgents(next);
          setLoadError(null);
          if (scope) {
            void writeDataCache(scope, 'experts', next);
          }
        }
      })
      .catch((error: unknown) => {
        if (ticket.isLatest()) {
          setLoadError(classifyLoadError(error));
          // Cached rows stay on screen; say so in a dialog (throttled).
          const now = Date.now();
          if (agentsRef.current.length > 0 && now - lastAlertRef.current > 60_000) {
            lastAlertRef.current = now;
            Alert.alert(strings.loadError.title, strings.loadError.refreshFailed, [
              { text: strings.common.cancel, style: 'cancel' },
              { text: strings.loadError.retry, onPress: () => loadRef.current() },
            ]);
          }
        }
      })
      .finally(() => {
        if (ticket.isLatest()) {
          setLoaded(true);
          setRefreshing(false);
        }
      });
  }, [ready, user, httpClient, requests, baseUrl, strings]);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  // Re-read on focus: an expert started from its chat shows as running here.
  useFocusEffect(load);

  const refresh = () => {
    setRefreshing(true);
    load();
  };

  const retry = () => {
    setLoadError(null);
    setLoaded(false);
    load();
  };

  const openChat = (agent: AgentSummary) => {
    void writeLastAgentId(agent.agent_id);
    requestChatHomeAgent(agent);
    router.navigate('/chat');
  };

  const openDetail = (agent: AgentSummary) => {
    router.push({
      pathname: '/experts/[agentId]',
      params: { agentId: agent.agent_id, name: agent.name },
    });
  };

  const filtered = useMemo(() => filterAgents(agents, query), [agents, query]);
  const grouped = useMemo(
    () => groupExpertsByConnection(filtered, strings.experts.localGroup),
    [filtered, strings.experts.localGroup],
  );
  // A lone local list stays unlabelled. Headers appear once a cloud link is in the roster.
  const showGroupHeaders = filtered.some(agent => agent.bridge);
  const noMatch = loaded && agents.length > 0 && filtered.length === 0;

  return (
    <View style={[styles.screen, { backgroundColor: tokens.groupedBg }]} testID="experts-list">
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader
          title={strings.experts.title}
          subtitle={loaded && agents.length > 0 ? strings.experts.count(agents.length) : undefined}
          onMenu={openDrawer}
          onCompose={() => setCreateOpen(true)}
          composeLabel={strings.expertCreate.action}
          composeIcon={<UserPlus size={21} color={tokens.textBody} />}
          composeSymbol="person.badge.plus"
        />
        <View style={[styles.searchWrap, gutters]}>
          <SearchField
            value={query}
            onChangeText={setQuery}
            placeholder={strings.experts.searchPlaceholder}
            clearLabel={strings.experts.clearSearch}
            testID="experts-search"
          />
        </View>
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={[styles.content, gutters, { paddingBottom: tabBarFootprint }]}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
        >
          {!loaded && loadError === null ? <SkeletonList /> : null}
          {!loaded && loadError !== null ? (
            <LoadErrorState
              title={strings.experts.errorTitle}
              error={loadError}
              onRetry={retry}
              retryTestID="experts-retry"
            />
          ) : null}
          {loaded && loadError !== null ? (
            <RefreshNotice onRetry={refresh} testID="experts-refresh-failed" />
          ) : null}
          {grouped.map(group => (
            <ListGroup key={group.key} header={showGroupHeaders ? group.label : undefined}>
              {group.agents.map((agent, index) => {
                // A stopped expert is not an error state: it stays in the
                // list and recedes, with its state as the trailing value.
                // Its chat offers Start / Retry; a failed start shows why.
                const phase = agentRuntimePhase(agent.state);
                const muted = agent.state !== 'running';
                const status =
                  phase === 'running' || phase === 'unknown'
                    ? undefined
                    : strings.expertRuntime.status[phase];
                const subtitle =
                  (phase === 'failed'
                    ? describeStartError(agent.last_error, strings.expertRuntime.startErrors)
                    : null) ??
                  agent.description ??
                  undefined;
                return (
                  <ListRow
                    tag={remoteExpertTag(agent, strings.experts.remoteTag)}
                    key={agent.agent_id}
                    title={agent.name}
                    subtitle={subtitle}
                    value={status}
                    leading={
                      <AgentAvatar
                        name={agent.name}
                        iconName={agent.icon_name}
                        iconUrl={agent.icon_url}
                        color={agent.color}
                        size={40}
                        fallbackTextSecondary={tokens.textSecondary}
                      />
                    }
                    muted={muted}
                    // Row opens the chat; the info button opens the
                    // expert's page (status, Start, proactive care).
                    accessory={
                      <IconButton
                        label={strings.expertDetail.open(agent.name)}
                        onPress={() => {
                          haptics.selection();
                          openDetail(agent);
                        }}
                        size={36}
                        testID={`expert-info-${agent.agent_id}`}
                      >
                        <Info size={22} color={tokens.controlTint} />
                      </IconButton>
                    }
                    secondaryAction={{
                      label: strings.expertDetail.open(agent.name),
                      onPress: () => openDetail(agent),
                    }}
                    last={index === group.agents.length - 1}
                    testID={`expert-${agent.agent_id}`}
                    accessibilityHint={agent.description ?? undefined}
                    onPress={() => {
                      haptics.selection();
                      openChat(agent);
                    }}
                  />
                );
              })}
            </ListGroup>
          ))}
          {noMatch ? (
            <EmptyState
              icon={<Search size={34} color={tokens.textSecondary} />}
              title={strings.experts.noResults}
              hint={strings.experts.noResultsHint}
              inline
              action={{
                label: strings.experts.clearSearch,
                onPress: () => setQuery(''),
                testID: 'experts-clear-search-empty',
              }}
            />
          ) : null}
          {loaded && loadError === null && agents.length === 0 ? (
            <EmptyState
              icon={<Users size={34} color={tokens.textSecondary} />}
              title={strings.experts.emptyTitle}
              hint={strings.experts.emptyHint}
              action={{
                label: strings.expertCreate.action,
                onPress: () => setCreateOpen(true),
                testID: 'experts-create-empty',
              }}
            />
          ) : null}
        </ScrollView>
      </SafeAreaView>
      <ExpertCreateSheet
        visible={createOpen}
        onClose={() => {
          setCreateOpen(false);
          // Also covers a create whose answer never arrived.
          load();
        }}
        onCreated={agent => {
          setAgents(prev => [...prev.filter(a => a.agent_id !== agent.agent_id), agent]);
          openChat(agent);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safe: { flex: 1 },
  searchWrap: {
    paddingHorizontal: layout.screenMargin,
    paddingTop: 6,
    paddingBottom: 10,
  },
  content: {
    paddingHorizontal: layout.screenMargin,
    paddingTop: 2,
    gap: 12,
  },
});
