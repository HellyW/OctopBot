import { isSpaceExpertName } from '@/core/space-expert';
import { useCallback, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ChevronLeft, MessageSquarePlus } from '@/platform/icons';

import { BottomSheet } from '@/components/BottomSheet';
import { ListGroup, ListRow } from '@/components/List';
import { PressableScale } from '@/components/PressableScale';
import { SearchField } from '@/components/SearchField';
import type { AgentSummary, ThreadSummary } from '@/core/api/types';
import {
  MAIN_CHAT_DATA_THREAD_TITLE,
  MAIN_CHAT_ROUTER_THREAD_TITLE,
  MAIN_CHAT_THREAD_TITLE,
} from '@/core/main-chat';
import { isClassifierExpertName } from '@/core/routing';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { layout, typeScale, useTokens } from '@/theme';

/** Lists longer than this get a search field. */
const SEARCH_THRESHOLD = 8;

export interface RouteAdjustTarget {
  userText: string;
  agentId: string;
  agentName: string;
  threadId: string;
}

/**
 * Manual route adjustment sheet (alpha.40). Replaces the old
 * Alert.alert menus, which silently truncated the choices to the
 * first 8 experts / 8 conversations and could only start a NEW
 * conversation under another expert. Here every expert is listed
 * (current one marked, classifier expert excluded), tapping one
 * lists ALL of its conversations plus “new conversation”, and the
 * current conversation can be opened directly. Picking resends the
 * message pinned to the chosen expert + conversation (caller owns
 * that, plus correction-sample learning).
 */
