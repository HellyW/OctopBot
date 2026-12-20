/**
 * Pure chat-turn fold: history, live frames, send/stop/HITL busy state.
 * The screen owns timers, sockets, and HTTP; this module owns transcript truth.
 */

import type { HitlRequest, ServerFrame, TurnAttachment } from '../api/types';

import { mergeChatFiles, type ChatFile } from './chat-files';
import { hitlCallViews, isMachineHitlDescription, type HitlCallView } from './hitl-view';
import {
  applyProcessFrame,
  emptyProcessCounts,
  type CountableFrame,
  type ProcessCountState,
} from './process-counts';
import {
  appendReasoning,
  appendToolCall,
  applyToolResult,
  settleRunningTools,
  type ProcessStep,
  type TurnProcess,
} from './process-steps';
import { toolResultsFromFrame } from './tool-results';
import {
  citationsFromToolResultFrame,
  mergeCitations,
  type KnowledgeCitation,
} from './knowledge-citations';

/** A specialist the router suggests creating; creation needs a user tap. */
export interface SuggestedExpert {
  name: string;
  description: string;
  rolePrompt: string;
}

export type { KnowledgeCitation, TurnProcess, HitlCallView };

/** Decisions the resume endpoint accepts (`_DECISION_TYPES` on the server). */
export type HitlDecisionType = 'approve' | 'reject' | 'respond' | 'edit';

export interface HitlCardOption {
  label: string;
  description?: string;
}

/** One question of the interactive card.
 *
 * `multiSelect` mirrors the server field `multi_select`; `options` is empty
 * for an open-ended question that expects free text. */
export interface HitlCardQuestion {
  question: string;
  header?: string;
  options?: HitlCardOption[];
  multiSelect: boolean;
}

/** One action request of the pause.
 *
 * The server requires exactly one decision per action request
 * (`len(decisions) == len(action_requests)`), so the card has to know every
 * action it must answer — not just the question. */
export interface HitlActionSpec {
  name: string;
  allowedDecisions: HitlDecisionType[];
}

export type ChatTurn =
  | {
      kind: 'user';
      id: string;
      /** Main-chat exchange this turn belongs to (return-trip dedupe). */
      entryId?: string;
      text: string;
      attachments?: TurnAttachment[];
      /** Committed into the running turn; withdrawable until the server drains it. */
      steerPending?: boolean;
      /** Unix ms when the turn was recorded (time separators). */
      at?: number;
    }
  | {
      kind: 'assistant';
      id: string;
      entryId?: string;
      /** Main chat: expert that produced this answer (parallel tasks). */
      agentName?: string;
      text: string;
      process?: TurnProcess;
      /** Files the assistant sent with this answer, drawn under the text. */
      files?: ChatFile[];
      /** Unix ms when the turn was recorded (time separators). */
      at?: number;
      /** Server message id; only history rows carry one. */
      messageId?: string;
      /** A history row that also called tools: a step of its turn, not the answer. */
      intermediate?: boolean;
      /** Knowledge documents the answer's searches drew on. */
      citations?: KnowledgeCitation[];
    }
  | {
      /** Main-chat routing notice: which expert/conversation took the message. */
      kind: 'route';
      id: string;
      entryId?: string;
      agentId: string;
      agentName: string;
      iconName?: string | null;
      iconUrl?: string | null;
      color?: string | null;
      threadId: string;
      threadTitle: string;
      /** True when an existing conversation was reused, false for a new one. */
      reused: boolean;
      suggestedExpert?: SuggestedExpert | null;
      correction?: boolean;
      /** Why this expert/conversation was chosen (route chip suffix). */
      routeReason?: string | null;
      at?: number;
    }
  | {
      kind: 'error';
      id: string;
      entryId?: string;
      text: string;
      retryText?: string;
      retryAttachments?: TurnAttachment[];
      at?: number;
    }
  | {
      kind: 'hitl';
      id: string;
      pendingId: string;
      summary: string;
      detail?: string;
      actionType?: 'question' | 'approval';
      questions?: HitlCardQuestion[];
      allowedDecisions?: HitlDecisionType[];
      actions?: HitlActionSpec[];
      /** Tool calls of the pause, readable form (see `hitl-view`). */
      calls?: HitlCallView[];
      process?: TurnProcess;
    };

export interface HitlPending {
  pendingId: string;
  summary: string;
  detail?: string;
  /** Set when the pause is a device-tool approval, not server HITL. */
  deviceCall?: { callId: string; name: string; input: unknown };
  actionType?: 'question' | 'approval';
  questions?: HitlCardQuestion[];
  allowedDecisions?: HitlDecisionType[];
  /** One entry per action request — one decision each is sent on resume. */
  actions?: HitlActionSpec[];
  /** Tool calls of the pause, readable form (see `hitl-view`). */
  calls?: HitlCallView[];
  process?: TurnProcess;
}

export interface ChatTurnState {
  threadId: string | null;
  turns: ChatTurn[];
  /** True while tokens are flowing or a turn is active. */
  streaming: boolean;
  /** A reply is running, a stop is unconfirmed, or an approval is open. */
  busy: boolean;
  hitl: HitlPending | null;
  process: ProcessCountState;
  /** Reasoning / tool trace of the turn on screen, for the expandable card. */
  trace: ProcessStep[];
  /** Knowledge citations collected from the current turn's tool results. */
  citations: KnowledgeCitation[];
  stopRequested: boolean;
  /** Monotonic id seed for local turn keys. */
  idSeq: number;
  /** Id of the optimistic user turn added by `hitlDecide`, if any. */
  optimisticUserId?: string | null;
  /** Id of the error turn added by a recoverable `hitlFailed`, cleared on retry. */
  hitlErrorId?: string | null;
  /**
   * A reply that was already running when history loaded. The server stores a
   * turn's rows only once it finishes, so history lacks its prompt: live
   * frames stream into the empty placeholder `turnId` instead of the previous
   * answer, and `ended` asks the screen to read the newest history page again.
   */
  resumed?: { turnId: string; ended: boolean } | null;
}

