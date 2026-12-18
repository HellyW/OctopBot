import type { HistoryMessage } from '../api/types';
import { stripCitationMarkers } from './knowledge-citations';
import { toolOutputText, type ToolResult } from './tool-results';

/**
 * Longest input or output a step keeps, in UTF-16 units. Tool output can run
 * to megabytes and every turn keeps its trace, so the card stores a capped
 * copy; the details view says when it was cut.
 */
export const TOOL_FIELD_CAP = 16 * 1024;

/**
 * Where a tool call stands. `stopped` is a call the turn ended without
 * answering (cancelled or failed turn); a call with no status is one whose
 * outcome the history does not record.
 */
export type ToolStatus = 'running' | 'done' | 'error' | 'stopped';

export interface ToolStep {
  kind: 'tool';
  /** Display name (the server's localized name when it sent one). */
  name: string;
  /** Position of the call in its model message, as streamed. */
  index: number;
  /** Tool call id, which ties the result to the call. */
  id?: string;
  /** Raw tool name, for matching results that carry no id. */
  tool?: string;
  /** Arguments as received: streamed JSON text or serialized history input. */
  input?: string;
  /** Result text, citation markers removed; at most `TOOL_FIELD_CAP` long. */
  output?: string;
  /** Length of the full result when `output` had to be cut. */
  outputLength?: number;
  status?: ToolStatus;
  /** When the call started (client clock, ms); live turns only. */
  startedAt?: number;
  durationMs?: number;
}

/**
 * One entry of the "process" trace shown when a transcript's summary row is
 * expanded: a contiguous reasoning burst, or one tool call.
 *
 * Frames stream in pieces, so a burst arrives as many `reasoning` deltas and a
 * single call as many `tool_call_chunk`s — the builders below fold them so the
 * card shows steps, not frames.
 */
export type ProcessStep = { kind: 'thinking'; text: string } | ToolStep;

export interface TurnProcess {
  tools: number;
  thinking: number;
  steps: ProcessStep[];
}

/** Append a reasoning delta to the trailing thinking step, or open a new one. */
export function appendReasoning(steps: ProcessStep[], delta: string): ProcessStep[] {
  if (!delta) {
    return steps;
  }
  const last = steps[steps.length - 1];
  if (last && last.kind === 'thinking') {
    const next = [...steps];
    next[next.length - 1] = { kind: 'thinking', text: last.text + delta };
    return next;
  }
  return [...steps, { kind: 'thinking', text: delta }];
}

function capped(text: string): string {
  return text.length > TOOL_FIELD_CAP ? text.slice(0, TOOL_FIELD_CAP) : text;
}

/** Streamed arguments: string deltas append; a whole object replaces. */
function nextInput(previous: string | undefined, args: unknown): string | undefined {
  if (typeof args === 'string') {
    if (!args) {
      return previous;
    }
    const joined = (previous ?? '') + args;
    return previous !== undefined && previous.length >= TOOL_FIELD_CAP ? previous : capped(joined);
  }
  if (args === null || args === undefined) {
    return previous;
  }
  const text = toolOutputText(args);
  return text ? capped(text) : previous;
}

/** True when a chunk continues `step` rather than starting a new call. */
function continuesCall(step: ToolStep, call: { index: number; id?: string }): boolean {
  if (step.index !== call.index) {
    return false;
  }
  // Indexes restart with every model message: a different id at the same
  // index is the next call, not more of this one.
  if (call.id && step.id) {
    return call.id === step.id;
  }
  // Without ids, a call that already has its result cannot take more chunks.
  return step.status === undefined || step.status === 'running';
}

/**
 * Record a tool call chunk. Chunks of the same call (same index, same or no
 * id) update the step in place — the display name often arrives after the
 * first chunk, and the arguments arrive as JSON text deltas.
 */
