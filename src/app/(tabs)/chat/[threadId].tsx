import {
  Children,
  cloneElement,
  isValidElement,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ComponentRef,
} from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  AppState,
  FlatList,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import Animated, {
  FadeIn,
  FadeInDown,
  FadeOut,
  FadeOutDown,
  useReducedMotion,
} from 'react-native-reanimated';
import {
  Check,
  ChevronDown,
  CircleX,
  ChevronRight,
  Copy,
  Plus,
  RefreshCw,
  Share,
  Square,
  Volume2,
} from '@/platform/icons';
import Markdown from 'react-native-markdown-display';

import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { useTabBarFootprint } from '@/platform/tab-bar';
import { ChatInput, type ChatInputHandle } from '@/components/ChatInput';
import { MainChatAvatar, type AvatarExpert } from '@/components/MainChatAvatar';
import { MainChatHeader } from '@/components/MainChatHeader';
import { MainChatTaskStatus } from '@/components/MainChatTaskStatus';
import { MainChatTaskBoardSheet } from '@/components/MainChatTaskBoardSheet';
import { AgentRuntimeBanner } from '@/components/AgentRuntimeBanner';
import { ChatSkeleton, EmptyState } from '@/components/ListStates';
import {
  CitationChips,
  ProcessCard,
  SpeakerLabel,
  UserBubble,
  type BubbleImage,
} from '@/components/ChatPieces';
import { SelectTextSheet } from '@/components/SelectTextSheet';
import { RouteAdjustSheet } from '@/features/RouteAdjustSheet';
import { createMarkdownParser, useMarkdownRules, type MdRules } from '@/components/MarkdownRules';
import { IconButton } from '@/components/IconButton';
import { ImageViewer } from '@/components/ImageViewer';
import { PlanReadyCard } from '@/components/PlanReadyCard';
import { PressableScale } from '@/components/PressableScale';
import { TypingDots } from '@/components/TypingDots';
import { QueuedDrafts } from '@/components/QueuedDrafts';
import { ThreadSearchBar } from '@/components/ThreadSearchBar';
import { matchSnippet, searchTurns, stepMatch } from '@/core/chat/thread-search';
import { decideContentScroll, SCROLL_SETTLE_QUIET_MS } from '@/core/chat-scroll-position';
import { AssistantFiles, type FileAccess, type ViewerImage } from '@/components/ChatFiles';
import { chatFilesFromMentionedPaths, mergeChatFiles, type ChatFile } from '@/core/chat/chat-files';
import {
  initialMessageQueueState,
  type MessageQueueState,
  mergeQueuedMessages,
  nextQueuedMessage,
  parseMessageQueue,
  queueIsFull,
  reduceMessageQueue,
  serializeMessageQueue,
  shouldQueue,
} from '@/core/chat/message-queue';
import { expoSecureStorage } from '@/platform/secure-store';
import { mediaPreviewPath } from '@/core/api/attachments';
import { ChatApi, type HitlDecision } from '@/core/api/chat';
import { OctopApiError } from '@/core/api/errors';
import { processCountsFromHistory, ThreadsApi, type ForkRequest } from '@/core/api/threads';
import type {
  ConversationMode,
  HistoryMessage,
  HitlRequest,
  ServerFrame,
  TurnAttachment,
} from '@/core/api/types';
import { isAgentUnavailableCode } from '@/core/agent-runtime';
import { ChatSocket, type ChatConnectionStatus } from '@/core/chat/chat-socket';
import { forkRequest } from '@/core/chat/fork';
import {
  cachedHistoryPage,
  historyCacheKey,
  historySnapshotFromCache,
  historyTurnsUnchanged,
  parseCachedHistoryPage,
  refreshedHistoryRows,
} from '@/core/chat/history-cache';
import {
  historyRetryDelay,
  hitlFromHistory,
  hitlSyncNeeded,
  normalizeHistoryPage,
  type HistorySnapshot,
} from '@/core/chat/history-load';
import { stripCitationMarkers, type KnowledgeCitation } from '@/core/chat/knowledge-citations';
import {
  isBypassPolicy,
  nextSessionPolicy,
  parseHitlSessionPolicy,
  sessionApprovalTools,
  ASK_POLICY,
  type HitlSessionChoice,
  type HitlSessionPolicy,
} from '@/core/chat/hitl-policy';
import { emptyProcessCounts } from '@/core/chat/process-counts';
import { markdownPlainText } from '@/core/chat/plain-text';
import { createReplyHapticTracker, type ReplyHaptic } from '@/core/chat/reply-haptics';
import { latestReply } from '@/core/chat/voice-turn';
import { chatTextScale } from '@/core/chat-preferences';
import { cacheFileName, cacheScope } from '@/core/data-cache';
import { approvalForThread } from '@/core/device-approval-queue';
// Fork extension: client-side device protocol (server has no presence yet).
import {
  buildDeviceManifest,
  deviceRelevance,
  fastPathCall,
  formatDeviceResult,
  localDeviceProtocolEnabled,
  parseDeviceCall,
  stripDeviceCall,
  type DeviceCall,
  type DeviceOutcome,
} from '@/core/device-protocol';
import {
  attachSpaceProtocol,
  buildSpaceContextForExpert,
  shouldAttachSpaceProtocol,
  isSpaceCreationRequest,
  spacePlaceholderTitle,
  spaceSlugFromPath,
} from '@/core/spaces';
import {
  buildDomainExpertBriefInstruction,
  buildSpaceHandoffPrompt,
  isSpaceExpertName,
  parseSpaceBrief,
} from '@/core/space-expert';
import { ensureSpaceExpert } from '@/features/space-expert';
import {
  loadSpaceRegistry,
  loadSpaceState,
  markSpaceFailed,
  registerCreatingSpace,
} from '@/features/spaces-store';
import { consentedDeviceTools, dispatchDeviceTool } from '@/core/device-tools';
import { formatDeviceToolCall } from '@/core/device-tool-summary';
import { currentDeviceConsent } from '@/features/calendar-sync-context';
import { buildDeviceTools } from '@/platform/device-tools';
import { useDeviceToolsStore } from '@/store/device-tools-store';
import { recordDeviceCall } from '@/store/device-call-log-store';
import { draftKey } from '@/core/drafts';
// Fork extension: main-chat self-healing + conservative subtask splitting.
import { diagnoseMainChatHealth } from '@/core/main-chat-health';
import {
  ThreadTurnLocks,
  mainChatDispatchesImmediately,
  taskBoardRows,
  threadTurnKey,
  type TaskBoardRow,
} from '@/core/main-chat-parallel';
import { chooseCompleteReply, deriveMainTaskFlags } from '@/core/main-chat-task-state';
import {
  decideBurst,
  mergeBurstText,
  SendOrderGate,
  type BurstFold,
} from '@/core/main-chat-continuity';
import {
  parseTaskControl,
  resolveTaskControl,
  taskSummary,
  type ControllableTask,
} from '@/core/main-chat-task-control';
import { useNotificationsStore } from '@/store/notifications-store';
import { splitSubtasks } from '@/core/subtasks';
// Fork extension (alpha.34): multi-expert collaboration plan.
import { buildStepForwardText, planCollaboration, summarizeStepResult } from '@/core/collaboration';
import {
  makeCorrection,
  mergeCorrections,
  parseCorrections,
  serializeCorrections,
} from '@/core/routing-corrections';
// Fork extension (alpha.32): routing feedback stats (calibration +
// settings summary), recorded beside correction samples.
import {
  parseFeedbackStats,
  recordRouteFeedback,
  serializeFeedbackStats,
  type RouteFeedbackEvent,
} from '@/core/routing';
// Fork extension (alpha.31): rule 3 fallback — most similar context
// expert instead of the default when no new expert is created.
import { mostSimilarContext, recentRouteContexts } from '@/core/routing-context';
import {
  parseShadowState,
  recordShadowOutcome,
  serializeShadowState,
  ROUTING_SHADOW_KEY,
} from '@/core/routing-shadow';
import {
  parseDeclinedSuggestions,
  recordDecline,
  serializeDeclinedSuggestions,
  shouldOfferNewExpert,
  suggestionDuplicatesExisting,
} from '@/core/expert-suggestion';
import {
  HISTORY_PAGE_SIZE,
  joinHistoryRows,
  nextHistoryOffset,
  OLDER_PAGE_HOPS,
  olderHistoryRows,
  replayTurnsFromHistory,
} from '@/core/chat/history-paging';
import { stepsFromHistory, type ProcessStep } from '@/core/chat/process-steps';
import {
  endsStopWait,
  parseHitlRequest,
  type ChatTurn,
  type HitlActionSpec,
  type HitlCallView,
  type HitlCardQuestion,
  type HitlDecisionType,
} from '@/core/chat/turn-reducer';
import { createChatTurnStore, useChatTurnStore } from '@/store/chat-turn-store';
import { liveThreadActivity, type ThreadActivity } from '@/core/chat/thread-activity';
import { TOKEN_FLUSH_MS, createTokenBuffer } from '@/core/chat/token-buffer';
import { approvalActionCount } from '@/core/notifications/approval-action';
import { speakableText } from '@/core/speech/speakable-text';
import {
  parseConversationMode,
  pendingPlanFromDone,
  showPlanReady,
} from '@/core/composer/conversation-mode';
import { useAppShell } from '@/features/app-shell';
import { fetchAgents, invalidateAgentsCache, useAuth } from '@/features/auth';
import { AgentsApi } from '@/core/api/agents';
import { buildExpertCreateBody } from '@/core/expert-create';
import {
  appendMarketInstallRecord,
  findExpertMarketMatch,
  parseExpertMarketItems,
  parseMarketInstallRecords,
} from '@/core/expert-market';
import { useChatPreferences } from '@/features/chat-preferences-context';
import { useAgentRuntime } from '@/features/useAgentRuntime';
import { HitlCallSummary, HitlPolicyNotice, HitlSessionChoices } from '@/features/chat-hitl';
import { HitlQuestionStepper } from '@/features/chat-question-card';
import { useNotifications } from '@/features/notifications-context';
import { useDeviceTools } from '@/features/device-tools-context';
import { clearBlankChat, markFreshChatRise } from '@/features/chat-entry';
import { writeLastAgentId } from '@/features/last-agent-store';
import {
  recordRoutedExchangeInIndex,
  resolveDefaultExpert,
  routeMainChatMessage,
  runExpertTurn,
  saveMainChatTranscript,
  savePendingRouted,
  correctVoiceText,
  seedExpertRoleInBackground,
  learnFromRouteFeedback,
  refreshExpertProfiles,
  warmMainChatRoutingIndex,
  watchExpertTurn,
} from '@/features/main-chat';
import {
  flushAllMainChatServerSync,
  flushMainChatServerSync,
  loadMainChatSnapshot,
  loadServerMainChatSnapshot,
  mergeServerMainChatSnapshot,
  peekMainChatSnapshot,
  reconcileRoutedEntry,
  saveMainChatSnapshot,
  scheduleMainChatServerSync,
  type MainChatStateSnapshot,
} from '@/features/main-chat-state';
import {
  activeMainChatEntries,
  appendMainChatEntry,
  isCorrectionMessage,
  mainChatEntriesToTurns,
  mergeMainChatEntries,
  mergeMainChatTurns,
  type MainChatEntry,
  type PinnedRoute,
} from '@/core/main-chat';
import { takeChatHandoff } from '@/features/chat-handoff';
import { useImageAttachments } from '@/features/useImageAttachments';
import { useThreadShare } from '@/features/useThreadShare';
import { useToolLabel } from '@/features/tool-labels';
import { stopReadAloud, useReadAloud, type ReadAloudPhase } from '@/features/read-aloud';
import { VoiceModeScreen } from '@/features/VoiceModeScreen';
import { VoiceCallScreen } from '@/features/VoiceCallScreen';
import { VoiceCallSheet, type VoiceCallSheetKind } from '@/features/VoiceCallSheets';
import { CALL_ON_OPEN_PARAM, type VoiceCallThread } from '@/features/useVoiceCall';
import { useVoiceCallSettings } from '@/features/voice-call-settings-context';
import { callPreflight } from '@/core/voice-call/policy';
import {
  callAudio,
  getMicPermission,
  requestMicPermission,
  voiceCallAudioSupported,
} from '@/platform/voice-call-audio';
import { useTransitionGate, type TransitionAwareNavigation } from '@/features/use-transition-gate';
import { useComposerOptions } from '@/features/useComposerOptions';
import { useComposerContext } from '@/features/useComposerContext';
import { useConversationMode } from '@/features/useConversationMode';
import { useKnowledgeChoice } from '@/features/useKnowledgeChoice';
import { useModelChoice } from '@/features/useModelChoice';
import { useI18n } from '@/i18n/I18nProvider';
import { ActionSheet, type ActionSheetItem } from '@/platform/action-sheet';
import { copyText } from '@/platform/clipboard';
import { readDataCache, writeDataCache } from '@/platform/data-cache';
import { announce } from '@/platform/announce';
import { GlassSurface } from '@/platform/glass';
import { haptics } from '@/platform/haptics';
import { KeyboardInsetView, dismissKeyboard } from '@/platform/keyboard';
import { confirmOpenAppActionUrl, confirmOpenHttpUrl } from '@/platform/linking';
import { PRESSABLE_PLATFORM_PROPS } from '@/platform/pressable-props';
import { shareText, shareUrl } from '@/platform/share';
import {
  EASE_OUT,
  continuousCorners,
  layout,
  motion,
  radius,
  scaleType,
  typeScale,
  useReadableGutters,
  useTheme,
} from '@/theme';
import { editReplacesDraft, messageActions } from '@/utils/message-actions';
import { routedReadTargets } from '@/utils/read-acks';
import { replyPreview } from '@/utils/reply-preview';
import { conversationShareActions } from '@/utils/share-actions';
import { balanceStreamingMarkdown } from '@/utils/streaming-markdown';
import { timeSeparators } from '@/utils/time-separators';

/** Fresh main-chat exchange id (impure; kept out of the component body). */
function newMainChatEntryId(at: number): string {
  return `mc-${at}-${Math.random().toString(36).slice(2, 8)}`;
}

/** The message a long press opened the menu for. */
interface MessageMenuTarget {
  kind: 'user' | 'assistant';
  text: string;
  /** The reply's turn id, which a branch is located from. */
  turnId?: string;
  /** Present only where the reply row offers Regenerate too. */
  onRegenerate?: () => void;
}

/** Stop waits this long for a terminal frame before surfacing an error. */
const STOP_TIMEOUT_MS = 45_000;
/** A HITL resume request is abandoned after this long. */
const HITL_TIMEOUT_MS = 120_000;
/** Tool name of the interactive-question action request. */
const ASK_USER_TOOL_NAME = 'ask_user_question';
/** Choice key for a pause that carries no action request (plain approval). */
const HITL_PLAIN_CHOICE_KEY = 'plain';

/** Approve or reject for one action request of the pause. */
type HitlChoice = 'approve' | 'reject';

/** The whole answer of a pause: the question text plus a choice per action. */
interface HitlAnswer {
  /** Free-text answer for the question set (already formatted for the wire). */
  message?: string;
  /** Keyed by `String(actionIndex)`; `HITL_PLAIN_CHOICE_KEY` for a plain approval. */
  choices: Record<string, HitlChoice>;
  /** Approve every action and stop asking for these (or all) tools in this chat. */
  session?: HitlSessionChoice;
  /** What the transcript shows for the reply, when not `message` itself. */
  display?: string;
}

/** Bare URLs in replies must read as links (accent, tappable), not prose. */
const mdParser = createMarkdownParser({ typographer: true });

/** Thrown when a reopened thread's history cannot be shown; the screen offers Retry. */
class HistoryLoadError extends Error {}

/**
 * Thrown when the refresh behind a cached history fails: the cached
 * transcript stays on screen and the failure is reported by alert instead
 * of the inline Retry banner.
 */
class HistoryRefreshError extends HistoryLoadError {}

const JUMP_ENTER = FadeInDown.duration(motion.state).easing(EASE_OUT);
const JUMP_EXIT = FadeOutDown.duration(motion.press).easing(EASE_OUT);
const JUMP_ENTER_REDUCED = FadeIn.duration(motion.press).easing(EASE_OUT);
const JUMP_EXIT_REDUCED = FadeOut.duration(motion.press).easing(EASE_OUT);

/**
 * 主聊天 — a real chat turn over the WebSocket contract: create thread,
 * subscribe, stream tokens/reasoning/tool frames into bubbles, send
 * follow-ups from the composer.
 */
export default function ThreadScreen() {
  const chatPreferences = useChatPreferences();
  const params = useLocalSearchParams<{ main?: string; prompt?: string; handoff?: string }>();
  useEffect(() => {
    clearBlankChat();
  }, []);
  // The route only asks for the main chat; the setting decides. Toggling
  // the setting remounts the screen under a new key: main-chat state
  // (transcript, queue, executor, routed refs) must never bleed into the
  // plain conversation that replaces it, or vice versa. The handoff and
  // internal prompt are consumed here, once, so the remount cannot
  // re-send them.
  const mainChatRequested = params.main === '1';
  const mainChat = mainChatRequested && chatPreferences.mainChatEnabled;
  const [handoff] = useState(() => takeChatHandoff(params.handoff));
  const internalPrompt =
    typeof params.prompt === 'string' && params.prompt.trim().length > 0 ? params.prompt : null;
  return (
    <ThreadScreenInner
      key={mainChat ? 'main-chat' : 'plain-chat'}
      mainChat={mainChat}
      mainChatRequested={mainChatRequested}
      handoff={handoff}
      internalPrompt={internalPrompt}
    />
  );
}