export type ChatTurnAction =
  | { type: 'reset' }
  | { type: 'threadReady'; threadId: string }
  | {
      type: 'historyLoaded';
      threadId: string;
      turns: ChatTurn[];
      /** The open pause the history reported; its card is appended to the transcript. */
      hitl?: HitlPending | null;
      process?: ProcessCountState;
      /** Precomputed trace from the replayed messages; derived when omitted. */
      trace?: ProcessStep[];
      /** The server is still streaming a turn: show it as replying until a terminal frame. */
      turnActive?: boolean;
    }
  | {
      /** The transcript rebuilt from every history row read, after an older page. */
      type: 'olderHistoryLoaded';
      threadId: string;
      turns: ChatTurn[];
    }
  | {
      type: 'userSend';
      entryId?: string;
      text: string;
      attachments?: TurnAttachment[];
      /** Epoch ms stamped on the new turn (the reducer stays clock-free). */
      at?: number;
    }
  | {
      /** A steer into the running turn. Does not reset the answer in progress. */
      type: 'steerInserted';
      clientPendingId: string;
      text: string;
      attachments?: TurnAttachment[];
    }
  /** Idle commit, or a new turn: the row stays, the withdraw control goes. */
  | { type: 'steerReleased' }
  | { type: 'steerDropped'; clientPendingIds: string[] }
  | {
      type: 'steerSettled';
      text: string;
      messageId?: string;
      attachments?: TurnAttachment[];
    }
  | {
      type: 'sendFailed';
      entryId?: string;
      retryText: string;
      message: string;
      retryAttachments?: TurnAttachment[];
      /** Other parallel main-chat tasks still run: keep busy/streaming. */
      stillBusy?: boolean;
    }
  | {
      /** Streamed delta of one routed main-chat task, into its own bubble. */
      type: 'routedToken';
      entryId: string;
      agentName: string;
      delta: string;
      at?: number;
    }
  | {
      /** One routed task settled; busy clears only when none remain. */
      type: 'routedSettled';
      entryId: string;
      stillBusy: boolean;
    }
  | { type: 'clearRetry'; retryText: string }
  | {
      /** Main chat assigned the message; the reply streams in after this row. */
      type: 'routeNotice';
      entryId?: string;
      agentId: string;
      agentName: string;
      iconName?: string | null;
      iconUrl?: string | null;
      color?: string | null;
      threadId: string;
      threadTitle: string;
      reused: boolean;
      suggestedExpert?: SuggestedExpert | null;
      /** This message corrected the previous one and stayed in its thread. */
      correction?: boolean;
      routeReason?: string | null;
      at?: number;
    }
  | { type: 'stopRequested' }
  | { type: 'stopTimedOut'; message: string }
  | { type: 'flushTokens'; delta: string; at?: number }
  | {
      type: 'frame';
      frame: ServerFrame;
      defaults: { hitlTitle: string; sendFailed: string; hitlQuestionTitle?: string };
      at?: number;
      /** Client time the frame arrived (ms) — times tool calls. */
      receivedAt?: number;
    }
  | {
      /** A file from a live `attachment` frame, already parsed by the screen. */
      type: 'fileReceived';
      file: ChatFile;
      threadId?: string;
    }
  | { type: 'hitlDecide'; userMessage?: string; at?: number }
  | { type: 'hitlFailed'; message: string; restore?: HitlPending | null }
  | {
      type: 'deviceToolCall';
      callId: string;
      name: string;
      input: unknown;
      summary: string;
      detail?: string;
    };

export function initialChatTurnState(seed?: Partial<ChatTurnState>): ChatTurnState {
  return {
    threadId: seed?.threadId ?? null,
    turns: seed?.turns ?? [],
    streaming: seed?.streaming ?? false,
    busy: seed?.busy ?? false,
    hitl: null,
    process: emptyProcessCounts(),
    trace: [],
    citations: [],
    stopRequested: false,
    idSeq: 0,
    optimisticUserId: null,
    hitlErrorId: null,
    resumed: null,
  };
}

function nextId(state: ChatTurnState, prefix: string): { id: string; idSeq: number } {
  const idSeq = state.idSeq + 1;
  return { id: `${prefix}-${idSeq}`, idSeq };
}

function frameThreadId(frame: ServerFrame): string | undefined {
  if (typeof frame !== 'object' || frame === null) {
    return undefined;
  }
  const value = (frame as { thread_id?: unknown }).thread_id;
  return typeof value === 'string' ? value : undefined;
}

/**
 * Frames that clear `stopRequested` in the reducer. The stop watchdog in
 * the thread screen disarms on the same predicate — one source of truth,
 * so the two cannot drift.
 */
export function endsStopWait(frame: ServerFrame): boolean {
  switch (frame.type) {
    case 'turn.started':
    case 'turn.resumed':
    case 'turn.ended':
    case 'done':
    case 'error':
    case 'hitl_required':
      return true;
    case 'turn_status':
      return (frame as { active?: unknown }).active !== true;
    default:
      return false;
  }
}

function isCountable(frame: ServerFrame): CountableFrame | null {
  switch (frame.type) {
    case 'reasoning':
    case 'token':
    case 'tool_result':
    case 'turn.started':
    case 'turn.ended':
    case 'done':
      return { type: frame.type };
    case 'tool_call_chunk': {
      const index = (frame as { index?: unknown }).index;
      return typeof index === 'number' ? { type: 'tool_call_chunk', index } : null;
    }
    default:
      return null;
  }
}

