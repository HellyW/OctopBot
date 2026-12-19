import { useCallback, useRef, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { CloudOff } from '@/platform/icons';

import { AgentAvatar } from '@/components/AgentAvatar';
import { AgentRuntimeBanner } from '@/components/AgentRuntimeBanner';
import { EmptyState, SkeletonList } from '@/components/ListStates';
import { SettingsRow, SettingsSection } from '@/components/Settings';
import { AgentsApi } from '@/core/api/agents';
import type { AgentSummary } from '@/core/api/types';
import { hasOwnVoice, voiceFor } from '@/core/voice-call/settings';
import { findVoice } from '@/core/voice-call/voices';
import { useAuth } from '@/features/auth';
import { requestChatHomeAgent } from '@/features/chat-entry';
import { writeLastAgentId } from '@/features/last-agent-store';
import { ProactiveCareSection } from '@/features/ProactiveCareSection';
import { useAgentRuntime } from '@/features/useAgentRuntime';
import { useVoiceCallSettings } from '@/features/voice-call-settings-context';
import {
  useGatedLoad,
  useTransitionGate,
  type TransitionAwareNavigation,
} from '@/features/use-transition-gate';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { useTabBarFootprint } from '@/platform/tab-bar';
import { voiceCallAudioSupported } from '@/platform/voice-call-audio';
import { layout, typeScale, useTokens } from '@/theme';
import { firstRouteParam } from '@/utils/route-params';

/**
 * One expert's page, pushed from the Experts tab: who it is, whether it
 * runs (with Start / Retry for its owner), a way into its chat, and the
 * owner-only proactive-care settings.
 */
export function ExpertDetailScreen() {
  const tokens = useTokens();
  const { t: strings, locale } = useI18n();
  const callSettings = useVoiceCallSettings();
  const { httpClient, user, ready } = useAuth();
  const router = useRouter();
  const navigation = useNavigation<TransitionAwareNavigation>();
  const tabBarFootprint = useTabBarFootprint();
  const params = useLocalSearchParams<{
    agentId?: string | string[];
    name?: string | string[];
  }>();
  const agentId = firstRouteParam(params.agentId);
  const passedName = firstRouteParam(params.name);
  const { waitSettled } = useTransitionGate(navigation);

  const [agent, setAgent] = useState<AgentSummary | null>(null);
  const [pending, setPending] = useState(true);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const requestSeq = useRef(0);
  const runtime = useAgentRuntime(agentId || null, agent);

  const load = useCallback(
    async (isCancelled?: () => boolean) => {
      const seq = ++requestSeq.current;
      try {
        const row = await new AgentsApi(httpClient).get(agentId);
        if (isCancelled?.() || seq !== requestSeq.current) {
          return;
        }
        setAgent(row);
        setFailed(false);
      } catch {
        if (!isCancelled?.() && seq === requestSeq.current) {
          setFailed(true);
        }
      } finally {
        if (!isCancelled?.() && seq === requestSeq.current) {
          setPending(false);
          setRefreshing(false);
        }
      }
    },
    [agentId, httpClient],
  );

  useGatedLoad(waitSettled, ready && !!user && agentId.length > 0, load);

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/experts');
    }
  };

  const openChat = () => {
    if (!agent) {
      return;
    }
    haptics.selection();
    void writeLastAgentId(agent.agent_id);
    requestChatHomeAgent(agent);
    router.navigate('/chat');
  };

  const statusLabel =
    runtime.phase === 'unknown'
      ? strings.expertDetail.statusUnknown
      : strings.expertRuntime.status[runtime.phase];
  const title = agent?.name ?? (passedName || strings.expertDetail.title);

  return (
    <View style={[styles.screen, { backgroundColor: tokens.groupedBg }]} testID="expert-detail">
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader title={title} onBack={goBack} />
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={[styles.content, { paddingBottom: tabBarFootprint + 16 }]}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void load();
                void runtime.refresh();
              }}
            />
          }
        >
          {pending && !agent ? <SkeletonList rows={2} /> : null}
          {!pending && failed && !agent ? (
            <EmptyState
              icon={<CloudOff size={26} color={tokens.textTertiary} />}
              title={strings.expertDetail.loadFailed}
              action={{
                label: strings.expertDetail.retry,
                onPress: () => {
                  setPending(true);
                  void load();
                },
                testID: 'expert-detail-retry',
              }}
            />
          ) : null}
          {agent ? (
            <>
              <View style={styles.profile}>
                <AgentAvatar
                  name={agent.name}
                  iconName={agent.icon_name}
                  iconUrl={agent.icon_url}
                  color={agent.color}
                  size={56}
                  fallbackTextSecondary={tokens.textSecondary}
                />
                <View style={styles.profileText}>
                  <Text
                    accessibilityRole="header"
                    style={[styles.name, { color: tokens.textPrimary }]}
                  >
                    {agent.name}
                  </Text>
                  {agent.description ? (
                    <Text style={[styles.description, { color: tokens.textSecondary }]}>
                      {agent.description}
                    </Text>
                  ) : null}
                </View>
              </View>

              <AgentRuntimeBanner
                agentName={agent.name}
                phase={runtime.phase}
                lastError={runtime.lastError}
                canManage={runtime.canManage}
                actionError={runtime.actionError}
                onStart={() => void runtime.start()}
              />

              <SettingsSection>
                <SettingsRow
                  title={strings.expertDetail.statusLabel}
                  value={statusLabel}
                  testID="expert-detail-status"
                />
                <SettingsRow
                  title={strings.expertDetail.chat}
                  disclosure
                  last={!voiceCallAudioSupported}
                  onPress={openChat}
                  testID="expert-detail-chat"
                />
                {voiceCallAudioSupported ? (
                  <SettingsRow
                    title={strings.call.voice}
                    value={
                      hasOwnVoice(callSettings.prefs, agent.agent_id)
                        ? (findVoice(voiceFor(callSettings.prefs, agent.agent_id))?.name[locale] ??
                          '')
                        : strings.call.voiceFollowDefault
                    }
                    disclosure
                    last
                    onPress={() =>
                      router.push({
                        pathname: '/voice-call/voice',
                        params: { agent: agent.agent_id },
                      })
                    }
                    testID="expert-detail-call-voice"
                  />
                ) : null}
              </SettingsSection>

              {runtime.canManage ? <ProactiveCareSection agentId={agent.agent_id} /> : null}
            </>
          ) : null}
        </ScrollView>
      </SafeAreaView>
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
  profile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  profileText: {
    flex: 1,
    gap: 2,
  },
  name: {
    ...typeScale.title3,
  },
  description: {
    ...typeScale.subheadline,
  },
});