export function appendToolCall(
  steps: ProcessStep[],
  call: {
    index: number;
    name: string;
    displayName?: string;
    id?: string;
    args?: unknown;
    /** Client time of the chunk (ms), to time the call. */
    at?: number;
  },
): ProcessStep[] {
  const name = call.displayName?.trim() || call.name.trim();
  const id = call.id?.trim() || undefined;
  const rawName = call.name.trim();
  // Search back through the current contiguous tool burst so interleaved
  // parallel tool calls update in place rather than duplicating.
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step.kind !== 'tool') {
      break;
    }
    if (!continuesCall(step, { index: call.index, id })) {
      continue;
    }
    const updated: ToolStep = {
      ...step,
      name: name || step.name,
      ...(id && !step.id ? { id } : {}),
      ...(rawName && !step.tool ? { tool: rawName } : {}),
    };
    const input = nextInput(step.input, call.args);
    if (input !== undefined) {
      updated.input = input;
    }
    if (
      updated.name === step.name &&
      updated.id === step.id &&
      updated.tool === step.tool &&
      updated.input === step.input
    ) {
      return steps;
    }
    const next = [...steps];
    next[i] = updated;
    return next;
  }
  if (!name) {
    return steps;
  }
  const step: ToolStep = { kind: 'tool', name, index: call.index, status: 'running' };
  if (id) {
    step.id = id;
  }
  if (rawName) {
    step.tool = rawName;
  }
  const input = nextInput(undefined, call.args);
  if (input !== undefined) {
    step.input = input;
  }
  if (call.at !== undefined) {
    step.startedAt = call.at;
  }
  return [...steps, step];
}

function withResult(
  step: ToolStep,
  result: ToolResult,
  at?: number,
  startedAt = step.startedAt,
): ToolStep {
  const full = stripCitationMarkers(result.output);
  const next: ToolStep = {
    ...step,
    output: capped(full),
    status: result.failed ? 'error' : 'done',
  };
  if (full.length > TOOL_FIELD_CAP) {
    next.outputLength = full.length;
  }
  if (at !== undefined && startedAt !== undefined && at > startedAt) {
    next.durationMs = at - startedAt;
  }
  return next;
}

/**
 * Close a tool call with its result. The call is found by id; a result
 * without a matching id closes the earliest running call of the same tool
 * (or any running call). A result for a call this trace never saw is
 * dropped.
 */
export function applyToolResult(
  steps: ProcessStep[],
  result: ToolResult,
  at?: number,
): ProcessStep[] {
  let target = -1;
  if (result.id) {
    target = steps.findIndex(step => step.kind === 'tool' && step.id === result.id);
  }
  if (target < 0) {
    const running = (step: ProcessStep): step is ToolStep =>
      step.kind === 'tool' && step.status === 'running';
    target = steps.findIndex(
      step => running(step) && (!result.name || !step.tool || step.tool === result.name),
    );
    if (target < 0) {
      target = steps.findIndex(running);
    }
  }
  const step = steps[target] as ProcessStep | undefined;
  if (step?.kind !== 'tool') {
    return steps;
  }
  const next = [...steps];
  next[target] = withResult(step, result, at);
  return next;
}

/** Mark calls still running as stopped — the turn ended without their result. */
export function settleRunningTools(steps: ProcessStep[]): ProcessStep[] {
  if (!steps.some(step => step.kind === 'tool' && step.status === 'running')) {
    return steps;
  }
  return steps.map(step =>
    step.kind === 'tool' && step.status === 'running' ? { ...step, status: 'stopped' } : step,
  );
}

/** Results of a history page by tool call id, with the time each landed. */
function historyResults(
  messages: HistoryMessage[],
): Map<string, { result: ToolResult; at?: number }> {
  const results = new Map<string, { result: ToolResult; at?: number }>();
  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === 'tool_result' && block.id) {
        results.set(block.id, {
          result: {
            id: block.id,
            name: block.name,
            output: toolOutputText(block.output),
            failed: typeof block.error_code === 'string' && block.error_code !== '',
          },
          at: message.timestamp,
        });
      }
    }
  }
  return results;
}