function buildTurnProcess(
  trace: ProcessStep[],
  counts: ProcessCountState,
): TurnProcess | undefined {
  const tools =
    trace.length > 0
      ? trace.reduce((total, step) => total + (step.kind === 'tool' ? 1 : 0), 0)
      : counts.tools;
  const thinking =
    trace.length > 0
      ? trace.reduce((total, step) => total + (step.kind === 'thinking' ? 1 : 0), 0)
      : counts.thinking;
  if (tools + thinking === 0) {
    return undefined;
  }
  return { tools, thinking, steps: trace };
}

function attachProcessToLastAssistant(
  turns: ChatTurn[],
  process: TurnProcess | undefined,
): ChatTurn[] {
  if (!process || turns.length === 0) {
    return turns;
  }
  const last = turns[turns.length - 1];
  if (last.kind !== 'assistant') {
    return turns;
  }
  const copy = turns.slice();
  copy[copy.length - 1] = { ...last, process };
  return copy;
}

/**
 * Add the current turn's citations to the answer on screen, if the last row
 * is one. A new answer row picks them up from state when it is created.
 */
function attachCitationsToLastAssistant(
  turns: ChatTurn[],
  incoming: KnowledgeCitation[],
): ChatTurn[] {
  const last = turns[turns.length - 1];
  if (last?.kind !== 'assistant') {
    return turns;
  }
  const citations = mergeCitations(last.citations ?? [], incoming);
  if (citations === last.citations) {
    return turns;
  }
  const copy = turns.slice();
  copy[copy.length - 1] = { ...last, citations };
  return copy;
}

function appendAssistant(
  turns: ChatTurn[],
  idSeq: number,
  delta: string,
  process?: TurnProcess,
  at?: number,
  citations?: KnowledgeCitation[],
): {
  turns: ChatTurn[];
  idSeq: number;
} {
  const last = turns[turns.length - 1];
  if (last?.kind !== 'assistant') {
    const next = nextId({ idSeq } as ChatTurnState, 'a');
    const turn: ChatTurn = {
      kind: 'assistant',
      id: next.id,
      text: delta,
      process,
      at,
      ...(citations && citations.length > 0 ? { citations } : {}),
    };
    return { turns: [...turns, turn], idSeq: next.idSeq };
  }
  const copy = turns.slice();
  copy[copy.length - 1] = { ...last, text: last.text + delta, process: process ?? last.process };
  return { turns: copy, idSeq };
}

/**
 * The turn is over: calls still marked running will get no result. Done
 * before anything is appended, so the answer that owns the trace is still
 * the last row.
 */
function settleTrace(state: ChatTurnState): ChatTurnState {
  const trace = settleRunningTools(state.trace);
  if (trace === state.trace) {
    return state;
  }
  return {
    ...state,
    trace,
    turns: attachProcessToLastAssistant(state.turns, buildTurnProcess(trace, state.process)),
  };
}

function clearBusy(state: ChatTurnState): ChatTurnState {
  return {
    ...state,
    streaming: false,
    busy: state.hitl !== null,
    stopRequested: false,
    optimisticUserId: null,
  };
}

/** The resumed reply finished: its rows are in history now. */
function endResumed(state: ChatTurnState): ChatTurnState {
  return state.resumed && !state.resumed.ended
    ? { ...state, resumed: { ...state.resumed, ended: true } }
    : state;
}

/** Card headline: the pause's own prose when it has some, else the title. */
function hitlSummary(request: HitlRequest, fallback: string): string {
  for (const candidate of [request.message, request.description]) {
    if (typeof candidate === 'string' && candidate.trim() && !isMachineHitlDescription(candidate)) {
      return candidate.trim();
    }
  }
  return fallback;
}

const ASK_USER_TOOL_NAME = 'ask_user_question';

/** Decision types the resume endpoint accepts (`_DECISION_TYPES` server-side). */
const KNOWN_DECISIONS: readonly string[] = ['approve', 'reject', 'respond', 'edit'];

/**
 * Parse the `questions` payload of an `ask_user_question` action request.
 *
 * The model sometimes emits `questions` as a JSON string instead of an array;
 * the server tolerates that (`extract_questions` re-parses it), so the client
 * does too instead of degrading to an option-less card.
 */
function parseQuestionsPayload(raw: unknown): HitlCardQuestion[] {
  let list: unknown = raw;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) {
    return [];
  }
  const questions: HitlCardQuestion[] = [];
  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null) {
      continue;
    }
    const obj = entry as Record<string, unknown>;
    const question = typeof obj.question === 'string' ? obj.question.trim() : '';
    if (!question) {
      continue;
    }
    const header =
      typeof obj.header === 'string' && obj.header.trim() ? obj.header.trim() : undefined;
    const options: HitlCardOption[] = [];
    if (Array.isArray(obj.options)) {
      for (const opt of obj.options) {
        if (typeof opt === 'string') {
          const label = opt.trim();
          if (label) {
            options.push({ label });
          }
          continue;
        }
        if (typeof opt !== 'object' || opt === null) {
          continue;
        }
        const optObj = opt as Record<string, unknown>;
        const label = typeof optObj.label === 'string' ? optObj.label.trim() : '';
        if (!label) {
          continue;
        }
        const description =
          typeof optObj.description === 'string' && optObj.description.trim()
            ? optObj.description
            : undefined;
        options.push({ label, description });
      }
    }
    questions.push({
      question,
      header,
      options: options.length > 0 ? options : undefined,
      multiSelect: obj.multi_select === true,
    });
  }
  return questions;
}