function ThreadScreenInner({
  mainChat,
  mainChatRequested,
  handoff,
  internalPrompt,
}: {
  mainChat: boolean;
  mainChatRequested: boolean;
  handoff: ReturnType<typeof takeChatHandoff>;
  internalPrompt: string | null;
}) {
  const { tokens } = useTheme();
  const { t: strings } = useI18n();
  const chatPreferences = useChatPreferences();
  // Message text follows the reader's size choice; Dynamic Type stacks on top.
  const textScale = chatTextScale(chatPreferences.textSize);
  const reduceMotion = useReducedMotion();
  const {
    setActiveChat,
    clearActiveChatIf,
    setActiveMainChat,
    markThreadRead,
    openDrawer,
    drawerGroups,
    reportThreadActivity,
  } = useAppShell();
  const {
    clearLiveUnread,
    notifyReply,
    notifyApproval,
    registerApprovalHandler,
    askPermissionInContext,
  } = useNotifications();
  const deviceTools = useDeviceTools();
  const readAloud = useReadAloud();
  const [voiceMode, setVoiceMode] = useState(false);
  // A reply finished on screen with "Read replies aloud" on: read it once the
  // turn list has settled. Voice mode reads its own answers.
  const autoReadRef = useRef(false);
  const autoReadOnRef = useRef(false);
  useEffect(() => {
    autoReadOnRef.current = chatPreferences.readRepliesAloud && !voiceMode;
  }, [chatPreferences.readRepliesAloud, voiceMode]);
  const callSettings = useVoiceCallSettings();
  const [calling, setCalling] = useState(false);
  const [callSheet, setCallSheet] = useState<VoiceCallSheetKind | null>(null);
  const router = useRouter();
  const { baseUrl, token, httpClient, user, dropSession, sessionGeneration } = useAuth();
  // Route params: `threadId` is a path segment (`new` / `open` / forged deep
  // link). Internal suggestion pills pass `prompt` — never put user text in
  // the path, or an external `octopbot://chat/…` URL would auto-send.
  const params = useLocalSearchParams<{
    threadId: string;
    agent?: string;
    thread?: string;
    title?: string;
    prompt?: string;
    handoff?: string;
    call?: string;
    /** `1` = the one main chat: messages route to experts per message. */
    main?: string;
  }>();
  // Draft handoffs (suggestion-pill templates) seed the composer instead of
  // auto-sending — the user completes the prompt before it goes out.
  const draftText = handoff?.mode === 'draft' ? handoff.text : null;
  const autoText = internalPrompt ?? (handoff?.mode === 'send' ? handoff.text : null);
  const autoAttachments = handoff?.mode === 'send' ? handoff.attachments : undefined;
  // `octop://chat/thr_…` opens a thread; only non-id segments are treated as
  // an external draft prompt (the confirm-before-send guard).
  const existingThreadId =
    params.thread ?? (params.threadId.startsWith('thr_') ? params.threadId : null);
  const externalDraft =
    !internalPrompt &&
    !params.thread &&
    params.threadId !== 'new' &&
    params.threadId !== 'open' &&
    !params.threadId.startsWith('thr_')
      ? params.threadId
      : null;
  const tabBarFootprint = useTabBarFootprint();
  // Transcript and composer share one centred reading column on wide windows.
  const gutters = useReadableGutters();
  const navigation = useNavigation<TransitionAwareNavigation>();
  // Defaults to the default expert on a fresh server install.
  const agentId = params.agent ?? 'main';
  const [fileViewer, setFileViewer] = useState<ViewerImage | null>(null);
  const fileAccess = useMemo<FileAccess>(
    () => ({
      baseUrl: baseUrl ?? '',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      scope: `${baseUrl ?? ''}\n${user?.id ?? ''}`,
    }),
    [baseUrl, token, user?.id],
  );
  // A stopped or failed expert rejects turns; the banner over the composer
  // says so and offers Start / Retry to its owner.
  const runtime = useAgentRuntime(agentId);
  const refreshRuntime = runtime.refresh;
  const attachmentFlow = useImageAttachments(agentId);
  // Draft handoffs carry already-uploaded chips staged on the home composer.
  useEffect(() => {
    if (handoff?.mode === 'draft' && handoff.attachments.length > 0) {
      attachmentFlow.seed(handoff.attachments);
    }
    if (handoff?.mode === 'draft' && handoff.localFiles && handoff.localFiles.length > 0) {
      attachmentFlow.enqueueLocal(handoff.localFiles);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff]);

  // Cache-first main chat: the in-memory snapshot (loaded on a previous
  // visit this session) seeds the first frame — transcript, route labels
  // and busy status render synchronously, no blank/skeleton while the
  // durable + server copies refresh behind it.
  const mainScope = cacheScope(baseUrl, user?.id ?? null);
  const [seedSnapshot] = useState(() => (mainChat ? peekMainChatSnapshot(mainScope) : null));
  const seedBusy = (seedSnapshot?.entries ?? []).some(
    entry => entry.status === 'waiting' || entry.status === 'running',
  );
  const [chatStore] = useState(() =>
    createChatTurnStore(
      seedSnapshot
        ? {
            threadId: existingThreadId,
            turns: mainChatEntriesToTurns(seedSnapshot.entries),
            busy: seedBusy,
            streaming: (seedSnapshot?.entries ?? []).some(entry => entry.status === 'running'),
          }
        : undefined,
    ),
  );
  const dispatch = useChatTurnStore(chatStore, s => s.dispatch);
  const chat = useChatTurnStore(chatStore, s => s);
  const [viewerImage, setViewerImage] = useState<BubbleImage | null>(null);
  const [queue, dispatchQueue] = useReducer(
    reduceMessageQueue,
    undefined,
    (): MessageQueueState => ({
      ...initialMessageQueueState(),
      items: seedSnapshot?.queue ?? [],
    }),
  );
  const [hitlSubmitting, setHitlSubmitting] = useState(false);
  const [connection, setConnection] = useState<ChatConnectionStatus>('idle');
  // Unsent composer text is kept per conversation once the thread has an id.
  const draftThreadId = existingThreadId ?? chat.threadId;
  const composerDraftKey =
    baseUrl && user && draftThreadId
      ? draftKey({ server: baseUrl, userId: user.id, agentId, threadId: draftThreadId })
      : undefined;
  // SecureStore keys allow only [A-Za-z0-9._-]: the raw draft key carries a
  // URL and newlines, which made every queue write reject silently. Hash
  // scope+conversation into a legal key; the main chat's queue belongs to
  // the main chat itself, not to whichever expert/thread params opened it.
  const queueStorageKey =
    baseUrl && user && (mainChat || draftThreadId)
      ? `chat.queue.${cacheFileName(
          cacheScope(baseUrl, user.id) ?? '',
          mainChat ? 'main-chat.queue' : `queue:${agentId}:${draftThreadId}`,
        ).replace(/\.json$/, '')}`
      : undefined;
  const queueRestoredRef = useRef<string | null>(null);
  const [queueRestoredKey, setQueueRestoredKey] = useState<string | null>(null);
  useEffect(() => {
    dispatchQueue({ type: 'connection', status: connection });
  }, [connection]);
  useEffect(() => {
    if (!queueStorageKey || queueRestoredRef.current === queueStorageKey) return;
    queueRestoredRef.current = queueStorageKey;
    void expoSecureStorage
      .get(queueStorageKey)
      .then(raw => {
        // Merge, never replace: drafts already queued this session (or
        // seeded from the main-chat snapshot) survive whichever source
        // resolves last.
        dispatchQueue({ type: 'restore', items: parseMessageQueue(raw) });
      })
      .catch(() => undefined)
      .finally(() => {
        // Writes are gated until the read lands: writing the seed queue
        // first would overwrite the stored copy before it is read.
        setQueueRestoredKey(queueStorageKey);
      });
  }, [queueStorageKey]);
  useEffect(() => {
    if (!queueStorageKey || queueRestoredKey !== queueStorageKey) return;
    void expoSecureStorage
      .set(queueStorageKey, serializeMessageQueue(queue.items))
      .catch(() => undefined);
  }, [queueStorageKey, queueRestoredKey, queue.items]);
  // Opening / returning must land on the newest message with no visible
  // top-to-bottom scroll (alpha.58): the list starts hidden and
  // "settling" — every content growth (history replay, cache merge,
  // markdown/image measurement) anchors to the bottom instantly until
  // the height goes quiet, then streamed growth follows animated.
  const instantScrollRef = useRef(true);
  const nearBottomRef = useRef(true);
  const scrollSettlingRef = useRef(true);
  const scrollSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [listRevealed, setListRevealed] = useState(false);
  const listRevealedRef = useRef(false);
  const revealList = useCallback(() => {
    if (!listRevealedRef.current) {
      listRevealedRef.current = true;
      requestAnimationFrame(() => setListRevealed(true));
    }
  }, []);
  // Safety net: reveal normally rides onContentSizeChange, but a list
  // whose content size never changes after mount (cached turns, a row
  // collapsing to nothing) would stay opacity 0 — every message gone.
  // Never hide the transcript longer than a beat.
  useEffect(() => {
    const timer = setTimeout(revealList, 800);
    return () => clearTimeout(timer);
  }, [revealList]);
  const endScrollSettling = useCallback(() => {
    scrollSettlingRef.current = false;
    if (scrollSettleTimerRef.current !== null) {
      clearTimeout(scrollSettleTimerRef.current);
      scrollSettleTimerRef.current = null;
    }
  }, []);
  const armScrollSettling = useCallback(() => {
    scrollSettlingRef.current = true;
    instantScrollRef.current = true;
    if (scrollSettleTimerRef.current !== null) {
      clearTimeout(scrollSettleTimerRef.current);
    }
    scrollSettleTimerRef.current = setTimeout(() => {
      scrollSettleTimerRef.current = null;
      scrollSettlingRef.current = false;
    }, SCROLL_SETTLE_QUIET_MS);
  }, []);
  // Screen-reader announcements only speak for the thread on screen.
  // Tracked by focus effects: reading `navigation.isFocused()` during render
  // can return a stale value (and React Navigation warns about it).
  const focusedRef = useRef(false);
  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      // Returning to the main chat: if pinned to the bottom, absorb the
      // refresh merge instantly instead of animated-scrolling to it; if
      // scrolled up reading, keep that position untouched.
      if (listRevealedRef.current && nearBottomRef.current) {
        armScrollSettling();
      }
      return () => {
        focusedRef.current = false;
      };
    }, [armScrollSettling]),
  );
  // Reply haptics: a tick as output starts, success at the end, a cue when
  // the reply stops to ask. Only for the reader looking at this thread — not
  // in the background, not while another screen covers this one.
  const replyHapticsRef = useRef(createReplyHapticTracker());
  const replyHapticsOnRef = useRef(chatPreferences.replyHaptics);
  useEffect(() => {
    replyHapticsOnRef.current = chatPreferences.replyHaptics;
  }, [chatPreferences.replyHaptics]);
  const playReplyHaptic = useCallback(
    (cue: ReplyHaptic) => {
      if (
        !replyHapticsOnRef.current ||
        AppState.currentState !== 'active' ||
        !navigation.isFocused()
      ) {
        return;
      }
      if (cue === 'start') {
        haptics.impact('light');
      } else if (cue === 'finish') {
        haptics.notify('success');
      } else {
        haptics.notify('warning');
      }
    },
    [navigation],
  );
  const toolLabel = useToolLabel();
  // Chat-wide tool-approval policy of the open thread: undefined until known,
  // null when the server keeps no such policy (cards then offer approve /
  // reject only).
  const [policyState, setPolicyState] = useState<{
    threadId: string;
    policy: HitlSessionPolicy | null;
  } | null>(null);
  // In the main chat the pause (and its policy) belongs to the routed
  // expert's thread, not the main thread: the policy lookup, notice and
  // reset must all point there. `routedPolicyThread` mirrors the routed
  // target while a card is up (the ref alone would not re-render).
  const [routedPolicyTarget, setRoutedPolicyTarget] = useState<{
    agentId: string;
    threadId: string;
  } | null>(null);
  const policyThreadId = routedPolicyTarget?.threadId ?? chat.threadId;
  const hitlPolicy =
    policyState !== null && policyState.threadId === policyThreadId
      ? policyState.policy
      : undefined;
  const [policyResetting, setPolicyResetting] = useState(false);
  // Reopening a thread: skeleton while the history loads, inline Retry when
  // it cannot be read (the header only reports the socket).
  const [historyStatus, setHistoryStatus] = useState<'idle' | 'loading' | 'failed'>(() =>
    existingThreadId && !mainChat ? 'loading' : 'idle',
  );
  // Older history: the rows read so far (oldest-first) and where the next
  // older page starts (null when there is none). The header shows "Show
  // earlier" or a spinner; scrolling to the top loads the page as well.
  const historyRowsRef = useRef<HistoryMessage[]>([]);
  // The cached rows currently on screen, while nothing has joined onto
  // them: the refreshed page then replaces them outright instead of
  // joining (see refreshedHistoryRows). Null once fresh rows land.
  const cachedHistoryRowsRef = useRef<HistoryMessage[] | null>(null);
  // Cached history is (or was) on screen: no skeleton, and a failed
  // refresh keeps it with an alert rather than the inline Retry banner.
  const historyCacheShownRef = useRef(false);
  const lastHistoryAlertRef = useRef(0);
  const olderOffsetRef = useRef<number | null>(null);
  const loadingOlderRef = useRef(false);
  // A failed page is retried by tapping, never by the empty-list auto-load.
  const olderFailedRef = useRef(false);
  const userDraggedRef = useRef(false);
  const mountedRef = useRef(true);
  const [olderState, setOlderState] = useState<'none' | 'more' | 'loading'>('none');
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Drives the jump-to-latest control; `nearBottomRef` carries the same
  // fact to autoscroll, which must not read state from a stale render.
  const [atBottom, setAtBottom] = useState(true);
  // "Today" for the time captions; refreshed on send and on return to the
  // app, so a screen left open overnight relabels yesterday's messages.
  const [now, setNow] = useState(Date.now);
  const socketRef = useRef<ChatSocket | null>(null);
  const threadRef = useRef<string | null>(null);
  // Main chat: the locally recorded routed exchanges (its history), the
  // expert/thread the current message was assigned to, and its stop switch.
  const mainTranscriptRef = useRef<MainChatEntry[]>(seedSnapshot?.entries ?? []);
  const routedRef = useRef<{ agentId: string; threadId: string; entryId: string } | null>(
    seedSnapshot?.pendingRouted ?? null,
  );
  const routedCancelRef = useRef(new Map<string, () => void>());
  // Inline device-tool approval: the presence node queues the call and this
  // thread renders its oldest one in the transcript (never a popup). A card
  // whose call left the queue (answered elsewhere, timed out) is cleared.
  const deviceQueue = deviceTools.queue;
  useEffect(() => {
    const shown = chat.hitl?.deviceCall;
    if (shown) {
      if (!deviceQueue.some(request => request.callId === shown.callId)) {
        dispatch({ type: 'hitlDecide' });
      }
      return;
    }
    // Main chat: the routed expert's device calls belong to its thread,
    // but the approval must surface here, not force opening that thread.
    const pending = approvalForThread(deviceQueue, [
      chat.threadId,
      mainChat ? (routedRef.current?.threadId ?? null) : null,
    ]);
    if (pending && !chat.hitl) {
      dispatch({
        type: 'deviceToolCall',
        callId: pending.callId,
        name: pending.name,
        input: pending.input,
        summary: pending.summary,
        detail: pending.detail,
      });
      playReplyHaptic('attention');
    }
  }, [deviceQueue, chat.threadId, chat.hitl, mainChat, playReplyHaptic, dispatch]);
  // While focused, this thread's calls wait for its inline card, so the app
  // banner stays hidden for all of them — the route's id counts before the
  // history load confirms it, so the banner does not flash on open.
  const presentedThreadId = chat.threadId ?? existingThreadId;
  const presentThread = deviceTools.present;
  useFocusEffect(
    useCallback(
      () => (presentedThreadId ? presentThread(presentedThreadId) : undefined),
      [presentedThreadId, presentThread],
    ),
  );
  useEffect(() => {
    if (!mainChat) return undefined;
    const routedThreadId = deviceQueue.find(
      request => request.threadId === routedRef.current?.threadId,
    )?.threadId;
    return routedThreadId ? presentThread(routedThreadId) : undefined;
  }, [deviceQueue, mainChat, presentThread]);
  // The one routed message in flight. Stop cancels only this run — queued
  // messages behind it are untouched and drain afterwards in order.
  // Corrections arriving during classification fold into `corrections`
  // and are forwarded with the original, before any expert acts on it.
  type ActiveRoute = {
    phase: 'routing' | 'waiting' | 'running';
    cancelled: boolean;
    corrections: BurstFold[];
    pinned: PinnedRoute | null;
    entryId?: string;
    /** Send-order sequence (alpha.64 continuity gate). */
    seq?: number;
    sentAt?: number;
  };
  const activeRouteRef = useRef<ActiveRoute | null>(null);
  // Fork extension (alpha.45): every in-flight main-chat task tracks
  // itself; the singleton above stays for correction folding. Tasks on
  // different expert conversations run in parallel in the background;
  // the per-conversation lock serializes only same-thread turns.
  const activeRoutesRef = useRef(new Map<string, ActiveRoute>());
  const threadTurnLocksRef = useRef(new ThreadTurnLocks());
  // Alpha.64 continuity: send-order gate + last send stamp for burst
  // fragment detection. Classification races; lock enqueue does not.
  const sendOrderGateRef = useRef(new SendOrderGate());
  const lastMainSendAtRef = useRef<number | null>(null);
  // Avatar task list (alpha.49): null closed, rows snapshot on open.
  const [taskBoard, setTaskBoard] = useState<TaskBoardRow[] | null>(null);
  // Main-chat data layer bookkeeping: snapshot is safe to overwrite only
  // after the local copy loaded (or seeded from memory); the default
  // expert owns the server data thread; one watcher per restored entry.
  const mainStateReadyRef = useRef(seedSnapshot !== null);
  const defaultExpertIdRef = useRef(agentId);
  const queueRef = useRef(queue.items);
  // Queue ids sent/cancelled here: tombstones stop a union merge with a
  // stale copy (secure store, server snapshot) resurrecting them.
  const queueTombstonesRef = useRef<string[]>(seedSnapshot?.queueTombstones ?? []);
  // Revision this screen's state derives from; a lagging base merges on
  // save instead of overwriting a newer writer.
  const mainBaseRevisionRef = useRef<number | undefined>(seedSnapshot?.revision);
  const mainExecutorRef = useRef<AvatarExpert | null>(seedSnapshot?.executor ?? null);
  const watcherEntryRef = useRef<string | null>(null);
  const reconcileInFlightRef = useRef<string | null>(null);
  // Where the most recent main-chat message went, so a correction can be
  // pinned to that exact expert conversation without re-classifying.
  const lastPinnedRef = useRef<PinnedRoute | null>(seedSnapshot?.lastPinned ?? null);
  const lastFailedRouteRef = useRef<{
    text: string;
    pinned: PinnedRoute | null;
    correction: boolean;
    entryId?: string;
  } | null>(null);
  const [mainRouting, setMainRouting] = useState(
    deriveMainTaskFlags(seedSnapshot?.entries ?? []).routing,
  );
  // Tasks past classification (assigned, waiting on their thread lock,
  // or running). The capsule's execute stage keys off this, NOT
  // chat.busy: userSend sets busy before classification even starts,
  // and an expert terminal frame clears it before the task settles
  // (device rounds, awaitTurnEnd) — both made the capsule jump
  // assign → execute → 回复完成 → execute (alpha.57). The classifier
  // turn itself never dispatches frames here (no onFrame), so it must
  // not drive the capsule either.
  const [mainExecuting, setMainExecuting] = useState(
    deriveMainTaskFlags(seedSnapshot?.entries ?? []).executing,
  );
  // Alpha.70 single source of truth: capsule/avatar flags derive from
  // entry status alone — the same fact the task board and the reply
  // bubble read. activeRoutes phases and the chat reducer's busy flag
  // are parallel guesses that disagreed with the entries (capsule
  // 回复完成 while the expert thread still processed, no reply landed).
  const syncMainPhaseFlags = () => {
    const flags = deriveMainTaskFlags(mainTranscriptRef.current);
    setMainRouting(flags.routing);
    setMainExecuting(flags.executing);
  };
  // Transient avatar performance after a routed turn settles (done hop /
  // error shake), cleared back to idle shortly after.
  const [mainAvatarFlash, setMainAvatarFlash] = useState<'done' | 'error' | null>(null);
  const mainAvatarFlashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashMainAvatar = (flash: 'done' | 'error') => {
    setMainAvatarFlash(flash);
    if (mainAvatarFlashTimer.current) clearTimeout(mainAvatarFlashTimer.current);
    mainAvatarFlashTimer.current = setTimeout(() => setMainAvatarFlash(null), 2600);
  };
  const [createdSuggestions, setCreatedSuggestions] = useState<ReadonlySet<string>>(new Set());
  // Fork extension (alpha.39): the right/wrong verdict lives on the
  // entry itself (routeFeedback), so the buttons keep their selected
  // state across re-entry and stay re-selectable.
  // Fork extension (alpha.33): a route choice the user ignored stays on
  // the bubble for a late pick (reassign + resend), never blocking.
  const [pendingRouteChoices, setPendingRouteChoices] = useState<
    ReadonlyMap<string, { agentId: string; name: string }[]>
  >(new Map());
  // Fork extension (alpha.40): manual route adjustment sheet target.
  const [routeAdjustEntry, setRouteAdjustEntry] = useState<MainChatEntry | null>(null);
  const [mainExecutor, setMainExecutor] = useState<AvatarExpert | null>(
    seedSnapshot?.executor ?? null,
  );
  // The expert whose avatar the user pinned for the main chat, if any.
  const [mainAvatarExpert, setMainAvatarExpert] = useState<AvatarExpert | null>(null);
  const routeAndSendRef = useRef<
    | ((
        text: string,
        attachments?: TurnAttachment[],
        at?: number,
        opts?: {
          pinned?: PinnedRoute | null;
          correction?: boolean;
          queueId?: string;
          entryId?: string;
        },
      ) => Promise<void>)
    | null
  >(null);
  // Model + thinking for this conversation: the chat home's pick for a new
  // one, the thread's sticky choice for an existing one.
  const composerContext = useComposerContext({
    agentId,
    stickyThreadId: existingThreadId,
    getThreadId: () => threadRef.current,
  });
  const modelChoice = useModelChoice(composerContext, { seed: handoff?.composer?.model ?? null });
  // Ask / Plan / Craft as the opened thread's history reports it: undefined
  // until read, null when the server has no conversation modes.
  const [historyMode, setHistoryMode] = useState<ConversationMode | null | undefined>(undefined);
  // A plan written in Plan mode and waiting to be run.
  const [pendingPlanPath, setPendingPlanPath] = useState<string | null>(null);
  const conversationMode = useConversationMode(composerContext, {
    seed: handoff?.composer?.conversationMode ?? null,
    existing: existingThreadId !== null,
    sticky: historyMode,
  });
  const knowledgeChoice = useKnowledgeChoice(composerContext, {
    seed: handoff?.composer?.knowledgeBaseIds ?? null,
    existing: existingThreadId !== null,
  });
  const composerOptions = useComposerOptions({
    model: modelChoice,
    mode: conversationMode,
    knowledge: knowledgeChoice,
  });
  // Read at send time by the socket effect's closures, which outlive renders.
  const turnOptionsRef = useRef({
    ...modelChoice.turnFields,
    ...conversationMode.turnFields,
    ...knowledgeChoice.turnFields,
  });
  useEffect(() => {
    turnOptionsRef.current = {
      ...modelChoice.turnFields,
      ...conversationMode.turnFields,
      ...knowledgeChoice.turnFields,
    };
  }, [modelChoice.turnFields, conversationMode.turnFields, knowledgeChoice.turnFields]);
  const composerInputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const scrollRef = useRef<FlatList<ChatTurn>>(null);
  const composerRef = useRef<ChatInputHandle>(null);
  const [messageMenu, setMessageMenu] = useState<MessageMenuTarget | null>(null);
  // A menu choice that needs the menu gone first (focus, another sheet).
  const afterMessageMenuRef = useRef<(() => void) | null>(null);
  const [selectSheet, setSelectSheet] = useState({ open: false, text: '' });
  // Cleared for the screen's life once the server answers that it has no
  // fork route (an older release).
  const [forkSupported, setForkSupported] = useState(true);
  const forkingRef = useRef(false);
  const [shareMenuOpen, setShareMenuOpen] = useState(false);
  // Find-in-conversation: query, current match (occurrence index).
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCurrent, setSearchCurrent] = useState(-1);
  // A short confirmation shown as the header subtitle ("Link copied").
  const [notice, setNotice] = useState<string | null>(null);
  const ensureThreadRef = useRef<(() => Promise<string | null>) | null>(null);
  const reloadHistoryRef = useRef<(() => Promise<void>) | null>(null);
  const lastStatusRef = useRef<ChatConnectionStatus>('idle');
  const contentHeightRef = useRef(0);
  const scrollOffsetRef = useRef(0);
  const viewportHeightRef = useRef(0);
  const scrollEndTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hitlScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set for the open/close animation of a process card. Autoscroll would
  // chase that height change and pull the row the reader just opened.
  const holdProcessScrollRef = useRef(false);
  const processScrollHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Stack transition tracking — the history replay defers until the opening
  // push finishes (see loadThread). The gate is shared with the other pushed
  // screens so every screen defers mount work the same way.
  const { waitSettled: waitTransitionSettled } = useTransitionGate(navigation);
  // Latest reducer state for timers / async callbacks that must not close
  // over a stale snapshot.
  const chatRef = useRef(chat);
  useEffect(() => {
    chatRef.current = chat;
  }, [chat]);
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hitlAbortRef = useRef<AbortController | null>(null);
  const decidingRef = useRef(false);
  // Locale copy via ref so handleFrame identity stays stable across language
  // switches (otherwise the socket effect tears down mid-conversation).
  const stringsRef = useRef(strings);
  useEffect(() => {
    stringsRef.current = strings;
  }, [strings]);

  // Markdown typography from the token system — no hardcoded colors.
  // Body text rides `reading` (looser leading for CJK paragraphs); headings
  // keep clear space above so sections separate from the prose they end.
  const mdStyles = useMemo(
    () => ({
      body: { color: tokens.textBody, ...scaleType(typeScale.reading, textScale) },
      paragraph: { marginTop: 0, marginBottom: 12 },
      strong: { color: tokens.textPrimary, fontWeight: '600' as const },
      em: { color: tokens.textBody },
      link: { color: tokens.controlTint },
      bullet_text_icon: { color: tokens.textSecondary },
      bullet_list: { marginTop: 0, marginBottom: 12 },
      ordered_list: { marginTop: 0, marginBottom: 12 },
      blockquote: {
        backgroundColor: tokens.overlaySubtle,
        borderLeftColor: tokens.borderStrong,
        borderLeftWidth: 3,
        borderRadius: radius.chip,
        paddingHorizontal: 12,
        paddingVertical: 8,
        marginBottom: 12,
      },
      blockquote_text: { color: tokens.textSecondary },
      heading1: {
        color: tokens.textPrimary,
        ...scaleType(typeScale.title2, textScale),
        marginTop: 18,
        marginBottom: 8,
      },
      heading2: {
        color: tokens.textPrimary,
        ...scaleType(typeScale.title3, textScale),
        marginTop: 14,
        marginBottom: 8,
      },
      heading3: {
        color: tokens.textPrimary,
        ...scaleType(typeScale.headline, textScale),
        marginTop: 12,
        marginBottom: 6,
      },
      // The block above already opens a gap; the next paragraph has no top margin.
      hr: { backgroundColor: tokens.borderSubtle, height: 1, marginBottom: 12 },
      // Cells must not flex:1 — that crushes wide tables into the viewport.
      // Horizontal scroll lives on MarkdownTable; the grid sizes to content.
      table: {
        borderColor: tokens.borderStrong,
        borderWidth: StyleSheet.hairlineWidth,
        borderRadius: radius.pill,
        ...continuousCorners,
        alignSelf: 'flex-start',
        overflow: 'hidden',
      },
      thead: {},
      tbody: {},
      tr: {
        borderColor: tokens.borderStrong,
        borderBottomWidth: StyleSheet.hairlineWidth,
        flexDirection: 'row',
        alignItems: 'stretch',
      },
      th: {
        // flex:0 wins over the library default flex:1 so columns keep a
        // readable width and the table can overflow into sideways scroll.
        flex: 0,
        minWidth: 96,
        maxWidth: 280,
        paddingHorizontal: 10,
        paddingVertical: 8,
        backgroundColor: tokens.overlaySubtle,
      },
      td: {
        flex: 0,
        minWidth: 96,
        maxWidth: 280,
        paddingHorizontal: 10,
        paddingVertical: 8,
      },
      // Wrap inside maxWidth — ellipsis is hard to reveal on a phone.
      th_text: {
        color: tokens.textPrimary,
        ...scaleType(typeScale.headline, textScale),
        fontWeight: '600' as const,
        flexShrink: 1,
      },
      td_text: {
        color: tokens.textBody,
        ...scaleType(typeScale.headline, textScale),
        flexShrink: 1,
      },
    }),
    [tokens, textScale],
  );

  const sharedMdRules = useMarkdownRules();
  // The shared rules carry math/mermaid; upstream's blockquote rule is
  // layered on top so the last child's paragraph margin does not stack
  // with the blockquote's own bottom margin.
  const mdRules = useMemo<MdRules>(
    () => ({
      ...sharedMdRules,
      blockquote: (node, children, _parent, styles) => {
        const count = Children.count(children);
        return (
          <View key={node.key} style={styles._VIEW_SAFE_blockquote}>
            {Children.map(children, (child, index) =>
              index === count - 1 && isValidElement<{ style?: StyleProp<ViewStyle> }>(child)
                ? cloneElement(child, { style: [child.props.style, { marginBottom: 0 }] })
                : child,
            )}
          </View>
        );
      },
    }),
    [sharedMdRules],
  );

  const onMarkdownLink = useCallback(
    (url: string) => {
      // Device actions (call / SMS / email) confirm separately from web
      // links — the OS handler, not the browser, receives them. Exactly one
      // dialog runs per tap; both handlers return false (async alert).
      confirmOpenAppActionUrl(url, {
        title: strings.chat.actionLinkTitle,
        message: strings.chat.actionLinkMessage,
        cancel: strings.common.cancel,
        open: strings.chat.actionLinkConfirm,
      });
      return confirmOpenHttpUrl(
        url,
        {
          title: strings.chat.openLinkTitle,
          message: strings.chat.openLinkMessage,
          cancel: strings.common.cancel,
          open: strings.chat.openLinkConfirm,
        },
        { toolbar: tokens.bg, controls: tokens.accent },
      );
    },
    [
      strings.chat.actionLinkConfirm,
      strings.chat.actionLinkMessage,
      strings.chat.actionLinkTitle,
      strings.chat.openLinkConfirm,
      strings.chat.openLinkMessage,
      strings.chat.openLinkTitle,
      strings.common.cancel,
      tokens.accent,
      tokens.bg,
    ],
  );

  // Fresh token for the socket factory; sliding renewals land here.
  const tokenRef = useRef<string | null>(token);
  useEffect(() => {
    tokenRef.current = token;
  }, [token]);
  // Streamed tokens coalesce in a buffer and paint on a fixed cadence —
  // per-token renders re-render the whole screen (incl. full markdown
  // re-parse of a long reply) at model speed and visibly jank scrolling.
  // The first delta of a turn paints at once; structural frames flush the
  // remainder before they land, so a finished reply is complete at once.
  const tokenBufferRef = useRef(createTokenBuffer());
  const reasoningBufferRef = useRef(createTokenBuffer());
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Tail of the current turn's assistant text, for a system notification
  // when the turn ends while the app is in the background.
  const replyTextRef = useRef('');
  const replyTitleRef = useRef<string | null>(null);
  useEffect(() => {
    replyTitleRef.current = typeof params.title === 'string' ? params.title : null;
  }, [params.title]);
  const flushTokens = useCallback(() => {
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const delta = tokenBufferRef.current.flush();
    if (delta) {
      dispatch({ type: 'flushTokens', delta, at: Date.now() });
    }
    const reasoning = reasoningBufferRef.current.flush();
    if (reasoning) {
      dispatch({
        type: 'frame',
        frame: { type: 'reasoning', content: reasoning },
        defaults: {
          hitlTitle: stringsRef.current.chat.hitlTitle,
          hitlQuestionTitle: stringsRef.current.chat.hitlQuestionTitle,
          sendFailed: stringsRef.current.chat.sendFailed,
        },
        at: Date.now(),
        receivedAt: Date.now(),
      });
    }
  }, [dispatch]);

  // Deadline scheduling: the first pending delta arms one flush timer.
  // A fixed-phase interval added half a cadence of average latency and
  // woke the screen ten times a second while idle.
  const armFlush = useCallback(() => {
    if (flushTimerRef.current !== null) return;
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null;
      flushTokens();
    }, TOKEN_FLUSH_MS);
  }, [flushTokens]);
  useEffect(
    () => () => {
      if (flushTimerRef.current !== null) {
        clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
    },
    [],
  );

  // Unmount: drop the stop watchdog and abandon any in-flight HITL resume.
  useEffect(
    () => () => {
      if (stopTimerRef.current !== null) {
        clearTimeout(stopTimerRef.current);
        stopTimerRef.current = null;
      }
      if (scrollEndTimerRef.current !== null) {
        clearTimeout(scrollEndTimerRef.current);
        scrollEndTimerRef.current = null;
      }
      if (hitlScrollTimerRef.current !== null) {
        clearTimeout(hitlScrollTimerRef.current);
        hitlScrollTimerRef.current = null;
      }
      if (processScrollHoldTimerRef.current !== null) {
        clearTimeout(processScrollHoldTimerRef.current);
        processScrollHoldTimerRef.current = null;
      }
      hitlAbortRef.current?.abort();
    },
    [],
  );

  // A terminal frame (or timeout) ends the stop wait — disarm the watchdog.
  useEffect(() => {
    if (!chat.stopRequested && stopTimerRef.current !== null) {
      clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
  }, [chat.stopRequested]);

  // The reply that was running when the thread opened finished; history now
  // holds its prompt and answer in place of the streamed placeholder.
  const resumedEnded = chat.resumed?.ended === true;
  useEffect(() => {
    if (resumedEnded) {
      void reloadHistoryRef.current?.();
    }
  }, [resumedEnded]);

  // An expired / rejected token ends the session instead of looping.
  useEffect(() => {
    if (connection === 'unauthorized') {
      dropSession();
    }
  }, [connection, dropSession]);

  // Mirror busy/streaming for the frame path so token bursts don't re-render.
  const streamingRef = useRef(chat.streaming);
  useEffect(() => {
    streamingRef.current = chat.streaming;
  }, [chat.streaming]);

  const { available: readAloudAvailable, speak: speakReply } = readAloud;
  useEffect(() => {
    if (!autoReadRef.current || chat.streaming) {
      return;
    }
    autoReadRef.current = false;
    const reply = latestReply(chat.turns);
    if (reply && readAloudAvailable) {
      speakReply(reply.id, reply.text);
    }
  }, [chat.turns, chat.streaming, readAloudAvailable, speakReply]);

  const handleFrame = useCallback(
    (frame: ServerFrame) => {
      const frameThread = (frame as { thread_id?: unknown }).thread_id;
      const foreign =
        typeof frameThread === 'string' &&
        threadRef.current !== null &&
        frameThread !== threadRef.current;
      if (!foreign) dispatchQueue({ type: 'frame', frame });
      if (!foreign && hitlSyncNeeded(frame, chatRef.current.hitl !== null)) {
        // The pause was reported without its card: `hitl_required` was
        // missed while the socket was down or the app backgrounded.
        // Re-read history so `hitl_pending` restores the answerable card.
        void reloadHistoryRef.current?.();
      }
      if (
        !foreign &&
        frame.type === 'hitl_required' &&
        (AppState.currentState !== 'active' || !navigation.isFocused())
      ) {
        // Paused for approval while the user is not looking at this thread:
        // announce it, or the action waits silently inside the conversation.
        // A pause one tap can answer carries Approve / Reject in the shade;
        // a question keeps the tap-to-open card.
        const request = (frame as { request?: HitlRequest }).request;
        const parsed = request
          ? parseHitlRequest(
              request,
              stringsRef.current.chat.hitlTitle,
              stringsRef.current.chat.hitlQuestionTitle,
            )
          : null;
        const count = parsed ? approvalActionCount(parsed.actionType, parsed.actions) : null;
        notifyApproval(
          agentId,
          threadRef.current ?? '',
          replyTitleRef.current,
          count !== null && request && typeof request.pending_id === 'string'
            ? { pendingId: request.pending_id, actionCount: count }
            : null,
        );
      }
      if (!foreign) {
        const cue = replyHapticsRef.current.onFrame(frame);
        if (cue) {
          playReplyHaptic(cue);
        }
      }
      if (!foreign && frame.type === 'turn.started') {
        replyTextRef.current = '';
        tokenBufferRef.current.reset();
        reasoningBufferRef.current.reset();
      }
      if (!foreign && frame.type === 'done') {
        const pending = pendingPlanFromDone(
          frame as { pending_plan_path?: unknown; team_wrapup?: unknown },
        );
        if (pending !== undefined) {
          setPendingPlanPath(pending);
        }
      }
      if (!foreign && frame.type === 'turn.ended') {
        // Streamed to completion while the app is backgrounded: the server
        // does not push (this socket is the subscriber), so the device
        // announces the finished answer itself.
        const finished = frame.failed !== true && frame.hitl_paused !== true;
        const text = replyTextRef.current;
        replyTextRef.current = '';
        if (finished && text.trim() && AppState.currentState !== 'active') {
          notifyReply(agentId, threadRef.current ?? '', text, replyTitleRef.current);
        }
        if (
          finished &&
          autoReadOnRef.current &&
          AppState.currentState === 'active' &&
          navigation.isFocused()
        ) {
          autoReadRef.current = true;
        }
      }
      if (frame.type === 'token') {
        if (!foreign && typeof frame.content === 'string') {
          replyTextRef.current = (replyTextRef.current + frame.content).slice(-4096);
          // The turn's first delta paints immediately; the rest coalesce
          // into the cadence flush. Either way the screen is busy now.
          const immediate = tokenBufferRef.current.push(frame.content);
          if (immediate !== null) {
            dispatch({ type: 'flushTokens', delta: immediate, at: Date.now() });
          } else {
            armFlush();
          }
          streamingRef.current = true;
        }
        return;
      }
      if (frame.type === 'reasoning') {
        if (!foreign && typeof frame.content === 'string' && frame.content) {
          // Reasoning deltas arrive at frame rate; coalesce like tokens
          // (first delta immediate) instead of re-rendering per frame.
          const immediate = reasoningBufferRef.current.push(frame.content);
          if (immediate !== null) {
            dispatch({
              type: 'frame',
              frame: { type: 'reasoning', content: immediate },
              defaults: {
                hitlTitle: stringsRef.current.chat.hitlTitle,
                hitlQuestionTitle: stringsRef.current.chat.hitlQuestionTitle,
                sendFailed: stringsRef.current.chat.sendFailed,
              },
              at: Date.now(),
              receivedAt: Date.now(),
            });
          } else {
            armFlush();
          }
          streamingRef.current = true;
        }
        return;
      }
      // Buffered text lands before any terminal / structural frame, so the
      // complete reply renders the moment the stream ends.
      flushTokens();
      if (
        !foreign &&
        (frame.type === 'turn.ended' || frame.type === 'done' || frame.type === 'error')
      ) {
        tokenBufferRef.current.reset();
        reasoningBufferRef.current.reset();
      }
      if (frame.type === 'error' && isAgentUnavailableCode(frame.error_code)) {
        // The expert went down since the screen opened: show the banner.
        void refreshRuntime();
      }
      if (!foreign && endsStopWait(frame)) {
        // Disarm the stop watchdog here, not only in the state-watching
        // effect: while a blurred screen is frozen the effect cannot run,
        // and the 45s timer would append a spurious stop-timeout error on
        // unfreeze. Socket callbacks are never frozen. Foreign frames are
        // skipped — the reducer drops them too.
        if (stopTimerRef.current !== null) {
          clearTimeout(stopTimerRef.current);
          stopTimerRef.current = null;
        }
      }
      dispatch({
        type: 'frame',
        frame,
        defaults: {
          hitlTitle: stringsRef.current.chat.hitlTitle,
          hitlQuestionTitle: stringsRef.current.chat.hitlQuestionTitle,
          sendFailed: stringsRef.current.chat.sendFailed,
        },
        at: Date.now(),
        receivedAt: Date.now(),
      });
    },
    [
      flushTokens,
      armFlush,
      notifyReply,
      notifyApproval,
      agentId,
      playReplyHaptic,
      refreshRuntime,
      navigation,
      dispatch,
    ],
  );

  // httpClient flows through a ref: identity changes (logout, URL switch)
  // must not rip the live socket; the effect keys on session identity.
  const httpClientRef = useRef(httpClient);
  useEffect(() => {
    httpClientRef.current = httpClient;
  }, [httpClient]);

  // A routed reply delivered into the main chat is read there, so the
  // expert thread's unread clears the moment the exchange settles —
  // local baseline plus server mark-read, whatever path settled it
  // (live turn, reconcile, watcher, approval resume).
  const ackRoutedReplyRead = (routedAgentId: string, routedThreadId: string): void => {
    markThreadRead(routedAgentId, routedThreadId, 1);
    void new ThreadsApi(httpClientRef.current)
      .markRead(routedAgentId, routedThreadId)
      .catch(() => undefined);
  };

  // --- Main-chat data layer -------------------------------------------------
  // Every state change (waiting entry created, expert assigned, queue edit,
  // settle, HITL pause) snapshots to memory + durable local storage at once
  // and schedules a debounced backup to the default expert's data thread.
  // Returning from an expert conversation, remounting, or restarting
  // therefore restores transcript, route labels, executor, queue and busy
  // status from the snapshot, then reconciles the active exchange against
  // the assigned expert's thread for the true status.
  const persistMainState = (sync = true): MainChatStateSnapshot | null => {
    if (!mainChat || !mainStateReadyRef.current) return null;
    const threadId = threadRef.current ?? existingThreadId;
    const snapshot = saveMainChatSnapshot(mainScope, {
      entries: mainTranscriptRef.current,
      queue: queueRef.current,
      queueTombstones: queueTombstonesRef.current,
      baseRevision: mainBaseRevisionRef.current,
      executor: mainExecutorRef.current,
      lastPinned: lastPinnedRef.current,
      pendingRouted: routedRef.current,
      mainThread: threadId ? { agentId, threadId } : null,
    });
    mainBaseRevisionRef.current = snapshot.revision;
    // Adopt the merged result so this screen converges with any writer
    // whose state merged in during the save.
    mainTranscriptRef.current = snapshot.entries;
    if (snapshot.queue !== queueRef.current) {
      queueRef.current = snapshot.queue;
      dispatchQueue({
        type: 'restore',
        items: snapshot.queue,
        tombstones: snapshot.queueTombstones,
      });
    }
    saveMainChatTranscript(mainScope, mainTranscriptRef.current);
    savePendingRouted(mainScope, routedRef.current);
    if (sync && baseUrl && user) {
      scheduleMainChatServerSync(
        {
          http: httpClientRef.current,
          baseUrl,
          token: () => tokenRef.current,
          scope: mainScope,
          defaultAgentId: defaultExpertIdRef.current,
        },
        snapshot,
      );
    }
    return snapshot;
  };
  const persistMainStateRef = useRef(persistMainState);
  useEffect(() => {
    persistMainStateRef.current = persistMainState;
  });

  const applyMainSnapshot = (snapshot: MainChatStateSnapshot, render: boolean) => {
    mainTranscriptRef.current = mergeMainChatEntries(mainTranscriptRef.current, snapshot.entries);
    mainBaseRevisionRef.current = Math.max(
      mainBaseRevisionRef.current ?? 0,
      snapshot.revision ?? 0,
    );
    if (snapshot.queueTombstones?.length) {
      queueTombstonesRef.current = [
        ...new Set([...queueTombstonesRef.current, ...snapshot.queueTombstones]),
      ].slice(-100);
    }
    if (snapshot.lastPinned) lastPinnedRef.current = snapshot.lastPinned;
    if (snapshot.pendingRouted) routedRef.current = snapshot.pendingRouted;
    if (snapshot.executor) {
      mainExecutorRef.current = snapshot.executor;
      setMainExecutor(snapshot.executor);
    }
    if (snapshot.queue) {
      // Union by id minus tombstones: a snapshot queue never overwrites
      // drafts queued locally since that snapshot was taken. queueRef
      // updates synchronously too — a persist before the queue effect
      // runs must not save the pre-merge queue over the merged one.
      queueRef.current = mergeQueuedMessages(
        queueRef.current,
        snapshot.queue,
        queueTombstonesRef.current,
      );
      dispatchQueue({
        type: 'restore',
        items: snapshot.queue,
        tombstones: queueTombstonesRef.current,
      });
    }
    const last = mainTranscriptRef.current[mainTranscriptRef.current.length - 1];
    if (last?.agentName) {
      const executor = {
        name: last.agentName,
        iconName: last.iconName ?? null,
        iconUrl: last.iconUrl ?? null,
        color: last.color ?? null,
      };
      mainExecutorRef.current = executor;
      setMainExecutor(executor);
    }
    syncMainPhaseFlags();
    mainStateReadyRef.current = true;
    // Render from cache even before a main thread exists on the server:
    // the snapshot is the transcript, the thread id is only identity.
    const renderThreadId = existingThreadId ?? snapshot.mainThread?.threadId ?? threadRef.current;
    if (render && !activeRouteRef.current && !watcherEntryRef.current) {
      dispatch({
        type: 'historyLoaded',
        threadId: renderThreadId ?? 'main-chat-local',
        turns: mainChatEntriesToTurns(mainTranscriptRef.current),
        hitl: chatRef.current.hitl,
        turnActive: activeMainChatEntries(mainTranscriptRef.current).length > 0,
      });
    }
  };
  const applyMainSnapshotRef = useRef(applyMainSnapshot);
  useEffect(() => {
    applyMainSnapshotRef.current = applyMainSnapshot;
  });

  const updateMainEntry = (entry: MainChatEntry, sync = true) => {
    mainTranscriptRef.current = appendMainChatEntry(mainTranscriptRef.current, entry);
    syncMainPhaseFlags();
    persistMainStateRef.current(sync);
  };

  // Restore the true status of the last exchange when this screen did not
  // run it (returned from the expert conversation, remounted, restarted):
  // waiting-without-target resumes routing; running re-attaches a watcher
  // to the expert thread; waiting-on-user restores the HITL card; finished
  // settles the entry with the stored answer. Never duplicates a live run
  // this screen (or a watcher) already owns.
  const reconcileLoopRef = useRef(false);
  const reconcileMainActive = async (): Promise<void> => {
    if (!mainChat || !user || reconcileLoopRef.current) return;
    reconcileLoopRef.current = true;
    try {
      // Every in-flight exchange, oldest first — not just the last. A
      // snapshot can hold several (cross-device, queue drain interrupted);
      // reconciling only the newest strands the earlier ones in
      // waiting/running forever. Sequential: one watcher at a time.
      for (const entry of activeMainChatEntries(mainTranscriptRef.current)) {
        const current = mainTranscriptRef.current.find(row => row.id === entry.id);
        if (current && (current.status === 'waiting' || current.status === 'running')) {
          await reconcileOneActive(current);
        }
      }
    } finally {
      reconcileLoopRef.current = false;
      // Alpha.78: a running entry reconcile could not settle (history
      // still running after an inactive watch, network null) must not
      // strand in 处理中 until the next navigation — re-check shortly.
      const stranded = activeMainChatEntries(mainTranscriptRef.current).some(
        row =>
          row.status === 'running' &&
          !!row.agentId &&
          !!row.threadId &&
          !activeRoutesRef.current.has(row.id) &&
          watcherEntryRef.current !== row.id,
      );
      if (stranded) {
        setTimeout(() => void reconcileMainActiveRef.current(), 8_000);
      }
    }
  };
  const reconcileOneActive = async (entry: MainChatEntry): Promise<void> => {
    if (!mainChat || !user) return;
    if (activeRouteRef.current?.entryId === entry.id) return;
    if (watcherEntryRef.current === entry.id) return;
    if (reconcileInFlightRef.current === entry.id) return;
    reconcileInFlightRef.current = entry.id;
    try {
      if (!entry.agentId || !entry.threadId) {
        // Still classifying when the screen went away: route it now. The
        // user bubble already renders from the snapshot entry.
        await routeAndSendRef.current?.(entry.userText, entry.attachments, entry.at, {
          correction: entry.correction === true,
          entryId: entry.id,
        });
        return;
      }
      routedRef.current = { agentId: entry.agentId, threadId: entry.threadId, entryId: entry.id };
      const executor = {
        name: entry.agentName,
        iconName: entry.iconName ?? null,
        iconUrl: entry.iconUrl ?? null,
        color: entry.color ?? null,
      };
      mainExecutorRef.current = executor;
      setMainExecutor(executor);
      const result = await reconcileRoutedEntry(httpClientRef.current, entry);
      if (!result) return;
      if (result.status === 'waiting') {
        updateMainEntry({ ...entry, status: 'waiting', assistantText: result.assistantText });
        {
          dispatch({
            type: 'historyLoaded',
            threadId: existingThreadId ?? threadRef.current ?? 'main-chat-local',
            turns: mainChatEntriesToTurns(mainTranscriptRef.current),
            hitl: hitlFromHistory(result.hitlPending, {
              hitlTitle: stringsRef.current.chat.hitlTitle,
              hitlQuestionTitle: stringsRef.current.chat.hitlQuestionTitle,
            }),
            // Other parallel tasks may still run; clearing busy here
            // flickered the capsule to finished mid-task (alpha.57).
            turnActive: activeMainChatEntries(mainTranscriptRef.current).some(
              row => row.id !== entry.id && row.status === 'running',
            ),
          });
        }
        return;
      }
      if (result.status === 'done' || result.status === 'failed') {
        updateMainEntry({
          ...entry,
          status: result.status,
          assistantText: result.assistantText,
          threadTitle: result.threadTitle || entry.threadTitle,
          completedAt: entry.completedAt ?? Date.now(),
        });
        routedRef.current = null;
        dispatchQueue({ type: 'turnSettled' });
        ackRoutedReplyRead(entry.agentId, entry.threadId);
        persistMainStateRef.current();
        dispatch({
          type: 'historyLoaded',
          threadId: existingThreadId ?? threadRef.current ?? 'main-chat-local',
          turns: mainChatEntriesToTurns(mainTranscriptRef.current),
          hitl: null,
          turnActive: activeMainChatEntries(mainTranscriptRef.current).length > 0,
        });
        return;
      }
      // Running: show busy at once, then watch the expert thread to its
      // terminal frame, streaming into the main chat like a live turn.
      dispatch({
        type: 'historyLoaded',
        threadId: existingThreadId ?? threadRef.current ?? 'main-chat-local',
        turns: mainChatEntriesToTurns(mainTranscriptRef.current),
        hitl: null,
        turnActive: true,
      });
      if (!baseUrl) return;
      watcherEntryRef.current = entry.id;
      const mainThreadId = threadRef.current ?? existingThreadId ?? undefined;
      const watched = await watchExpertTurn({
        awaitTurnEnd: true,
        baseUrl,
        token: () => tokenRef.current,
        agentId: entry.agentId,
        threadId: entry.threadId,
        registerCancel: cancel => {
          routedCancelRef.current.set(entry.id, cancel);
        },
        onFrame: frame => {
          if (frame.type === 'user' || frame.type === 'thread_title') return;
          handleFrame(mainThreadId ? { ...frame, thread_id: mainThreadId } : frame);
        },
      });
      watcherEntryRef.current = null;
      routedCancelRef.current.delete(entry.id);
      if (!watched.hitlPaused) dispatchQueue({ type: 'turnSettled' });
      const current = mainTranscriptRef.current.find(row => row.id === entry.id) ?? entry;
      if (watched.hitlPaused) {
        updateMainEntry({
          ...current,
          status: 'waiting',
          assistantText: watched.text || current.assistantText,
        });
        return;
      }
      if (watched.inactive) {
        // Finished between reconcile and subscribe: read the stored
        // answer. History saying running wins over the inactive
        // probe — never mark done while the expert thread processes
        // (alpha.70); the entry stays running and the next reconcile
        // re-attaches a watcher.
        const settled = await reconcileRoutedEntry(httpClientRef.current, current);
        if (settled?.status === 'running') {
          updateMainEntry({ ...current, status: 'running' });
          return;
        }
        updateMainEntry({
          ...current,
          status: settled?.status === 'failed' ? 'failed' : 'done',
          assistantText: settled?.assistantText || watched.text || current.assistantText,
          completedAt: current.completedAt ?? Date.now(),
        });
      } else {
        updateMainEntry({
          ...current,
          status: watched.failed && !watched.text ? 'failed' : 'done',
          assistantText: watched.text || current.assistantText,
          threadTitle: watched.threadTitle?.trim() || current.threadTitle,
          completedAt: current.completedAt ?? Date.now(),
        });
      }
      routedRef.current = null;
      ackRoutedReplyRead(entry.agentId, entry.threadId);
      persistMainStateRef.current();
      flashMainAvatar(watched.failed && !watched.text ? 'error' : 'done');
    } finally {
      if (reconcileInFlightRef.current === entry.id) {
        reconcileInFlightRef.current = null;
      }
    }
  };
  const reconcileMainActiveRef = useRef(reconcileMainActive);
  useEffect(() => {
    reconcileMainActiveRef.current = reconcileMainActive;
  });

  // Background server refresh: merge the data-thread snapshot (another
  // device, a reinstall) behind the already-rendered local state.
  const refreshMainFromServer = async (): Promise<void> => {
    if (!mainChat || !user) return;
    const server = await loadServerMainChatSnapshot(
      httpClientRef.current,
      mainScope,
      defaultExpertIdRef.current,
    ).catch(() => null);
    if (!server) return;
    const merged = mergeServerMainChatSnapshot(mainScope, server);
    applyMainSnapshotRef.current(merged, true);
    await reconcileMainActiveRef.current();
  };
  const refreshMainFromServerRef = useRef(refreshMainFromServer);
  useEffect(() => {
    refreshMainFromServerRef.current = refreshMainFromServer;
  });

  // Queue / executor edits snapshot immediately (debounced server backup).
  useEffect(() => {
    queueRef.current = queue.items;
    if (mainChat && mainStateReadyRef.current) {
      persistMainStateRef.current();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue.items]);
  useEffect(() => {
    mainExecutorRef.current = mainExecutor;
  }, [mainExecutor]);

  // A thread started here has no history response to read the policy from:
  // look it up once an approval card needs to know whether to offer the
  // chat-wide choices.
  useEffect(() => {
    const routed = mainChat ? (routedRef.current ?? lastPinnedRef.current) : null;
    setRoutedPolicyTarget(prev =>
      prev?.threadId === routed?.threadId && prev?.agentId === routed?.agentId
        ? prev
        : routed
          ? { agentId: routed.agentId, threadId: routed.threadId }
          : null,
    );
  }, [mainChat, chat.hitl]);
  const policyProbeThread =
    chat.hitl !== null && !chat.hitl.deviceCall && hitlPolicy === undefined ? policyThreadId : null;
  useEffect(() => {
    if (!policyProbeThread) {
      return undefined;
    }
    let alive = true;
    new ThreadsApi(httpClientRef.current)
      .history(routedPolicyTarget?.agentId ?? agentId, policyProbeThread, { limit: 1 })
      .then(page => {
        if (alive) {
          setPolicyState({
            threadId: policyProbeThread,
            policy: parseHitlSessionPolicy(page.hitl_policy),
          });
        }
      })
      // Unknown stays unknown: the card keeps approve / reject only.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [agentId, policyProbeThread, routedPolicyTarget?.agentId]);

  useEffect(() => {
    if (!baseUrl || !user) {
      return;
    }
    let disposed = false;
    let historyRetryTimer: ReturnType<typeof setTimeout> | null = null;
    const waitHistoryRetry = (ms: number) =>
      new Promise<void>(resolve => {
        historyRetryTimer = setTimeout(() => {
          historyRetryTimer = null;
          resolve();
        }, ms);
      });
    const socket = new ChatSocket({
      baseUrl,
      path: `/api/agents/${agentId}/chat/ws`,
      tokenFactory: () => Promise.resolve(tokenRef.current),
      onFrame: frame => {
        if (!disposed) {
          handleFrame(frame);
        }
      },
      onStatus: status => {
        if (disposed) {
          return;
        }
        const previous = lastStatusRef.current;
        lastStatusRef.current = status;
        setConnection(status);
        if (
          previous === 'reconnecting' &&
          status === 'open' &&
          threadRef.current &&
          !chatRef.current.busy
        ) {
          // Back after a drop with nothing streaming: frames missed while
          // down (a finished reply, an approval pause) only exist in
          // history now, so resync instead of showing the stale snapshot.
          void reloadHistoryRef.current?.();
        }
      },
    });
    socketRef.current = socket;

    // Stale-while-revalidate for the newest history page, scoped to this
    // server + account like every other screen's cache.
    const historyScope = cacheScope(baseUrl, user.id);
    const writeHistoryCache = (threadId: string, page: HistorySnapshot) => {
      if (historyScope) {
        void writeDataCache(
          historyScope,
          historyCacheKey(agentId, threadId),
          cachedHistoryPage(page),
        );
      }
    };

    // `rows` are every history row read so far (oldest-first); `page` is the
    // newest page, which carries the server state and the latest trace.
    const applyHistory = (threadId: string, page: HistorySnapshot, rows: HistoryMessage[]) => {
      historyRowsRef.current = rows;
      const replay = mainChat
        ? mergeMainChatTurns(mainTranscriptRef.current, replayTurnsFromHistory(agentId, rows))
        : replayTurnsFromHistory(agentId, rows);
      // A refresh identical to what is on screen (the cache was current)
      // keeps the current turn objects: nothing re-renders or moves.
      const turns =
        chatRef.current.threadId === threadId &&
        historyTurnsUnchanged(chatRef.current.turns, replay)
          ? chatRef.current.turns
          : replay;
      const counts = processCountsFromHistory(page.messages);
      dispatch({
        type: 'historyLoaded',
        threadId,
        turns,
        // A paused turn comes back as an answerable card (same resume path
        // as a live `hitl_required`); no pending id means no card.
        hitl:
          hitlFromHistory(page.hitlPending, {
            hitlTitle: stringsRef.current.chat.hitlTitle,
            hitlQuestionTitle: stringsRef.current.chat.hitlQuestionTitle,
          }) ?? (mainChat ? chatRef.current.hitl : null),
        process: { ...emptyProcessCounts(), tools: counts.tools, thinking: counts.thinking },
        trace: stepsFromHistory(page.messages),
        // The main thread itself never runs a turn; a waiting/running
        // routed exchange is the busy state history must not clear.
        turnActive:
          page.turnActive ||
          (mainChat && activeMainChatEntries(mainTranscriptRef.current).length > 0),
      });
    };

    // A reply that was running when the thread opened has finished: its
    // prompt and stored answer are in history now, so read the newest page.
    let reloadInFlight = false;
    const reloadHistory = async () => {
      const threadId = threadRef.current;
      if (!threadId || reloadInFlight) {
        return;
      }
      reloadInFlight = true;
      try {
        const page = normalizeHistoryPage(
          await new ThreadsApi(httpClientRef.current).history(agentId, threadId, {
            limit: HISTORY_PAGE_SIZE,
          }),
        );
        if (!disposed && !page.loading) {
          // Older rows already read stay; the newest page replaces the rest.
          applyHistory(threadId, page, joinHistoryRows(historyRowsRef.current, page.messages));
          writeHistoryCache(threadId, page);
        }
      } catch {
        // The streamed reply stays on screen; reopening the thread shows its prompt.
      } finally {
        reloadInFlight = false;
      }
    };
    reloadHistoryRef.current = reloadHistory;

    // One thread bootstrap per (agent, session) scope; concurrent callers
    // share the in-flight promise and a failure clears it for the next try.
    const scope = `${agentId}:${sessionGeneration}`;
    let inflight: { scope: string; promise: Promise<string | null> } | null = null;

    const loadThread = async (): Promise<string | null> => {
      // Start the handshake but do not block the history replay on it: a
      // slow WebSocket connect (proxy latency, backoff) must not leave the
      // thread blank while the HTTP history snapshot is already available.
      // Connection state still surfaces through onStatus.
      if (threadRef.current) {
        // Record the thread before connecting: subscribe() keeps the id and
        // replays it on every (re)open, so a refused first handshake that the
        // socket later recovers from still streams into this thread.
        socket.subscribe(threadRef.current);
      }
      const connecting = socket.connect().catch(() => undefined);
      if (threadRef.current) {
        // Socket was rebuilt for the same thread — re-attach.
        await connecting;
        if (disposed) {
          return null;
        }
        dispatch({ type: 'threadReady', threadId: threadRef.current });
        setActiveChat({ agentId, threadId: threadRef.current });
        return threadRef.current;
      }
      const threads = new ThreadsApi(httpClientRef.current);
      if (existingThreadId) {
        // Opening an existing conversation: replay history, then attach.
        const threadId = existingThreadId;
        dispatch({ type: 'threadReady', threadId });
        if (!mainChat) setHistoryStatus('loading');
        // Read the cached page while the push settles; it is shown as soon
        // as the gate opens and the fetch below refreshes it in place.
        const cacheRead = historyScope
          ? readDataCache<unknown>(historyScope, historyCacheKey(agentId, threadId))
          : Promise.resolve(null);
        if (mainChat) {
          // Cache-first: local snapshot renders immediately (before the
          // transition gate and before any network history), then the
          // server data-thread copy merges and the active exchange
          // reconciles in the background.
          threadRef.current = threadId;
          const snapshot = await loadMainChatSnapshot(historyScope);
          if (disposed) {
            return null;
          }
          if (snapshot) {
            applyMainSnapshotRef.current(snapshot, true);
          } else {
            mainStateReadyRef.current = true;
          }
          instantScrollRef.current = true;
          void refreshMainFromServerRef.current();
          void reconcileMainActiveRef.current();
        }
        // The snapshot must be taken at (or after) settle: subscribing
        // happens right after the fetch below, so history then covers
        // everything streamed during the push. waitSettled resolves
        // immediately when no transition is armed, and is bounded so a
        // missed or interrupted transitionEnd can never strand the
        // replay (see useTransitionGate).
        await waitTransitionSettled();
        if (disposed) {
          // Quick back during the gate: skip the now-pointless request.
          return null;
        }
        // Cached history first, skeleton only when there is none. Rows
        // already read (a retry after older pages joined) are never
        // replaced by the cache; it only seeds an empty screen.
        let cacheShown = historyCacheShownRef.current;
        const cached = parseCachedHistoryPage(await cacheRead);
        if (disposed) {
          return null;
        }
        if (cached && historyRowsRef.current.length === 0) {
          cacheShown = true;
          historyCacheShownRef.current = true;
          cachedHistoryRowsRef.current = cached.messages;
          olderOffsetRef.current = nextHistoryOffset(
            0,
            cached.limit ?? HISTORY_PAGE_SIZE,
            cached.hasMore,
          );
          setOlderState(olderOffsetRef.current === null ? 'none' : 'more');
          applyHistory(threadId, historySnapshotFromCache(cached), cached.messages);
          instantScrollRef.current = true;
        }
        setHistoryStatus(cacheShown || mainChat ? 'idle' : 'loading');
        // A failed refresh keeps the cached transcript and offers a retry
        // by alert (throttled, like the other cached screens); with no
        // cache the inline Retry banner takes over as before.
        const historyFailed = (): HistoryLoadError => {
          if (!cacheShown) {
            return new HistoryLoadError();
          }
          const now = Date.now();
          if (now - lastHistoryAlertRef.current > 60_000) {
            lastHistoryAlertRef.current = now;
            Alert.alert(
              stringsRef.current.loadError.title,
              stringsRef.current.loadError.refreshFailed,
              [
                { text: stringsRef.current.common.cancel, style: 'cancel' },
                {
                  text: stringsRef.current.loadError.retry,
                  onPress: () => {
                    socket.reconnect();
                    void ensureThreadRef.current?.();
                  },
                },
              ],
            );
          }
          return new HistoryRefreshError();
        };
        let page: HistorySnapshot;
        try {
          page = normalizeHistoryPage(
            await threads.history(agentId, threadId, { limit: HISTORY_PAGE_SIZE }),
          );
          // A thread whose history is still being projected answers with an
          // empty page and a retry hint: ask again (bounded) rather than
          // presenting the conversation as empty.
          for (let attempt = 0; ; attempt += 1) {
            const delay = historyRetryDelay(page, attempt);
            if (delay === null || disposed) {
              break;
            }
            await waitHistoryRetry(delay);
            if (disposed) {
              return null;
            }
            page = normalizeHistoryPage(
              await threads.history(agentId, threadId, { limit: HISTORY_PAGE_SIZE }),
            );
          }
        } catch {
          if (disposed) {
            return null;
          }
          throw historyFailed();
        }
        if (disposed) {
          return null;
        }
        if (page.loading) {
          throw historyFailed();
        }
        // Older pages read against the cache already advanced the offset;
        // resetting it would re-read them (the join would dedupe, slowly).
        if (!cacheShown || historyRowsRef.current === cachedHistoryRowsRef.current) {
          olderOffsetRef.current = nextHistoryOffset(
            0,
            page.limit ?? HISTORY_PAGE_SIZE,
            page.hasMore,
          );
          setOlderState(olderOffsetRef.current === null ? 'none' : 'more');
        }
        setPolicyState({ threadId, policy: parseHitlSessionPolicy(page.hitl_policy) });
        setHistoryMode(
          page.conversation_mode ? parseConversationMode(page.conversation_mode) : null,
        );
        setPendingPlanPath(page.pending_plan_path?.trim() || null);
        applyHistory(
          threadId,
          page,
          refreshedHistoryRows(historyRowsRef.current, cachedHistoryRowsRef.current, page.messages),
        );
        cachedHistoryRowsRef.current = null;
        writeHistoryCache(threadId, page);
        setHistoryStatus('idle');
        // Landing / refresh merge anchors instantly — never an animated
        // scroll through the transcript on open or return.
        instantScrollRef.current = true;
        // Attach once the socket is open: the snapshot covers the stream
        // up to the fetch, and frames from here on append. The history
        // above already rendered, so a slow connect no longer blanks it.
        await connecting;
        if (disposed) {
          return null;
        }
        socket.subscribe(threadId);
        threadRef.current = threadId;
        setActiveChat({ agentId, threadId });
        // The thread is on screen now — consume the live signal, let the
        // server drop its unread counter, and clear the local drawer badge
        // once the confirm arrives (fire-and-forget).
        clearLiveUnread();
        void threads
          .markRead(agentId, threadId)
          .then(() => markThreadRead(agentId, threadId))
          .catch(() => undefined);
        return threadId;
      }
      await connecting;
      if (disposed) {
        return null;
      }
      const created = await threads.create(agentId);
      if (disposed) {
        return null;
      }
      dispatch({ type: 'threadReady', threadId: created.thread_id });
      socket.subscribe(created.thread_id);
      threadRef.current = created.thread_id;
      setActiveChat({ agentId, threadId: created.thread_id });
      return created.thread_id;
    };

    // Threads are created lazily on first send — visiting the screen never
    // leaves empty orphan threads behind on the server. Connection first,
    // then thread, then send: the socket must be open before subscribe or
    // the first turn is silently dropped.
    const ensureThread = (): Promise<string | null> => {
      if (inflight?.scope === scope) {
        return inflight.promise;
      }
      const promise: Promise<string | null> = loadThread().catch((error: unknown) => {
        if (inflight?.promise === promise) {
          inflight = null;
        }
        if (error instanceof HistoryRefreshError) {
          // The cached transcript stays; the alert already offered a retry.
          if (!disposed) {
            setHistoryStatus('idle');
          }
          return null;
        }
        if (error instanceof HistoryLoadError) {
          // Shown inline with Retry; the socket reports its own state.
          if (!disposed) {
            setHistoryStatus('failed');
          }
          return null;
        }
        // An auth rejection keeps its own status so the session drops.
        if (!disposed && socket.status !== 'unauthorized') {
          setConnection('closed');
        }
        return null;
      });
      inflight = { scope, promise };
      return promise;
    };
    ensureThreadRef.current = ensureThread;

    const deliver = async (
      text: string,
      attachments: TurnAttachment[] | undefined,
    ): Promise<void> => {
      if (mainChat) {
        // Main chat: never send on this thread — route to an expert instead.
        await ensureThread();
        await routeAndSendRef.current?.(text, attachments);
        return;
      }
      const threadId = await ensureThread();
      if (disposed) {
        return;
      }
      if (
        threadId &&
        socket.sendUserTurn({
          ...turnOptionsRef.current,
          // Direct expert chat: space asks carry the full spec too —
          // no expert builds a space without the technical doc.
          text: shouldAttachSpaceProtocol(text) ? attachSpaceProtocol(text) : text,
          thread_id: threadId,
          attachments,
        })
      ) {
        return;
      }
      dispatch({
        type: 'sendFailed',
        message: stringsRef.current.chat.sendFailed,
        retryText: text,
        retryAttachments: attachments,
      });
      if (focusedRef.current) {
        announce(stringsRef.current.chat.sendFailed);
      }
    };

    if (autoText !== null) {
      const attachments =
        autoAttachments && autoAttachments.length > 0 ? autoAttachments : undefined;
      dispatch({ type: 'reset' });
      dispatch({ type: 'userSend', text: autoText, attachments, at: Date.now() });
      void deliver(autoText, attachments);
    } else if (externalDraft) {
      // Deep-linked path text is a draft — never auto-send without consent.
      void ensureThread();
      Alert.alert(strings.chat.externalPromptTitle, externalDraft, [
        { text: strings.chat.externalPromptDiscard, style: 'cancel' },
        {
          text: strings.chat.externalPromptSend,
          onPress: () => {
            dispatch({ type: 'userSend', text: externalDraft, at: Date.now() });
            void deliver(externalDraft, undefined);
          },
        },
      ]);
    } else if (existingThreadId) {
      // Existing conversation: attach + replay without sending.
      void ensureThread();
    } else {
      // Experts "new" / bare open: warm the socket so the first send works.
      void socket.connect().catch(() => undefined);
    }

    return () => {
      disposed = true;
      if (historyRetryTimer !== null) {
        clearTimeout(historyRetryTimer);
        historyRetryTimer = null;
      }
      socket.close();
      socketRef.current = null;
      ensureThreadRef.current = null;
      reloadHistoryRef.current = null;
    };
    // agentId / params.thread are stable for the life of this route instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    baseUrl,
    user,
    autoText,
    autoAttachments,
    externalDraft,
    handleFrame,
    agentId,
    sessionGeneration,
    setActiveChat,
  ]);

  // The read-ack for a thread that is on screen: consume the live signal,
  // clear the local drawer badge, tell the server. Shared by the focus
  // effect and app-resume — focus alone misses pushes that arrived while
  // the app was backgrounded (the screen stays focused, no focus event).
  const ackThreadRead = useCallback(() => {
    const threadId = threadRef.current;
    if (!threadId) {
      return;
    }
    clearLiveUnread();
    markThreadRead(agentId, threadId);
    void new ThreadsApi(httpClientRef.current).markRead(agentId, threadId).catch(() => undefined);
    if (mainChat) {
      // Every answer read in the main chat also sits unread on its
      // routed expert's thread: clear all of those counters — a queue
      // routed across several experts must not leave the earlier ones
      // badged for replies already seen here. Local baselines keep a
      // drawer refresh from resurrecting them before the server
      // mark-read lands.
      const targets = routedReadTargets(mainTranscriptRef.current, threadId);
      const routed = routedRef.current ?? lastPinnedRef.current;
      if (
        routed &&
        routed.threadId !== threadId &&
        !targets.some(t => t.agentId === routed.agentId && t.threadId === routed.threadId)
      ) {
        targets.push({ agentId: routed.agentId, threadId: routed.threadId });
      }
      for (const target of targets) {
        markThreadRead(target.agentId, target.threadId);
        void new ThreadsApi(httpClientRef.current)
          .markRead(target.agentId, target.threadId)
          .catch(() => undefined);
      }
    }
  }, [agentId, clearLiveUnread, markThreadRead, mainChat]);

  // Focus-aware registration so stacked threads do not clobber each other,
  // plus the read path when RETURNING to a thread.
  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      // The leftward swipe reads this: on the main chat it pulls in the
      // main-chat configuration, never the host expert's settings.
      setActiveMainChat(mainChat);
      const threadId = threadRef.current;
      if (threadId) {
        setActiveChat({ agentId, threadId });
      }
      ackThreadRead();
      if (mainChat) {
        // Returning from an expert conversation: restore from the local
        // snapshot at once, merge the server copy, and reconcile the
        // active exchange's true status in the background.
        void loadMainChatSnapshot(mainScope).then(snapshot => {
          if (snapshot) applyMainSnapshotRef.current(snapshot, true);
          void refreshMainFromServerRef.current();
          void reconcileMainActiveRef.current();
        });
      }
      return () => {
        focusedRef.current = false;
        // Only the main chat clears its own flag: a plain thread stacked
        // over it already reported false on focus, and its blur must not
        // clear the flag the main chat re-asserts on return.
        if (mainChat) {
          setActiveMainChat(false);
          persistMainStateRef.current();
          void flushMainChatServerSync(mainScope, defaultExpertIdRef.current);
        }
        // Leaving the thread ends any reply being read aloud.
        stopReadAloud();
        const id = threadRef.current;
        if (id) {
          clearActiveChatIf({ agentId, threadId: id });
        }
      };
    }, [
      agentId,
      setActiveChat,
      clearActiveChatIf,
      setActiveMainChat,
      ackThreadRead,
      mainChat,
      mainScope,
    ]),
  );

  // App resume: the screen was focused the whole time, so no focus event
  // fires — ack any pushes that arrived while backgrounded. Frozen blurred
  // screens keep their listeners, so only ack when actually focused. The
  // socket is probed/resumed on every return to the foreground: the OS
  // kills idle sockets in the background and throttles the timers that
  // would otherwise notice.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') {
        // Backgrounding is the last reliable moment to land the snapshot
        // and its server backup before the OS suspends timers.
        if (mainChat) {
          persistMainStateRef.current();
          void flushAllMainChatServerSync();
        }
        return;
      }
      socketRef.current?.resume();
      setNow(Date.now());
      if (navigation.isFocused()) {
        ackThreadRead();
        if (mainChat) {
          void refreshMainFromServerRef.current();
          void reconcileMainActiveRef.current();
        }
      }
    });
    return () => subscription.remove();
  }, [ackThreadRead, navigation, mainChat]);

  // The drawer row follows this conversation's reply / approval state as the
  // socket sees it change. The first value after a thread attaches is only a
  // baseline: a screen that has not heard from a running turn yet must not
  // overwrite the server's snapshot with "idle".
  const liveActivity = liveThreadActivity(chat);
  const reportedActivityRef = useRef<{ threadId: string; activity: ThreadActivity } | null>(null);
  useEffect(() => {
    const threadId = chat.threadId;
    if (!threadId) {
      return;
    }
    const previous = reportedActivityRef.current;
    reportedActivityRef.current = { threadId, activity: liveActivity };
    if (previous?.threadId === threadId && previous.activity !== liveActivity) {
      reportThreadActivity(agentId, threadId, liveActivity);
    }
  }, [agentId, chat.threadId, liveActivity, reportThreadActivity]);

  const scrollToBottom = useCallback(
    (animated = true, knownHeight?: number) => {
      nearBottomRef.current = true;
      setAtBottom(true);
      if (scrollEndTimerRef.current !== null) {
        clearTimeout(scrollEndTimerRef.current);
      }
      scrollEndTimerRef.current = setTimeout(() => {
        scrollEndTimerRef.current = null;
      }, 450);
      const target = knownHeight ?? contentHeightRef.current;
      const move = animated && !reduceMotion;
      if (target > 0) {
        // Offset is the viewport's top edge: content height minus one
        // viewport. Scrolling to the raw height (or a stale taller
        // height after rows collapse) lands past the last message in
        // blank space — the transcript reads as empty.
        const offset = Math.max(0, target - viewportHeightRef.current);
        scrollRef.current?.scrollToOffset({ offset, animated: move });
      } else {
        scrollRef.current?.scrollToEnd({ animated: move });
      }
    },
    [reduceMotion],
  );

  const reconnect = () => {
    haptics.selection();
    socketRef.current?.reconnect();
    if (threadRef.current || existingThreadId) {
      void ensureThreadRef.current?.();
    }
  };

  // The send time stamps the new turn and moves "today" forward with it.
  const stampSend = useCallback((): number => {
    const at = Date.now();
    setNow(at);
    return at;
  }, []);

  /**
   * Main chat send: classify with the default expert, show who took the
   * message (avatar + name + conversation, tappable), stream that expert's
   * reply here, and record the exchange locally — the main thread's server
   * history never sees routed turns.
   */
  const routeAndSend = (
    text: string,
    attachments?: TurnAttachment[],
    at?: number,
    opts?: {
      pinned?: PinnedRoute | null;
      correction?: boolean;
      queueId?: string;
      entryId?: string;
      parallel?: boolean;
      seq?: number;
    },
  ): Promise<void> => {
    const sentAt = at ?? stampSend();
    const seq = opts?.seq ?? sendOrderGateRef.current.takeSeq();
    lastMainSendAtRef.current = sentAt;
    const entryId = opts?.entryId ?? newMainChatEntryId(sentAt);
    // Persist BEFORE joining the route chain: a message queued behind a
    // long-running exchange must already be on disk (waiting entry +
    // snapshot), or leaving/killing the app while it waits loses it —
    // the chain is in-memory only. If local state has not loaded yet the
    // entry still lands in the transcript ref and merges on load.
    const priorEntry = mainTranscriptRef.current.find(row => row.id === entryId);
    if (!priorEntry || priorEntry.status === 'failed') {
      mainTranscriptRef.current = appendMainChatEntry(mainTranscriptRef.current, {
        id: entryId,
        at: sentAt,
        userText: text,
        correction: opts?.correction === true,
        agentId: opts?.pinned?.agentId ?? '',
        agentName: opts?.pinned?.agentName ?? '',
        iconName: null,
        iconUrl: null,
        color: null,
        threadId: opts?.pinned?.threadId ?? '',
        threadTitle: opts?.pinned?.threadTitle ?? '',
        reused: opts?.pinned != null,
        assistantText: '',
        status: 'waiting',
        attachments,
      });
      persistMainStateRef.current();
    }
    // Alpha.45: dispatch immediately. The task routes and runs in the
    // background on its expert conversation; a new message routes with
    // full context to a new expert, a new conversation, or the same
    // conversation (whose turn lock serializes only that thread).
    return routeAndSendInner(text, attachments, sentAt, { ...opts, entryId, seq });
  };
  const routeAndSendInner = async (
    text: string,
    attachments?: TurnAttachment[],
    at: number = Date.now(),
    opts?: {
      pinned?: PinnedRoute | null;
      correction?: boolean;
      queueId?: string;
      entryId?: string;
      seq?: number;
    },
  ): Promise<void> => {
    const entryId = opts?.entryId ?? `mc-${at}-${Math.random().toString(36).slice(2, 8)}`;
    const active = {
      phase: 'routing' as 'routing' | 'waiting' | 'running',
      cancelled: false,
      corrections: [] as BurstFold[],
      pinned: opts?.pinned ?? null,
      entryId,
      seq: opts?.seq,
      sentAt: at,
    };
    activeRouteRef.current = active;
    activeRoutesRef.current.set(entryId, active);
    if (!baseUrl || !user) {
      if (active.seq !== undefined) sendOrderGateRef.current.markRouted(active.seq);
      activeRoutesRef.current.delete(entryId);
      activeRouteRef.current = [...activeRoutesRef.current.values()].at(-1) ?? null;
      lastFailedRouteRef.current = {
        text,
        pinned: opts?.pinned ?? null,
        correction: opts?.correction === true,
        entryId,
      };
      dispatch({
        type: 'sendFailed',
        entryId,
        message: stringsRef.current.mainChat.routeFailed,
        retryText: text,
        retryAttachments: attachments,
      });
      dispatchQueue({ type: 'deliveryFailed' });
      return;
    }
    syncMainPhaseFlags();
    const scope = cacheScope(baseUrl, user.id);
    let heldLockKey: string | null = null;
    try {
      // Snapshot load and roster read are independent: run them together
      // instead of serializing two waits ahead of routing.
      const snapshotPromise = mainStateReadyRef.current
        ? Promise.resolve(null)
        : loadMainChatSnapshot(scope);
      const agentsPromise = fetchAgents(httpClientRef.current, user);
      // Persist the exchange as waiting BEFORE classification: leaving the
      // screen (or the app) mid-route restores the message and resumes
      // routing instead of losing it.
      if (!mainTranscriptRef.current.some(row => row.id === entryId)) {
        updateMainEntry({
          id: entryId,
          at,
          userText: text,
          correction: opts?.correction === true,
          agentId: '',
          agentName: '',
          iconName: null,
          iconUrl: null,
          color: null,
          threadId: '',
          threadTitle: '',
          reused: false,
          assistantText: '',
          status: 'waiting',
          attachments,
        });
      }
      const [snapshot, agents] = await Promise.all([snapshotPromise, agentsPromise]);
      if (snapshot) applyMainSnapshotRef.current(snapshot, false);
      mainStateReadyRef.current = true;
      const fallback =
        resolveDefaultExpert(agents, chatPreferences.mainChatExpertId) ??
        agents.find(agent => agent.agent_id === agentId) ??
        null;
      if (!fallback) {
        throw new Error('no experts');
      }
      defaultExpertIdRef.current = fallback.agent_id;
      const target = await routeMainChatMessage(
        {
          http: httpClientRef.current,
          baseUrl,
          scope,
          token: () => tokenRef.current,
          // Stop during classification cancels the router turn itself,
          // not just the forwarding afterwards.
          registerCancel: cancel => {
            routedCancelRef.current.set(entryId, cancel);
          },
          isCancelled: () => active.cancelled,
          // Fork extension (alpha.31): coin-flip assignment asks once,
          // in-chat; ignoring it (8s) keeps the highest score. A pick
          // is learned as a correction sample.
          askRouteChoice: choice =>
            new Promise<string | null>(resolve => {
              let settled = false;
              const finish = (picked: string | null) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (picked && scope) {
                  const pickedName =
                    choice.candidates.find(row => row.agentId === picked)?.name ?? picked;
                  void (async () => {
                    const existing = parseCorrections(
                      await readDataCache<unknown>(scope, 'routing-corrections'),
                    );
                    void writeDataCache(
                      scope,
                      'routing-corrections',
                      serializeCorrections(
                        mergeCorrections(
                          existing,
                          makeCorrection(text, picked, pickedName, Date.now()),
                        ),
                      ),
                    );
                  })();
                }
                resolve(picked);
              };
              const timer = setTimeout(() => {
                setPendingRouteChoices(prev =>
                  new Map(prev).set(
                    entryId,
                    choice.candidates.map(row => ({ agentId: row.agentId, name: row.name })),
                  ),
                );
                finish(null);
              }, 8_000);
              Alert.alert(
                stringsRef.current.mainChat.routeChoiceTitle,
                stringsRef.current.mainChat.routeChoiceBody(
                  choice.candidates.map(row => row.name).join(' / '),
                ),
                [
                  ...choice.candidates.map(row => ({
                    text: stringsRef.current.mainChat.routeChoiceReason(
                      row.name,
                      row.matched.slice(0, 3).join('、'),
                    ),
                    onPress: () => finish(row.agentId),
                  })),
                  {
                    text: stringsRef.current.common.cancel,
                    style: 'cancel' as const,
                    onPress: () => finish(null),
                  },
                ],
                { cancelable: true, onDismiss: () => finish(null) },
              );
            }),
        },
        {
          message: text,
          agents,
          defaultExpert: fallback,
          mainThreadId: threadRef.current ?? existingThreadId,
          transcript: mainTranscriptRef.current,
          hasAttachments: (attachments?.length ?? 0) > 0,
          pinned: opts?.pinned ?? null,
          corrections: scope
            ? parseCorrections(await readDataCache<unknown>(scope, 'routing-corrections'))
            : [],
          feedbackStats: scope
            ? parseFeedbackStats(await readDataCache<unknown>(scope, 'routing-feedback-stats'))
            : {},
          // Load awareness (alpha.48): experts already running a task.
          busyAgentIds: mainTranscriptRef.current
            .filter(row => row.id !== entryId && row.status === 'running' && row.agentId)
            .map(row => row.agentId),
        },
      );
      // Fork extension: proactive assignment (Wilson rule 3). No
      // existing expert fits and the classifier suggests a new one —
      // ask before falling back. Declining, not offering, or a create
      // failure goes to the most similar context expert (original
      // thread), NOT the default expert; default only with no context.
      // A decline is remembered so the same domain is not re-offered.
      let routedTarget = target;
      const contextFallbackTarget = (reason: string) => {
        const segment = mostSimilarContext(
          text,
          recentRouteContexts(mainTranscriptRef.current.filter(row => row.id !== entryId)),
          fallback.agent_id,
        );
        const expert = segment
          ? agents.find(agent => agent.agent_id === segment.agentId)
          : undefined;
        if (!segment || !expert) {
          return { ...target, reason, suggestedExpert: null };
        }
        return {
          expert,
          threadId: segment.threadId,
          threadTitle: segment.threadTitle,
          reused: true,
          reason,
          suggestedExpert: null,
          confidence: target.confidence ?? null,
        };
      };
      if (
        !active.cancelled &&
        target.suggestedExpert &&
        scope &&
        !suggestionDuplicatesExisting(
          target.suggestedExpert,
          agents.map(agent => ({ name: agent.name, description: agent.description })),
        ) &&
        shouldOfferNewExpert({
          suggested: target.suggestedExpert,
          confidence: target.confidence ?? null,
          declined: parseDeclinedSuggestions(
            await readDataCache<unknown>(scope, 'declined-expert-suggestions'),
          ),
          now: Date.now(),
          message: text,
        })
      ) {
        const suggestion = target.suggestedExpert;
        // alpha.55: expert-market reuse first — a strong remit match
        // from the hub/library is installed and assigned directly,
        // without asking. No match (or market unavailable) falls
        // through to the original suggest-and-ask flow below.
        let marketHandled = false;
        try {
          const api = new AgentsApi(httpClientRef.current);
          const [hubRaw, bundledRaw] = await Promise.all([
            api.hubExperts(suggestion.name).catch(() => null),
            api.bundledExperts().catch(() => null),
          ]);
          const match = findExpertMarketMatch(suggestion, [
            ...parseExpertMarketItems(hubRaw, 'hub'),
            ...parseExpertMarketItems(bundledRaw, 'bundled'),
          ]);
          if (match && !active.cancelled) {
            const created =
              match.item.source === 'hub'
                ? await api.installHubExpert(match.item.installId, match.item.name)
                : await api.createFromExpert(match.item.installId, match.item.name);
            await api.start(created.agent_id).catch(() => undefined);
            invalidateAgentsCache();
            if (user) {
              void fetchAgents(httpClientRef.current, user)
                .then(agents =>
                  refreshExpertProfiles(httpClientRef.current, scope, agents, threadRef.current),
                )
                .catch(() => undefined);
            }
            const thread = await new ThreadsApi(httpClientRef.current).create(created.agent_id);
            routedTarget = {
              expert: created,
              threadId: thread.thread_id,
              threadTitle: '',
              reused: false,
              reason: stringsRef.current.mainChat.newExpertMarketReason(match.item.name),
              suggestedExpert: null,
              confidence: target.confidence ?? null,
            };
            setCreatedSuggestions(prev => new Set(prev).add(suggestion.name));
            const records = parseMarketInstallRecords(
              await readDataCache<unknown>(scope, 'expert-market-installs'),
            );
            void writeDataCache(
              scope,
              'expert-market-installs',
              appendMarketInstallRecord(records, {
                installId: match.item.installId,
                name: match.item.name,
                source: match.item.source,
                suggestedName: suggestion.name,
                at: Date.now(),
              }),
            );
            marketHandled = true;
          }
        } catch {
          marketHandled = false;
        }
        const accepted = marketHandled
          ? null
          : await new Promise<boolean>(resolve => {
              Alert.alert(
                stringsRef.current.mainChat.newExpertTitle(suggestion.name),
                stringsRef.current.mainChat.newExpertBody(
                  suggestion.description ? `${suggestion.description}。` : '',
                ),
                [
                  {
                    text: stringsRef.current.mainChat.newExpertDecline,
                    style: 'cancel',
                    onPress: () => resolve(false),
                  },
                  {
                    text: stringsRef.current.mainChat.newExpertCreate,
                    onPress: () => resolve(true),
                  },
                ],
                { cancelable: false },
              );
            });
        if (accepted && !active.cancelled) {
          try {
            const api = new AgentsApi(httpClientRef.current);
            const created = await api.create(buildExpertCreateBody(suggestion));
            await api.start(created.agent_id).catch(() => undefined);
            invalidateAgentsCache();
            // New expert: refresh index/profiles in background so it is
            // immediately routable with a learned profile.
            if (user) {
              void fetchAgents(httpClientRef.current, user)
                .then(agents =>
                  refreshExpertProfiles(httpClientRef.current, scope, agents, threadRef.current),
                )
                .catch(() => undefined);
            }
            const thread = await new ThreadsApi(httpClientRef.current).create(created.agent_id);
            routedTarget = {
              expert: created,
              threadId: thread.thread_id,
              threadTitle: '',
              reused: false,
              reason: stringsRef.current.mainChat.newExpertCreatedReason(suggestion.name),
              suggestedExpert: null,
              confidence: target.confidence ?? null,
            };
            setCreatedSuggestions(prev => new Set(prev).add(suggestion.name));
          } catch {
            routedTarget = contextFallbackTarget(stringsRef.current.mainChat.expertCreateFailed);
          }
        } else if (accepted === false) {
          const declined = parseDeclinedSuggestions(
            await readDataCache<unknown>(scope, 'declined-expert-suggestions'),
          );
          void writeDataCache(
            scope,
            'declined-expert-suggestions',
            serializeDeclinedSuggestions(recordDecline(declined, suggestion, Date.now())),
          );
          routedTarget = contextFallbackTarget(stringsRef.current.mainChat.newExpertDeclinedReason);
        }
      }
      if (!active.cancelled && target.suggestedExpert && routedTarget === target) {
        // No new expert needed/offered: most similar context expert.
        routedTarget = contextFallbackTarget(stringsRef.current.mainChat.newExpertDeclinedReason);
      }
      if (active.cancelled) {
        const waiting = mainTranscriptRef.current.find(row => row.id === entryId);
        if (waiting) {
          updateMainEntry({
            ...waiting,
            userText: [text, ...active.corrections.map(fold => fold.text)].join('\n'),
            status: 'failed',
            assistantText: stringsRef.current.chat.stopTimedOut,
          });
        }
        lastFailedRouteRef.current = {
          text,
          pinned: opts?.pinned ?? null,
          correction: opts?.correction === true,
          entryId,
        };
        dispatch({
          type: 'sendFailed',
          entryId,
          message: stringsRef.current.chat.stopTimedOut,
          retryText: text,
          retryAttachments: attachments,
        });
        return;
      }
      // From here the message is being forwarded; a correction can no
      // longer fold into it and instead queues pinned to this thread.
      active.phase = 'running';
      const pinned: PinnedRoute = {
        agentId: routedTarget.expert.agent_id,
        agentName: routedTarget.expert.name,
        threadId: routedTarget.threadId,
        threadTitle: routedTarget.threadTitle,
      };
      active.pinned = pinned;
      lastPinnedRef.current = pinned;
      if (opts?.queueId) {
        dispatchQueue({ type: 'pinCorrections', correctsId: opts.queueId, pinned });
      }
      dispatchQueue({ type: 'pinCorrections', correctsId: 'active', pinned });
      const mergedText = mergeBurstText(text, active.corrections);
      const isCorrection = opts?.correction === true || active.corrections.length > 0;
      routedRef.current = {
        agentId: routedTarget.expert.agent_id,
        threadId: routedTarget.threadId,
        entryId,
      };
      const executor = {
        name: routedTarget.expert.name,
        iconName: routedTarget.expert.icon_name,
        iconUrl: routedTarget.expert.icon_url,
        color: routedTarget.expert.color,
      };
      mainExecutorRef.current = executor;
      setMainExecutor(executor);
      // Assignment is persisted before the turn starts: tapping the route
      // label into the expert conversation and coming back restores the
      // label, executor and running status from this entry.
      updateMainEntry({
        id: entryId,
        at,
        userText: [text, ...active.corrections.map(fold => fold.text)].join('\n'),
        correction: isCorrection,
        agentId: routedTarget.expert.agent_id,
        agentName: routedTarget.expert.name,
        iconName: routedTarget.expert.icon_name,
        iconUrl: routedTarget.expert.icon_url,
        color: routedTarget.expert.color,
        threadId: routedTarget.threadId,
        threadTitle: routedTarget.threadTitle,
        reused: routedTarget.reused,
        assistantText: '',
        status: 'running',
        suggestedExpert: routedTarget.suggestedExpert,
        routeReason: routedTarget.reason,
        routeExplanation: routedTarget.explanation,
        routeShadowMargin: routedTarget.shadowMargin ?? null,
        routeRunnerUpName: routedTarget.runnerUpName ?? null,
        attachments,
      });
      dispatch({
        type: 'routeNotice',
        entryId,
        agentId: routedTarget.expert.agent_id,
        agentName: routedTarget.expert.name,
        iconName: routedTarget.expert.icon_name,
        iconUrl: routedTarget.expert.icon_url,
        color: routedTarget.expert.color,
        threadId: routedTarget.threadId,
        threadTitle: routedTarget.threadTitle,
        reused: routedTarget.reused,
        suggestedExpert: routedTarget.suggestedExpert,
        correction: isCorrection,
        routeReason: routedTarget.reason,
        at,
      });
      syncMainPhaseFlags();
      // Same-conversation serialization only: another task on this
      // expert thread holds its turn, so this task waits (visible as
      // waiting, cancellable per task) while other conversations run.
      const lockKey = threadTurnKey(routedTarget.expert.agent_id, routedTarget.threadId);
      const lockContended = threadTurnLocksRef.current.isHeld(lockKey);
      if (lockContended) {
        active.phase = 'waiting';
        syncMainPhaseFlags();
        const waitingEntry = mainTranscriptRef.current.find(row => row.id === entryId);
        if (waitingEntry) updateMainEntry({ ...waitingEntry, status: 'waiting' });
      }
      // Alpha.64: enqueue on the conversation lock in SEND order, not
      // classification-completion order — a supplement must never reach
      // the expert before the task it supplements. The gate releases
      // at enqueue, so different conversations still run in parallel;
      // a stuck earlier classification times out instead of blocking.
      if (active.seq !== undefined) {
        await sendOrderGateRef.current.waitTurn(active.seq);
      }
      const acquirePromise = threadTurnLocksRef.current.acquire(lockKey, entryId);
      if (active.seq !== undefined) sendOrderGateRef.current.markRouted(active.seq);
      const acquired = await acquirePromise;
      if (!acquired || active.cancelled) {
        if (acquired) threadTurnLocksRef.current.release(lockKey, entryId);
        const waitingEntry = mainTranscriptRef.current.find(row => row.id === entryId);
        if (waitingEntry) {
          updateMainEntry({
            ...waitingEntry,
            status: 'failed',
            assistantText: stringsRef.current.chat.stopTimedOut,
            completedAt: Date.now(),
          });
        }
        return;
      }
      heldLockKey = lockKey;
      active.phase = 'running';
      syncMainPhaseFlags();
      const runningEntry = mainTranscriptRef.current.find(row => row.id === entryId);
      if (runningEntry && runningEntry.status !== 'running') {
        updateMainEntry({ ...runningEntry, status: 'running' });
      }
      const mainThreadId = threadRef.current ?? existingThreadId ?? undefined;
      let sawError = false;
      let partialText = '';
      let lastPartialPersistAt = 0;
      // Fork extension: client-side device protocol. The server ignores
      // device_tools.register (no upstream presence yet), so relevant
      // main-chat turns carry a tool manifest, high-frequency reads run
      // locally up front, and ```octop-device replies execute here with
      // the outcome sent back on the same expert thread. Stands down
      // wholesale once server presence is proven (device-protocol.ts).
      const deviceToolList =
        localDeviceProtocolEnabled() && deviceRelevance(mergedText)
          ? consentedDeviceTools(buildDeviceTools(), currentDeviceConsent())
          : [];
      const deviceToolNames = new Set(deviceToolList.map(tool => tool.name));
      let deviceSeq = 0;
      const executeDeviceCall = async (call: DeviceCall): Promise<DeviceOutcome> => {
        const tool = deviceToolList.find(candidate => candidate.name === call.tool);
        if (!tool) return { ok: false, error: `unknown device tool: ${call.tool}` };
        if (tool.requiresConfirmation) {
          const card = formatDeviceToolCall(
            tool.name,
            call.input,
            stringsRef.current.deviceTools.card,
          );
          deviceSeq += 1;
          const approved = await useDeviceToolsStore.getState().enqueueLocal({
            callId: `local-${entryId}-${deviceSeq}`,
            name: call.tool,
            input: call.input,
            summary: card.summary,
            detail: card.detail,
            threadId: mainThreadId ?? routedTarget.threadId,
            agentId: routedTarget.expert.agent_id,
          });
          if (!approved) {
            recordDeviceCall(call.tool, false, stringsRef.current.deviceTools.cancelled);
            return { ok: false, error: stringsRef.current.deviceTools.cancelled };
          }
        }
        if (active.cancelled) {
          return { ok: false, error: stringsRef.current.deviceTools.cancelled };
        }
        const outcome = await dispatchDeviceTool(deviceToolList, call.tool, call.input);
        recordDeviceCall(call.tool, outcome.ok, outcome.ok ? undefined : outcome.error);
        return outcome;
      };
      // Space division of labor (alpha.82): the routed domain expert
      // only organizes a requirement brief; implementation is handed
      // to the dedicated space expert after this turn settles.
      const spaceHandoffPending =
        isSpaceCreationRequest(mergedText) && !isSpaceExpertName(routedTarget.expert.name);
      let forwardedText = spaceHandoffPending
        ? buildDomainExpertBriefInstruction(mergedText)
        : attachSpaceProtocol(mergedText);
      // Spaces are part of the conversation: the owning expert sees its
      // spaces and what the user did in them on the next message.
      if (mainScope) {
        try {
          const registry = await loadSpaceRegistry(mainScope);
          const owned = registry.filter(record => record.agentId === routedTarget.expert.agent_id);
          if (owned.length > 0) {
            const states = new Map<string, unknown>();
            for (const record of owned.slice(0, 5)) {
              states.set(record.id, await loadSpaceState(mainScope, record.id));
            }
            const context = buildSpaceContextForExpert(
              routedTarget.expert.agent_id,
              registry,
              states,
            );
            if (context) forwardedText = `${forwardedText}\n\n${context}`;
          }
        } catch {
          // Space context is enrichment; never block sending on it.
        }
      }
      // Space creation registers at dispatch: the space list shows
      // 创建中 while the expert works, delivery flips it to usable,
      // and a task ending without a delivery marks it failed/retryable.
      let creatingSpaceId: string | null = null;
      if (mainScope && isSpaceCreationRequest(mergedText) && !spaceHandoffPending) {
        try {
          const placeholder = await registerCreatingSpace(mainScope, {
            agentId: routedTarget.expert.agent_id,
            agentName: routedTarget.expert.name,
            threadId: routedTarget.threadId,
            title: spacePlaceholderTitle(mergedText),
            requestText: mergedText,
          });
          creatingSpaceId = placeholder.id;
        } catch {
          // Placeholder is visibility, never block the task on it.
        }
      }
      if (deviceToolList.length > 0) {
        const fast = fastPathCall(mergedText, deviceToolList);
        if (fast && !active.cancelled) {
          const outcome = await executeDeviceCall(fast);
          forwardedText = `${forwardedText}\n\n${formatDeviceResult(fast.tool, outcome)}`;
        }
        forwardedText = `${forwardedText}\n${buildDeviceManifest(deviceToolList)}`;
      }
      const runDeviceRound = async (roundText: string, withAttachments: boolean) => {
        // Hold token frames while the reply could still be a protocol
        // block, so machinery JSON never flashes in the transcript.
        let roundReply = '';
        let heldFrames: ServerFrame[] | null = deviceToolList.length > 0 ? [] : null;
        const emitRoutedToken = (delta: string) => {
          // Brief-stage machinery (requirement JSON) never shows in
          // the transcript; the builder's reply replaces it.
          if (!delta || spaceHandoffPending) return;
          dispatch({
            type: 'routedToken',
            entryId,
            agentName: routedTarget.expert.name,
            delta,
            at: Date.now(),
          });
        };
        const flushHeld = () => {
          const frames = heldFrames;
          heldFrames = null;
          frames?.forEach(frame => {
            if (frame.type === 'token' && typeof frame.content === 'string') {
              emitRoutedToken(frame.content);
            }
          });
        };
        const roundResult = await runExpertTurn({
          awaitTurnEnd: true,
          baseUrl,
          token: () => tokenRef.current,
          agentId: routedTarget.expert.agent_id,
          threadId: routedTarget.threadId,
          text: roundText,
          attachments: withAttachments ? attachments : undefined,
          turnFields: { ...turnOptionsRef.current },
          registerCancel: cancel => {
            routedCancelRef.current.set(entryId, cancel);
          },
          onFrame: frame => {
            if (frame.type === 'user' || frame.type === 'thread_title') {
              return;
            }
            if (frame.type === 'error') {
              sawError = true;
            }
            if (frame.type === 'token' && typeof frame.content === 'string') {
              roundReply += frame.content;
              partialText += frame.content;
              const nowMs = Date.now();
              if (nowMs - lastPartialPersistAt > 2000) {
                lastPartialPersistAt = nowMs;
                const running = mainTranscriptRef.current.find(row => row.id === entryId);
                if (
                  running?.status === 'running' &&
                  !spaceHandoffPending &&
                  !partialText.trimStart().startsWith('```octop-device')
                ) {
                  updateMainEntry({ ...running, assistantText: partialText }, false);
                }
              }
              if (heldFrames) {
                const head = roundReply.trimStart();
                if ('```octop-device'.startsWith(head) || head.startsWith('```octop-device')) {
                  heldFrames.push(frame);
                  return;
                }
                flushHeld();
              }
              // This task's delta lands in its own bubble, labelled with
              // its expert — parallel streams never interleave.
              emitRoutedToken(frame.content);
              return;
            }
            if (
              heldFrames &&
              (frame.type === 'done' || frame.type === 'turn.ended' || frame.type === 'error')
            ) {
              if (parseDeviceCall(roundReply, deviceToolNames)) {
                heldFrames = null;
              } else {
                flushHeld();
              }
            }
            if (frame.type === 'hitl_required') {
              // Approval surfaces in the main chat for this task; away
              // from the page it also raises the unread signal.
              handleFrame(mainThreadId ? { ...frame, thread_id: mainThreadId } : frame);
              if (!focusedRef.current) {
                useNotificationsStore.getState().setLiveUnread(true);
              }
              return;
            }
            // Reasoning/tool/terminal frames feed the shared trace only
            // when this is the sole task; in parallel they would mix
            // tasks, and each entry's bubble/status already tells truth.
            if (activeRoutesRef.current.size <= 1) {
              handleFrame(mainThreadId ? { ...frame, thread_id: mainThreadId } : frame);
            }
          },
        });
        return roundResult;
      };
      let result = await runDeviceRound(forwardedText, true);
      let deviceRounds = 0;
      while (
        deviceToolList.length > 0 &&
        !result.hitlPaused &&
        !result.cancelled &&
        !result.failed &&
        !active.cancelled &&
        deviceRounds < 3
      ) {
        const call = parseDeviceCall(result.text, deviceToolNames);
        if (!call) break;
        deviceRounds += 1;
        const outcome = await executeDeviceCall(call);
        if (active.cancelled) break;
        partialText = '';
        result = await runDeviceRound(formatDeviceResult(call.tool, outcome), false);
      }
      const exhaustedCall =
        deviceRounds >= 3 && !result.hitlPaused
          ? parseDeviceCall(result.text, deviceToolNames)
          : null;
      let finalAssistantText =
        (exhaustedCall
          ? [stripDeviceCall(result.text), stringsRef.current.deviceTools.roundsExhausted]
              .filter(Boolean)
              .join('\n\n')
          : stripDeviceCall(result.text)) ||
        (active.cancelled ? stringsRef.current.chat.stopTimedOut : '');
      if (deviceRounds > 0 && !result.hitlPaused && !result.cancelled) {
        // Machinery turns (protocol replies, [device-result] bubbles)
        // must not linger: rebuild the transcript from settled entries
        // once the entry below lands. Deferred via queueMicrotask so the
        // entry append + persist in this block happen first.
        queueMicrotask(() => {
          dispatch({
            type: 'historyLoaded',
            threadId: existingThreadId ?? threadRef.current ?? 'main-chat-local',
            turns: mainChatEntriesToTurns(mainTranscriptRef.current),
            hitl: chatRef.current.hitl,
            turnActive: activeRoutesRef.current.size > 1,
          });
        });
      }
      if (
        spaceHandoffPending &&
        !result.hitlPaused &&
        !result.cancelled &&
        !result.failed &&
        !active.cancelled
      ) {
        const brief = parseSpaceBrief(result.text);
        const builder =
          (await ensureSpaceExpert(httpClientRef.current, mainScope, agents).catch(() => null)) ??
          routedTarget.expert;
        // Configured space builder capability pack (alpha.84): seed
        // in background until acked; handoff prompt carries the spec.
        if (chatPreferences.mainChatSpaceExpertId === builder.agent_id) {
          seedExpertRoleInBackground(
            {
              http: httpClientRef.current,
              baseUrl,
              scope: mainScope,
              token: () => tokenRef.current,
            },
            'space',
            builder,
          );
        }
        const builderThreadId =
          builder.agent_id === routedTarget.expert.agent_id
            ? routedTarget.threadId
            : await new ThreadsApi(httpClientRef.current)
                .create(builder.agent_id)
                .then(thread => thread.thread_id)
                .catch(() => null);
        if (builderThreadId) {
          if (mainScope) {
            try {
              const placeholder = await registerCreatingSpace(mainScope, {
                agentId: builder.agent_id,
                agentName: builder.name,
                threadId: builderThreadId,
                title: brief?.title || spacePlaceholderTitle(mergedText),
                requestText: mergedText,
              });
              creatingSpaceId = placeholder.id;
            } catch {
              // Placeholder is visibility, never block the build on it.
            }
          }
          // The entry now belongs to the builder: label, thread and
          // history reconciliation all follow the implementation turn.
          routedTarget = {
            ...routedTarget,
            expert: builder,
            threadId: builderThreadId,
            threadTitle: '',
            reused: false,
          };
          const handoffEntry = mainTranscriptRef.current.find(row => row.id === entryId);
          if (handoffEntry) {
            updateMainEntry({
              ...handoffEntry,
              agentId: builder.agent_id,
              agentName: builder.name,
              iconName: builder.icon_name,
              iconUrl: builder.icon_url,
              color: builder.color,
              threadId: builderThreadId,
              assistantText: '',
              status: 'running',
            });
          }
          partialText = '';
          result = await runExpertTurn({
            awaitTurnEnd: true,
            baseUrl,
            token: () => tokenRef.current,
            agentId: builder.agent_id,
            threadId: builderThreadId,
            text: buildSpaceHandoffPrompt({
              originalText: mergedText,
              brief,
              briefRawText: result.text,
              sourceExpertName: handoffEntry?.agentName ?? builder.name,
            }),
            turnFields: { ...turnOptionsRef.current },
            registerCancel: cancel => {
              routedCancelRef.current.set(entryId, cancel);
            },
            onFrame: frame => {
              if (frame.type === 'error') sawError = true;
              if (frame.type === 'token' && typeof frame.content === 'string') {
                partialText += frame.content;
                dispatch({
                  type: 'routedToken',
                  entryId,
                  agentName: builder.name,
                  delta: frame.content,
                  at: Date.now(),
                });
              }
              if (frame.type === 'hitl_required') {
                handleFrame(mainThreadId ? { ...frame, thread_id: mainThreadId } : frame);
                if (!focusedRef.current) {
                  useNotificationsStore.getState().setLiveUnread(true);
                }
              }
            },
          });
          finalAssistantText =
            stripDeviceCall(result.text) ||
            (active.cancelled ? stringsRef.current.chat.stopTimedOut : '');
        }
      }
      if (creatingSpaceId && mainScope && !result.hitlPaused) {
        const delivered =
          !result.failed &&
          !result.cancelled &&
          (spaceSlugFromPath(finalAssistantText) !== null ||
            /spaces\/[^\s'")]+\.(?:html?|json)/i.test(finalAssistantText));
        if (!delivered) {
          void markSpaceFailed(mainScope, creatingSpaceId).catch(() => undefined);
        }
      }
      // Reply-landing guarantee (alpha.70, completed alpha.78):
      // ALWAYS prove the settled reply against stored history, not
      // only when streamed text is empty — a non-empty partial (missed
      // tokens, team wrap-up after done) used to settle incomplete
      // forever. Stored wins when it carries more; history running
      // keeps the entry running when we have no text or settled only
      // by inactive probe (turn.ended never proved release).
      let stillRunningOnServer = false;
      if (!result.hitlPaused && !result.cancelled && !active.cancelled) {
        const stored = await reconcileRoutedEntry(httpClientRef.current, {
          ...(mainTranscriptRef.current.find(row => row.id === entryId) as MainChatEntry),
          userText: [text, ...active.corrections.map(fold => fold.text)].join('\n'),
          assistantText: finalAssistantText,
        }).catch(() => null);
        if (stored?.status === 'running' && (!finalAssistantText.trim() || result.probedInactive)) {
          stillRunningOnServer = true;
          finalAssistantText = chooseCompleteReply(finalAssistantText, stored.assistantText);
        } else if (stored && stored.status !== 'running') {
          finalAssistantText = chooseCompleteReply(finalAssistantText, stored.assistantText);
        }
      }
      routedCancelRef.current.delete(entryId);
      // The exchange is settled: release the queue even if `turn.ended`
      // never arrived (done-first ordering / closed socket). A HITL pause
      // keeps the turn open on the server, so it keeps the queue parked.
      if (!result.hitlPaused) dispatchQueue({ type: 'turnSettled' });
      const entry: MainChatEntry = {
        id: entryId,
        at,
        userText: [text, ...active.corrections.map(fold => fold.text)].join('\n'),
        correction: isCorrection,
        agentId: routedTarget.expert.agent_id,
        agentName: routedTarget.expert.name,
        iconName: routedTarget.expert.icon_name,
        iconUrl: routedTarget.expert.icon_url,
        color: routedTarget.expert.color,
        threadId: routedTarget.threadId,
        threadTitle: result.threadTitle?.trim() || routedTarget.threadTitle || text.slice(0, 40),
        reused: routedTarget.reused,
        assistantText: finalAssistantText,
        status: result.hitlPaused
          ? 'waiting'
          : stillRunningOnServer
            ? 'running'
            : result.failed && !result.text
              ? 'failed'
              : 'done',
        completedAt: result.hitlPaused || stillRunningOnServer ? undefined : Date.now(),
        suggestedExpert: routedTarget.suggestedExpert,
        routeReason: routedTarget.reason,
        // Keep attachments on the settled entry: without them the bubble
        // loses its files on return/restart and retry sends text only.
        attachments,
      };
      updateMainEntry(entry, false);
      recordRoutedExchangeInIndex(scope, {
        agentId: entry.agentId,
        threadId: entry.threadId,
        threadTitle: entry.threadTitle,
        userText: entry.userText,
        assistantText: entry.assistantText,
        at: Date.now(),
      });
      if (!result.hitlPaused && !result.cancelled && !stillRunningOnServer) {
        flashMainAvatar(result.failed && !result.text ? 'error' : 'done');
      }
      if (stillRunningOnServer) {
        // Entry stays running; hand it to the reconcile watcher so
        // the reply streams back when the expert truly finishes.
        queueMicrotask(() => void reconcileMainActiveRef.current());
      }
      if (!result.hitlPaused && routedRef.current?.entryId === entryId) {
        routedRef.current = null;
      }
      if (!result.hitlPaused && !focusedRef.current) {
        // Background task returned while the user is elsewhere: the
        // answer is already in its main-chat bubble; raise unread.
        useNotificationsStore.getState().setLiveUnread(true);
        if (finalAssistantText.trim()) {
          notifyReply(
            routedTarget.expert.agent_id,
            routedTarget.threadId,
            finalAssistantText,
            routedTarget.expert.name,
          );
        }
      }
      if (!result.hitlPaused) {
        // The reply is delivered into the main chat, so its unread
        // belongs there — never on the expert's thread, focused or
        // not. Baseline one acked reply in case no drawer row exists
        // for the thread yet.
        ackRoutedReplyRead(routedTarget.expert.agent_id, routedTarget.threadId);
      }
      persistMainStateRef.current();
      if (result.cancelled && activeRoutesRef.current.size <= 1) {
        dispatch({
          type: 'stopTimedOut',
          message: stringsRef.current.chat.stopTimedOut,
        });
      }
      if (result.failed && !sawError && !result.text) {
        // Hold the queue: draining the next drafts into the same failure
        // would fail them one by one. Retry / a new send / reconnect
        // lifts the hold.
        if (activeRoutesRef.current.size <= 1) dispatchQueue({ type: 'deliveryFailed' });
        // Retry returns to this same expert conversation, never re-routes
        // to a different one.
        lastFailedRouteRef.current = { text, pinned, correction: isCorrection, entryId };
        dispatch({
          type: 'sendFailed',
          entryId,
          message: stringsRef.current.mainChat.routeFailed,
          retryText: text,
          retryAttachments: attachments,
          stillBusy: activeRoutesRef.current.size > 1,
        });
      }
    } catch {
      const waiting = mainTranscriptRef.current.find(row => row.id === entryId);
      if (waiting && waiting.status !== 'done') {
        updateMainEntry({
          ...waiting,
          status: 'failed',
          assistantText: waiting.assistantText || stringsRef.current.mainChat.routeFailed,
          completedAt: Date.now(),
        });
      }
      lastFailedRouteRef.current = {
        text,
        pinned: opts?.pinned ?? null,
        correction: opts?.correction === true,
        entryId,
      };
      dispatchQueue({ type: 'turnSettled' });
      if (activeRoutesRef.current.size <= 1) dispatchQueue({ type: 'deliveryFailed' });
      if (!focusedRef.current) useNotificationsStore.getState().setLiveUnread(true);
      dispatch({
        type: 'sendFailed',
        entryId,
        message: stringsRef.current.mainChat.routeFailed,
        retryText: text,
        retryAttachments: attachments,
        stillBusy: activeRoutesRef.current.size > 1,
      });
    } finally {
      if (active.seq !== undefined) sendOrderGateRef.current.markRouted(active.seq);
      if (heldLockKey) threadTurnLocksRef.current.release(heldLockKey, entryId);
      activeRoutesRef.current.delete(entryId);
      dispatch({
        type: 'routedSettled',
        entryId,
        stillBusy: activeRoutesRef.current.size > 0,
      });
      if (activeRouteRef.current === active) {
        activeRouteRef.current = [...activeRoutesRef.current.values()].at(-1) ?? null;
      }
      syncMainPhaseFlags();
    }
  };
  useEffect(() => {
    if (!mainChat || !user) return;
    let live = true;
    void fetchAgents(httpClientRef.current, user)
      .then(agents => {
        if (!live) return;
        // Initialization:梳理 all experts + conversations into the local
        // routing index before the first message needs it.
        if (baseUrl) {
          warmMainChatRoutingIndex(
            httpClientRef.current,
            cacheScope(baseUrl, user.id),
            agents,
            threadRef.current ?? existingThreadId,
          );
        }
        const fallback = resolveDefaultExpert(agents, chatPreferences.mainChatExpertId);
        if (fallback) {
          const changed = defaultExpertIdRef.current !== fallback.agent_id;
          defaultExpertIdRef.current = fallback.agent_id;
          if (changed) {
            // Data thread lives on the default expert: re-merge + re-backup
            // under the new owner in the background.
            void refreshMainFromServerRef.current();
            persistMainStateRef.current();
          }
          setMainExecutor(
            prev =>
              prev ?? {
                name: fallback.name,
                iconName: fallback.icon_name,
                iconUrl: fallback.icon_url,
                color: fallback.color,
              },
          );
        }
        const choice = chatPreferences.mainChatAvatar;
        const pinned =
          choice.kind === 'expert'
            ? agents.find(agent => agent.agent_id === choice.expertId)
            : undefined;
        setMainAvatarExpert(
          pinned
            ? {
                name: pinned.name,
                iconName: pinned.icon_name,
                iconUrl: pinned.icon_url,
                color: pinned.color,
              }
            : null,
        );
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mainChat, user, chatPreferences.mainChatAvatar]);
  useEffect(() => {
    routeAndSendRef.current = (text, attachments, at, opts) =>
      routeAndSend(text, attachments, at, opts);
  });

  // Fork extension (alpha.31): cancelling/editing a queued draft also
  // removes its waiting entry, so no orphan bubble stays behind.
  const dropQueuedEntry = (entryId: string | undefined) => {
    if (!entryId) return;
    const before = mainTranscriptRef.current.length;
    mainTranscriptRef.current = mainTranscriptRef.current.filter(row => row.id !== entryId);
    if (mainTranscriptRef.current.length !== before) {
      persistMainStateRef.current();
      dispatch({
        type: 'historyLoaded',
        threadId: existingThreadId ?? threadRef.current ?? 'main-chat-local',
        turns: mainChatEntriesToTurns(mainTranscriptRef.current),
        hitl: chatRef.current.hitl,
        turnActive: chatRef.current.busy,
      });
    }
  };

  const tombstoneQueueId = (id: string) => {
    if (!queueTombstonesRef.current.includes(id)) {
      queueTombstonesRef.current = [...queueTombstonesRef.current, id].slice(-100);
    }
  };

  const sendNow = (
    text: string,
    attachments?: TurnAttachment[],
    opts?: {
      pinned?: PinnedRoute | null;
      correction?: boolean;
      queueId?: string;
      at?: number;
      skipUserBubble?: boolean;
      entryId?: string;
      parallel?: boolean;
    },
  ) => {
    endScrollSettling();
    instantScrollRef.current = false;
    nearBottomRef.current = true;
    setAtBottom(true);
    const at = opts?.at ?? stampSend();
    if (opts?.at) setNow(at);
    // The bubble and the persisted entry share one id, so returning to
    // the main chat reconciles by entry instead of duplicating bubbles.
    const entryId = mainChat ? (opts?.entryId ?? newMainChatEntryId(at)) : undefined;
    if (!opts?.skipUserBubble) {
      dispatch({ type: 'userSend', entryId, text, attachments, at });
    }
    if (mainChat) {
      askPermissionInContext();
      return routeAndSend(text, attachments, at, { ...opts, entryId });
    }
    // The user now has a reason to want notifications (an answer is coming)
    // — the one-shot permission ask belongs here, not at launch.
    askPermissionInContext();
    void (async () => {
      const threadId = await ensureThreadRef.current?.();
      const socket = socketRef.current;
      // Ride out a brief reconnect instead of failing the send on a blip;
      // a genuinely dead socket still lands on the retry affordance.
      if (socket && (socket.status === 'reconnecting' || socket.status === 'connecting')) {
        await socket.waitUntilOpen(5_000);
      }
      if (
        threadId &&
        socketRef.current?.sendUserTurn({
          ...turnOptionsRef.current,
          text: shouldAttachSpaceProtocol(text) ? attachSpaceProtocol(text) : text,
          thread_id: threadId,
          attachments,
        })
      ) {
        return;
      }
      dispatchQueue({ type: 'deliveryFailed' });
      dispatch({
        type: 'sendFailed',
        message: stringsRef.current.chat.sendFailed,
        retryText: text,
        retryAttachments: attachments,
      });
    })();
  };

  const send = (text: string, attachments?: TurnAttachment[]): boolean => {
    const correction = mainChat && isCorrectionMessage(text);
    // Alpha.66 task control: cancel / amend / adjust an in-flight
    // task by saying so. Business cancels ("取消订单") parse to null
    // and dispatch to an expert as work; with nothing in flight the
    // message also falls through to normal routing.
    const control =
      mainChat && !attachments?.length && activeRoutesRef.current.size > 0
        ? parseTaskControl(text)
        : null;
    if (control) {
      const tasks: ControllableTask[] = [...activeRoutesRef.current.entries()].map(
        ([entryId, route]) => {
          const entry = mainTranscriptRef.current.find(row => row.id === entryId);
          return {
            entryId,
            text: entry?.userText ?? '',
            agentName: entry?.agentName ?? route.pinned?.agentName ?? '',
            phase: route.phase,
            sentAt: route.sentAt ?? entry?.at ?? 0,
          };
        },
      );
      const { targets } = resolveTaskControl(control, tasks);
      if (targets.length === 0) {
        setNotice(strings.mainChat.taskControlNotFound);
        return true;
      }
      const cancelRoute = (entryId: string) => {
        const route = activeRoutesRef.current.get(entryId);
        if (route) route.cancelled = true;
        threadTurnLocksRef.current.cancelWait(entryId);
        routedCancelRef.current.get(entryId)?.();
        const entry = mainTranscriptRef.current.find(row => row.id === entryId);
        if (entry?.agentId && entry.threadId) {
          void new ThreadsApi(httpClientRef.current)
            .cancel(entry.agentId, entry.threadId)
            .catch(() => undefined);
        }
      };
      const target = targets[0];
      const summary = taskSummary(target.text);
      const targetRoute = activeRoutesRef.current.get(target.entryId);
      const targetEntry = mainTranscriptRef.current.find(row => row.id === target.entryId);
      const pinned: PinnedRoute | null =
        targetRoute?.pinned ??
        (targetEntry?.agentId && targetEntry.threadId
          ? {
              agentId: targetEntry.agentId,
              agentName: targetEntry.agentName,
              threadId: targetEntry.threadId,
              threadTitle: targetEntry.threadTitle,
            }
          : null);
      lastMainSendAtRef.current = Date.now();
      if (control.kind === 'cancel') {
        dispatch({ type: 'userSend', entryId: target.entryId, text, at: stampSend() });
        for (const row of targets) cancelRoute(row.entryId);
        setNotice(
          control.all && targets.length > 1
            ? strings.mainChat.taskControlCancelledAll(targets.length)
            : strings.mainChat.taskControlCancelled(summary),
        );
        return true;
      }
      if (target.phase === 'routing' && targetRoute) {
        // Not forwarded yet: fold the change into the pending
        // instruction, exactly like a burst correction.
        targetRoute.corrections.push({ text, kind: 'correction' });
        if (targetEntry) {
          updateMainEntry({
            ...targetEntry,
            userText: `${targetEntry.userText}\n${text}`,
            correction: true,
          });
        }
        dispatch({ type: 'userSend', entryId: target.entryId, text, at: stampSend() });
        setNotice(
          control.kind === 'amend'
            ? strings.mainChat.taskControlAmended(summary)
            : strings.mainChat.taskControlAdjusted(summary),
        );
        return true;
      }
      if (control.kind === 'amend') {
        // Original was wrong: stop it and redispatch original +
        // amendment as one instruction to the same conversation.
        cancelRoute(target.entryId);
        void sendNow(mergeBurstText(target.text, [{ text, kind: 'correction' }]), undefined, {
          correction: true,
          pinned,
        });
        setNotice(strings.mainChat.taskControlAmended(summary));
        return true;
      }
      // Adjust: pin as a supplement on the target conversation; the
      // running turn finishes and the adjustment lands next.
      void sendNow(text, undefined, { correction: true, pinned });
      setNotice(strings.mainChat.taskControlAdjusted(summary));
      return true;
    }
    // Alpha.64 continuity: burst messages fold into the previous task
    // while it is still classifying (correction / supplement / short
    // fragment seconds later), and pin to its conversation once the
    // expert is busy — instead of each fragment classifying on its
    // own and racing to a possibly different expert. Independent new
    // tasks still dispatch in parallel.
    const active = activeRouteRef.current;
    const latestRoute = [...activeRoutesRef.current.values()].at(-1) ?? active;
    const burst = mainChat
      ? decideBurst({
          text,
          hasAttachments: (attachments?.length ?? 0) > 0,
          prevPhase: latestRoute?.phase ?? null,
          msSincePrevSend:
            lastMainSendAtRef.current === null ? null : Date.now() - lastMainSendAtRef.current,
          foldCount: latestRoute?.corrections.length ?? 0,
          prevText:
            mainTranscriptRef.current.find(row => row.id === latestRoute?.entryId)?.userText ??
            null,
        })
      : null;
    if (burst?.action === 'fold' && latestRoute?.phase === 'routing') {
      latestRoute.corrections.push({ text, kind: burst.kind });
      const waiting = mainTranscriptRef.current.find(row => row.id === latestRoute.entryId);
      if (waiting) {
        updateMainEntry({
          ...waiting,
          userText: `${waiting.userText}\n${text}`,
          correction: burst.kind === 'correction' || waiting.correction,
        });
      }
      lastMainSendAtRef.current = Date.now();
      dispatch({ type: 'userSend', entryId: latestRoute.entryId, text, at: stampSend() });
      askPermissionInContext();
      return true;
    }
    if (burst?.action === 'pin') {
      const pinTarget = latestRoute?.pinned ?? lastPinnedRef.current;
      if (!pinTarget && latestRoute?.phase === 'routing') {
        // Fold-cap overflow before routing finished: no conversation
        // to pin to yet, so folding (past the soft cap) beats a fresh
        // classification that would split the burst.
        latestRoute.corrections.push({ text, kind: burst.kind });
        const waiting = mainTranscriptRef.current.find(row => row.id === latestRoute.entryId);
        if (waiting) {
          updateMainEntry({
            ...waiting,
            userText: `${waiting.userText}\n${text}`,
            correction: burst.kind === 'correction' || waiting.correction,
          });
        }
        lastMainSendAtRef.current = Date.now();
        dispatch({ type: 'userSend', entryId: latestRoute.entryId, text, at: stampSend() });
        askPermissionInContext();
        return true;
      }
      if (pinTarget && !(attachments?.length && pinTarget.agentId !== agentId)) {
        void sendNow(text, attachments, { correction: true, pinned: pinTarget });
        return true;
      }
    }
    // Fork extension: explicit multi-task messages split into parallel
    // subtasks (conservative splitter; uncertain shapes stay one message).
    if (mainChat && !correction && !attachments?.length) {
      const plan = planCollaboration(text);
      if (plan?.mode === 'sequential') {
        // Multi-expert collaboration: steps run in dependency order,
        // each forward text carries prior results; a failed step does
        // not sink the rest (its summary notes the failure). Stop
        // cancels the in-flight step via the routed-cancel map.
        setNotice(
          `${strings.mainChat.collaborationPlan(plan.steps.length)}：${plan.steps
            .map((step, i) => `${i + 1}. ${step.text.slice(0, 24)}`)
            .join(' → ')}`,
        );
        void (async () => {
          const results: { stepId: string; agentName?: string; summary: string }[] = [];
          for (const step of plan.steps) {
            const before = new Set(mainTranscriptRef.current.map(row => row.id));
            await sendNow(buildStepForwardText(step, results), undefined, {});
            const entry = [...mainTranscriptRef.current].reverse().find(row => !before.has(row.id));
            results.push({
              stepId: step.id,
              agentName: entry?.agentName,
              summary:
                entry?.status === 'done'
                  ? summarizeStepResult(entry.assistantText)
                  : strings.mainChat.collaborationStepFailed,
            });
          }
          setNotice(strings.mainChat.collaborationDone(plan.steps.length));
        })();
        return true;
      }
      const subtasks = splitSubtasks(text);
      if (subtasks) {
        for (const subtask of subtasks) {
          void sendNow(subtask, undefined, { parallel: true });
        }
        return true;
      }
    }
    // Busy reply or dead link: park it in the queue (persisted per
    // thread) and drain in order once idle — never lost, never sent
    // twice (removed from the queue before it goes out). Main-chat turns
    // run on their own sockets, so the main link alone never queues.
    if (
      (!mainChatDispatchesImmediately(mainChat) && shouldQueue(queue, chat.busy)) ||
      (!mainChat && connection === 'closed')
    ) {
      if (queueIsFull(queue)) {
        // Never silently drop: say the queue is full and keep the draft
        // (and its attachment chips) in the composer.
        Alert.alert(strings.chat.queueFull);
        announce(strings.chat.queueFull);
        return false;
      }
      let pinned: PinnedRoute | null = null;
      let correctsId: string | null = null;
      if (correction) {
        const lastQueued = queue.items[queue.items.length - 1];
        if (lastQueued) {
          // Correcting the most recent message, which is still queued:
          // follow it into whatever conversation it lands in.
          correctsId = lastQueued.id;
          pinned = lastQueued.pinned ?? null;
        } else {
          pinned = active?.pinned ?? lastPinnedRef.current;
          if (!pinned && chat.busy) {
            // The message being corrected is still routing; its target
            // pins this correction as soon as it is known.
            correctsId = 'active';
          }
        }
        // Attachments live in the default expert's workspace; a pin to
        // another expert cannot resolve their paths.
        if (attachments?.length && pinned && pinned.agentId !== agentId) {
          pinned = null;
          correctsId = null;
        }
      }
      // Fork extension (alpha.31, swallow fix): a queued main-chat
      // message lands its local entry and bubble NOW, not at drain
      // time. Before, it existed only as a queue card; if the queue
      // held (failed delivery / stuck turnOpen) or the app left, the
      // message looked swallowed — no bubble, no entry, no retry.
      const queuedAt = Date.now();
      const queuedEntryId = mainChat ? newMainChatEntryId(queuedAt) : undefined;
      if (mainChat && queuedEntryId) {
        mainTranscriptRef.current = appendMainChatEntry(mainTranscriptRef.current, {
          id: queuedEntryId,
          at: queuedAt,
          userText: text,
          correction,
          agentId: pinned?.agentId ?? '',
          agentName: pinned?.agentName ?? '',
          iconName: null,
          iconUrl: null,
          color: null,
          threadId: pinned?.threadId ?? '',
          threadTitle: pinned?.threadTitle ?? '',
          reused: pinned != null,
          assistantText: '',
          status: 'waiting',
          attachments,
        });
        persistMainStateRef.current();
        // Render the bubble from the entry (historyLoaded merge keeps
        // live turns and busy/HITL state; userSend would clear HITL).
        dispatch({
          type: 'historyLoaded',
          threadId: existingThreadId ?? threadRef.current ?? 'main-chat-local',
          turns: mainChatEntriesToTurns(mainTranscriptRef.current),
          hitl: chatRef.current.hitl,
          turnActive: chatRef.current.busy,
        });
      }
      dispatchQueue({
        type: 'enqueue',
        text,
        attachments,
        at: queuedAt,
        correction,
        pinned,
        correctsId,
        entryId: queuedEntryId,
      });
      askPermissionInContext();
      return true;
    }
    void sendNow(
      text,
      attachments,
      correction && lastPinnedRef.current
        ? {
            correction: true,
            pinned:
              attachments?.length && lastPinnedRef.current.agentId !== agentId
                ? null
                : lastPinnedRef.current,
          }
        : undefined,
    );
    return true;
  };

  // Drain the offline queue: ordinary threads one at a time when idle;
  // main chat dispatches every restored draft in parallel (alpha.45),
  // each routing on its own context.
  useEffect(() => {
    if (mainChat) {
      if (queue.held || queue.items.length === 0) return;
      for (const item of queue.items) {
        tombstoneQueueId(item.id);
        dispatchQueue({ type: 'sent', id: item.id });
        // Draining is the external-system sync: the queued turn leaves now.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void sendNow(item.text, item.attachments, {
          pinned: item.pinned ?? null,
          correction: item.correction === true,
          queueId: item.id,
          at: item.at,
          entryId: item.entryId,
          skipUserBubble: item.entryId !== undefined,
        });
      }
      return;
    }
    const next = nextQueuedMessage(queue, chat.busy, { ignoreLink: mainChat });
    if (!next) return;
    tombstoneQueueId(next.id);
    dispatchQueue({ type: 'sent', id: next.id });
    void sendNow(next.text, next.attachments, {
      pinned: next.pinned ?? null,
      correction: next.correction === true,
      queueId: next.id,
      at: next.at,
      entryId: next.entryId,
      skipUserBubble: next.entryId !== undefined,
    });
    // sendNow is recreated per render; queue/busy changes drive the drain.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue, chat.busy]);

  // Fork extension: state self-healing. Entries are the source of truth;
  // a lost frame must never strand the queue/busy/routing flags forever.
  const lastMainActivityRef = useRef(0);
  useEffect(() => {
    lastMainActivityRef.current = Date.now();
  }, [queue, chat.busy, mainRouting]);
  useEffect(() => {
    if (!mainChat) return undefined;
    const timer = setInterval(() => {
      const diagnosis = diagnoseMainChatHealth({
        entries: mainTranscriptRef.current,
        turnOpen: queue.turnOpen,
        held: queue.held,
        busy: chat.busy,
        routing: mainRouting,
        hasActiveRoute: activeRoutesRef.current.size > 0,
        now: Date.now(),
        lastActivityAt: lastMainActivityRef.current,
        queuedCount: queue.items.length,
      });
      if (diagnosis.releaseTurn) dispatchQueue({ type: 'turnSettled' });
      if (diagnosis.releaseHeld) dispatchQueue({ type: 'resume' });
      if (diagnosis.failRouting) setMainRouting(false);
      if (diagnosis.resetBusy) {
        dispatch({
          type: 'historyLoaded',
          threadId: existingThreadId ?? threadRef.current ?? 'main-chat-local',
          turns: mainChatEntriesToTurns(mainTranscriptRef.current),
          hitl: null,
          turnActive: false,
        });
      }
    }, 10_000);
    return () => clearInterval(timer);
    // queue/chat/mainRouting are read fresh via closure each render;
    // the interval re-arms when they change, which is the activity signal.
  }, [mainChat, queue, chat.busy, mainRouting, dispatch, existingThreadId]);

  // Fork extension (alpha.30/31): route adjustment. The route chip
  // opens a panel — change expert, change conversation under the same
  // expert, or start a new conversation — and long-press jumps straight
  // to change-expert. Every adjustment is learned as a correction
  // sample so similar messages route right next time.
  const recordCorrectionSample = (userText: string, agentId: string, agentName: string) => {
    if (!user) return;
    const scope = cacheScope(baseUrl, user.id);
    if (!scope) return;
    void (async () => {
      const existing = parseCorrections(await readDataCache<unknown>(scope, 'routing-corrections'));
      const merged = mergeCorrections(
        existing,
        makeCorrection(userText, agentId, agentName, Date.now()),
      );
      void writeDataCache(scope, 'routing-corrections', serializeCorrections(merged));
      // Every 10 samples, refresh profiles in the background so the
      // learned picture catches up with the user's corrections.
      if (merged.length % 10 === 0) {
        void fetchAgents(httpClientRef.current, user)
          .then(agents =>
            refreshExpertProfiles(httpClientRef.current, scope, agents, threadRef.current),
          )
          .catch(() => undefined);
      }
    })();
  };
  const recordRouteFeedbackEvent = (event: RouteFeedbackEvent) => {
    if (!user) return;
    const scope = cacheScope(baseUrl, user.id);
    if (!scope) return;
    void (async () => {
      const existing = parseFeedbackStats(
        await readDataCache<unknown>(scope, 'routing-feedback-stats'),
      );
      void writeDataCache(
        scope,
        'routing-feedback-stats',
        serializeFeedbackStats(recordRouteFeedback(existing, event)),
      );
    })();
  };
  // Fork extension (alpha.48): shadow evaluation — verdicts fold the
  // recorded runner-up margin into bounded cascade-bar tuning.
  const recordShadowVerdict = (entry: MainChatEntry, verdict: 'right' | 'wrong' | 'reassign') => {
    if (!user || entry.routeShadowMargin == null) return;
    const scope = cacheScope(baseUrl, user.id);
    if (!scope) return;
    const margin = entry.routeShadowMargin;
    void (async () => {
      const existing = parseShadowState(
        await readDataCache<unknown>(scope, ROUTING_SHADOW_KEY).catch(() => null),
      );
      void writeDataCache(
        scope,
        ROUTING_SHADOW_KEY,
        serializeShadowState(recordShadowOutcome(existing, { margin, verdict, at: Date.now() })),
      );
    })();
  };
  // Long-press the route chip: why this expert (lesson/context/topic
  // evidence + runner-up gap). Tap still opens the adjust panel.
  const showRouteExplanation = (entryId: string | undefined) => {
    if (!entryId) return;
    const entry = mainTranscriptRef.current.find(row => row.id === entryId);
    if (!entry) return;
    const lines = entry.routeExplanation?.length
      ? entry.routeExplanation
      : [entry.routeReason ?? stringsRef.current.mainChat.routeExplanationEmpty];
    Alert.alert(
      stringsRef.current.mainChat.routeExplanationTitle(entry.agentName),
      lines.join('\n'),
      [{ text: stringsRef.current.common.ok }],
    );
  };
  // Fork extension (alpha.40): every verdict / manual switch becomes
  // a classifier lesson (persisted immediately, classifier re-classifies
  // and enriches in the background). Fire-and-forget.
  const recordRouteLesson = (input: {
    kind: 'right' | 'wrong' | 'reassign' | 'manual-thread';
    message: string;
    fromAgentId?: string;
    fromAgentName?: string;
    toAgentId: string;
    toAgentName: string;
    threadId?: string | null;
    threadTitle?: string;
    verdictLabel: string;
  }) => {
    if (!user) return;
    const scope = cacheScope(baseUrl, user.id);
    if (!scope) return;
    const scopeKey: string = scope;
    void (async () => {
      const agents = await fetchAgents(httpClientRef.current, user).catch(() => []);
      await learnFromRouteFeedback(
        {
          http: httpClientRef.current,
          baseUrl: baseUrl ?? '',
          scope: scopeKey,
          token: () => tokenRef.current,
        },
        input,
        agents,
      );
    })().catch(() => undefined);
  };
  const resendPinned = useCallback((userText: string, pinned: PinnedRoute) => {
    if (chatRef.current.busy) {
      dispatchQueue({ type: 'enqueue', text: userText, at: Date.now(), correction: true, pinned });
    } else {
      void sendNow(userText, undefined, { correction: true, pinned });
    }
    // sendNow is a stable-enough screen closure; deps omitted on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Fork extension (alpha.40): the adjust panel is a sheet listing
  // EVERY expert and, per expert, EVERY conversation plus new —
  // the old Alert menus truncated both lists to 8 and could only
  // start a new conversation under another expert.
  const openRouteAdjust = (entryId: string | undefined) => {
    if (!mainChat || !user || !entryId) return;
    const entry = mainTranscriptRef.current.find(row => row.id === entryId);
    if (!entry || !entry.agentId) return;
    setRouteAdjustEntry(entry);
  };
  const handleRouteAdjustPick = (
    entry: MainChatEntry,
    agent: { agent_id: string; name: string },
    thread: { thread_id: string; title: string | null } | null,
  ) => {
    recordCorrectionSample(entry.userText, agent.agent_id, agent.name);
    recordRouteLesson({
      kind:
        agent.agent_id !== entry.agentId
          ? 'reassign'
          : thread && thread.thread_id !== entry.threadId
            ? 'manual-thread'
            : 'right',
      message: entry.userText,
      fromAgentId: entry.agentId,
      fromAgentName: entry.agentName,
      toAgentId: agent.agent_id,
      toAgentName: agent.name,
      threadId: thread?.thread_id ?? null,
      threadTitle: thread?.title?.trim() ?? '',
      verdictLabel: '用户手动切换专家/会话',
    });
    if (agent.agent_id !== entry.agentId) {
      recordShadowVerdict(entry, 'reassign');
      recordRouteFeedbackEvent({
        kind: 'reassign',
        agentId: entry.agentId,
        agentName: entry.agentName,
        toAgentId: agent.agent_id,
        toAgentName: agent.name,
        at: Date.now(),
      });
    }
    if (thread) {
      resendPinned(entry.userText, {
        agentId: agent.agent_id,
        agentName: agent.name,
        threadId: thread.thread_id,
        threadTitle: thread.title?.trim() ?? '',
      });
      return;
    }
    void (async () => {
      const created = await new ThreadsApi(httpClientRef.current)
        .create(agent.agent_id)
        .catch(() => null);
      if (!created) return;
      resendPinned(entry.userText, {
        agentId: agent.agent_id,
        agentName: agent.name,
        threadId: created.thread_id,
        threadTitle: '',
      });
    })();
  };

  // Fork extension (alpha.39): set/re-select the right/wrong verdict on
  // an entry. Persists with the entry; stats/samples record only on an
  // actual change, so re-tapping the selected side is a no-op.
  const setEntryRouteFeedback = (entry: MainChatEntry, verdict: 'right' | 'wrong', at: number) => {
    if (entry.routeFeedback === verdict) return;
    mainTranscriptRef.current = mainTranscriptRef.current.map(row =>
      row.id === entry.id ? { ...row, routeFeedback: verdict, routeFeedbackAt: at } : row,
    );
    persistMainStateRef.current();
    dispatch({
      type: 'historyLoaded',
      threadId: existingThreadId ?? threadRef.current ?? 'main-chat-local',
      turns: mainChatEntriesToTurns(mainTranscriptRef.current),
      hitl: chatRef.current.hitl,
      turnActive: chatRef.current.busy,
    });
    if (verdict === 'right') {
      recordCorrectionSample(entry.userText, entry.agentId, entry.agentName);
    }
    recordRouteLesson({
      kind: verdict,
      message: entry.userText,
      fromAgentId: entry.agentId,
      fromAgentName: entry.agentName,
      // 'wrong' alone does not name the correct expert yet; the adjust
      // pick records the reassign lesson with the target. The wrong
      // lesson still teaches the classifier what NOT to pick.
      toAgentId: verdict === 'right' ? entry.agentId : '',
      toAgentName: verdict === 'right' ? entry.agentName : '',
      threadId: verdict === 'right' ? entry.threadId : null,
      threadTitle: verdict === 'right' ? entry.threadTitle : '',
      verdictLabel: verdict === 'right' ? '用户确认分对了' : '用户判定分错了',
    });
    recordRouteFeedbackEvent({
      kind: verdict,
      agentId: entry.agentId,
      agentName: entry.agentName,
      at,
    });
    recordShadowVerdict(entry, verdict);
    if (verdict === 'wrong') openRouteAdjust(entry.id);
  };
  // Per-task cancel (alpha.45): only this background task stops —
  // routing, waiting for its conversation, or running on its expert.
  const cancelTask = (entryId: string) => {
    const route = activeRoutesRef.current.get(entryId);
    if (route) route.cancelled = true;
    threadTurnLocksRef.current.cancelWait(entryId);
    routedCancelRef.current.get(entryId)?.();
    const entry = mainTranscriptRef.current.find(row => row.id === entryId);
    if (entry?.agentId && entry.threadId) {
      void new ThreadsApi(httpClientRef.current)
        .cancel(entry.agentId, entry.threadId)
        .catch(() => undefined);
    }
  };
  // Insert a supplement into one task: pin the next correction to that
  // task's expert conversation; it runs right after the current turn
  // on that thread (thread lock), other tasks unaffected.
  const supplementTask = (entryId: string) => {
    const entry = mainTranscriptRef.current.find(row => row.id === entryId);
    if (!entry?.agentId || !entry.threadId) return;
    lastPinnedRef.current = {
      agentId: entry.agentId,
      agentName: entry.agentName,
      threadId: entry.threadId,
      threadTitle: entry.threadTitle,
    };
    composerRef.current?.fill('补充：');
    composerInputRef.current?.focus();
  };
  const stop = () => {
    if (chatRef.current.stopRequested) {
      return;
    }
    dispatch({ type: 'stopRequested' });
    // A stopped reply did not succeed; its terminal frame stays silent.
    replyHapticsRef.current.cancel();
    const threadId = threadRef.current;
    if (mainChat) {
      // Stop the assigned expert's turn (or the routing itself), not the
      // main thread, which never runs a turn of its own.
      // Only the running message stops; anything queued behind it keeps
      // its place and drains once this turn settles.
      if (activeRouteRef.current) {
        activeRouteRef.current.cancelled = true;
      }
      for (const route of activeRoutesRef.current.values()) {
        route.cancelled = true;
      }
      for (const cancel of routedCancelRef.current.values()) cancel();
      const routed = routedRef.current;
      if (routed) {
        void new ThreadsApi(httpClientRef.current)
          .cancel(routed.agentId, routed.threadId)
          .catch(() => undefined);
      }
    } else if (threadId) {
      socketRef.current?.cancel(threadId);
      void new ThreadsApi(httpClientRef.current).cancel(agentId, threadId).catch(() => undefined);
    }
    // Stay busy until the server confirms with a terminal frame; if it never
    // does, release the composer with an error rather than hanging forever.
    if (stopTimerRef.current !== null) {
      clearTimeout(stopTimerRef.current);
    }
    stopTimerRef.current = setTimeout(() => {
      stopTimerRef.current = null;
      if (chatRef.current.stopRequested) {
        dispatch({ type: 'stopTimedOut', message: stringsRef.current.chat.stopTimedOut });
        if (focusedRef.current) {
          announce(stringsRef.current.chat.stopTimedOut);
        }
      }
    }, STOP_TIMEOUT_MS);
  };

  const sendWithAttachments = (text: string, attachments?: TurnAttachment[]): boolean => {
    const accepted = send(text, attachments);
    if (accepted) {
      // Chips were uploaded for this turn; the composer starts fresh. A
      // refused send (queue full) keeps text and chips for another try.
      attachmentFlow.clear();
    }
    return accepted;
  };

  // "Run the plan": as in the web dashboard, the conversation moves to Craft
  // for this turn (the server saves the switch when it recognises the
  // execute request) and the card goes away.
  const executePlan = (path: string) => {
    haptics.selection();
    setPendingPlanPath(null);
    conversationMode.select('craft', { persist: false });
    turnOptionsRef.current = { ...turnOptionsRef.current, conversation_mode: 'craft' };
    send(strings.composer.planExecuteUtterance(path));
  };

  const retrySend = (text: string, attachments?: TurnAttachment[]) => {
    dispatchQueue({ type: 'resume' });
    dispatch({ type: 'clearRetry', retryText: text });
    const failed = mainChat ? lastFailedRouteRef.current : null;
    if (failed && failed.text === text) {
      // Back to the same expert conversation, without duplicating the
      // user bubble that is already on screen.
      if (!mainChat && shouldQueue(queue, chat.busy) && !queueIsFull(queue)) {
        dispatchQueue({
          type: 'enqueue',
          text,
          attachments,
          at: Date.now(),
          correction: failed.correction,
          pinned: failed.pinned,
          entryId: failed.entryId,
        });
      } else {
        void sendNow(text, attachments, {
          pinned: failed.pinned,
          correction: failed.correction,
          skipUserBubble: true,
          entryId: failed.entryId,
        });
      }
      return;
    }
    send(text, attachments);
  };

  const decideHitl = (answer: HitlAnswer) => {
    // Device-tool approvals execute on the phone, not via server HITL resume.
    const pending = chatRef.current.hitl;
    const deviceCall = pending?.deviceCall;
    if (deviceCall) {
      dispatch({ type: 'hitlDecide' });
      if (answer.choices[HITL_PLAIN_CHOICE_KEY] === 'reject') {
        deviceTools.cancel(deviceCall.callId);
      } else {
        deviceTools.approve(deviceCall.callId);
      }
      return;
    }
    const pendingId = pending?.pendingId;
    // A routed main-chat pause resumes on the assigned expert's thread.
    const routed = mainChat ? routedRef.current : null;
    const threadId = routed?.threadId ?? threadRef.current;
    // No real pending id → nothing actionable (fail closed).
    if (!pendingId || !threadId || decidingRef.current) {
      return;
    }
    decidingRef.current = true;
    setHitlSubmitting(true);
    nearBottomRef.current = true;
    setAtBottom(true);
    // One decision per action request — the server checks
    // `len(decisions) == len(action_requests)`.
    const actions = pending?.actions ?? [];
    // A chat-wide choice approves every action and stores the policy on the
    // thread before the run continues.
    const sessionTools = answer.session ? sessionApprovalTools(actions) : null;
    const nextPolicy =
      answer.session && sessionTools
        ? nextSessionPolicy(hitlPolicy, answer.session, sessionTools)
        : undefined;
    const decisions: HitlDecision[] = nextPolicy
      ? actions.map(() => ({ type: 'approve' }))
      : actions.length > 0
        ? actions.map((action, index) => {
            const explicit = answer.choices[String(index)];
            if (action.name === ASK_USER_TOOL_NAME) {
              // The user may decline the question outright when the server
              // allows approve / reject for it.
              if (explicit === 'approve') {
                return { type: 'approve' };
              }
              if (explicit === 'reject') {
                return { type: 'reject' };
              }
              return { type: 'respond', message: answer.message ?? '' };
            }
            return explicit === 'approve' ? { type: 'approve' } : { type: 'reject' };
          })
        : answer.message
          ? [{ type: 'respond', message: answer.message }]
          : [
              answer.choices[HITL_PLAIN_CHOICE_KEY] === 'reject'
                ? { type: 'reject' }
                : { type: 'approve' },
            ];
    dispatch({
      type: 'hitlDecide',
      userMessage: answer.display ?? answer.message,
      at: Date.now(),
    });
    if (nextPolicy) {
      setPolicyState({ threadId, policy: nextPolicy });
    }
    const controller = new AbortController();
    hitlAbortRef.current = controller;
    const run = { timedOut: false, sawTerminal: false };
    const timeout = setTimeout(() => {
      run.timedOut = true;
      controller.abort();
    }, HITL_TIMEOUT_MS);
    void (async () => {
      try {
        await new ChatApi(httpClientRef.current).resumeHitl(
          routed?.agentId ?? agentId,
          { thread_id: threadId, pending_id: pendingId, decisions, hitl_policy: nextPolicy },
          frame => {
            // Late frames after abort / unmount are ignored.
            if (controller.signal.aborted) {
              return;
            }
            if (
              frame.type === 'turn.ended' ||
              frame.type === 'done' ||
              frame.type === 'hitl_required'
            ) {
              run.sawTerminal = true;
            }
            handleFrame(
              routed && threadRef.current ? { ...frame, thread_id: threadRef.current } : frame,
            );
          },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) {
          return;
        }
        if (!run.sawTerminal) {
          // Stream closed without a terminal frame — release the busy state.
          handleFrame({
            type: 'turn_status',
            thread_id: routed ? (threadRef.current ?? threadId) : threadId,
            active: false,
          });
        }
        if (routed && baseUrl && user) {
          // The resumed answer completes the recorded main-chat exchange.
          const reply = latestReply(chatRef.current.turns);
          mainTranscriptRef.current = mainTranscriptRef.current.map(entry =>
            entry.id === routed.entryId && reply
              ? { ...entry, assistantText: reply.text, status: 'done' as const }
              : entry,
          );
          if (!chatRef.current.hitl) {
            routedRef.current = null;
            ackRoutedReplyRead(routed.agentId, routed.threadId);
          }
          persistMainStateRef.current();
        }
      } catch {
        // Unmount aborts silently; a timeout or network error surfaces.
        if (!controller.signal.aborted || run.timedOut) {
          // Restore the pending so the same pause can be retried — the answer
          // is not lost with the failed request.
          dispatch({
            type: 'hitlFailed',
            message: stringsRef.current.chat.hitlFailed,
            restore: pending ?? null,
          });
          if (nextPolicy) {
            // Whether the server stored the policy is unknown now; forget the
            // optimistic value so the restored card looks it up again.
            setPolicyState(null);
          }
          void reloadHistoryRef.current?.();
          // A decision made from the shade failed while the app is in the
          // background: re-post the actionable notification so the pause
          // can be answered again from where the user already is.
          if (AppState.currentState !== 'active' && pending) {
            const count = approvalActionCount(pending.actionType, pending.actions);
            notifyApproval(
              agentId,
              threadId,
              replyTitleRef.current,
              count !== null ? { pendingId: pending.pendingId, actionCount: count } : null,
            );
          }
          return;
        }
      } finally {
        clearTimeout(timeout);
        if (hitlAbortRef.current === controller) {
          hitlAbortRef.current = null;
        }
        decidingRef.current = false;
        setHitlSubmitting(false);
      }
    })();
  };

  // A shade Approve / Reject for this thread runs the ordinary approval
  // flow above. The pending id must still be the pause on screen — a
  // stale notification answers nothing and reports back as stale.
  const decideHitlRef = useRef(decideHitl);
  useEffect(() => {
    decideHitlRef.current = decideHitl;
  });
  const approvalThreadId = draftThreadId;
  useEffect(() => {
    if (!approvalThreadId) {
      return undefined;
    }
    return registerApprovalHandler(agentId, approvalThreadId, (pendingId, decision) => {
      const pending = chatRef.current.hitl;
      if (
        !pending ||
        pending.pendingId !== pendingId ||
        pending.deviceCall ||
        decidingRef.current ||
        approvalActionCount(pending.actionType, pending.actions) === null
      ) {
        return 'stale';
      }
      const actions = pending.actions ?? [];
      decideHitlRef.current({
        choices:
          actions.length > 0
            ? Object.fromEntries(actions.map((_, index) => [String(index), decision]))
            : { [HITL_PLAIN_CHOICE_KEY]: decision },
      });
      return 'handled';
    });
  }, [agentId, approvalThreadId, registerApprovalHandler]);

  // Stable identities for the memoized turn rows: a fresh closure per
  // render would re-render every completed turn on each streamed flush.
  const stableDecideHitl = useCallback((answer: HitlAnswer) => {
    decideHitlRef.current(answer);
  }, []);
  const retrySendRef = useRef(retrySend);
  useEffect(() => {
    retrySendRef.current = retrySend;
  });
  const stableRetrySend = useCallback((text: string, attachments?: TurnAttachment[]) => {
    retrySendRef.current(text, attachments);
  }, []);
  const hitlSessionTools = useMemo(
    () =>
      hitlPolicy && chat.hitl && !chat.hitl.deviceCall
        ? sessionApprovalTools(chat.hitl.actions)
        : null,
    [hitlPolicy, chat.hitl],
  );

  // Back to asking before every tool in this chat (the composer notice).
  const resetHitlPolicy = () => {
    const routed = mainChat ? routedRef.current : null;
    const threadId = routed?.threadId ?? threadRef.current;
    if (!threadId || policyResetting) {
      return;
    }
    haptics.selection();
    setPolicyResetting(true);
    new ThreadsApi(httpClientRef.current)
      .update(routed?.agentId ?? agentId, threadId, { hitl_policy: ASK_POLICY })
      .then(row => {
        const echoed = parseHitlSessionPolicy((row as { hitl_policy?: unknown }).hitl_policy);
        setPolicyState({ threadId, policy: echoed ?? ASK_POLICY });
      })
      .catch(() => {
        haptics.notify('error');
        Alert.alert(stringsRef.current.chat.hitlPolicyResetFailed);
      })
      .finally(() => {
        setPolicyResetting(false);
      });
  };

  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    scrollOffsetRef.current = contentOffset.y;
    viewportHeightRef.current = layoutMeasurement.height;
    if (holdProcessScrollRef.current) {
      return;
    }
    const near = contentOffset.y + layoutMeasurement.height >= contentSize.height - 96;
    if (!near && scrollEndTimerRef.current !== null) {
      // Mid-flight layout/animation frames while scrolling to the bottom must
      // not unpin autoscroll before the list finishes landing.
      return;
    }
    nearBottomRef.current = near;
    // Only crossing the threshold re-renders; scrolling itself does not.
    if (near !== atBottom) {
      setAtBottom(near);
    }
  };

  const onScrollBeginDrag = () => {
    // Reaching the top only pages history once the user scrolls.
    userDraggedRef.current = true;
    endScrollSettling();
    revealList();
    if (scrollEndTimerRef.current !== null) {
      clearTimeout(scrollEndTimerRef.current);
      scrollEndTimerRef.current = null;
    }
  };

  // Opening the trace grows the row in place. Follow-the-end would scroll
  // that row away, so hold the viewport until the height animation settles,
  // then resume only if the reader is still at the bottom.
  const onViewBrowser = useCallback(() => {
    router.push('/browser');
  }, [router]);

  const onProcessToggle = useCallback((expanded: boolean) => {
    holdProcessScrollRef.current = true;
    if (expanded) {
      nearBottomRef.current = false;
    }
    if (scrollEndTimerRef.current !== null) {
      clearTimeout(scrollEndTimerRef.current);
      scrollEndTimerRef.current = null;
      scrollRef.current?.scrollToOffset({
        offset: scrollOffsetRef.current,
        animated: false,
      });
    }
    if (processScrollHoldTimerRef.current !== null) {
      clearTimeout(processScrollHoldTimerRef.current);
    }
    processScrollHoldTimerRef.current = setTimeout(() => {
      processScrollHoldTimerRef.current = null;
      const viewport = viewportHeightRef.current;
      const near =
        viewport > 0 && scrollOffsetRef.current + viewport >= contentHeightRef.current - 96;
      nearBottomRef.current = near;
      holdProcessScrollRef.current = false;
      setAtBottom(near);
    }, motion.sheet + 150);
  }, []);

  const retryHistory = () => {
    haptics.selection();
    // Cached history on screen retries in place; the skeleton is only for
    // a first load with nothing to show.
    if (!historyCacheShownRef.current) {
      setHistoryStatus('loading');
    }
    reconnect();
  };

  // One older page onto the rows already read; the transcript is rebuilt
  // from all of them so an exchange cut by the page edge comes out whole.
  const loadOlder = async () => {
    const offset = olderOffsetRef.current;
    const threadId = existingThreadId;
    if (offset === null || threadId === null || loadingOlderRef.current) {
      return;
    }
    loadingOlderRef.current = true;
    setOlderState('loading');
    // Reading back through the thread: the rows land above the viewport
    // (maintainVisibleContentPosition holds it), so do not pull the list
    // down to the newest message when they arrive.
    if (chatRef.current.turns.length > 0) {
      nearBottomRef.current = false;
    }
    const threads = new ThreadsApi(httpClientRef.current);
    let older: HistoryMessage[] = [];
    let next: number | null = offset;
    try {
      // Rows stored since the first read shift the offsets toward the
      // present, so a page can be all overlap or all newer rows (this
      // session's turns); step past a few of those instead of stalling.
      for (let hop = 0; hop < OLDER_PAGE_HOPS && next !== null; hop += 1) {
        const page = normalizeHistoryPage(
          await threads.history(agentId, threadId, { limit: HISTORY_PAGE_SIZE, offset: next }),
        );
        if (!mountedRef.current) {
          return;
        }
        if (page.loading) {
          throw new HistoryLoadError();
        }
        older = olderHistoryRows(page.messages, historyRowsRef.current);
        next = nextHistoryOffset(next, page.limit ?? HISTORY_PAGE_SIZE, page.hasMore);
        if (older.length > 0) {
          break;
        }
      }
    } catch {
      // Keep the offset: "Show earlier" stays and tries the same page again.
      olderFailedRef.current = true;
      if (mountedRef.current) {
        loadingOlderRef.current = false;
        setOlderState('more');
      }
      return;
    }
    olderFailedRef.current = false;
    const rows = older.length > 0 ? [...older, ...historyRowsRef.current] : historyRowsRef.current;
    historyRowsRef.current = rows;
    olderOffsetRef.current = next;
    dispatch({
      type: 'olderHistoryLoaded',
      threadId,
      turns: replayTurnsFromHistory(agentId, rows),
    });
    loadingOlderRef.current = false;
    setOlderState(next === null ? 'none' : 'more');
  };

  // A newest page made only of tool rows leaves nothing to show; read back
  // until there is a message (or the thread runs out) instead of a blank list.
  useEffect(() => {
    if (
      historyStatus === 'idle' &&
      olderState === 'more' &&
      chat.turns.length === 0 &&
      !olderFailedRef.current
    ) {
      void loadOlder();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyStatus, olderState, chat.turns.length]);

  const showEarlier = () => {
    haptics.selection();
    void loadOlder();
  };
  const openMessageMenu = useCallback((target: MessageMenuTarget) => {
    haptics.impact('medium');
    setMessageMenu(target);
  }, []);

  // Only the composer is refilled: the server keeps the thread as it is, and
  // the edited text goes out as a new turn. Attachments of the original
  // message are not put back — the text is what gets edited, and files are
  // added again with "+". Runs once the menu is off screen, so the focus (and
  // the keyboard) land on the composer rather than on the closing sheet.
  const editInComposer = useCallback(
    (text: string) => {
      const composer = composerRef.current;
      if (!composer) {
        return;
      }
      if (!editReplacesDraft(composer.draft(), text)) {
        composer.fill(text);
        return;
      }
      Alert.alert(strings.chat.replaceDraftTitle, strings.chat.replaceDraftMessage, [
        { text: strings.common.cancel, style: 'cancel' },
        {
          text: strings.chat.replaceDraft,
          style: 'destructive',
          onPress: () => composerRef.current?.fill(text),
        },
      ]);
    },
    [strings],
  );

  // The source thread stays as it is; the branch opens on top of it, so Back
  // returns here. Opening it registers the new thread, which refreshes the
  // drawer.
  const forkFrom = useCallback(
    async (request: ForkRequest) => {
      const threadId = chatRef.current.threadId;
      if (!threadId || forkingRef.current) {
        return;
      }
      forkingRef.current = true;
      try {
        const created = await new ThreadsApi(httpClientRef.current).fork(
          agentId,
          threadId,
          request,
        );
        haptics.notify('success');
        router.push({
          pathname: '/chat/[threadId]',
          params: {
            threadId: 'open',
            agent: agentId,
            thread: created.thread_id,
            ...(created.title ? { title: created.title } : {}),
          },
        });
      } catch (error) {
        haptics.notify('error');
        const unsupported = error instanceof OctopApiError && error.isMissingEndpoint;
        if (unsupported) {
          setForkSupported(false);
        }
        Alert.alert(
          strings.chat.forkReply,
          unsupported ? strings.chat.forkUnsupported : strings.chat.forkFailed,
        );
      } finally {
        forkingRef.current = false;
      }
    },
    [agentId, router, strings],
  );

  const {
    available: shareAvailable,
    active: shareActive,
    ensureUrl: ensureShareUrl,
    revoke: revokeShare,
  } = useThreadShare(agentId, chat.threadId, !mainChat && connection === 'open');

  useEffect(() => {
    if (notice === null) {
      return undefined;
    }
    const timer = setTimeout(() => setNotice(null), 2400);
    return () => clearTimeout(timer);
  }, [notice]);

  const flashNotice = useCallback((text: string) => {
    setNotice(text);
    AccessibilityInfo.announceForAccessibility(text);
  }, []);

  // Share and Copy mint the link on first use; the More menu already told
  // what the page shows.
  const shareLinkUrl = useCallback(async (): Promise<string | null> => {
    try {
      return await ensureShareUrl();
    } catch {
      haptics.notify('error');
      Alert.alert(strings.chat.shareConversation, strings.chat.shareFailed);
      return null;
    }
  }, [ensureShareUrl, strings]);

  const shareConversation = useCallback(async () => {
    const url = await shareLinkUrl();
    if (url) {
      await shareUrl(url);
    }
  }, [shareLinkUrl]);

  const copyConversationLink = useCallback(async () => {
    const url = await shareLinkUrl();
    if (url && (await copyText(url))) {
      flashNotice(strings.chat.linkCopied);
    }
  }, [flashNotice, shareLinkUrl, strings]);

  const confirmStopSharing = useCallback(() => {
    Alert.alert(strings.chat.stopSharingTitle, strings.chat.stopSharingMessage, [
      { text: strings.common.cancel, style: 'cancel' },
      {
        text: strings.chat.stopSharing,
        style: 'destructive',
        onPress: () => {
          revokeShare().then(
            () => {
              haptics.notify('success');
              flashNotice(strings.chat.sharingStopped);
            },
            () => {
              haptics.notify('error');
              Alert.alert(strings.chat.stopSharing, strings.chat.stopSharingFailed);
            },
          );
        },
      },
    ]);
  }, [flashNotice, revokeShare, strings]);

  // Holds a choice until the menu has left the screen; see `onDismissed`.
  // The message menu and the More menu share it: one sheet is up at a time.
  const afterMessageMenu = useCallback((run: () => void) => {
    afterMessageMenuRef.current = run;
  }, []);

  const onMessageMenuDismissed = useCallback(() => {
    const next = afterMessageMenuRef.current;
    afterMessageMenuRef.current = null;
    next?.();
  }, []);

  const messageMenuItems = (target: MessageMenuTarget): ActionSheetItem[] => {
    // A paused approval keeps the turn open on the server, so no branch then.
    const fork =
      !mainChat &&
      forkSupported &&
      target.turnId !== undefined &&
      chat.threadId !== null &&
      !chat.busy
        ? forkRequest(chat.turns, target.turnId)
        : null;
    return messageActions(target.kind, target.text, {
      busy: chat.streaming || chat.stopRequested,
      canRegenerate: target.onRegenerate !== undefined,
      canFork: fork !== null,
    }).map(action => {
      switch (action) {
        case 'copy':
          return {
            label: strings.chat.copyMessage,
            onPress: () => {
              void copyText(target.text);
            },
          };
        case 'select':
          return {
            label: strings.chat.selectText,
            onPress: () => {
              const text =
                target.kind === 'assistant' ? markdownPlainText(target.text) : target.text;
              afterMessageMenu(() => setSelectSheet({ open: true, text }));
            },
          };
        case 'edit':
          return {
            label: strings.chat.editMessage,
            onPress: () => {
              afterMessageMenu(() => editInComposer(target.text));
            },
          };
        case 'share':
          return {
            label: strings.chat.shareReply,
            onPress: () => {
              void shareText(target.text);
            },
          };
        case 'regenerate':
          return {
            label: strings.chat.regenerate,
            onPress: () => target.onRegenerate?.(),
          };
        case 'fork':
          return {
            label: strings.chat.forkReply,
            onPress: () => {
              if (fork) {
                void forkFrom(fork);
              }
            },
          };
      }
    });
  };

  const shareActionItems: ActionSheetItem[] = (
    shareAvailable ? conversationShareActions(shareActive) : []
  ).map(action => {
    switch (action) {
      case 'share':
        return {
          label: strings.chat.shareLink,
          // The system share sheet needs the action sheet gone first.
          onPress: () => afterMessageMenu(() => void shareConversation()),
        };
      case 'copy':
        return {
          label: strings.chat.copyLink,
          onPress: () => {
            void copyConversationLink();
          },
        };
      case 'stop':
        return {
          label: strings.chat.stopSharing,
          destructive: true,
          onPress: () => afterMessageMenu(confirmStopSharing),
        };
    }
  });
  const shareMenuItems: ActionSheetItem[] = [
    { label: strings.threadSearch.title, onPress: () => setSearchOpen(true) },
    ...shareActionItems,
  ];

  const openCitation = useCallback(
    (citation: KnowledgeCitation) => {
      haptics.selection();
      router.push({
        pathname: '/knowledge/[kbId]/[docId]',
        params: { kbId: citation.kbId, docId: citation.docId, title: citation.filename },
      });
    },
    [router],
  );

  const jumpToLatest = () => {
    haptics.impact('light');
    endScrollSettling();
    scrollToBottom(true);
  };

  const lastTurn = chat.turns.length > 0 ? chat.turns[chat.turns.length - 1] : null;
  const lastHitlTurnId = lastTurn?.kind === 'hitl' ? lastTurn.id : null;

  // Whenever an ask/approval card lands, scroll all the way to its bottom
  // (including Submit) after Android finishes measuring the multi-row layout.
  useEffect(() => {
    if (!lastHitlTurnId) {
      return undefined;
    }
    nearBottomRef.current = true;
    const rafId = requestAnimationFrame(() => scrollToBottom(true));
    if (hitlScrollTimerRef.current !== null) {
      clearTimeout(hitlScrollTimerRef.current);
    }
    hitlScrollTimerRef.current = setTimeout(() => {
      hitlScrollTimerRef.current = null;
      scrollToBottom(true);
    }, 150);
    return () => {
      cancelAnimationFrame(rafId);
      if (hitlScrollTimerRef.current !== null) {
        clearTimeout(hitlScrollTimerRef.current);
        hitlScrollTimerRef.current = null;
      }
    };
  }, [lastHitlTurnId, scrollToBottom]);

  const onHitlLayout = useCallback(() => {
    if (nearBottomRef.current) {
      scrollToBottom(true);
    }
  }, [scrollToBottom]);

  // The row sits above the latest answer, so its numbers must describe that
  // answer. The trace is per turn; the counters are cumulative for the thread,
  // and are the fallback when a turn left no trace.
  const traceTools = chat.trace.reduce((total, step) => total + (step.kind === 'tool' ? 1 : 0), 0);
  const traceThinking = chat.trace.reduce(
    (total, step) => total + (step.kind === 'thinking' ? 1 : 0),
    0,
  );
  const processCounts =
    chat.trace.length > 0
      ? { tools: traceTools, thinking: traceThinking }
      : { tools: chat.process.tools, thinking: chat.process.thinking };
  const processVisible = processCounts.tools + processCounts.thinking > 0;
  // A reply resumed on reopen starts as an empty answer until its first token.
  // Main chat shows exactly one loading: the task-status card's stage
  // spinner. The footer typing dots would be a second, stageless one.
  const showTyping =
    !mainChat &&
    (mainRouting ||
      (chat.streaming &&
        (lastTurn === null ||
          lastTurn.kind === 'user' ||
          lastTurn.kind === 'hitl' ||
          lastTurn.kind === 'route' ||
          (lastTurn.kind === 'assistant' && !lastTurn.text))));
  // Once an answer or HITL card exists, the process row belongs at the start
  // of that turn; while still streaming before text arrives, the footer shows it.
  const processInFooter =
    chat.streaming && processVisible && lastTurn?.kind !== 'assistant' && lastTurn?.kind !== 'hitl';
  // Honest labeling of the answer that is currently the last row — not of
  // an error notice that happens to follow an earlier answer.
  const showAiCaption = lastTurn?.kind === 'assistant' && !chat.streaming;
  const footer =
    processInFooter || showTyping || showAiCaption ? (
      <View style={styles.footer}>
        {processInFooter ? (
          <ProcessCard
            tools={processCounts.tools}
            thinking={processCounts.thinking}
            steps={chat.trace}
            defaultExpanded={chatPreferences.expandThinking}
            onToggle={onProcessToggle}
            onViewBrowser={onViewBrowser}
            labelTool={toolLabel}
          />
        ) : null}
        {showTyping ? (
          <TypingDots label={mainRouting ? strings.mainChat.routing : strings.chat.replying} />
        ) : null}
        {showAiCaption ? (
          <Text style={[styles.aiCaption, { color: tokens.textTertiary }]}>
            {strings.chat.aiGenerated}
          </Text>
        ) : null}
      </View>
    ) : null;

  // One pass: the route each answer belongs to. Per-row reverse scans
  // plus a fresh expert object per row defeated AssistantTurnItem memo,
  // re-rendering (and re-parsing markdown for) every visible answer on
  // each streamed flush.
  const routeByIndex = useMemo(() => {
    // Parallel tasks finish out of send order: an answer belongs to the
    // route chip of ITS entry, not whichever chip precedes it.
    const byEntry = new Map<string, Extract<ChatTurn, { kind: 'route' }>>();
    for (const turn of chat.turns) {
      if (turn.kind === 'route' && turn.entryId) byEntry.set(turn.entryId, turn);
    }
    const rows: (Extract<ChatTurn, { kind: 'route' }> | undefined)[] = [];
    let current: Extract<ChatTurn, { kind: 'route' }> | undefined;
    for (const turn of chat.turns) {
      if (turn.kind === 'route') current = turn;
      const own = 'entryId' in turn && turn.entryId ? byEntry.get(turn.entryId) : undefined;
      rows.push(own ?? current);
    }
    return rows;
  }, [chat.turns]);

  const renderTurnBody = (item: ChatTurn, index: number) => {
    switch (item.kind) {
      case 'user':
        return (
          <UserTurnItem
            text={item.text}
            attachments={item.attachments}
            agentId={agentId}
            baseUrl={baseUrl}
            token={token}
            textScale={textScale}
            speakerLabel={strings.chat.speakerYou}
            onMenu={openMessageMenu}
            menuHint={strings.a11y.messageActions}
            onPressImage={setViewerImage}
          />
        );
      case 'route': {
        // Who took this message: avatar + expert name + conversation.
        // Tapping opens that expert's conversation itself. When no expert
        // fit, a create-expert suggestion follows — creation is a persistent
        // server resource, so it only ever happens on this explicit tap.
        const suggestion =
          item.suggestedExpert && !createdSuggestions.has(item.suggestedExpert.name)
            ? item.suggestedExpert
            : null;
        return (
          <View>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel={`${
                (item.correction ? strings.mainChat.correctionChip : '') +
                strings.mainChat.routedTo(item.agentName, item.threadTitle, item.reused) +
                (item.routeReason ? ` · ${item.routeReason}` : '')
              }，${strings.mainChat.openThread}`}
              testID={`main-chat-route-${item.agentId}`}
              hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }}
              style={styles.routeRow}
              onLongPress={() => showRouteExplanation(item.entryId)}
              accessibilityHint={strings.mainChat.adjustHint}
              onPress={() => {
                haptics.selection();
                openRouteAdjust(item.entryId);
              }}
            >
              <Text style={[styles.routeText, { color: tokens.textTertiary }]} numberOfLines={2}>
                {(item.correction ? strings.mainChat.correctionChip : '') +
                  strings.mainChat.routedTo(item.agentName, item.threadTitle, item.reused) +
                  (item.routeReason ? ` · ${item.routeReason}` : '')}
              </Text>
              <ChevronRight size={14} strokeWidth={2.5} color={tokens.textTertiary} />
            </PressableScale>
            {item.entryId && pendingRouteChoices.has(item.entryId)
              ? (() => {
                  const entry = mainTranscriptRef.current.find(row => row.id === item.entryId);
                  if (!entry) return null;
                  return (
                    <View style={styles.routeFeedbackRow}>
                      {(pendingRouteChoices.get(item.entryId) ?? [])
                        .filter(row => row.agentId !== entry.agentId)
                        .map(row => (
                          <PressableScale
                            key={row.agentId}
                            accessibilityRole="button"
                            accessibilityLabel={strings.mainChat.reassignTo(row.name)}
                            testID={`main-chat-pending-choice-${item.entryId}-${row.agentId}`}
                            hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                            style={styles.routeFeedbackButton}
                            onPress={() => {
                              setPendingRouteChoices(prev => {
                                const next = new Map(prev);
                                next.delete(item.entryId as string);
                                return next;
                              });
                              recordCorrectionSample(entry.userText, row.agentId, row.name);
                              recordRouteFeedbackEvent({
                                kind: 'reassign',
                                agentId: entry.agentId,
                                agentName: entry.agentName,
                                toAgentId: row.agentId,
                                toAgentName: row.name,
                                at: Date.now(),
                              });
                              void (async () => {
                                const thread = await new ThreadsApi(httpClientRef.current)
                                  .create(row.agentId)
                                  .catch(() => null);
                                if (!thread) return;
                                resendPinned(entry.userText, {
                                  agentId: row.agentId,
                                  agentName: row.name,
                                  threadId: thread.thread_id,
                                  threadTitle: '',
                                });
                              })();
                            }}
                          >
                            <Text style={[styles.routeText, { color: tokens.accent }]}>
                              {strings.mainChat.reassignTo(row.name)}
                            </Text>
                          </PressableScale>
                        ))}
                    </View>
                  );
                })()
              : null}
            {(() => {
              // Fork extension (alpha.39): right/wrong verdict with
              // selected/unselected states, persisted on the entry and
              // re-selectable. Right reinforces this expert for similar
              // messages; wrong opens the adjust panel.
              const entry = item.entryId
                ? mainTranscriptRef.current.find(row => row.id === item.entryId)
                : undefined;
              if (!entry || entry.status !== 'done' || !item.entryId) {
                return null;
              }
              const entryId = item.entryId;
              const verdict = entry.routeFeedback ?? null;
              const renderVerdict = (side: 'right' | 'wrong') => {
                const selected = verdict === side;
                const faded = verdict !== null && !selected;
                const tone = side === 'right' ? tokens.success : tokens.danger;
                const soft = side === 'right' ? tokens.successSoft : tokens.dangerSoft;
                const label =
                  side === 'right'
                    ? strings.mainChat.feedbackRight
                    : strings.mainChat.feedbackWrong;
                const Icon = side === 'right' ? Check : CircleX;
                return (
                  <PressableScale
                    accessibilityRole="button"
                    accessibilityLabel={label}
                    accessibilityState={{ selected }}
                    testID={`main-chat-feedback-${side}-${entryId}`}
                    hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                    style={[
                      styles.routeFeedbackButton,
                      selected ? { backgroundColor: soft } : { opacity: faded ? 0.45 : 1 },
                    ]}
                    onPress={() => setEntryRouteFeedback(entry, side, Date.now())}
                  >
                    <Icon size={13} strokeWidth={selected ? 3 : 2.5} color={tone} />
                    <Text
                      style={[
                        styles.routeFeedbackText,
                        selected
                          ? { color: tone, fontWeight: '700' }
                          : { color: tokens.textTertiary },
                      ]}
                    >
                      {label}
                    </Text>
                  </PressableScale>
                );
              };
              return (
                <View style={styles.routeFeedbackRow}>
                  {renderVerdict('right')}
                  {renderVerdict('wrong')}
                </View>
              );
            })()}
            {suggestion ? (
              <PressableScale
                accessibilityRole="button"
                accessibilityLabel={strings.mainChat.noExpertFits(suggestion.name)}
                testID="main-chat-create-expert"
                hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }}
                style={styles.routeRow}
                onPress={() => {
                  Alert.alert(
                    strings.mainChat.createExpert,
                    strings.mainChat.createExpertConfirm(suggestion.name, suggestion.description),
                    [
                      { text: strings.common.cancel, style: 'cancel' },
                      {
                        text: strings.mainChat.createExpert,
                        onPress: () => {
                          void (async () => {
                            try {
                              const api = new AgentsApi(httpClientRef.current);
                              const created = await api.create(
                                buildExpertCreateBody({
                                  name: suggestion.name,
                                  description: suggestion.description,
                                  rolePrompt: suggestion.rolePrompt,
                                }),
                              );
                              await api.start(created.agent_id).catch(() => undefined);
                              invalidateAgentsCache();
                              setCreatedSuggestions(prev => new Set(prev).add(suggestion.name));
                              Alert.alert(strings.mainChat.expertCreated(suggestion.name));
                            } catch {
                              Alert.alert(strings.mainChat.expertCreateFailed);
                            }
                          })();
                        },
                      },
                    ],
                  );
                }}
              >
                <Plus size={16} color={tokens.controlTint} />
                <Text style={[styles.routeText, { color: tokens.textSecondary }]}>
                  {strings.mainChat.noExpertFits(suggestion.name)}
                </Text>
              </PressableScale>
            ) : null}
          </View>
        );
      }
      case 'error': {
        return (
          <ErrorTurnItem
            text={item.text}
            retryLabel={strings.chat.retrySend}
            retryText={item.retryText}
            retryAttachments={item.retryAttachments}
            onRetry={stableRetrySend}
          />
        );
      }
      case 'hitl': {
        const card = (
          <HitlCard
            summary={item.summary}
            detail={item.detail}
            actionType={item.actionType}
            questions={item.questions}
            allowedDecisions={item.allowedDecisions}
            actions={item.actions}
            calls={item.calls}
            toolLabel={toolLabel}
            sessionTools={hitlSessionTools}
            approveLabel={strings.chat.hitlApprove}
            rejectLabel={strings.chat.hitlReject}
            submitLabel={strings.chat.hitlSubmit}
            onDecide={stableDecideHitl}
            onCardLayout={onHitlLayout}
          />
        );
        if (!item.process) {
          return card;
        }
        return (
          <View style={styles.assistantBlock}>
            <ProcessCard
              tools={item.process.tools}
              thinking={item.process.thinking}
              steps={item.process.steps}
              onToggle={onProcessToggle}
              onViewBrowser={onViewBrowser}
              labelTool={toolLabel}
            />
            {card}
          </View>
        );
      }
      case 'assistant': {
        const isLast = index === chat.turns.length - 1;
        // In the main chat each answer is labelled with its expert.
        const routedFrom = mainChat ? routeByIndex[index] : undefined;
        // Only the newest answer can be re-asked: the server appends a turn
        // rather than replacing one, so an older swap would read as a fork.
        const prompt = isLast ? promptBefore(chat.turns, index) : null;
        return (
          <AssistantTurnItem
            id={item.id}
            speaker={routedFrom?.kind === 'route' ? routedFrom.agentName : speakerName}
            expertName={mainChat && routedFrom ? routedFrom.agentName : null}
            text={item.text}
            files={item.files}
            agentId={routedFrom?.kind === 'route' ? routedFrom.agentId : agentId}
            fileAccess={fileAccess}
            onOpenImage={setFileViewer}
            streaming={chat.streaming && isLast}
            mdStyles={mdStyles}
            mdRules={mdRules}
            onLinkPress={onMarkdownLink}
            process={item.process}
            onProcessToggle={onProcessToggle}
            onViewBrowser={onViewBrowser}
            citations={item.citations}
            onOpenCitation={openCitation}
            labelTool={toolLabel}
            regeneratePrompt={prompt}
            onRegenerate={stableRetrySend}
            onMenu={openMessageMenu}
            readAloud={readAloud.available ? readAloud.toggle : undefined}
            readAloudPhase={readAloud.activeId === item.id ? readAloud.phase : null}
          />
        );
      }
    }
  };

  // Captions live inside the row above their message, so keys and the
  // virtualized layout stay one row per turn.
  const visibleTurns = chat.turns;

  const separators = useMemo(
    () => timeSeparators(visibleTurns.map(turnTime), now, strings.time),
    [visibleTurns, now, strings.time],
  );

  const searchMatches = useMemo(
    () =>
      searchOpen
        ? searchTurns(
            visibleTurns.map(turn => ({ id: turn.id, text: 'text' in turn ? turn.text : '' })),
            searchQuery,
          )
        : [],
    [searchOpen, visibleTurns, searchQuery],
  );
  const currentMatch =
    searchCurrent >= 0 && searchCurrent < searchMatches.length
      ? searchMatches[searchCurrent]
      : null;
  // Fork extension (alpha.31, performance): renderTurn runs per mounted
  // row; scanning searchMatches there is O(rows x matches) per render
  // pass (measured 59ms vs 5ms for 600 rows x 50 matches x1000 in Node).
  const searchMatchIndexes = useMemo(
    () => new Set(searchMatches.map(match => match.turnIndex)),
    [searchMatches],
  );
  const scrollToMatch = useCallback((turnIndex: number) => {
    scrollRef.current?.scrollToIndex({ index: turnIndex, viewPosition: 0.3, animated: true });
  }, []);
  const onSearchQueryChange = (query: string) => {
    setSearchQuery(query);
    const matches = searchTurns(
      visibleTurns.map(turn => ({ id: turn.id, text: 'text' in turn ? turn.text : '' })),
      query,
    );
    setSearchCurrent(matches.length > 0 ? 0 : -1);
    if (matches.length > 0) {
      scrollToMatch(matches[0].turnIndex);
    }
  };
  const onSearchStep = (direction: 1 | -1) => {
    const next = stepMatch(searchCurrent, searchMatches.length, direction);
    setSearchCurrent(next);
    if (next >= 0) {
      scrollToMatch(searchMatches[next].turnIndex);
    }
  };

  const renderTurn = ({ item, index }: { item: ChatTurn; index: number }) => {
    const separator = separators[index];
    const isCurrentMatch = currentMatch?.turnIndex === index;
    const isMatch = isCurrentMatch || searchMatchIndexes.has(index);
    return (
      <>
        {separator ? <TimeSeparator label={separator} /> : null}
        {isMatch ? (
          <View
            testID={isCurrentMatch ? 'thread-search-current' : undefined}
            style={[
              styles.searchHighlight,
              { backgroundColor: isCurrentMatch ? tokens.overlayPressed : tokens.accentSoft },
            ]}
          >
            {renderTurnBody(item, index)}
          </View>
        ) : (
          renderTurnBody(item, index)
        )}
      </>
    );
  };

  // Only an abnormal connection earns a subtitle: the signed-in account is
  // not conversation context, and a healthy link needs no announcement.
  // A blip that recovers within the grace window is not an outage either —
  // flashing "reconnecting" on every one-second recovery is what makes a
  // working connection read as unstable. Auth loss shows at once: it needs
  // the user to act.
  const connectionIssue = useDelayedFlag(
    connection === 'reconnecting' || connection === 'closed',
    3_000,
  );
  const headerSubtitle = useMemo(() => {
    if (connection === 'unauthorized') {
      return strings.chat.disconnected;
    }
    if (!connectionIssue) {
      return undefined;
    }
    return connection === 'reconnecting' ? strings.chat.reconnecting : strings.chat.disconnected;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection, connectionIssue]);

  // The connection can take a new turn (a blip still rides out in `send`).
  const sendable =
    connection === 'open' ||
    connection === 'connecting' ||
    connection === 'reconnecting' ||
    connection === 'idle';

  const speakerName =
    drawerGroups.find(group => group.agentId === agentId)?.name ?? strings.chat.speakerAssistant;
  // A main-chat route opened with the main chat switched off is just the
  // default expert's conversation: name it for the expert, not the main chat.
  const displayTitle =
    mainChatRequested && !mainChat
      ? speakerName
      : (params.title ?? internalPrompt ?? strings.chat.agentName);

  // Voice call: the expert on the line, and the thread its tasks run in.
  const callGroup = drawerGroups.find(group => group.agentId === agentId);
  const callExpert = {
    agentId,
    // In the main chat the call's identity is the main chat itself.
    name: mainChat ? strings.mainChat.title : (callGroup?.name ?? displayTitle),
    iconName: callGroup?.iconName,
    iconUrl: callGroup?.iconUrl,
    color: callGroup?.color,
  };
  const callView = useMemo(
    () => ({
      turns: chat.turns,
      busy: chat.busy,
      hitl: chat.hitl ? { summary: chat.hitl.summary } : null,
      trace: chat.trace,
    }),
    [chat.turns, chat.busy, chat.hitl, chat.trace],
  );
  const callThread: VoiceCallThread = {
    view: callView,
    send: sendable && !runtime.blocked ? text => send(text) : null,
    stop,
    decide: approve => {
      const pending = chatRef.current.hitl;
      // A question needs words, not a yes or no: it waits for the chat.
      if (!pending || pending.actionType === 'question') {
        return false;
      }
      const choice = approve ? 'approve' : 'reject';
      const actions = pending.actions ?? [];
      decideHitl({
        choices:
          actions.length > 0
            ? Object.fromEntries(actions.map((_, index) => [String(index), choice]))
            : { [HITL_PLAIN_CHOICE_KEY]: choice },
      });
      return true;
    },
  };

  const dial = async () => {
    const microphone = await getMicPermission();
    const step = callPreflight({
      hasKey: callSettings.keyHint !== null,
      microphone,
      injectedMicrophone: callAudio.usesInjectedMicrophone(),
    });
    if (step === 'dial') {
      setCalling(true);
    } else {
      setCallSheet(step);
    }
  };

  // Opened from the chat home's phone: dial once the call settings are read.
  const callOnOpen = useRef(params[CALL_ON_OPEN_PARAM] === '1');
  useEffect(() => {
    if (callOnOpen.current && callSettings.ready && voiceCallAudioSupported) {
      callOnOpen.current = false;
      void dial();
    }
  });

  const continueAfterExplainer = async () => {
    const microphone = await requestMicPermission();
    if (microphone === 'granted') {
      setCalling(true);
    } else if (microphone === 'denied') {
      setCallSheet('microphoneDenied');
    }
  };

  const historyBanner =
    historyStatus === 'failed' ? (
      <EmptyState
        inline
        title={strings.chat.historyFailed}
        hint={strings.chat.historyFailedHint}
        action={{
          label: strings.chat.historyRetry,
          onPress: retryHistory,
          testID: 'chat-history-retry',
        }}
      />
    ) : undefined;

  return (
    <View style={[styles.screen, { backgroundColor: tokens.bg }]}>
      <SafeAreaView edges={mainChat ? ['top'] : TOP_EDGES} style={styles.safe}>
        {/* The composer rests above the tab bar and rides the keyboard. */}
        <KeyboardInsetView
          restingInset={tabBarFootprint}
          gap={layout.keyboardGap}
          style={styles.fill}
        >
          {mainChat ? (
            <>
              <ScreenHeader hidden />
              {/* Floating transparent chrome over the transcript: content
                  scrolls behind the avatar/buttons (liquid glass where
                  available, frosted material otherwise), never under an
                  opaque header band. */}
              <View style={styles.mainChromeOverlay} pointerEvents="box-none">
                <MainChatHeader
                  title={strings.mainChat.title}
                  capsule={
                    <MainChatTaskStatus
                      routing={mainRouting}
                      busy={mainExecuting}
                      waiting={chat.hitl !== null}
                      queued={queue.items.length}
                      held={queue.held}
                      notice={notice ?? headerSubtitle ?? null}
                    />
                  }
                  state={
                    chat.hitl
                      ? 'waiting'
                      : mainExecuting
                        ? 'executing'
                        : mainRouting
                          ? 'routing'
                          : (mainAvatarFlash ?? 'idle')
                  }
                  choice={chatPreferences.mainChatAvatar}
                  pinnedExpert={mainAvatarExpert}
                  onMenu={openDrawer}
                  onCall={
                    voiceCallAudioSupported && callSettings.ready
                      ? () => {
                          haptics.impact('light');
                          void dial();
                        }
                      : undefined
                  }
                  callLabel={strings.call.start}
                  onMore={() => setShareMenuOpen(true)}
                  onIdentity={() => setTaskBoard(taskBoardRows(mainTranscriptRef.current))}
                  identityLabel={strings.mainChat.taskListTitle}
                />
              </View>
            </>
          ) : (
            <ScreenHeader
              title={displayTitle}
              subtitle={headerSubtitle ?? notice ?? undefined}
              onMenu={openDrawer}
              onCall={
                voiceCallAudioSupported && callSettings.ready
                  ? () => {
                      haptics.impact('light');
                      void dial();
                    }
                  : undefined
              }
              callLabel={strings.call.start}
              onMore={() => {
                haptics.selection();
                setShareMenuOpen(true);
              }}
              onCompose={() => {
                haptics.selection();
                // The blank home opens on this conversation's expert.
                void writeLastAgentId(agentId);
                markFreshChatRise();
                navigation.setOptions?.({ animation: 'none' });
                // The chat stack is anchored on its home, so it is always under
                // this thread.
                router.dismissTo('/chat');
              }}
            />
          )}
          {searchOpen ? (
            <ThreadSearchBar
              query={searchQuery}
              onQueryChange={onSearchQueryChange}
              current={searchCurrent}
              total={searchMatches.length}
              snippet={
                currentMatch
                  ? matchSnippet(
                      'text' in visibleTurns[currentMatch.turnIndex]
                        ? (visibleTurns[currentMatch.turnIndex] as { text: string }).text
                        : '',
                      currentMatch,
                    )
                  : null
              }
              onStep={onSearchStep}
              onClose={() => {
                setSearchOpen(false);
                setSearchQuery('');
                setSearchCurrent(-1);
              }}
            />
          ) : null}
          <View style={styles.listWrap}>
            <FlatList
              // No status-bar tap scroll-to-top: the menu button sits in
              // that corner, and opening the drawer must not fling the
              // transcript to its start. Jump-to-latest covers the rest.
              scrollsToTop={false}
              contentInsetAdjustmentBehavior="automatic"
              ref={scrollRef}
              data={visibleTurns}
              keyExtractor={turnKey}
              renderItem={renderTurn}
              // Long transcripts: a tighter render window than the default
              // 21 screens keeps far fewer markdown trees mounted, so
              // scrolling and streamed flushes stay on the frame budget.
              windowSize={11}
              maxToRenderPerBatch={8}
              initialNumToRender={12}
              updateCellsBatchingPeriod={50}
              ItemSeparatorComponent={TurnSeparator}
              // Always present (renders nothing without older rows) so the
              // header offset maintainVisibleContentPosition applies is stable.
              ListHeaderComponent={
                <>
                  {historyBanner}
                  <OlderHistoryHeader
                    state={olderState}
                    label={strings.chat.showEarlier}
                    loadingLabel={strings.chat.loadingEarlier}
                    onPress={showEarlier}
                  />
                </>
              }
              ListFooterComponent={footer ?? undefined}
              ListEmptyComponent={
                historyStatus === 'loading' ? (
                  <ChatSkeleton testID="chat-history-loading" />
                ) : mainChat ? (
                  <View testID="main-chat-empty" style={styles.mainEmpty}>
                    <MainChatAvatar
                      choice={chatPreferences.mainChatAvatar}
                      title={strings.mainChat.title}
                      pinnedExpert={mainAvatarExpert}
                      state="idle"
                      size={76}
                      fallbackTextSecondary={tokens.textSecondary}
                    />
                    <Text style={[styles.mainEmptyTitle, { color: tokens.textPrimary }]}>
                      {strings.mainChat.greeting}
                    </Text>
                    <Text style={[styles.mainEmptyHint, { color: tokens.textSecondary }]}>
                      {strings.mainChat.hint}
                    </Text>
                  </View>
                ) : undefined
              }
              onScrollToIndexFailed={info => {
                // Unmeasured rows: jump near, then retry the exact index.
                scrollRef.current?.scrollToOffset({
                  offset: info.averageItemLength * info.index,
                  animated: false,
                });
                setTimeout(() => scrollToMatch(info.index), 300);
              }}
              onStartReached={() => {
                if (userDraggedRef.current) {
                  void loadOlder();
                }
              }}
              onStartReachedThreshold={0.5}
              maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
              onScroll={onScroll}
              onScrollBeginDrag={onScrollBeginDrag}
              scrollEventThrottle={16}
              onLayout={event => {
                viewportHeightRef.current = event.nativeEvent.layout.height;
              }}
              onContentSizeChange={(_width, height) => {
                contentHeightRef.current = height;
                if (holdProcessScrollRef.current) {
                  revealList();
                  return;
                }
                const action = decideContentScroll({
                  settling: scrollSettlingRef.current,
                  instant: instantScrollRef.current,
                  nearBottom: nearBottomRef.current,
                });
                if (action === 'instant-bottom') {
                  scrollToBottom(false, height);
                  // Height may keep growing in steps (replay, merge,
                  // measurement): stay settling until it goes quiet so
                  // no step ever animates through the transcript.
                  armScrollSettling();
                  instantScrollRef.current = false;
                } else if (action === 'animated-bottom') {
                  scrollToBottom(true, height);
                }
                revealList();
              }}
              pointerEvents={listRevealed ? 'auto' : 'none'}
              style={[styles.scroll, { opacity: listRevealed ? 1 : 0 }]}
              contentContainerStyle={[
                styles.content,
                // flexGrow centres the empty state; with turns present
                // it must not stretch the last row into leftover space.
                visibleTurns.length > 0 ? { flexGrow: 0 } : null,
                gutters,
                mainChat
                  ? {
                      paddingTop:
                        mainRouting ||
                        chat.busy ||
                        chat.hitl ||
                        queue.items.length > 0 ||
                        queue.held
                          ? 168
                          : 128,
                    }
                  : null,
              ]}
              // Drag the transcript to put the keyboard away, as in Messages.
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              showsHorizontalScrollIndicator={false}
            />
            {!atBottom && chat.turns.length > 0 ? (
              <Animated.View
                entering={reduceMotion ? JUMP_ENTER_REDUCED : JUMP_ENTER}
                exiting={reduceMotion ? JUMP_EXIT_REDUCED : JUMP_EXIT}
                style={[styles.jumpWrap, { right: gutters.paddingRight }]}
              >
                <PressableScale
                  accessibilityRole="button"
                  accessibilityLabel={strings.chat.jumpToLatest}
                  testID="chat-jump-latest"
                  scaleTo={0.92}
                  // 36pt disc + 4pt slop on each side = the 44pt target.
                  hitSlop={4}
                  onPress={jumpToLatest}
                >
                  <GlassSurface
                    glassStyle="regular"
                    interactive
                    style={styles.jump}
                    fallbackStyle={{
                      backgroundColor: tokens.surface,
                      borderColor: tokens.borderSubtle,
                      shadowColor: tokens.shadow,
                    }}
                  >
                    <ChevronDown size={20} color={tokens.textSecondary} />
                  </GlassSurface>
                </PressableScale>
              </Animated.View>
            ) : null}
          </View>
          {calling ? (
            <VoiceCallScreen
              expert={callExpert}
              thread={callThread}
              onClose={() => setCalling(false)}
              onOpenSettings={() => router.push('/voice-call')}
            />
          ) : null}
          <VoiceCallSheet
            kind={callSheet}
            expertName={callExpert.name}
            onClose={() => setCallSheet(null)}
            onContinue={() => void continueAfterExplainer()}
            onOpenCallSettings={() => router.push('/voice-call')}
          />
          {voiceMode ? (
            <VoiceModeScreen
              title={displayTitle}
              turns={chat.turns}
              busy={chat.busy}
              waitingOnUser={chat.hitl !== null}
              canSend={sendable}
              onSend={text => send(text)}
              onStopReply={stop}
              onClose={() => setVoiceMode(false)}
            />
          ) : null}
          <View style={[styles.inputWrap, gutters]}>
            <AgentRuntimeBanner
              agentName={displayTitle}
              phase={runtime.phase}
              lastError={runtime.lastError}
              canManage={runtime.canManage}
              actionError={runtime.actionError}
              onStart={() => void runtime.start()}
            />
            {hitlPolicy && isBypassPolicy(hitlPolicy) ? (
              <HitlPolicyNotice
                policy={hitlPolicy}
                resetting={policyResetting}
                onReset={resetHitlPolicy}
              />
            ) : null}
            {pendingPlanPath && showPlanReady(conversationMode.mode, pendingPlanPath) ? (
              <View style={styles.planReady}>
                <PlanReadyCard
                  title={strings.composer.planReadyTitle}
                  body={strings.composer.planReadyBody(pendingPlanPath)}
                  executeLabel={strings.composer.planExecute}
                  keepEditingLabel={strings.composer.planKeepEditing}
                  disabled={chat.busy}
                  onExecute={() => executePlan(pendingPlanPath)}
                  onKeepEditing={() => composerInputRef.current?.focus()}
                />
              </View>
            ) : null}
            {hitlSubmitting ? (
              <Text
                style={[styles.hitlSubmitting, { color: tokens.textSecondary }]}
                testID="hitl-submitting"
              >
                {strings.chat.hitlSubmitting}
              </Text>
            ) : null}
            <QueuedDrafts
              items={queue.items}
              title={strings.chat.queued}
              noteFor={(item, index) =>
                mainChat
                  ? item.correction
                    ? item.pinned
                      ? strings.mainChat.queuedCorrection(item.pinned.agentName)
                      : strings.mainChat.queuedCorrectionPending
                    : strings.mainChat.queuedPosition(index + 1)
                  : undefined
              }
              steerLabel={
                mainChat
                  ? chat.busy
                    ? strings.mainChat.queuedSteerInsert
                    : strings.mainChat.queuedSendNow
                  : strings.chat.steer
              }
              showSteer={mainChat || !chat.busy}
              editLabel={strings.chat.steerEdit}
              cancelLabel={strings.chat.queuedCancel}
              onSteer={id => {
                const item = queue.items.find(q => q.id === id);
                if (!item) return;
                if (chat.busy) {
                  if (mainChat) {
                    // Insert into this turn (alpha.34): the server has
                    // no mid-turn injection for routed main-chat turns,
                    // so promote the draft, cancel the in-flight routed
                    // turn, and let the queue drain it immediately into
                    // the same expert conversation as a supplement.
                    dispatchQueue({ type: 'promote', id });
                    for (const cancel of routedCancelRef.current.values()) cancel();
                    const routed = routedRef.current;
                    if (routed) {
                      void new ThreadsApi(httpClientRef.current)
                        .cancel(routed.agentId, routed.threadId)
                        .catch(() => undefined);
                    }
                    setNotice(strings.mainChat.queuedSteerInserted);
                  }
                  return;
                }
                tombstoneQueueId(id);
                dispatchQueue({ type: 'sent', id });
                void sendNow(item.text, item.attachments, {
                  pinned: item.pinned ?? null,
                  correction: item.correction === true,
                  queueId: item.id,
                  at: item.at,
                });
              }}
              onEdit={id => {
                const item = queue.items.find(q => q.id === id);
                if (!item) return;
                dropQueuedEntry(item.entryId);
                tombstoneQueueId(id);
                dispatchQueue({ type: 'cancel', id });
                composerRef.current?.fill(item.text);
                // Attachments come back as ready chips, not just the text.
                if (item.attachments?.length) {
                  attachmentFlow.seed(item.attachments, true);
                }
              }}
              onCancel={id => {
                const item = queue.items.find(q => q.id === id);
                dropQueuedEntry(item?.entryId);
                tombstoneQueueId(id);
                dispatchQueue({ type: 'cancel', id });
              }}
            />
            <ChatInput
              ref={composerRef}
              onSend={sendWithAttachments}
              inputRef={composerInputRef}
              onPickImages={attachmentFlow.pick}
              onPasteImage={attachmentFlow.pasteImage}
              pendingAttachments={attachmentFlow.pending}
              onRemovePending={attachmentFlow.remove}
              onRetryPending={attachmentFlow.retry}
              onStop={stop}
              stopping={chat.stopRequested}
              streaming={chat.streaming || chat.stopRequested}
              initialText={draftText ?? undefined}
              draftKey={composerDraftKey}
              canSend={mainChat ? true : !runtime.blocked}
              // Voice conversation needs the server to speak the replies too.
              onVoiceMode={readAloud.available ? () => setVoiceMode(true) : undefined}
              placeholder={mainChat ? strings.mainChat.inputPlaceholder : undefined}
              voiceHotwords={undefined}
              onVoiceCorrect={
                mainChat && user && baseUrl
                  ? async spoken => {
                      const agents = await fetchAgents(httpClientRef.current, user).catch(() => []);
                      return correctVoiceText(
                        {
                          http: httpClientRef.current,
                          baseUrl,
                          scope: mainScope,
                          token: () => tokenRef.current,
                        },
                        defaultExpertIdRef.current,
                        agents,
                        spoken,
                        agents.map(agent => agent.name),
                      );
                    }
                  : undefined
              }
              menuItems={composerOptions.items}
              options={composerOptions.sheets}
            />
          </View>
        </KeyboardInsetView>
      </SafeAreaView>
      <ActionSheet
        visible={messageMenu !== null}
        title={messageMenu ? replyPreview(messageMenu.text, 80) : ''}
        items={messageMenu ? messageMenuItems(messageMenu) : []}
        cancelLabel={strings.common.cancel}
        dismissLabel={strings.a11y.closeSheet}
        onClose={() => setMessageMenu(null)}
        onDismissed={onMessageMenuDismissed}
        testID="message-actions"
      />
      <ActionSheet
        visible={shareMenuOpen}
        title={shareAvailable ? strings.chat.shareConversation : strings.a11y.more}
        message={
          shareAvailable
            ? shareActive
              ? strings.chat.shareHintActive
              : strings.chat.shareHintNew
            : undefined
        }
        items={shareMenuItems}
        cancelLabel={strings.common.cancel}
        dismissLabel={strings.a11y.closeSheet}
        onClose={() => setShareMenuOpen(false)}
        onDismissed={onMessageMenuDismissed}
        testID="share-actions"
      />
      {fileViewer ? <ImageViewer image={fileViewer} onClose={() => setFileViewer(null)} /> : null}
      <MainChatTaskBoardSheet
        visible={taskBoard !== null}
        rows={taskBoard ?? []}
        onClose={() => setTaskBoard(null)}
        onOpenTask={row => {
          setTaskBoard(null);
          router.push({
            pathname: '/chat/[threadId]',
            params: {
              threadId: 'open',
              agent: row.agentId,
              thread: row.threadId,
              title: row.threadTitle || row.agentName,
            },
          });
        }}
        onCancelTask={entryId => {
          cancelTask(entryId);
          setTaskBoard(taskBoardRows(mainTranscriptRef.current));
        }}
        onSupplementTask={entryId => {
          setTaskBoard(null);
          supplementTask(entryId);
        }}
      />
      <RouteAdjustSheet
        visible={routeAdjustEntry !== null}
        target={
          routeAdjustEntry
            ? {
                userText: routeAdjustEntry.userText,
                agentId: routeAdjustEntry.agentId,
                agentName: routeAdjustEntry.agentName,
                threadId: routeAdjustEntry.threadId,
              }
            : null
        }
        loadAgents={() => (user ? fetchAgents(httpClientRef.current, user) : Promise.resolve([]))}
        loadThreads={agentId => new ThreadsApi(httpClientRef.current).list(agentId, 200)}
        onPick={(agent, thread) => {
          if (routeAdjustEntry) handleRouteAdjustPick(routeAdjustEntry, agent, thread);
        }}
        onOpenCurrent={() => {
          if (!routeAdjustEntry) return;
          router.push({
            pathname: '/chat/[threadId]',
            params: {
              threadId: 'open',
              agent: routeAdjustEntry.agentId,
              thread: routeAdjustEntry.threadId,
              title: routeAdjustEntry.threadTitle || routeAdjustEntry.agentName,
            },
          });
        }}
        onClose={() => setRouteAdjustEntry(null)}
      />
      <SelectTextSheet
        visible={selectSheet.open}
        text={selectSheet.text}
        onClose={() => setSelectSheet(sheet => ({ ...sheet, open: false }))}
        onDismissed={() => setSelectSheet({ open: false, text: '' })}
      />
      {viewerImage ? (
        <ImageViewer image={viewerImage} onClose={() => setViewerImage(null)} />
      ) : null}
    </View>
  );
}