export function RouteAdjustSheet({
  visible,
  target,
  loadAgents,
  loadThreads,
  onPick,
  onOpenCurrent,
  onClose,
}: {
  visible: boolean;
  target: RouteAdjustTarget | null;
  loadAgents: () => Promise<AgentSummary[]>;
  loadThreads: (agentId: string) => Promise<ThreadSummary[]>;
  /** thread null = start a new conversation under the expert. */
  onPick: (agent: AgentSummary, thread: ThreadSummary | null) => void;
  onOpenCurrent: () => void;
  onClose: () => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const [agents, setAgents] = useState<AgentSummary[] | null>(null);
  const [agentsFailed, setAgentsFailed] = useState(false);
  const [pickedAgent, setPickedAgent] = useState<AgentSummary | null>(null);
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null);
  const [threadsFailed, setThreadsFailed] = useState(false);
  const [query, setQuery] = useState('');
  const loadSeq = useRef(0);

  const fetchAgents = useCallback(() => {
    const seq = ++loadSeq.current;
    setAgents(null);
    setAgentsFailed(false);
    void loadAgents()
      .then(rows => {
        if (loadSeq.current !== seq) return;
        setAgents(rows.filter(
            agent => !isClassifierExpertName(agent.name) && !isSpaceExpertName(agent.name),
          ));
      })
      .catch(() => {
        if (loadSeq.current === seq) setAgentsFailed(true);
      });
  }, [loadAgents]);

  const fetchThreads = useCallback(
    (agent: AgentSummary) => {
      const seq = ++loadSeq.current;
      setThreads(null);
      setThreadsFailed(false);
      void loadThreads(agent.agent_id)
        .then(rows => {
          if (loadSeq.current !== seq) return;
          setThreads(
            rows.filter(thread => {
              const title = thread.title?.trim();
              return (
                title !== MAIN_CHAT_THREAD_TITLE &&
                title !== MAIN_CHAT_DATA_THREAD_TITLE &&
                title !== MAIN_CHAT_ROUTER_THREAD_TITLE
              );
            }),
          );
        })
        .catch(() => {
          if (loadSeq.current === seq) setThreadsFailed(true);
        });
    },
    [loadThreads],
  );

  const reset = () => {
    setPickedAgent(null);
    setThreads(null);
    setQuery('');
  };

  const pickAgent = (agent: AgentSummary) => {
    haptics.selection();
    setPickedAgent(agent);
    setQuery('');
    fetchThreads(agent);
  };

  const pick = (agent: AgentSummary, thread: ThreadSummary | null) => {
    haptics.selection();
    onPick(agent, thread);
    onClose();
  };

  const needle = query.trim().toLowerCase();
  const visibleAgents = (agents ?? []).filter(
    agent => !needle || agent.name.toLowerCase().includes(needle),
  );
  const visibleThreads = (threads ?? []).filter(
    thread => !needle || (thread.title ?? '').toLowerCase().includes(needle),
  );

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      onShow={fetchAgents}
      onDismissed={reset}
      dismissLabel={strings.a11y.closeSheet}
      title={
        pickedAgent
          ? strings.mainChat.pickConversation(pickedAgent.name)
          : strings.mainChat.adjustRoute
      }
      subtitle={target?.userText.slice(0, 80)}
      scroll
      testID="route-adjust-sheet"
    >
      <View style={styles.body}>
        {pickedAgent ? (
          <>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={strings.mainChat.backToExperts}
              style={styles.backRow}
              onPress={() => {
                setPickedAgent(null);
                setQuery('');
              }}
            >
              <ChevronLeft size={18} color={t.accent} />
              <Text style={[styles.backLabel, { color: t.accent }]}>
                {strings.mainChat.pickExpert}
              </Text>
            </PressableScale>
            {(threads?.length ?? 0) > SEARCH_THRESHOLD ? (
              <SearchField
                value={query}
                onChangeText={setQuery}
                placeholder={strings.drawer.searchPlaceholder}
                clearLabel={strings.drawer.clearSearch}
              />
            ) : null}
            <ListGroup>
              <ListRow
                title={strings.mainChat.newConversation}
                leading={<MessageSquarePlus size={18} color={t.accent} />}
                onPress={() => pick(pickedAgent, null)}
              />
              {threads === null && !threadsFailed ? (
                <ListRow title={strings.mainChat.adjustLoading} muted last />
              ) : threadsFailed ? (
                <ListRow
                  title={strings.mainChat.adjustLoadFailed}
                  onPress={() => fetchThreads(pickedAgent)}
                  last
                />
              ) : (
                visibleThreads.map((thread, index) => {
                  const isCurrent =
                    pickedAgent.agent_id === target?.agentId &&
                    thread.thread_id === target?.threadId;
                  return (
                    <ListRow
                      key={thread.thread_id}
                      title={thread.title?.trim() || strings.mainChat.untitledConversation}
                      value={isCurrent ? strings.mainChat.currentConversation : undefined}
                      selected={isCurrent}
                      last={index === visibleThreads.length - 1}
                      onPress={() => pick(pickedAgent, thread)}
                    />
                  );
                })
              )}
            </ListGroup>
          </>
        ) : (
          <>
            <ListGroup>
              <ListRow
                title={strings.mainChat.openConversation}
                subtitle={target?.agentName}
                disclosure
                last
                onPress={() => {
                  onOpenCurrent();
                  onClose();
                }}
              />
            </ListGroup>
            {(agents?.length ?? 0) > SEARCH_THRESHOLD ? (
              <SearchField
                value={query}
                onChangeText={setQuery}
                placeholder={strings.experts.searchPlaceholder}
                clearLabel={strings.drawer.clearSearch}
              />
            ) : null}
            <ListGroup header={strings.mainChat.pickExpert}>
              {agents === null && !agentsFailed ? (
                <ListRow title={strings.mainChat.adjustLoading} muted last />
              ) : agentsFailed ? (
                <ListRow title={strings.mainChat.adjustLoadFailed} onPress={fetchAgents} last />
              ) : (
                visibleAgents.map((agent, index) => (
                  <ListRow
                    key={agent.agent_id}
                    title={agent.name}
                    subtitle={agent.description?.trim() || undefined}
                    value={
                      agent.agent_id === target?.agentId
                        ? strings.mainChat.currentExpert
                        : undefined
                    }
                    selected={agent.agent_id === target?.agentId}
                    disclosure
                    last={index === visibleAgents.length - 1}
                    onPress={() => pickAgent(agent)}
                  />
                ))
              )}
            </ListGroup>
          </>
        )}
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: layout.screenMargin,
    paddingBottom: 8,
    gap: 16,
  },
  backRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    gap: 2,
  },
  backLabel: {
    ...typeScale.body,
  },
});