/**
 * Turn a HITL request into what the card needs to render and answer it.
 *
 * `actions` keeps one entry per action request: the server checks
 * `len(decisions) == len(action_requests)`, so a pause that carries both a
 * tool call and a question needs one decision for each.
 */
export function parseHitlRequest(
  request: HitlRequest,
  fallbackTitle: string,
  questionFallbackTitle: string = fallbackTitle,
): {
  summary: string;
  actionType: 'question' | 'approval';
  questions?: HitlCardQuestion[];
  allowedDecisions: HitlDecisionType[];
  actions: HitlActionSpec[];
  calls: HitlCallView[];
} {
  const actionRequests = Array.isArray(request.action_requests) ? request.action_requests : [];
  const reviewConfigs = Array.isArray(request.review_configs) ? request.review_configs : [];

  const findAllowed = (actionName: string): HitlDecisionType[] => {
    const config = reviewConfigs.find(c => c && c.action_name === actionName);
    const raw = config?.allowed_decisions;
    if (Array.isArray(raw)) {
      const filtered = raw.filter(
        (d): d is HitlDecisionType => typeof d === 'string' && KNOWN_DECISIONS.includes(d),
      );
      if (filtered.length > 0) {
        return filtered;
      }
    }
    return [];
  };

  const actions: HitlActionSpec[] = actionRequests.map(req => {
    const name = typeof req?.name === 'string' ? req.name : '';
    const allowed = findAllowed(name);
    const fallback: HitlDecisionType[] =
      name === ASK_USER_TOOL_NAME ? ['respond'] : ['approve', 'reject'];
    return { name, allowedDecisions: allowed.length > 0 ? allowed : fallback };
  });
  const calls = hitlCallViews(request);

  // Questions may ride on any number of ask actions — merge them in order.
  const questions: HitlCardQuestion[] = [];
  for (const req of actionRequests) {
    if (req?.name !== ASK_USER_TOOL_NAME) {
      continue;
    }
    const args = req.args as { questions?: unknown } | null | undefined;
    questions.push(...parseQuestionsPayload(args?.questions));
  }

  if (questions.length > 0) {
    const askDecisions = actions
      .filter(a => a.name === ASK_USER_TOOL_NAME)
      .flatMap(a => a.allowedDecisions);
    const allowedDecisions = Array.from(
      new Set<HitlDecisionType>(askDecisions.length > 0 ? askDecisions : ['respond']),
    );
    return {
      summary: questions[0].question || questionFallbackTitle,
      actionType: 'question',
      questions,
      allowedDecisions,
      actions,
      calls,
    };
  }

  // No parseable question — fall back to a plain approval card. An ask action
  // without a readable question cannot be answered with `respond`, so it gets
  // the ordinary approve/reject pair instead of an unusable `respond` button.
  for (const action of actions) {
    if (action.name === ASK_USER_TOOL_NAME && action.allowedDecisions.includes('respond')) {
      action.allowedDecisions = ['approve', 'reject'];
    }
  }
  const summary = hitlSummary(request, fallbackTitle);
  const allowedDecisions =
    actions.length > 0
      ? actions[0].allowedDecisions
      : (['approve', 'reject'] as HitlDecisionType[]);
  return { summary, actionType: 'approval', allowedDecisions, actions, calls };
}

function turnDedupeKey(turn: ChatTurn): string {
  // Prefer stable ids; fall back to kind+text for history rows without live ids.
  return `id:${turn.id}`;
}

function turnContentKey(turn: ChatTurn): string {
  if (turn.kind === 'hitl') {
    return `hitl:${turn.pendingId}`;
  }
  if (turn.kind === 'route') {
    return `route:${turn.agentId}:${turn.threadId}:${turn.at ?? ''}`;
  }
  if (turn.kind === 'user') {
    const files = (turn.attachments ?? []).map(a => a.workspace_path).join(',');
    return `user:${turn.text}:${files}`;
  }
  if (turn.kind === 'assistant' && !turn.text && turn.files && turn.files.length > 0) {
    // A file-only answer: names match across live frames and history, keys
    // (preview URL vs workspace path) may not.
    return `assistant::${turn.files.map(f => f.name).join(',')}`;
  }
  return `${turn.kind}:${turn.text}`;
}

/** Merge history snapshot with any live turns already present for the same thread. */
export function mergeHistoryTurns(existing: ChatTurn[], history: ChatTurn[]): ChatTurn[] {
  if (existing.length === 0) {
    return history;
  }
  const seenIds = new Set(history.map(turnDedupeKey));
  const seenContent = new Set(history.map(turnContentKey));
  // Main-chat return trip: live turns and snapshot-entry turns describe
  // the same exchange under different turn ids. The entry id is the
  // reconciliation key — a live user/route/error turn whose entry the
  // snapshot already renders must not appear twice, and a live partial
  // answer that is a prefix of the recorded answer is the same answer.
  const entryKinds = new Set(
    history.flatMap(t => ('entryId' in t && t.entryId ? [`${t.entryId}:${t.kind}`] : [])),
  );
  const recordedAnswers = history.filter(t => t.kind === 'assistant');
  const extras = existing.filter(t => {
    if (seenIds.has(turnDedupeKey(t))) return false;
    // Fork extension (alpha.31, swallow fix): a live turn carrying an
    // entryId is identity-keyed. Content dedupe must not drop it just
    // because an earlier exchange had the same text ("继续" twice, a
    // repeated question) — that silently swallowed the just-sent
    // bubble on the next historyLoaded. Only the entry-kind check
    // below may reconcile it away.
    const hasEntryId = 'entryId' in t && Boolean(t.entryId);
    if (!hasEntryId && seenContent.has(turnContentKey(t))) return false;
    if (hasEntryId && entryKinds.has(`${t.entryId}:${t.kind}`)) return false;
    if (
      t.kind === 'assistant' &&
      t.text &&
      recordedAnswers.some(
        row =>
          row.kind === 'assistant' &&
          row.text.length >= t.text.length &&
          row.text.startsWith(t.text),
      )
    ) {
      return false;
    }
    return true;
  });
  if (extras.length === 0) {
    return history;
  }
  return [...withoutFilesLiveAlreadyShows(history, existing, extras), ...extras];
}