/** True once `active` has held for `delayMs`; resets the moment it clears. */
function useDelayedFlag(active: boolean, delayMs: number): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    const timer = setTimeout(() => setHeld(true), delayMs);
    return () => {
      clearTimeout(timer);
      setHeld(false);
    };
  }, [active, delayMs]);
  return active && held;
}

/** Top of the transcript: "Show earlier" while older rows exist, a spinner while they load. */
function OlderHistoryHeader({
  state,
  label,
  loadingLabel,
  onPress,
}: {
  state: 'none' | 'more' | 'loading';
  label: string;
  loadingLabel: string;
  onPress: () => void;
}) {
  const { tokens } = useTheme();
  if (state === 'none') {
    return null;
  }
  return (
    <View style={styles.olderHeader}>
      {state === 'loading' ? (
        <ActivityIndicator
          size="small"
          color={tokens.textTertiary}
          accessibilityLabel={loadingLabel}
          testID="chat-older-loading"
        />
      ) : (
        <PressableScale
          accessibilityRole="button"
          testID="chat-show-earlier"
          onPress={onPress}
          style={styles.olderButton}
        >
          <Text style={[styles.olderLabel, { color: tokens.textSecondary }]}>{label}</Text>
        </PressableScale>
      )}
    </View>
  );
}

