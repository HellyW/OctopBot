import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from '@/platform/icons';

import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { useTabBarFootprint } from '@/platform/tab-bar';
import { AgentRuntimeBanner } from '@/components/AgentRuntimeBanner';
import { BottomSheet } from '@/components/BottomSheet';
import { ChatInput } from '@/components/ChatInput';
import { SuggestionPill } from '@/components/ChatPieces';
import { AgentAvatar } from '@/components/AgentAvatar';
import { ListGroup, ListRow } from '@/components/List';
import { LoadErrorState, RefreshNotice, SkeletonList } from '@/components/ListStates';
import { PressableScale } from '@/components/PressableScale';
import { RiseIn } from '@/components/RiseIn';
import type { AgentSummary, TurnAttachment } from '@/core/api/types';
import { AgentsApi } from '@/core/api/agents';
import { classifyLoadError, type LoadErrorKind } from '@/core/api/load-error';
import { homeDraftKey } from '@/core/drafts';
import { ThreadsApi } from '@/core/api/threads';
import { groupExpertsByConnection } from '@/core/bridge/roster';
import { pickPreferredThread } from '@/core/chat/preferred-thread';
import { cacheScope } from '@/core/data-cache';
import { fetchAgents, useAuth } from '@/features/auth';
import { readDataCache, writeDataCache } from '@/platform/data-cache';
import { useAppShell } from '@/features/app-shell';
import {
  CHAT_ENTER_INSTANT,
  CHAT_ENTER_PARAM,
  consumeChatHomeAgent,
  consumeFreshChatRise,
  holdBlankChat,
  wantsBlankChat,
} from '@/features/chat-entry';
import { putChatHandoff } from '@/features/chat-handoff';
import { composerDrafts } from '@/features/composer-drafts';
import { useComposerOptions } from '@/features/useComposerOptions';
import { CALL_ON_OPEN_PARAM } from '@/features/useVoiceCall';
import { voiceCallAudioSupported } from '@/platform/voice-call-audio';
import { readLastAgentId, writeLastAgentId } from '@/features/last-agent-store';
import { useChatPreferences } from '@/features/chat-preferences-context';
import {
  ensureMainChatThread,
  loadStoredMainChatThread,
  resolveDefaultExpert,
  warmMainChatRoutingIndex,
} from '@/features/main-chat';
import { useAgentRuntime } from '@/features/useAgentRuntime';
import { useImageAttachments } from '@/features/useImageAttachments';
import { useComposerContext } from '@/features/useComposerContext';
import { useConversationMode } from '@/features/useConversationMode';
import { useKnowledgeChoice } from '@/features/useKnowledgeChoice';
import { useModelChoice } from '@/features/useModelChoice';
import { useI18n } from '@/i18n/I18nProvider';
import { remoteExpertTag } from '@/utils/remote-expert';
import { haptics } from '@/platform/haptics';
import { KeyboardInsetView } from '@/platform/keyboard';
import { continuousCorners, layout, typeScale, useReadableGutters, useTokens } from '@/theme';
import {
  resolveLocalized,
  resolveQuickPrompts,
  type QuickPromptChoice,
} from '@/utils/quick-prompts';

/**
 * 聊天首屏 (design 2:365) — mascot, greeting, suggestion pills, composer.
 * Opening the tab resumes the expert's bound conversation, the same way the
 * web console replaces `/chat` with `/chat/{agent}/{thread}`. The welcome
 * screen is what remains when that expert has no threads, or after an
 * explicit new conversation. Pills come from the selected expert's server
 * quick_prompts (a tap drafts the prompt body, never auto-sends).
 */