function lastWhere<T>(items: readonly T[], pred: (item: T) => boolean): T | undefined {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (pred(items[i])) {
      return items[i];
    }
  }
  return undefined;
}

function lastIndexWhere<T>(items: readonly T[], pred: (item: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (pred(items[i])) {
      return i;
    }
  }
  return -1;
}

/**
 * A reload mid-turn finds the delivery tool's row stored but not the answer,
 * so history ends in a file-only answer while the live answer (text + the
 * same file) is kept as an extra. Drop that history answer from the current
 * exchange when the live answer already shows every one of its files.
 */
function withoutFilesLiveAlreadyShows(
  history: ChatTurn[],
  existing: ChatTurn[],
  extras: ChatTurn[],
): ChatTurn[] {
  const live = lastWhere(existing, t => t.kind === 'assistant');
  if (live?.kind !== 'assistant' || !live.files?.length || !extras.includes(live)) {
    return history;
  }
  const liveFiles = live.files;
  const shown = (file: ChatFile) =>
    liveFiles.some(f => f.key === file.key || (file.name !== '' && f.name === file.name));
  const exchangeStart = lastIndexWhere(history, t => t.kind === 'user') + 1;
  const kept = history.filter(
    (t, i) =>
      i < exchangeStart ||
      t.kind !== 'assistant' ||
      t.text !== '' ||
      !t.files?.length ||
      !t.files.every(shown),
  );
  return kept.length === history.length ? history : kept;
}