/** The user turn an answer replies to; null when the history starts mid-way. */
function promptBefore(
  turns: ChatTurn[],
  index: number,
): Extract<ChatTurn, { kind: 'user' }> | null {
  // Main chat sequence is user -> route -> assistant: skip the route row.
  for (let i = index - 1; i >= 0; i -= 1) {
    const turn = turns[i];
    if (turn?.kind === 'user') {
      return turn;
    }
    if (turn?.kind !== 'route') {
      return null;
    }
  }
  return null;
}

// Completed turns keep their object identity across flushes, so these
// memoized items skip re-rendering while the streaming tail updates.
const UserTurnItem = memo(function UserTurnItem({
  text,
  attachments,
  agentId,
  baseUrl,
  token,
  textScale = 1,
  speakerLabel,
  onMenu,
  menuHint,
  onPressImage,
}: {
  text: string;
  attachments?: TurnAttachment[];
  agentId: string;
  baseUrl: string | null;
  token: string | null;
  textScale?: number;
  speakerLabel?: string;
  onMenu: (target: MessageMenuTarget) => void;
  menuHint: string;
  onPressImage: (image: BubbleImage) => void;
}) {
  const images: BubbleImage[] = [];
  const names: string[] = [];
  const authHeaders =
    token !== null && token.length > 0 ? { Authorization: `Bearer ${token}` } : undefined;
  for (const attachment of attachments ?? []) {
    const label = attachment.filename ?? attachment.workspace_path;
    if (attachment.type === 'image') {
      const local = attachment.local_uri;
      if (local) {
        images.push({ uri: local, label });
        continue;
      }
      if (baseUrl) {
        const relative =
          attachment.url ??
          mediaPreviewPath(agentId, attachment.workspace_path, attachment.media_type);
        const path = relative.startsWith('/') ? relative : `/${relative}`;
        images.push({
          uri: `${baseUrl}${path}`,
          headers: authHeaders,
          label,
        });
        continue;
      }
    }
    names.push(label);
  }
  return (
    <UserBubble
      text={text}
      images={images.length > 0 ? images : undefined}
      attachmentNames={names.length > 0 ? names : undefined}
      textScale={textScale}
      speakerLabel={speakerLabel}
      onLongPress={text.trim() ? () => onMenu({ kind: 'user', text }) : undefined}
      longPressHint={menuHint}
      onPressImage={onPressImage}
    />
  );
});