export default function ChatHomeScreen() {
  const tokens = useTokens();
  const { t: strings, locale } = useI18n();
  const { openDrawer } = useAppShell();
  const { httpClient, user, ready, baseUrl } = useAuth();
  const chatPreferences = useChatPreferences();
  const mainChatEnabled = chatPreferences.mainChatEnabled;
  const router = useRouter();
  const tabBarFootprint = useTabBarFootprint();
  const gutters = useReadableGutters();

  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [rosterLoaded, setRosterLoaded] = useState(false);
  const [rosterError, setRosterError] = useState<LoadErrorKind | null>(null);
  const [rosterAttempt, setRosterAttempt] = useState(0);
  const [selected, setSelected] = useState<AgentSummary | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [prompts, setPrompts] = useState<QuickPromptChoice[]>([]);
  // The expert's own greeting line (server welcome_message), when present.
  const [welcome, setWelcome] = useState<string | null>(null);
  // Uploads target the selected expert's workspace; switching experts drops chips.
  const attachmentFlow = useImageAttachments(selected?.agent_id ?? 'main');
  const clearAttachments = attachmentFlow.clear;
  // A stopped or failed pick says so above the composer instead of letting
  // the first message fail in the thread.
  const runtime = useAgentRuntime(selected?.agent_id ?? null, selected);
  // Bumped by "new conversation": this screen already is a blank chat, so it
  // resets and replays its entrance in place instead of pushing an empty page.
  const [freshKey, setFreshKey] = useState(0);
  // The blank-chat composer keeps its unsent text across restarts; starting a
  // new conversation discards it along with the staged chips.
  const draftKey = baseUrl && user ? homeDraftKey(baseUrl, user.id) : undefined;
  const discardDraft = useCallback(() => {
    if (draftKey) {
      composerDrafts.clear(draftKey);
    }
  }, [draftKey]);
  // Picked before the first send; carried into the new conversation.
  const composerContext = useComposerContext({
    agentId: selected?.agent_id ?? null,
    agent: selected,
  });
  const modelChoice = useModelChoice(composerContext, { resetKey: freshKey });
  const conversationMode = useConversationMode(composerContext, { resetKey: freshKey });
  // Hide the welcome until we know there is no conversation to resume, so
  // launch does not flash a new chat and then jump.
  const [holdForResume, setHoldForResume] = useState(true);
  const resumeGen = useRef(0);
  // Expert whose empty list we already accepted, so returning to this tab
  // does not blank the screen and ask the server again.
  const settledBlankAgent = useRef<string | null>(null);
  const knowledgeChoice = useKnowledgeChoice(composerContext, { resetKey: freshKey });
  const composerOptions = useComposerOptions({
    model: modelChoice,
    mode: conversationMode,
    knowledge: knowledgeChoice,
  });

  useFocusEffect(
    useCallback(() => {
      const requestedAgent = consumeChatHomeAgent();
      const fresh = consumeFreshChatRise();
      if (fresh) {
        setHoldForResume(false);
        if (requestedAgent) {
          setSelected(requestedAgent);
          setAgents(prev =>
            prev.some(a => a.agent_id === requestedAgent.agent_id)
              ? prev
              : [...prev, requestedAgent],
          );
        }
        clearAttachments();
        discardDraft();
        setFreshKey(key => key + 1);
        if (!requestedAgent && !mainChatEnabled) {
          // Compose from a conversation wrote its expert as last-used;
          // the blank home opens on that expert, not a stale pick.
          void readLastAgentId().then(last => {
            if (last) {
              setAgents(prev => {
                const found = prev.find(a => a.agent_id === last);
                if (found) {
                  setSelected(found);
                }
                return prev;
              });
            }
          });
        }
        return;
      }
      // The main chat always wins over a stale blank-chat hold: there is
      // one entry point and it is the main conversation.
      if (wantsBlankChat() && !requestedAgent && !mainChatEnabled) {
        setHoldForResume(false);
        return;
      }
      if (!requestedAgent && settledBlankAgent.current && !mainChatEnabled) {
        setHoldForResume(false);
        return;
      }
      if (!ready || !user) {
        if (ready && !user) {
          setHoldForResume(false);
        }
        return;
      }
      if (requestedAgent) {
        settledBlankAgent.current = null;
        setSelected(requestedAgent);
        setAgents(prev =>
          prev.some(a => a.agent_id === requestedAgent.agent_id) ? prev : [...prev, requestedAgent],
        );
        clearAttachments();
      }
      const gen = resumeGen.current;
      let cancelled = false;
      setHoldForResume(true);
      void (async () => {
        try {
          // Cache-first main-chat entry: a stored identity opens the main
          // chat immediately (its transcript renders from the local
          // snapshot); roster/thread validation happens in the background
          // inside the main chat, never as a blank gate here.
          if (mainChatEnabled && !requestedAgent) {
            const stored = await loadStoredMainChatThread(cacheScope(baseUrl, user.id));
            if (
              stored &&
              (!chatPreferences.mainChatExpertId ||
                stored.agentId === chatPreferences.mainChatExpertId)
            ) {
              if (cancelled || wantsBlankChat() || gen !== resumeGen.current) return;
              router.replace({
                pathname: '/chat/[threadId]',
                params: {
                  threadId: 'open',
                  agent: stored.agentId,
                  thread: stored.threadId,
                  main: '1',
                  title: strings.mainChat.title,
                  [CHAT_ENTER_PARAM]: CHAT_ENTER_INSTANT,
                },
              });
              return;
            }
          }
          const roster = await fetchAgents(httpClient, user);
          if (cancelled || wantsBlankChat() || gen !== resumeGen.current) {
            return;
          }
          // One main chat: the entry point is always the main conversation;
          // routing to experts happens per message inside it. An expert
          // explicitly opened from the Experts tab still goes direct.
          if (mainChatEnabled && !requestedAgent) {
            const fallback = resolveDefaultExpert(roster, chatPreferences.mainChatExpertId);
            if (!fallback) {
              setHoldForResume(false);
              return;
            }
            setAgents(roster);
            setSelected(fallback);
            const mainThreadId = await ensureMainChatThread(
              httpClient,
              cacheScope(baseUrl, user.id),
              fallback.agent_id,
            );
            // 梳理 every expert + conversation into the local routing
            // index in the background, before the first message needs it.
            warmMainChatRoutingIndex(
              httpClient,
              cacheScope(baseUrl, user.id),
              roster,
              mainThreadId,
            );
            if (cancelled || wantsBlankChat() || gen !== resumeGen.current) {
              return;
            }
            router.replace({
              pathname: '/chat/[threadId]',
              params: {
                threadId: 'open',
                agent: fallback.agent_id,
                thread: mainThreadId,
                main: '1',
                title: strings.mainChat.title,
                [CHAT_ENTER_PARAM]: CHAT_ENTER_INSTANT,
              },
            });
            return;
          }
          const last = requestedAgent?.agent_id ?? (await readLastAgentId());
          const pick =
            requestedAgent ??
            roster.find(agent => agent.agent_id === last) ??
            roster.find(agent => agent.agent_id === 'main') ??
            roster[0] ??
            null;
          if (!pick) {
            setHoldForResume(false);
            return;
          }
          setAgents(roster);
          setSelected(prev => (requestedAgent ? requestedAgent : (prev ?? pick)));
          void writeLastAgentId(pick.agent_id);
          const threads = await new ThreadsApi(httpClient).list(pick.agent_id);
          if (cancelled || wantsBlankChat() || gen !== resumeGen.current) {
            return;
          }
          const preferred = pickPreferredThread(threads);
          if (!preferred) {
            settledBlankAgent.current = pick.agent_id;
            setSelected(pick);
            setHoldForResume(false);
            return;
          }
          void new ThreadsApi(httpClient)
            .rebind(pick.agent_id, preferred.thread_id)
            .catch(() => undefined);
          router.replace({
            pathname: '/chat/[threadId]',
            params: {
              threadId: 'open',
              agent: pick.agent_id,
              thread: preferred.thread_id,
              title: preferred.title?.trim() || pick.name,
              [CHAT_ENTER_PARAM]: CHAT_ENTER_INSTANT,
            },
          });
        } catch {
          if (!cancelled && gen === resumeGen.current) {
            setHoldForResume(false);
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [
      clearAttachments,
      discardDraft,
      ready,
      user,
      httpClient,
      router,
      mainChatEnabled,
      chatPreferences.mainChatExpertId,
      baseUrl,
      strings.mainChat.title,
    ]),
  );

  // Switching the main chat on/off re-picks the expert for the new mode
  // instead of leaving the other mode's pick in the selector.
  const [appliedMainChat, setAppliedMainChat] = useState(mainChatEnabled);
  if (appliedMainChat !== mainChatEnabled) {
    setAppliedMainChat(mainChatEnabled);
    setSelected(null);
  }

  // Load roster, restore the last-used expert (falls back to `main`).
  useEffect(() => {
    if (!ready || !user) {
      return;
    }
    let cancelled = false;
    const scope = cacheScope(baseUrl, user.id);
    // Cached roster first so the picker/welcome never opens blank.
    if (scope) {
      void readDataCache<AgentSummary[]>(scope, 'experts').then(cached => {
        if (!cancelled && cached && cached.length > 0) {
          setAgents(prev => (prev.length > 0 ? prev : cached));
          setRosterLoaded(true);
          setSelected(prev => prev ?? cached.find(a => a.agent_id === 'main') ?? cached[0] ?? null);
        }
      });
    }
    void (async () => {
      try {
        const agents = await fetchAgents(httpClient, user);
        if (scope) {
          void writeDataCache(scope, 'experts', agents);
        }
        if (cancelled) {
          return;
        }
        const last = await readLastAgentId();
        const pick = mainChatEnabled
          ? resolveDefaultExpert(agents, chatPreferences.mainChatExpertId)
          : (agents.find(a => a.agent_id === last) ??
            agents.find(a => a.agent_id === 'main') ??
            agents[0] ??
            null);
        // An empty roster is loaded too: the sheet shows "no experts" instead
        // of skeletons that never resolve.
        setRosterLoaded(true);
        setRosterError(null);
        setAgents(agents);
        if (pick) {
          setSelected(prev => prev ?? pick);
        }
      } catch (error) {
        if (!cancelled) {
          setRosterError(classifyLoadError(error));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    ready,
    user,
    httpClient,
    rosterAttempt,
    baseUrl,
    mainChatEnabled,
    chatPreferences.mainChatExpertId,
  ]);

  const grouped = useMemo(
    () => groupExpertsByConnection(agents, strings.experts.localGroup),
    [agents, strings.experts.localGroup],
  );
  const showGroupHeaders = agents.some(agent => agent.bridge);

  // Fetch the selected expert's quick prompts whenever the pick changes.
  useEffect(() => {
    if (!selected) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on the null branch only
      setPrompts([]);
      setWelcome(null);
      return;
    }
    let cancelled = false;
    // Clear the previous expert's copy at once: a pill tap while the new
    // welcome is in flight must never draft A's template for B.
    setPrompts([]);
    setWelcome(null);
    void new AgentsApi(httpClient)
      .welcome(selected.agent_id)
      .then(w => {
        if (cancelled) {
          return;
        }
        setPrompts(resolveQuickPrompts(w.quick_prompts ?? null, locale));
        setWelcome(resolveLocalized(w.welcome_message ?? null, locale));
      })
      .catch(() => {
        // `main` has no welcome endpoint (404); the generic fallback covers it.
        if (!cancelled) {
          setPrompts([]);
          setWelcome(null);
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.agent_id, locale, httpClient]);

  const retryRoster = () => {
    setRosterError(null);
    setRosterAttempt(attempt => attempt + 1);
  };

  const selectedTag = selected ? remoteExpertTag(selected, strings.experts.remoteTag) : undefined;

  const pickAgent = useCallback(
    (agent: AgentSummary) => {
      haptics.selection();
      setSelected(agent);
      setPickerOpen(false);
      void writeLastAgentId(agent.agent_id);
      // A blank conversation stays blank when the expert changes. Otherwise
      // switching experts opens that expert's bound thread, as the web does.
      if (wantsBlankChat() || settledBlankAgent.current === agent.agent_id) {
        return;
      }
      settledBlankAgent.current = null;
      const gen = (resumeGen.current += 1);
      setHoldForResume(true);
      void (async () => {
        try {
          const threads = await new ThreadsApi(httpClient).list(agent.agent_id);
          if (wantsBlankChat() || gen !== resumeGen.current) {
            return;
          }
          const preferred = pickPreferredThread(threads);
          if (!preferred) {
            settledBlankAgent.current = agent.agent_id;
            setHoldForResume(false);
            return;
          }
          void new ThreadsApi(httpClient)
            .rebind(agent.agent_id, preferred.thread_id)
            .catch(() => undefined);
          router.replace({
            pathname: '/chat/[threadId]',
            params: {
              threadId: 'open',
              agent: agent.agent_id,
              thread: preferred.thread_id,
              title: preferred.title?.trim() || agent.name,
              [CHAT_ENTER_PARAM]: CHAT_ENTER_INSTANT,
            },
          });
        } catch {
          if (gen === resumeGen.current) {
            setHoldForResume(false);
          }
        }
      })();
    },
    [httpClient, router],
  );

  // Experts without their own prompts (and `main`, which has no welcome
  // endpoint) fall back to a generic personal-assistant set.
  const fallbackChoices = useMemo<QuickPromptChoice[]>(
    () => strings.chatHome.suggestions.map(s => ({ label: s, text: s })),
    [strings.chatHome.suggestions],
  );
  const choices = prompts.length > 0 ? prompts : fallbackChoices;

  // One navigation path for the composer and the pills. `draft` seeds the
  // thread's composer with the prompt body (templates need the user's
  // content) instead of auto-sending; staged chips ride along either way.
  // Only the chips actually handed off are cleared — an upload still in
  // flight stays on the home composer instead of being silently wiped.
  const startChat = (
    promptText: string,
    attachments?: TurnAttachment[],
    mode: 'send' | 'draft' = 'send',
    handedOffIds?: string[],
  ): boolean => {
    // No expert yet (still loading, failed, or none on the server): keep the
    // draft and let the picker say why.
    if (!selected) {
      setPickerOpen(true);
      return false;
    }
    // Attachments and composer settings hand off in memory — never through
    // route params.
    const hasAttachments = attachments !== undefined && attachments.length > 0;
    const composer =
      modelChoice.choice || conversationMode.mode || knowledgeChoice.selected
        ? {
            ...(modelChoice.choice ? { model: modelChoice.choice } : {}),
            ...(conversationMode.mode ? { conversationMode: conversationMode.mode } : {}),
            ...(knowledgeChoice.selected ? { knowledgeBaseIds: knowledgeChoice.selected } : {}),
          }
        : undefined;
    const handoff =
      hasAttachments || mode === 'draft' || composer
        ? putChatHandoff(promptText, attachments ?? [], mode, composer)
        : null;
    handedOffIds?.forEach(id => attachmentFlow.remove(id));
    if (mainChatEnabled) {
      // Send into the one main chat; it routes the message from there.
      const fallback = resolveDefaultExpert(agents, chatPreferences.mainChatExpertId) ?? selected;
      void (async () => {
        const mainThreadId = await ensureMainChatThread(
          httpClient,
          cacheScope(baseUrl, user?.id ?? null),
          fallback.agent_id,
        ).catch(() => null);
        router.push({
          pathname: '/chat/[threadId]',
          params: {
            threadId: 'open',
            agent: fallback.agent_id,
            ...(mainThreadId ? { thread: mainThreadId } : {}),
            main: '1',
            title: strings.mainChat.title,
            [CHAT_ENTER_PARAM]: CHAT_ENTER_INSTANT,
            ...(handoff ? { handoff } : { prompt: promptText }),
          },
        });
      })();
      return true;
    }
    router.push({
      pathname: '/chat/[threadId]',
      params: {
        // Never put prompt text in the path segment — deep links can forge
        // that and would auto-send. Internal prompts use a dedicated param.
        threadId: 'new',
        agent: selected.agent_id,
        title: selected.name,
        // The user is already looking at their chat: swap in place, no motion.
        [CHAT_ENTER_PARAM]: CHAT_ENTER_INSTANT,
        ...(handoff ? { handoff } : { prompt: promptText }),
      },
    });
    return true;
  };

  // The phone in the header: a new conversation with the chosen expert that
  // dials as soon as it opens (the call's tasks land in that conversation).
  const startCall = () => {
    if (!selected) {
      if (!mainChatEnabled) {
        setPickerOpen(true);
      }
      return;
    }
    haptics.impact('light');
    if (mainChatEnabled) {
      // The call belongs to the main chat: its tasks route like messages.
      const fallback = resolveDefaultExpert(agents, chatPreferences.mainChatExpertId) ?? selected;
      void (async () => {
        const mainThreadId = await ensureMainChatThread(
          httpClient,
          cacheScope(baseUrl, user?.id ?? null),
          fallback.agent_id,
        ).catch(() => null);
        router.push({
          pathname: '/chat/[threadId]',
          params: {
            threadId: 'open',
            agent: fallback.agent_id,
            ...(mainThreadId ? { thread: mainThreadId } : {}),
            main: '1',
            title: strings.mainChat.title,
            [CHAT_ENTER_PARAM]: CHAT_ENTER_INSTANT,
            [CALL_ON_OPEN_PARAM]: '1',
          },
        });
      })();
      return;
    }
    router.push({
      pathname: '/chat/[threadId]',
      params: {
        threadId: 'new',
        agent: selected.agent_id,
        title: selected.name,
        [CHAT_ENTER_PARAM]: CHAT_ENTER_INSTANT,
        [CALL_ON_OPEN_PARAM]: '1',
      },
    });
  };

  // "New conversation" on the blank chat home: reset in place and let the
  // content rise in briefly — no page change.
  const startFresh = () => {
    haptics.selection();
    holdBlankChat();
    resumeGen.current += 1;
    settledBlankAgent.current = selected?.agent_id ?? settledBlankAgent.current;
    setHoldForResume(false);
    attachmentFlow.clear();
    discardDraft();
    setFreshKey(key => key + 1);
  };

  return (
    <View style={[styles.screen, { backgroundColor: tokens.bg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        {/* The composer rests above the tab bar and rides the keyboard. */}
        <KeyboardInsetView
          restingInset={tabBarFootprint}
          gap={layout.keyboardGap}
          style={styles.fill}
        >
          <ScreenHeader
            brand
            onMenu={openDrawer}
            onCall={voiceCallAudioSupported ? startCall : undefined}
            callLabel={strings.call.start}
            onCompose={mainChatEnabled ? undefined : startFresh}
          />
          {holdForResume && !mainChatEnabled ? <View style={styles.fill} /> : null}
          {/* Scrolls only when the keyboard leaves less room than the
              content needs; at rest the spacers center it as designed. */}
          {holdForResume && !mainChatEnabled ? null : (
            <RiseIn replayKey={freshKey} style={styles.fill}>
              <ScrollView
                scrollsToTop={false}
                contentInsetAdjustmentBehavior="automatic"
                style={styles.fill}
                contentContainerStyle={[styles.body, gutters]}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                showsVerticalScrollIndicator={false}
                showsHorizontalScrollIndicator={false}
              >
                <View style={styles.spacerTop} />
                <Image
                  source={require('@/assets/images/mascot-new-chat.png')}
                  style={styles.mascot}
                  resizeMode="contain"
                />
                <Text
                  accessibilityRole="header"
                  style={[styles.greeting, { color: tokens.textPrimary }]}
                >
                  {mainChatEnabled ? strings.mainChat.greeting : strings.chatHome.greeting}
                </Text>
                {welcome ? (
                  <Text
                    testID="home-welcome"
                    style={[styles.welcome, { color: tokens.textSecondary }]}
                  >
                    {welcome}
                  </Text>
                ) : null}

                {mainChatEnabled ? (
                  <Text
                    testID="main-chat-hint"
                    style={[styles.welcome, { color: tokens.textSecondary }]}
                  >
                    {strings.mainChat.hint}
                  </Text>
                ) : null}
                {/* Expert selector — opens a sheet, so the pick never reflows the
                home screen behind it. In main-chat mode there is no pick:
                messages route themselves. */}
                {mainChatEnabled ? null : (
                  <PressableScale
                    accessibilityRole="button"
                    accessibilityLabel={[strings.a11y.selectExpert, selected?.name, selectedTag]
                      .filter(Boolean)
                      .join(', ')}
                    testID="select-expert"
                    style={[
                      styles.selector,
                      { backgroundColor: tokens.surface, shadowColor: tokens.shadowSoft },
                    ]}
                    onPress={() => setPickerOpen(true)}
                  >
                    {selected ? (
                      <>
                        <AgentAvatar
                          name={selected.name}
                          iconName={selected.icon_name}
                          iconUrl={selected.icon_url}
                          color={selected.color}
                          size={24}
                          fallbackTextSecondary={tokens.textSecondary}
                        />
                        <Text
                          style={[styles.selectorName, { color: tokens.textPrimary }]}
                          numberOfLines={1}
                          ellipsizeMode="tail"
                        >
                          {selected.name}
                        </Text>
                        {selectedTag ? (
                          <Text
                            style={[styles.selectorTag, { color: tokens.textTertiary }]}
                            numberOfLines={1}
                            ellipsizeMode="tail"
                          >
                            {selectedTag}
                          </Text>
                        ) : null}
                      </>
                    ) : (
                      <Text
                        style={[styles.selectorName, { color: tokens.textTertiary }]}
                        numberOfLines={1}
                      >
                        {strings.chatHome.pickExpert}
                      </Text>
                    )}
                    <ChevronDown size={18} color={tokens.textTertiary} />
                  </PressableScale>
                )}

                <View style={styles.pills}>
                  {choices.map((choice, index) => (
                    <SuggestionPill
                      key={`${choice.label}-${index}`}
                      label={choice.label}
                      iconName={choice.iconName}
                      onPress={() => {
                        const ready = attachmentFlow.pending.filter(
                          p => p.status === 'ready' && p.attachment,
                        );
                        startChat(
                          choice.text,
                          ready.flatMap(p => (p.attachment ? [p.attachment] : [])),
                          'draft',
                          ready.map(p => p.id),
                        );
                      }}
                    />
                  ))}
                </View>
                <View style={styles.spacerBottom} />
              </ScrollView>
            </RiseIn>
          )}
          {holdForResume && !mainChatEnabled ? null : (
            <View style={[styles.inputWrap, gutters]}>
              {selected ? (
                <AgentRuntimeBanner
                  agentName={selected.name}
                  phase={runtime.phase}
                  lastError={runtime.lastError}
                  canManage={runtime.canManage}
                  actionError={runtime.actionError}
                  onStart={() => void runtime.start()}
                />
              ) : null}
              <ChatInput
                // A new conversation starts with an empty composer.
                key={freshKey}
                draftKey={draftKey}
                onSend={(text, attachments) =>
                  startChat(
                    text,
                    attachments,
                    'send',
                    attachmentFlow.pending.filter(p => p.status === 'ready').map(p => p.id),
                  )
                }
                canSend={selected !== null && !runtime.blocked}
                onPickImages={selected ? attachmentFlow.pick : undefined}
                onPasteImage={selected ? attachmentFlow.pasteImage : undefined}
                pendingAttachments={attachmentFlow.pending}
                onRemovePending={attachmentFlow.remove}
                onRetryPending={attachmentFlow.retry}
                menuItems={composerOptions.items}
                options={composerOptions.sheets}
              />
            </View>
          )}
        </KeyboardInsetView>

        <BottomSheet
          visible={pickerOpen}
          onClose={() => setPickerOpen(false)}
          dismissLabel={strings.a11y.closeSheet}
          title={strings.chatHome.chooseExpert}
          subtitle={strings.chatHome.chooseExpertHint}
          scroll
          testID="expert-sheet"
        >
          <View style={styles.sheetBody}>
            {rosterError !== null && agents.length === 0 ? (
              <LoadErrorState
                title={strings.experts.errorTitle}
                error={rosterError}
                onRetry={retryRoster}
                retryTestID="expert-sheet-error"
              />
            ) : !rosterLoaded && agents.length === 0 ? (
              <SkeletonList rows={4} />
            ) : agents.length > 0 ? (
              grouped.map(group => (
                <ListGroup key={group.key} header={showGroupHeaders ? group.label : undefined}>
                  {group.agents.map((agent, index) => (
                    <ListRow
                      tag={remoteExpertTag(agent, strings.experts.remoteTag)}
                      key={agent.agent_id}
                      title={agent.name}
                      subtitle={agent.description ?? undefined}
                      leading={
                        <AgentAvatar
                          name={agent.name}
                          iconName={agent.icon_name}
                          iconUrl={agent.icon_url}
                          color={agent.color}
                          size={32}
                          fallbackTextSecondary={tokens.textSecondary}
                        />
                      }
                      selected={selected?.agent_id === agent.agent_id}
                      last={index === group.agents.length - 1}
                      testID={`expert-option-${agent.agent_id}`}
                      onPress={() => pickAgent(agent)}
                    />
                  ))}
                </ListGroup>
              ))
            ) : (
              <Text style={[styles.sheetEmpty, { color: tokens.textSecondary }]}>
                {strings.chatHome.noExperts}
              </Text>
            )}

            {rosterError !== null && agents.length > 0 ? (
              <RefreshNotice onRetry={retryRoster} testID="expert-sheet-refresh-failed" />
            ) : null}
          </View>
        </BottomSheet>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  safe: {
    flex: 1,
  },
  fill: {
    flex: 1,
  },
  body: {
    flexGrow: 1,
    paddingHorizontal: layout.screenMargin,
  },
  spacerTop: {
    flex: 78,
  },
  spacerBottom: {
    flex: 125,
    // Keeps the last pill clear of the composer when the content scrolls.
    minHeight: 12,
  },
  mascot: {
    width: 132,
    height: 132,
    alignSelf: 'flex-start',
  },
  // Greeting, selector, pills and the composer share one leading edge:
  // the 16pt screen margin, no extra insets.
  greeting: {
    marginTop: 6,
    ...typeScale.title2,
  },
  welcome: {
    marginTop: 4,
    ...typeScale.callout,
  },
  selector: {
    marginTop: 20,
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: layout.hitTarget,
    borderRadius: layout.hitTarget / 2,
    ...continuousCorners,
    paddingHorizontal: 12,
    paddingVertical: 8,
    maxWidth: '100%',
    // Same lift as the suggestion pills below it.
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 1,
    shadowRadius: 20,
    elevation: 1,
  },
  selectorName: {
    ...typeScale.callout,
    fontWeight: '500',
    maxWidth: 260,
  },
  selectorTag: {
    ...typeScale.caption1,
    flexShrink: 1,
  },
  sheetBody: {
    paddingHorizontal: layout.screenMargin,
    paddingTop: 4,
    paddingBottom: 8,
    gap: 12,
  },
  sheetEmpty: {
    ...typeScale.subheadline,
    textAlign: 'center',
    paddingVertical: 24,
  },
  pills: {
    marginTop: 20,
    // Design: 12 between suggestion pills.
    gap: 12,
    alignItems: 'flex-start',
  },
  inputWrap: {
    paddingHorizontal: layout.screenMargin,
  },
});