export function reduceChatTurn(state: ChatTurnState, action: ChatTurnAction): ChatTurnState {
  switch (action.type) {
    case 'reset':
      return initialChatTurnState();

    case 'threadReady':
      if (state.threadId === action.threadId) {
        return state;
      }
      return { ...state, threadId: action.threadId };

    case 'olderHistoryLoaded': {
      // The screen rebuilds the transcript from every history row read; keep
      // live-only turns that are not already represented in that rebuild.
      if (state.threadId !== action.threadId) {
        return state;
      }
      return {
        ...state,
        turns: mergeHistoryTurns(state.turns, action.turns),
      };
    }
    case 'historyLoaded': {
      if (state.threadId && state.threadId !== action.threadId) {
        // Stale history for a previous thread — ignore.
        return state;
      }
      const sameThread = state.threadId === action.threadId;
      // A resumed reply still running keeps its placeholder and what streamed
      // into it; once it finished, history carries its prompt and answer.
      const keepResumed =
        sameThread && state.resumed != null && !state.resumed.ended && action.turnActive === true;
      const resumedId = sameThread && !keepResumed ? state.resumed?.turnId : undefined;
      let turns = mergeHistoryTurns(
        sameThread ? state.turns.filter(t => t.id !== resumedId) : [],
        action.turns,
      );
      let process = action.process ?? emptyProcessCounts();
      let trace = action.trace ?? state.trace;
      const hitl = action.hitl === undefined ? state.hitl : action.hitl;
      let idSeq = state.idSeq;
      // A pause reported by history gets the same card a live `hitl_required`
      // would have drawn, so the reopened thread can still be answered.
      if (
        action.hitl &&
        !turns.some(t => t.kind === 'hitl' && t.pendingId === action.hitl?.pendingId)
      ) {
        const next = nextId(state, 'h');
        idSeq = next.idSeq;
        turns = [
          ...turns.filter(t => t.kind !== 'hitl'),
          {
            kind: 'hitl',
            id: next.id,
            pendingId: action.hitl.pendingId,
            summary: action.hitl.summary,
            detail: action.hitl.detail,
            actionType: action.hitl.actionType,
            questions: action.hitl.questions,
            allowedDecisions: action.hitl.allowedDecisions,
            actions: action.hitl.actions,
            process: action.hitl.process,
          },
        ];
      }
      // Preserve an in-flight live turn; history must not unlock the composer mid-stream.
      const liveBusy = state.streaming || state.stopRequested || state.busy;
      // A turn still running server-side reads as replying from the first
      // frame; the subscribe reply (`turn_status`) confirms or clears it.
      const remoteStreaming = action.turnActive === true && hitl === null;
      let resumed = keepResumed ? state.resumed : null;
      if (remoteStreaming && !liveBusy && !keepResumed) {
        // History ends at the previous answer; without a boundary the running
        // reply's tokens would be appended to it. Its own trace starts empty.
        const next = nextId({ idSeq } as ChatTurnState, 'a');
        idSeq = next.idSeq;
        turns = [...turns, { kind: 'assistant', id: next.id, text: '' }];
        resumed = { turnId: next.id, ended: false };
        process = emptyProcessCounts();
        trace = [];
      } else if (keepResumed) {
        process = state.process;
        trace = state.trace;
      }
      return {
        ...state,
        idSeq,
        threadId: action.threadId,
        turns,
        hitl,
        process,
        trace,
        resumed,
        // History rows carry their own citations; only a live turn keeps
        // collecting into the running list.
        citations: liveBusy ? state.citations : [],
        streaming: liveBusy ? state.streaming || remoteStreaming : remoteStreaming,
        busy: liveBusy || remoteStreaming || hitl !== null,
        stopRequested: liveBusy ? state.stopRequested : false,
      };
    }

    case 'routeNotice': {
      const { id, idSeq } = nextId(state, 'r');
      return {
        ...state,
        idSeq,
        busy: true,
        streaming: true,
        turns: [
          ...state.turns,
          {
            kind: 'route',
            id,
            entryId: action.entryId,
            agentId: action.agentId,
            agentName: action.agentName,
            iconName: action.iconName ?? null,
            iconUrl: action.iconUrl ?? null,
            color: action.color ?? null,
            threadId: action.threadId,
            threadTitle: action.threadTitle,
            reused: action.reused,
            suggestedExpert: action.suggestedExpert ?? null,
            correction: action.correction === true,
            routeReason: action.routeReason ?? null,
            at: action.at,
          },
        ],
      };
    }

    case 'steerInserted': {
      const id = `steer:${action.clientPendingId}`;
      if (state.turns.some(turn => turn.id === id)) {
        return state;
      }
      return {
        ...state,
        turns: [
          ...state.turns,
          {
            kind: 'user',
            id,
            text: action.text,
            attachments: action.attachments,
            steerPending: true,
          },
        ],
      };
    }

    case 'steerReleased': {
      let changed = false;
      const turns = state.turns.map(turn => {
        if (turn.kind === 'user' && turn.steerPending) {
          changed = true;
          return { ...turn, steerPending: false };
        }
        return turn;
      });
      return changed ? { ...state, turns } : state;
    }

    case 'steerDropped': {
      const ids = new Set(action.clientPendingIds.map(id => `steer:${id}`));
      const turns = state.turns.filter(turn => !(turn.kind === 'user' && ids.has(turn.id)));
      return turns.length === state.turns.length ? state : { ...state, turns };
    }

    case 'steerSettled': {
      const kept = state.turns.filter(
        turn => !(turn.kind === 'user' && turn.id.startsWith('steer:')),
      );
      const text = action.text.trim();
      const attachments =
        action.attachments && action.attachments.length > 0 ? action.attachments : undefined;
      if (!text && !attachments) {
        return kept.length === state.turns.length ? state : { ...state, turns: kept };
      }
      if (action.messageId && kept.some(turn => turn.id === action.messageId)) {
        return kept.length === state.turns.length ? state : { ...state, turns: kept };
      }
      const minted = action.messageId ? null : nextId(state, 'u');
      return {
        ...state,
        idSeq: minted?.idSeq ?? state.idSeq,
        turns: [
          ...kept,
          {
            kind: 'user',
            id: action.messageId ?? minted?.id ?? 'u-steer',
            text,
            attachments,
          },
        ],
      };
    }

    case 'userSend': {
      const { id, idSeq } = nextId(state, 'u');
      return {
        ...state,
        idSeq,
        turns: [
          ...state.turns,
          {
            kind: 'user',
            id,
            entryId: action.entryId,
            text: action.text,
            attachments: action.attachments,
            at: action.at,
          },
        ],
        streaming: true,
        busy: true,
        // Parallel main-chat tasks: a new send must not erase another
        // task's open approval card.
        hitl: action.entryId ? state.hitl : null,
        optimisticUserId: null,
        hitlErrorId: null,
        // Each send starts a fresh trace and process count; prior turns keep theirs.
        process: state.busy && action.entryId ? state.process : emptyProcessCounts(),
        trace: state.busy && action.entryId ? state.trace : [],
        citations: state.busy && action.entryId ? state.citations : [],
        stopRequested: false,
      };
    }

    case 'sendFailed': {
      const { id, idSeq } = nextId(state, 'e');
      const withError: ChatTurnState = {
        ...state,
        idSeq,
        turns: [
          ...state.turns,
          {
            kind: 'error',
            id,
            entryId: action.entryId,
            text: action.message,
            retryText: action.retryText,
            retryAttachments: action.retryAttachments,
          },
        ],
      };
      // One parallel task failing must not mark the others idle.
      return action.stillBusy
        ? { ...withError, busy: true, streaming: true, stopRequested: false }
        : clearBusy(withError);
    }

    case 'routedToken': {
      if (!action.delta) return state;
      const index = state.turns.findIndex(
        turn => turn.kind === 'assistant' && turn.entryId === action.entryId,
      );
      if (index >= 0) {
        const turns = state.turns.slice();
        const existing = turns[index];
        if (existing.kind === 'assistant') {
          turns[index] = { ...existing, text: existing.text + action.delta };
        }
        return { ...state, turns, busy: true, streaming: true };
      }
      // First delta opens this task's bubble at the current end of the
      // transcript: answers surface in the order experts produce them,
      // each labelled with its expert.
      return {
        ...state,
        busy: true,
        streaming: true,
        turns: [
          ...state.turns,
          {
            kind: 'assistant',
            id: `${action.entryId}-a`,
            entryId: action.entryId,
            agentName: action.agentName,
            text: action.delta,
            at: action.at,
          },
        ],
      };
    }

    case 'routedSettled': {
      if (action.stillBusy) {
        return { ...state, busy: true, streaming: true };
      }
      return clearBusy(state);
    }

    case 'clearRetry':
      return {
        ...state,
        turns: state.turns.filter(t => !(t.kind === 'error' && t.retryText === action.retryText)),
      };

    case 'stopRequested':
      return { ...state, stopRequested: true, busy: true };

    case 'stopTimedOut': {
      const { id, idSeq } = nextId(state, 'e');
      return clearBusy({
        ...state,
        idSeq,
        turns: [...state.turns, { kind: 'error', id, text: action.message }],
      });
    }

    case 'flushTokens': {
      if (!action.delta) {
        return state;
      }
      // Painted text ends any reasoning stretch, as the token frame did
      // before coalescing moved the paint onto this action.
      const process = applyProcessFrame(state.process, { type: 'token' });
      const appended = appendAssistant(
        state.turns,
        state.idSeq,
        action.delta,
        buildTurnProcess(state.trace, process),
        action.at,
        state.citations,
      );
      return {
        ...state,
        process,
        turns: appended.turns,
        idSeq: appended.idSeq,
        streaming: true,
        busy: true,
      };
    }

    case 'fileReceived': {
      if (action.threadId && state.threadId && action.threadId !== state.threadId) {
        return state;
      }
      const last = state.turns[state.turns.length - 1];
      if (last?.kind === 'assistant') {
        const files = mergeChatFiles(last.files ?? [], [action.file]);
        if (files.length === (last.files?.length ?? 0)) {
          return state;
        }
        const turns = state.turns.slice();
        turns[turns.length - 1] = { ...last, files };
        return { ...state, turns };
      }
      // The file can land before any text: it opens the answer, and the
      // tokens that follow flush into the same turn.
      const { id, idSeq } = nextId(state, 'a');
      return {
        ...state,
        idSeq,
        turns: [
          ...state.turns,
          {
            kind: 'assistant',
            id,
            text: '',
            process: buildTurnProcess(state.trace, state.process),
            files: [action.file],
          },
        ],
      };
    }

    case 'deviceToolCall': {
      const { id, idSeq } = nextId(state, 'h');
      const hitl: HitlPending = {
        pendingId: action.callId,
        summary: action.summary,
        detail: action.detail,
        deviceCall: { callId: action.callId, name: action.name, input: action.input },
      };
      return {
        ...state,
        idSeq,
        streaming: false,
        busy: true,
        stopRequested: false,
        hitl,
        turns: [
          ...state.turns.filter(t => t.kind !== 'hitl'),
          {
            kind: 'hitl',
            id,
            pendingId: action.callId,
            summary: action.summary,
            detail: action.detail,
          },
        ],
      };
    }

    case 'hitlDecide': {
      const turnsWithoutHitl = state.turns.filter(
        t => t.kind !== 'hitl' && t.id !== state.hitlErrorId,
      );
      let turns = turnsWithoutHitl;
      let idSeq = state.idSeq;
      let optimisticUserId: string | null = null;
      if (action.userMessage) {
        const next = nextId({ idSeq } as ChatTurnState, 'u');
        turns = [
          ...turnsWithoutHitl,
          { kind: 'user', id: next.id, text: action.userMessage, at: action.at },
        ];
        idSeq = next.idSeq;
        optimisticUserId = next.id;
      }
      return {
        ...state,
        idSeq,
        hitl: null,
        turns,
        streaming: true,
        busy: true,
        optimisticUserId,
        hitlErrorId: null,
      };
    }

    case 'hitlFailed': {
      // A failed resume must not swallow the answer or strand the composer:
      // drop the optimistic answer, show the error, and restore the HITL turn
      // so the same pause can be retried.
      const restore = action.restore ?? null;
      const baseTurns = state.turns.filter(
        t => t.id !== state.optimisticUserId && t.id !== state.hitlErrorId && t.kind !== 'hitl',
      );
      const err = nextId(state, 'e');
      let finalIdSeq = err.idSeq;
      const turns: ChatTurn[] = [...baseTurns, { kind: 'error', id: err.id, text: action.message }];
      if (restore) {
        const restoredHitl = nextId({ idSeq: err.idSeq } as ChatTurnState, 'h');
        finalIdSeq = restoredHitl.idSeq;
        turns.push({
          kind: 'hitl',
          id: restoredHitl.id,
          pendingId: restore.pendingId,
          summary: restore.summary,
          detail: restore.detail,
          actionType: restore.actionType,
          questions: restore.questions,
          allowedDecisions: restore.allowedDecisions,
          actions: restore.actions,
          calls: restore.calls,
          process: restore.process,
        });
      }
      return {
        ...state,
        idSeq: finalIdSeq,
        turns,
        hitl: restore,
        optimisticUserId: null,
        hitlErrorId: restore ? err.id : null,
        streaming: false,
        busy: restore !== null,
        stopRequested: false,
      };
    }

    case 'frame': {
      const tid = frameThreadId(action.frame);
      if (tid && state.threadId && tid !== state.threadId) {
        return state;
      }

      let next = state;
      const countable = isCountable(action.frame);
      if (countable) {
        const process = applyProcessFrame(next.process, countable);
        next = { ...next, process };
      }

      switch (action.frame.type) {
        case 'token': {
          const delta = (action.frame as { content?: unknown }).content;
          if (typeof delta !== 'string' || !delta) {
            return next;
          }
          // Tokens flush through the screen timer via flushTokens; mark busy only.
          return { ...next, streaming: true, busy: true };
        }
        case 'reasoning': {
          const delta = (action.frame as { content?: unknown }).content;
          if (typeof delta !== 'string' || !delta) {
            return { ...next, streaming: true, busy: true };
          }
          const trace = appendReasoning(next.trace, delta);
          const turns = attachProcessToLastAssistant(
            next.turns,
            buildTurnProcess(trace, next.process),
          );
          return {
            ...next,
            trace,
            turns,
            streaming: true,
            busy: true,
          };
        }
        case 'tool_call_chunk': {
          const frame = action.frame as {
            name?: unknown;
            index?: unknown;
            display_name?: unknown;
            id?: unknown;
            args?: unknown;
          };
          const rawName = typeof frame.name === 'string' ? frame.name : '';
          const displayName =
            typeof frame.display_name === 'string' ? frame.display_name : undefined;
          // Chunks after the first often carry only an arguments delta.
          const trace = appendToolCall(next.trace, {
            index: typeof frame.index === 'number' ? frame.index : next.trace.length,
            name: rawName,
            displayName,
            id: typeof frame.id === 'string' ? frame.id : undefined,
            args: frame.args,
            at: action.receivedAt,
          });
          if (trace === next.trace) {
            return next;
          }
          const turns = attachProcessToLastAssistant(
            next.turns,
            buildTurnProcess(trace, next.process),
          );
          return {
            ...next,
            trace,
            turns,
          };
        }
        case 'tool_result': {
          let trace = next.trace;
          for (const result of toolResultsFromFrame(action.frame)) {
            trace = applyToolResult(trace, result, action.receivedAt);
          }
          if (trace !== next.trace) {
            next = {
              ...next,
              trace,
              turns: attachProcessToLastAssistant(
                next.turns,
                buildTurnProcess(trace, next.process),
              ),
            };
          }
          const incoming = citationsFromToolResultFrame(action.frame);
          const citations = mergeCitations(next.citations, incoming);
          if (citations === next.citations) {
            return next;
          }
          return {
            ...next,
            citations,
            turns: attachCitationsToLastAssistant(next.turns, incoming),
          };
        }
        case 'turn.resumed':
          // The subscribe baseline of a turn that still waits on the user:
          // nothing runs, so keep the card and show no typing indicator.
          if ((action.frame as { phase?: unknown }).phase === 'hitl_paused') {
            return { ...next, streaming: false, busy: next.hitl !== null, stopRequested: false };
          }
        // falls through
        case 'turn.started':
          return {
            ...next,
            streaming: true,
            busy: true,
            hitl: null,
            optimisticUserId: null,
            hitlErrorId: null,
            turns: next.turns.filter(t => t.kind !== 'hitl' && t.id !== next.hitlErrorId),
            stopRequested: false,
          };
        case 'turn_status': {
          const active = (action.frame as { active?: unknown }).active === true;
          if (!active) {
            // Finished between the history read and the subscribe.
            next = endResumed(next);
          }
          return {
            ...next,
            streaming: active,
            busy: active || next.hitl !== null,
            stopRequested: active ? next.stopRequested : false,
          };
        }
        case 'turn.ended':
        case 'done': {
          // A pause for approval leaves its call waiting, not stopped.
          const paused = (action.frame as { hitl_paused?: unknown }).hitl_paused === true;
          return clearBusy(endResumed(paused ? next : settleTrace(next)));
        }
        case 'error': {
          next = settleTrace(next);
          const message = (action.frame as { message?: unknown }).message;
          const { id, idSeq } = nextId(next, 'e');
          return clearBusy({
            ...endResumed(next),
            idSeq,
            hitl: null,
            hitlErrorId: null,
            turns: [
              ...next.turns.filter(t => t.kind !== 'hitl'),
              {
                kind: 'error',
                id,
                text: typeof message === 'string' ? message : action.defaults.sendFailed,
              },
            ],
          });
        }
        case 'hitl_required': {
          const request = (action.frame as { request?: HitlRequest }).request;
          const pendingId =
            request && typeof request.pending_id === 'string' ? request.pending_id : null;
          if (!pendingId || !request) {
            // Fail closed — no actionable pending id.
            return clearBusy(next);
          }
          const parsed = parseHitlRequest(
            request,
            action.defaults.hitlTitle,
            action.defaults.hitlQuestionTitle ?? action.defaults.hitlTitle,
          );
          const { id, idSeq } = nextId(next, 'h');
          const baseTurns = next.turns.filter(t => t.kind !== 'hitl' && t.id !== next.hitlErrorId);
          const tail = baseTurns[baseTurns.length - 1];
          const hitlProcess =
            tail?.kind !== 'assistant' ? buildTurnProcess(next.trace, next.process) : undefined;
          const hitl: HitlPending = {
            pendingId,
            summary: parsed.summary,
            actionType: parsed.actionType,
            questions: parsed.questions,
            allowedDecisions: parsed.allowedDecisions,
            actions: parsed.actions,
            calls: parsed.calls,
            process: hitlProcess,
          };
          return {
            ...next,
            idSeq,
            streaming: false,
            busy: true,
            stopRequested: false,
            hitl,
            optimisticUserId: null,
            hitlErrorId: null,
            turns: [
              ...baseTurns,
              {
                kind: 'hitl',
                id,
                pendingId,
                summary: parsed.summary,
                actionType: parsed.actionType,
                questions: parsed.questions,
                allowedDecisions: parsed.allowedDecisions,
                actions: parsed.actions,
                calls: parsed.calls,
                process: hitlProcess,
              },
            ],
          };
        }
        case 'user': {
          // A drained steer replaces its optimistic row in `steerSettled`.
          const steerMeta = (action.frame as { meta?: { steer?: unknown } }).meta;
          if (steerMeta?.steer === true) {
            return next;
          }
          // Echo — skip if we already appended the local user turn.
          const content = (action.frame as { content?: unknown }).content;
          if (typeof content !== 'string' || !content) {
            return next;
          }
          const last = next.turns[next.turns.length - 1];
          if (last?.kind === 'user' && last.text === content) {
            return next;
          }
          const { id, idSeq } = nextId(next, 'u');
          return {
            ...next,
            idSeq,
            turns: [...next.turns, { kind: 'user', id, text: content, at: action.at }],
          };
        }
        default:
          return next;
      }
    }

    default:
      return state;
  }
}