const AssistantTurnItem = memo(function AssistantTurnItem({
  id,
  text,
  files,
  agentId,
  fileAccess,
  onOpenImage,
  streaming,
  mdStyles,
  mdRules,
  onLinkPress,
  process,
  onProcessToggle,
  onViewBrowser,
  citations,
  onOpenCitation,
  labelTool,
  regeneratePrompt,
  onRegenerate,
  speaker,
  expertName,
  onMenu,
  readAloud,
  readAloudPhase,
}: {
  id: string;
  text: string;
  /** Files a delivery tool sent with this reply. */
  files?: ChatFile[];
  agentId: string;
  fileAccess: FileAccess;
  onOpenImage: (image: ViewerImage) => void;
  streaming: boolean;
  mdStyles: Record<string, object>;
  mdRules: MdRules;
  onLinkPress: (url: string) => boolean;
  /** How this answer was produced — shown above it, not after it. */
  process?: { tools: number; thinking: number; steps: ProcessStep[] };
  onProcessToggle?: (expanded: boolean) => void;
  onViewBrowser?: () => void;
  /** Knowledge documents the answer drew on, shown as chips under it. */
  citations?: KnowledgeCitation[];
  onOpenCitation: (citation: KnowledgeCitation) => void;
  labelTool?: (name: string) => string;
  /** The prompt this answer replies to; only the newest answer can re-ask it. */
  regeneratePrompt: Extract<ChatTurn, { kind: 'user' }> | null;
  /** Re-asks a prompt — a stable callback, so memo holds across flushes. */
  onRegenerate: (text: string, attachments?: TurnAttachment[]) => void;
  speaker: string;
  /** Main chat: the expert who produced this answer, shown visibly.
   * Primitive props only — an object literal here breaks memo. */
  expertName?: string | null;
  /** Long press on a finished reply: Copy, Share and, where allowed, Regenerate and Branch. */
  onMenu: (target: MessageMenuTarget) => void;
  /** Starts or stops reading a reply aloud; absent when the server has no TTS. */
  readAloud?: (id: string, markdown: string) => void;
  /** This reply's read-aloud state; null when it is not the one being read. */
  readAloudPhase: ReadAloudPhase | null;
}) {
  const { tokens: t } = useTheme();
  const { t: strings } = useI18n();
  const [copied, setCopied] = useState(false);
  // A citation marker the model echoed is machinery, not prose.
  // Blank edges are not prose: a reply padded with newlines would
  // otherwise inflate it with empty markdown paragraphs.
  const visibleText = stripCitationMarkers(text, streaming).replace(
    /^[\s\uFEFF]+|[\s\uFEFF]+$/g,
    '',
  );
  // Delivered files, plus cards for workspace paths the reply merely
  // names (no delivery tool ran). Mentioned cards wait for the finished
  // reply so a half-streamed path never flashes a broken card.
  const replyFiles = useMemo(
    () =>
      streaming
        ? (files ?? [])
        : mergeChatFiles(files ?? [], chatFilesFromMentionedPaths(agentId, visibleText, files)),
    [agentId, files, streaming, visibleText],
  );

  // Copy the source, not the rendering: pasting it back keeps the markdown.
  const copy = useCallback(() => {
    void copyText(visibleText).then(done => {
      if (!done) {
        return;
      }
      haptics.selection();
      setCopied(true);
    });
  }, [visibleText]);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => setCopied(false), 2400);
    return () => clearTimeout(timer);
  }, [copied]);

  const showActions = !streaming && visibleText.trim().length > 0;
  // A reply that is all code or links has nothing to say aloud.
  const speakable = readAloud !== undefined && showActions && speakableText(visibleText).length > 0;
  const readAloudLabel =
    readAloudPhase === 'loading'
      ? strings.readAloud.preparing
      : readAloudPhase === 'playing'
        ? strings.readAloud.stop
        : strings.readAloud.play;

  const hasContent =
    visibleText.length > 0 ||
    replyFiles.length > 0 ||
    (citations?.length ?? 0) > 0 ||
    (process !== undefined && process.tools + process.thinking > 0);
  // No prose, files, citations or process: draw nothing. An empty
  // placeholder (resumed/settled turn, whitespace-only reply) inside
  // the old bubble read as a long empty bubble on entry, with
  // history pushed above it. Main chat already shows task status;
  // expert threads keep the streaming cursor as their typing sign.
  if (!hasContent && (expertName || !streaming)) {
    return null;
  }

  // Main chat: one Muse-style message stream — the expert reply is
  // plain full-width prose under a small expert-name label (the
  // alpha.71 bubble was removed at the user's request after it kept
  // misbehaving on device); the user bubble sits right and system
  // hints stay centered weak text.
  const body = (
    <>
      {expertName ? (
        <View style={styles.expertLabelRow} testID="main-chat-answer-expert">
          <Text style={[styles.expertLabelText, { color: t.textTertiary }]} numberOfLines={1}>
            {expertName}
          </Text>
        </View>
      ) : null}
      {process ? (
        <ProcessCard
          tools={process.tools}
          thinking={process.thinking}
          steps={process.steps}
          onToggle={onProcessToggle}
          onViewBrowser={onViewBrowser}
          labelTool={labelTool}
        />
      ) : null}
      {/* Not an accessibility element itself: links inside stay reachable, and
          the row below carries the same actions for screen readers. */}
      {text || streaming ? (
        <Pressable
          {...PRESSABLE_PLATFORM_PROPS}
          accessible={false}
          disabled={!showActions}
          // A tap still puts the keyboard away, as on the rest of the transcript.
          onPress={dismissKeyboard}
          onLongPress={() =>
            onMenu({
              kind: 'assistant',
              text: visibleText,
              turnId: id,
              onRegenerate: regeneratePrompt
                ? () => onRegenerate(regeneratePrompt.text, regeneratePrompt.attachments)
                : undefined,
            })
          }
          delayLongPress={350}
          testID="chat-reply-body"
        >
          <Markdown
            style={mdStyles}
            rules={mdRules}
            onLinkPress={onLinkPress}
            markdownit={mdParser}
          >
            {streaming ? `${balanceStreamingMarkdown(visibleText)} ▍` : visibleText}
          </Markdown>
        </Pressable>
      ) : null}
      {citations && citations.length > 0 ? (
        <CitationChips citations={citations} onOpen={onOpenCitation} />
      ) : null}
      <AssistantFiles files={replyFiles} access={fileAccess} onOpenImage={onOpenImage} />
    </>
  );
  return (
    <View style={styles.assistantBlock}>
      <SpeakerLabel label={speaker} header />
      {body}
      {showActions ? (
        <View style={styles.replyActions}>
          <IconButton
            label={copied ? strings.chat.copied : strings.chat.copyReply}
            testID="reply-copy"
            size={36}
            onPress={copy}
          >
            {copied ? (
              <Check size={19} color={t.textTertiary} />
            ) : (
              <Copy size={19} color={t.textTertiary} />
            )}
          </IconButton>
          <IconButton
            label={strings.chat.shareReply}
            testID="reply-share"
            size={36}
            onPress={() => {
              haptics.selection();
              void shareText(text);
            }}
          >
            <Share size={19} color={t.textTertiary} />
          </IconButton>
          {/* Before regenerate, which only the newest reply has, so it never moves. */}
          {speakable ? (
            <IconButton
              label={readAloudLabel}
              testID="reply-read-aloud"
              size={36}
              onPress={() => readAloud(id, visibleText)}
            >
              {readAloudPhase === 'loading' ? (
                <ActivityIndicator size="small" color={t.textTertiary} />
              ) : readAloudPhase === 'playing' ? (
                <Square size={15} color={t.accent} fill={t.accent} />
              ) : (
                <Volume2 size={19} color={t.textTertiary} />
              )}
            </IconButton>
          ) : null}
          {regeneratePrompt ? (
            <IconButton
              label={strings.chat.regenerate}
              testID="reply-regenerate"
              size={36}
              onPress={() => {
                haptics.impact('light');
                onRegenerate(regeneratePrompt.text, regeneratePrompt.attachments);
              }}
            >
              <RefreshCw size={19} color={t.textTertiary} />
            </IconButton>
          ) : null}
        </View>
      ) : null}
    </View>
  );
});