/** History input as text; an empty object says nothing and is left out. */
function historyInput(input: unknown): string | undefined {
  if (input === null || input === undefined) {
    return undefined;
  }
  if (typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === 0) {
    return undefined;
  }
  const text = typeof input === 'string' ? input : toolOutputText(input);
  return text ? capped(text) : undefined;
}

/** A history `tool_use` block as a step, closed with its result when known. */
function historyToolStep(
  block: { id: string; name: string; input: unknown },
  index: number,
  calledAt: number | undefined,
  results: Map<string, { result: ToolResult; at?: number }>,
): ToolStep {
  const step: ToolStep = { kind: 'tool', name: block.name, index };
  if (block.id) {
    step.id = block.id;
  }
  if (block.name) {
    step.tool = block.name;
  }
  const input = historyInput(block.input);
  if (input !== undefined) {
    step.input = input;
  }
  const found = block.id ? results.get(block.id) : undefined;
  // History times are server timestamps of the call message and the result
  // message, so their gap is the time the tool took.
  return found ? withResult(step, found.result, found.at, calledAt) : step;
}

/**
 * Rebuild the trace of the latest exchange from history blocks, so a thread
 * opened later still explains how its last answer was produced. Thinking text
 * comes from `thinking` blocks; tool calls from `tool_use`.
 */
export function stepsFromHistory(messages: HistoryMessage[]): ProcessStep[] {
  const lastAssistant = [...messages].reverse().find(m => m.role === 'assistant');
  if (!lastAssistant) {
    return [];
  }
  const results = historyResults(messages);
  let steps: ProcessStep[] = [];
  let toolIndex = 0;
  for (const block of lastAssistant.content) {
    if (block.type === 'thinking' && block.thinking.trim()) {
      steps = appendReasoning(steps, block.thinking);
    } else if (block.type === 'tool_use') {
      if (block.name.trim()) {
        steps = [...steps, historyToolStep(block, toolIndex, lastAssistant.timestamp, results)];
      }
      toolIndex += 1;
    }
  }
  return steps;
}

/**
 * Reasoning text as it should be shown: deltas stream in with the newlines that
 * separated one burst from the next still attached, and iOS lays a trailing
 * newline out as an empty line (Android drops it), which reads as a stray blank
 * row under the text. Runs of blank lines inside the text are folded for the
 * same reason.
 */
export function reasoningText(text: string): string {
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Group thinking / tool_use blocks across a history page by exchange and
 * attach each exchange's summary to the assistant message index that renders
 * the answer. Accumulators reset on each user message or once attached to a
 * visible text reply.
 */
export function exchangeProcessesFromHistory(messages: HistoryMessage[]): Map<number, TurnProcess> {
  const result = new Map<number, TurnProcess>();
  const results = historyResults(messages);
  let steps: ProcessStep[] = [];
  let tools = 0;
  let thinking = 0;
  let toolIndex = 0;

  const reset = () => {
    steps = [];
    tools = 0;
    thinking = 0;
    toolIndex = 0;
  };

  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i];
    if (message.role === 'user') {
      reset();
      continue;
    }
    if (message.role !== 'assistant') {
      continue;
    }
    let hasText = false;
    for (const block of message.content) {
      if (block.type === 'thinking') {
        thinking += 1;
        if (block.thinking.trim()) {
          steps = appendReasoning(steps, block.thinking);
        }
      } else if (block.type === 'tool_use') {
        tools += 1;
        if (block.name.trim()) {
          steps = [...steps, historyToolStep(block, toolIndex, message.timestamp, results)];
        }
        toolIndex += 1;
      } else if (block.type === 'text' && block.text) {
        hasText = true;
      }
    }
    if (hasText && message.status !== 'error' && tools + thinking > 0) {
      result.set(i, { tools, thinking, steps });
      reset();
    }
  }
  return result;
}

/** True when a step has something to draw in the expanded card. */
export function stepIsVisible(step: ProcessStep): boolean {
  return step.kind === 'tool' ? step.name.trim() !== '' : reasoningText(step.text) !== '';
}