const ErrorTurnItem = memo(function ErrorTurnItem({
  text,
  retryLabel,
  retryText,
  retryAttachments,
  onRetry,
}: {
  text: string;
  retryLabel: string;
  retryText?: string;
  retryAttachments?: TurnAttachment[];
  /** Stable callback, so memo holds across streamed flushes. */
  onRetry: (text: string, attachments?: TurnAttachment[]) => void;
}) {
  const { tokens } = useTheme();
  return (
    <View style={styles.errorCard}>
      <CircleX size={14} strokeWidth={2.5} color={tokens.danger} />
      <Text style={[styles.errorText, { color: tokens.textTertiary }]}>{text}</Text>
      {retryText !== undefined ? (
        <PressableScale
          accessibilityRole="button"
          testID="chat-retry-send"
          onPress={() => onRetry(retryText, retryAttachments)}
          hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
          style={styles.errorAction}
        >
          <Text style={[styles.errorActionLabel, { color: tokens.accent }]}>{retryLabel}</Text>
        </PressableScale>
      ) : null}
    </View>
  );
});

const HitlCard = memo(function HitlCard({
  summary,
  detail,
  actionType,
  questions,
  allowedDecisions,
  actions,
  calls,
  toolLabel,
  sessionTools,
  approveLabel,
  rejectLabel,
  submitLabel,
  onDecide,
  onCardLayout,
}: {
  summary: string;
  detail?: string;
  actionType?: 'question' | 'approval';
  questions?: HitlCardQuestion[];
  allowedDecisions?: HitlDecisionType[];
  actions?: HitlActionSpec[];
  /** Readable tool calls of the pause (localized name, key arguments). */
  calls?: HitlCallView[];
  toolLabel: (name: string) => string;
  /** Tools a chat-wide choice would allow; null hides those choices. */
  sessionTools: string[] | null;
  approveLabel: string;
  rejectLabel: string;
  submitLabel: string;
  onDecide: (answer: HitlAnswer) => void;
  onCardLayout?: () => void;
}) {
  const { tokens } = useTheme();
  const { t: strings } = useI18n();
  const list = questions ?? [];
  const [choices, setChoices] = useState<Record<string, HitlChoice>>({});

  const showQuestionFlow = actionType === 'question' && list.length > 0;

  // Every action request needs a decision of its own — the server checks
  // `len(decisions) == len(action_requests)`. Keep each action's original
  // index so duplicate tool names never share a choice slot.
  const indexedActions = (actions ?? []).map((action, index) => ({ action, index }));
  const decisionRows = indexedActions.filter(
    ({ action }) =>
      action.name !== ASK_USER_TOOL_NAME ||
      action.allowedDecisions.includes('approve') ||
      action.allowedDecisions.includes('reject'),
  );
  const nameCounts = new Map<string, number>();
  for (const { action } of decisionRows) {
    nameCounts.set(action.name, (nameCounts.get(action.name) ?? 0) + 1);
  }
  const requiredDecisionRows = decisionRows.filter(
    ({ action }) => action.name !== ASK_USER_TOOL_NAME,
  );
  const askRows = decisionRows.filter(({ action }) => action.name === ASK_USER_TOOL_NAME);
  const askOverridden = askRows.some(({ index }) => choices[String(index)] !== undefined);

  // A pause with one plain action request is decided in a single tap, as
  // before. Several action requests need one choice each, then a send; the
  // question stepper has its own send.
  const immediateDecision = !showQuestionFlow && decisionRows.length === 1;
  const needsSubmitButton = !showQuestionFlow && decisionRows.length > 1;

  const rowsComplete = requiredDecisionRows.every(
    ({ index }) => choices[String(index)] !== undefined,
  );
  const canSubmit = rowsComplete;

  const clearAskChoices = () => {
    if (askRows.length === 0) {
      return;
    }
    setChoices(prev => {
      let changed = false;
      const next = { ...prev };
      for (const { index } of askRows) {
        const key = String(index);
        if (key in next) {
          delete next[key];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };

  const submit = () => {
    if (!canSubmit) {
      return;
    }
    haptics.impact('light');
    onDecide({ choices });
  };

  const setChoice = (index: number, isAskAction: boolean, choice: HitlChoice) => {
    haptics.impact('light');
    if (immediateDecision) {
      // One action request — the tap is the decision.
      onDecide({ choices: { [String(index)]: choice } });
      return;
    }
    setChoices(prev => {
      const key = String(index);
      const next = { ...prev };
      if (isAskAction && next[key] === choice) {
        delete next[key];
      } else {
        next[key] = choice;
      }
      return next;
    });
  };

  const showApprove = !allowedDecisions || allowedDecisions.includes('approve');
  const showReject = !allowedDecisions || allowedDecisions.includes('reject');
  const plainApproval = !showQuestionFlow && decisionRows.length === 0;
  // Every action is an approvable tool and the server keeps a chat policy:
  // one set of four answers covers the whole pause, as on the dashboard.
  const sessionChoices =
    !showQuestionFlow &&
    sessionTools !== null &&
    sessionTools.length > 0 &&
    indexedActions.length > 0;
  const callFor = (index: number) => calls?.find(call => call.actionIndex === index);
  const legacyCalls = (calls ?? []).filter(call => call.actionIndex === undefined);
  const decideAll = (choice: HitlChoice, session?: HitlSessionChoice) => {
    haptics.impact('light');
    const all: Record<string, HitlChoice> = {};
    for (const { index } of indexedActions) {
      all[String(index)] = choice;
    }
    onDecide({ choices: all, session });
  };

  return (
    <View
      onLayout={onCardLayout}
      style={[
        styles.hitlCard,
        { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
      ]}
    >
      {!showQuestionFlow ? (
        <>
          <Text style={[styles.hitlSummary, { color: tokens.textPrimary }]}>{summary}</Text>
          {detail ? (
            <Text style={[styles.hitlDetail, { color: tokens.textSecondary }]}>{detail}</Text>
          ) : null}
          {plainApproval
            ? legacyCalls.map(call => (
                <HitlCallSummary key={`call-${call.name}`} call={call} toolLabel={toolLabel} />
              ))
            : null}
        </>
      ) : null}

      {sessionChoices ? (
        <>
          {indexedActions.map(({ action, index }) => {
            const call = callFor(index);
            return call ? (
              <HitlCallSummary key={`call-${index}`} call={call} toolLabel={toolLabel} />
            ) : (
              <Text
                key={`call-${index}`}
                style={[styles.hitlDecisionName, { color: tokens.textSecondary }]}
              >
                {toolLabel(action.name)}
              </Text>
            );
          })}
          <HitlSessionChoices
            toolCount={sessionTools.length}
            showReject={indexedActions.every(({ action }) =>
              action.allowedDecisions.includes('reject'),
            )}
            onApprove={() => decideAll('approve')}
            onSession={choice => decideAll('approve', choice)}
            onReject={() => decideAll('reject')}
          />
        </>
      ) : null}

      {decisionRows.length > 0 && !sessionChoices ? (
        <View style={styles.hitlDecisionRows}>
          {decisionRows.map(({ action, index }) => {
            const selected = choices[String(index)];
            const isAskAction = action.name === ASK_USER_TOOL_NAME;
            const duplicateName = (nameCounts.get(action.name) ?? 0) > 1;
            const idPrefix = duplicateName
              ? `hitl-action-${action.name}-${index}`
              : `hitl-action-${action.name}`;
            const rejectSelected = !immediateDecision && selected === 'reject';
            const approveSelected = immediateDecision || selected === 'approve';
            const call = isAskAction ? undefined : callFor(index);
            return (
              <View key={`action-${index}`} style={styles.hitlDecisionRow}>
                {call ? (
                  <HitlCallSummary call={call} toolLabel={toolLabel} />
                ) : (
                  <Text style={[styles.hitlDecisionName, { color: tokens.textSecondary }]}>
                    {toolLabel(action.name)}
                  </Text>
                )}
                <View style={styles.hitlActions}>
                  {action.allowedDecisions.includes('reject') ? (
                    <PressableScale
                      accessibilityRole="button"
                      accessibilityState={
                        immediateDecision ? undefined : { selected: rejectSelected }
                      }
                      testID={`${idPrefix}-reject`}
                      onPress={() => setChoice(index, isAskAction, 'reject')}
                      style={[
                        styles.hitlButton,
                        {
                          backgroundColor: rejectSelected ? tokens.danger : tokens.overlaySubtle,
                          borderColor: rejectSelected ? tokens.danger : tokens.borderSubtle,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.hitlButtonLabel,
                          { color: rejectSelected ? tokens.textInverse : tokens.textPrimary },
                        ]}
                      >
                        {rejectLabel}
                      </Text>
                    </PressableScale>
                  ) : null}
                  {action.allowedDecisions.includes('approve') ? (
                    <PressableScale
                      accessibilityRole="button"
                      accessibilityState={
                        immediateDecision ? undefined : { selected: approveSelected }
                      }
                      testID={`${idPrefix}-approve`}
                      onPress={() => setChoice(index, isAskAction, 'approve')}
                      style={[
                        styles.hitlButton,
                        {
                          backgroundColor: approveSelected ? tokens.accent : tokens.overlaySubtle,
                          borderColor: approveSelected ? tokens.accent : tokens.borderSubtle,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.hitlButtonLabel,
                          { color: approveSelected ? tokens.textInverse : tokens.textPrimary },
                        ]}
                      >
                        {approveLabel}
                      </Text>
                    </PressableScale>
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      ) : null}

      {showQuestionFlow ? (
        <HitlQuestionStepper
          questions={list}
          submitReady={rowsComplete}
          answersRequired={!askOverridden}
          instantSubmit={decisionRows.length === 0}
          onInteract={clearAskChoices}
          onSubmit={message => onDecide({ message: message ?? undefined, choices })}
          onDecideForMe={() =>
            onDecide({
              message: strings.chat.hitlYouDecideMessage,
              display: strings.chat.hitlYouDecide,
              choices,
            })
          }
          onClose={() =>
            onDecide({
              message: strings.chat.hitlCloseMessage,
              display: strings.chat.hitlClosedNote,
              choices: {},
            })
          }
        />
      ) : null}

      {needsSubmitButton && !sessionChoices ? (
        <PressableScale
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSubmit }}
          testID="hitl-submit"
          disabled={!canSubmit}
          dimWhenDisabled={false}
          onPress={submit}
          style={[
            styles.hitlSubmitButton,
            { backgroundColor: canSubmit ? tokens.accent : tokens.overlaySubtle },
          ]}
        >
          <Text
            style={[
              styles.hitlSubmitLabel,
              { color: canSubmit ? tokens.textInverse : tokens.textTertiary },
            ]}
          >
            {submitLabel}
          </Text>
        </PressableScale>
      ) : null}

      {plainApproval ? (
        <View style={styles.hitlActions}>
          {showReject ? (
            <PressableScale
              accessibilityRole="button"
              testID="hitl-reject"
              onPress={() => {
                haptics.impact('light');
                onDecide({ choices: { [HITL_PLAIN_CHOICE_KEY]: 'reject' } });
              }}
              style={[
                styles.hitlButton,
                { backgroundColor: tokens.overlaySubtle, borderColor: tokens.borderSubtle },
              ]}
            >
              <Text style={[styles.hitlButtonLabel, { color: tokens.textPrimary }]}>
                {rejectLabel}
              </Text>
            </PressableScale>
          ) : null}
          {showApprove ? (
            <PressableScale
              accessibilityRole="button"
              testID="hitl-approve"
              onPress={() => {
                haptics.impact('light');
                onDecide({ choices: { [HITL_PLAIN_CHOICE_KEY]: 'approve' } });
              }}
              style={[
                styles.hitlButton,
                { backgroundColor: tokens.accent, borderColor: tokens.accent },
              ]}
            >
              <Text style={[styles.hitlButtonLabel, { color: tokens.textInverse }]}>
                {approveLabel}
              </Text>
            </PressableScale>
          ) : null}
        </View>
      ) : null}
    </View>
  );
});

function turnKey(turn: ChatTurn): string {
  return turn.id;
}

/** Messages carry a time; approval cards and error notices do not. */
function turnTime(turn: ChatTurn): number | undefined {
  return turn.kind === 'user' || turn.kind === 'assistant' ? turn.at : undefined;
}

/** A centred, quiet time caption above a message, as in Messages. */
function TimeSeparator({ label }: { label: string }) {
  const { tokens } = useTheme();
  return (
    <Text
      testID="chat-time-separator"
      style={[styles.timeSeparator, { color: tokens.textTertiary }]}
    >
      {label}
    </Text>
  );
}

function TurnSeparator() {
  return <View style={styles.turnSeparator} />;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safe: { flex: 1, paddingTop: 0 },
  fill: { flex: 1 },
  scroll: { flex: 1 },
  mainChromeOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
    backgroundColor: 'transparent',
  },
  listWrap: {
    flex: 1,
  },
  searchHighlight: {
    borderRadius: 12,
    ...continuousCorners,
    marginHorizontal: -8,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  jumpWrap: {
    position: 'absolute',
    right: layout.screenMargin,
    // Just clear of the composer below it.
    bottom: 12,
  },
  jump: {
    width: 36,
    height: 36,
    borderRadius: 18,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 8,
    elevation: 3,
  },
  content: {
    // flexGrow lets the empty state centre itself in the viewport
    // (Muse-style) instead of hugging the top under the header.
    flexGrow: 1,
    paddingHorizontal: layout.screenMargin,
    paddingTop: 16,
    paddingBottom: 24,
  },
  turnSeparator: { height: 20 },
  timeSeparator: { ...typeScale.caption1, textAlign: 'center', marginBottom: 12 },
  olderHeader: {
    minHeight: layout.hitTarget,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  olderButton: {
    minHeight: layout.hitTarget,
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  olderLabel: { ...typeScale.footnote, fontWeight: '600' },
  routeFeedbackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    alignSelf: 'center',
    marginVertical: 2,
  },
  // alpha.53: plain text action, no pill; hitSlop restores the touch
  // target and a soft tint alone marks the selected verdict.
  routeFeedbackButton: {
    minHeight: 28,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    borderRadius: 8,
    ...continuousCorners,
    paddingHorizontal: 8,
  },
  routeFeedbackText: {
    ...typeScale.caption1,
    fontWeight: '600',
  },
  // Function hint (alpha.53): centered small weak text, no capsule —
  // just a quiet line in the stream; hitSlop keeps it tappable.
  routeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    alignSelf: 'center',
    minHeight: 28,
    paddingHorizontal: 4,
    paddingVertical: 3,
    marginVertical: 2,
    maxWidth: '92%',
  },
  routeText: {
    ...typeScale.caption1,
    flexShrink: 1,
    textAlign: 'center',
  },
  mainEmpty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingHorizontal: 32,
    // Optical centre sits a little above true centre, clear of the composer.
    paddingBottom: 72,
  },
  mainEmptyTitle: { ...typeScale.title2, textAlign: 'center', marginTop: 8 },
  mainEmptyHint: { ...typeScale.subheadline, textAlign: 'center' },
  footer: { gap: 20, marginTop: 20 },
  aiCaption: { ...typeScale.caption2, textAlign: 'center', paddingTop: 2 },
  assistantBlock: {
    alignSelf: 'stretch',
    flexGrow: 0,
    flexShrink: 1,
  },
  expertLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 3,
  },
  expertLabelText: {
    ...typeScale.caption1,
    fontWeight: '500',
    flexShrink: 1,
  },
  // The copy glyph sits on the message's leading edge, pulled left by half its
  // padding so the icon — not the 44pt target — lines up with the prose.
  replyActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 4,
    marginLeft: -8,
  },
  inputWrap: { paddingHorizontal: layout.screenMargin },
  planReady: { paddingBottom: 8 },
  hitlSubmitting: { ...typeScale.footnote, paddingVertical: 6 },
  // System hint (alpha.53): centered small weak text with a tiny icon,
  // no colour block; retry stays a tappable text action.
  errorCard: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 4,
    paddingVertical: 3,
    marginVertical: 2,
    maxWidth: '92%',
  },
  errorText: { ...typeScale.caption1, flexShrink: 1, textAlign: 'center' },
  errorRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  reconnectBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 8,
    paddingVertical: 6,
    paddingLeft: 14,
    paddingRight: 6,
    borderRadius: radius.pill,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
  },
  reconnectText: { ...typeScale.headline, flex: 1 },
  errorAction: {
    minHeight: 28,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorActionLabel: { ...typeScale.caption1, fontWeight: '700' },
  hitlCard: {
    alignSelf: 'stretch',
    gap: 12,
    padding: 14,
    borderRadius: radius.card,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
  },
  hitlSummary: { ...typeScale.reading },
  hitlDetail: { ...typeScale.footnote },
  hitlSubmitButton: {
    alignSelf: 'flex-end',
    minHeight: layout.hitTarget,
    paddingHorizontal: 20,
    borderRadius: radius.pill,
    ...continuousCorners,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hitlSubmitLabel: { ...typeScale.headline },
  hitlDecisionRows: { gap: 10 },
  hitlDecisionRow: { gap: 8 },
  hitlDecisionName: { ...typeScale.footnote },
  hitlActions: { flexDirection: 'row', gap: 10, justifyContent: 'flex-end' },
  hitlButton: {
    minHeight: layout.hitTarget,
    paddingHorizontal: 16,
    borderRadius: radius.pill,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hitlButtonLabel: { ...typeScale.headline },
});
