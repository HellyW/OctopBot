/**
 * Conservative multi-expert collaboration planning — pure logic.
 *
 * A compound message becomes a step plan only when the user (or the
 * classifying expert) made the structure explicit:
 *
 * 1. Sequential markers — `先…然后/接着/再…最后` or `第一步…第二步` —
 *    become a dependency chain, so each step can receive the previous
 *    step's result.
 * 2. An explicit enumeration of independent tasks (whatever
 *    `splitSubtasks` already accepts) becomes a parallel plan.
 * 3. Anything else returns null and routes whole, exactly as today.
 *
 * The classifier may also propose a plan as JSON; `parseCollaborationPlan`
 * validates it hard (known experts only, 2–4 steps, acyclic dependencies)
 * and derives the mode from the dependency shape instead of trusting a
 * mode the model claims. A missed split costs nothing; a wrong split
 * sends half a thought to the wrong expert, so every ambiguity is null.
 */

import {
  SUBTASK_MAX_COUNT,
  SUBTASK_MIN_COUNT,
  SUBTASK_MIN_LENGTH,
  splitSubtasks,
} from './subtasks';

/** Fewest / most steps a collaboration plan may contain. */
export const COLLABORATION_MIN_STEPS = SUBTASK_MIN_COUNT;
export const COLLABORATION_MAX_STEPS = SUBTASK_MAX_COUNT;
/** A step shorter than this is a fragment, not a task. */
export const COLLABORATION_MIN_STEP_LENGTH = SUBTASK_MIN_LENGTH;
/** Default bound for one step's result summary. */
export const COLLABORATION_RESULT_SUMMARY_LIMIT = 280;
/** Bound for each prior-result summary injected into a forwarded step. */
export const COLLABORATION_PRIOR_SUMMARY_LIMIT = 240;
/** Most prior results injected into one forwarded step. */
export const COLLABORATION_PRIOR_MAX_COUNT = 3;
/** Bound for each step's detail line in the final summary. */
const COLLABORATION_SUMMARY_DETAIL_LIMIT = 200;

export type CollaborationMode = 'parallel' | 'sequential' | 'mixed';

export interface CollaborationStep {
  /** Stable within the plan: `step-1`, `step-2`, … */
  id: string;
  text: string;
  /** Ids of steps whose results this step builds on. */
  dependsOn: string[];
  /** Assigned expert, when the plan came from the classifier. */
  agentId?: string;
}

export interface CollaborationPlan {
  steps: CollaborationStep[];
  mode: CollaborationMode;
}

/** One finished step's result, offered to a dependent step. */
export interface CollaborationPriorResult {
  stepId: string;
  agentName?: string;
  summary: string;
}

export type CollaborationStepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

/** One step's outcome, as reported in the final summary. */
export interface CollaborationSummaryStep {
  text: string;
  agentId?: string;
  agentName?: string;
  status: CollaborationStepStatus;
  result?: string;
  summary?: string;
  error?: string;
}

function charLength(text: string): number {
  return [...text].length;
}

/** Trims a fragment and drops the punctuation that joined it to its list. */
function cleanSegment(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[，,、；;：:\s]+/, '')
    .replace(/[。；;，,、：:\s]+$/, '')
    .trim();
}

/**
 * Content whose separators are not structure: fenced code, block quotes,
 * URLs, quoted speech, and questions. Mirrors the veto in `subtasks.ts`
 * (kept in sync by hand; that module does not export it) so a sequential
 * marker inside such content never splits it either.
 */
function hasVetoContent(text: string): boolean {
  return (
    text.includes('```') ||
    text.includes('~~~') ||
    /^\s*>/m.test(text) ||
    /https?:\/\//i.test(text) ||
    /\bwww\./i.test(text) ||
    /[“”「」『』]/.test(text) ||
    /[?？]/.test(text)
  );
}

/** Trailing characters that mean the fragment stops mid-phrase. */
const DANGLING_ENDINGS = new Set(['和', '与', '及', '的', '把', '将', '在', '到', '给', '被']);

/**
 * True when every fragment is a plausible step: 2–4 of them, each at
 * least 4 characters, no duplicates, none trailing off mid-phrase.
 * Unlike parallel subtasks, a sequential step may open with a pronoun
 * （把它发到群里） — pointing at the previous step is the whole point of
 * the chain, and the prior result is injected when it is forwarded.
 */
function allValidSteps(segments: string[]): boolean {
  if (segments.length < COLLABORATION_MIN_STEPS || segments.length > COLLABORATION_MAX_STEPS) {
    return false;
  }
  if (new Set(segments).size !== segments.length) {
    return false;
  }
  return segments.every(segment => {
    if (charLength(segment) < COLLABORATION_MIN_STEP_LENGTH) {
      return false;
    }
    if (/^[-•*+]\s/.test(segment)) {
      return false;
    }
    const last = [...segment].at(-1);
    return last === undefined || !DANGLING_ENDINGS.has(last);
  });
}

/**
 * Text before the first marker may only be a short intro announcing the
 * plan ("帮我做两件事："). Anything sentence-like is a task of its own
 * that a split would silently drop. Same rule as the numbered-list
 * intro in `subtasks.ts`.
 */
function isPlanIntro(prefix: string): boolean {
  const intro = prefix.trim();
  if (!intro) {
    return true;
  }
  if (charLength(intro) > 24 || /[。；;！!]/.test(intro)) {
    return false;
  }
  return /[:：]$/.test(intro) || /以下|如下|下列|两件事|三件事|四件事|几件事|这些事/.test(intro);
}

function stepId(index: number): string {
  return `step-${index + 1}`;
}

/** Builds a chain plan: every step after the first depends on its predecessor. */
function chainPlan(segments: string[]): CollaborationPlan {
  return {
    mode: 'sequential',
    steps: segments.map((text, index) => ({
      id: stepId(index),
      text,
      dependsOn: index === 0 ? [] : [stepId(index - 1)],
    })),
  };
}

/** Drops a leading glue word when what remains still stands as a step. */
function stripLeadingGlue(segment: string, glue: RegExp): string {
  const stripped = segment.replace(glue, '');
  return charLength(stripped) >= COLLABORATION_MIN_STEP_LENGTH ? stripped : segment;
}

const CHINESE_STEP_NUMBERS: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

interface StepMarker {
  value: number;
  start: number;
  textStart: number;
}

/**
 * `第一步…第二步…` (or `第1步…第2步…`). Returns undefined when no step
 * marker is present at all; a present-but-malformed list (non-sequential,
 * too many, a substantive sentence in front) returns null so the message
 * is judged as a step list or not at all, never re-split another way.
 */
function planStepList(text: string): CollaborationPlan | null | undefined {
  const pattern = /(^|[\s，,；;。：:\n])第([一二三四五六七八九十]|\d{1,2})步\s*[：:、.．，,]?\s*/g;
  const markers: StepMarker[] = [];
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    markers.push({
      value: CHINESE_STEP_NUMBERS[match[2]] ?? Number(match[2]),
      start: match.index + match[1].length,
      textStart: match.index + match[0].length,
    });
  }
  if (markers.length === 0) {
    return undefined;
  }
  const sequential = markers.every((marker, index) => marker.value === index + 1);
  if (!sequential || !isPlanIntro(text.slice(0, markers[0].start))) {
    return null;
  }
  const segments = markers.map((marker, index) =>
    stripLeadingGlue(
      cleanSegment(text.slice(marker.textStart, markers[index + 1]?.start ?? text.length)),
      /^(?:是|首先|先)/,
    ),
  );
  return allValidSteps(segments) ? chainPlan(segments) : null;
}

/**
 * `先…然后/接着/再…最后` chains. The opener must lead the message
 * (behind at most a short intro or a request prefix like 帮我/请）;
 * a 先 buried mid-sentence is narration, not a plan. 然后/接着/最后
 * separate with or without punctuation; 再 only separates behind
 * punctuation, since bare 再 is an ordinary adverb （再见/不再/再说）.
 * Returns undefined when no chain was attempted, null when one was
 * attempted but does not validate.
 */
function planSequentialChain(text: string): CollaborationPlan | null | undefined {
  // A numbered list is judged by splitSubtasks, not carved up as a chain:
  // "1. 先查天气，然后订机票 2. 订酒店" must not glue item 2 onto the chain.
  if (/(^|[\s；;。：:\n])(?:[1-9]\d?[.．、]|[①-⑳])/.test(text)) {
    return undefined;
  }
  const opener =
    /^(?:([^：:\n]{1,24})[：:]\s*)?(请帮我|麻烦你帮我|麻烦你|请|麻烦|帮我|我想|我要|我需要|需要|想要)?(?:首先|先)(?![生前后行决])/.exec(
      text,
    );
  if (!opener) {
    return undefined;
  }
  if (opener[1] !== undefined && !isPlanIntro(`${opener[1]}：`)) {
    return undefined;
  }
  const rest = text.slice(opener[0].length);
  const connectivePattern =
    /(?:[，,；;。\n]\s*|\s+)?(然后|接着|随后|接下来|最后)|[，,；;。\n]\s*(再)(?!见)/g;
  const connectives: { word: string; start: number; textStart: number }[] = [];
  for (
    let match = connectivePattern.exec(rest);
    match !== null;
    match = connectivePattern.exec(rest)
  ) {
    connectives.push({
      word: match[1] ?? match[2],
      start: match.index,
      textStart: match.index + match[0].length,
    });
  }
  if (connectives.length === 0) {
    // A lone 先 with no follow-up marker is one task, not a chain; let
    // the parallel shape judge the message.
    return undefined;
  }
  // From here a chain was clearly attempted: malformed means null, never
  // a fall-through to a different split. 最后 anywhere but the final
  // connective, or a parallel clause mixed in, is ambiguous structure.
  if (connectives.some((c, index) => c.word === '最后' && index !== connectives.length - 1)) {
    return null;
  }
  if (/[；;]\s*(?:同时|另外|还有|顺便|以及|一并)/.test(text)) {
    return null;
  }
  // 帮我 stays on the first step ("帮我查一下天气"); 请/我想 and friends
  // are request framing, not task text.
  const keepPrefix = opener[2]?.includes('帮我') ? '帮我' : '';
  const rawSegments = [
    keepPrefix + rest.slice(0, connectives[0].start),
    ...connectives.map((connective, index) =>
      rest.slice(connective.textStart, connectives[index + 1]?.start ?? rest.length),
    ),
  ];
  const segments = rawSegments.map((raw, index) => {
    const cleaned = cleanSegment(raw);
    return index === 0 ? cleaned : stripLeadingGlue(cleaned, /^(?:再|就|便)/);
  });
  return allValidSteps(segments) ? chainPlan(segments) : null;
}

/**
 * Plans one message as a collaboration, or returns null when it carries
 * no explicit structure and must route whole. Sequential markers win
 * over the parallel enumeration; code, URLs, quotes and questions never
 * split. Steps carry no expert assignment — routing each step is the
 * caller's job, exactly as with `splitSubtasks`.
 */
export function planCollaboration(text: string): CollaborationPlan | null {
  const trimmed = text.trim();
  if (!trimmed || hasVetoContent(trimmed)) {
    return null;
  }
  const stepList = planStepList(trimmed);
  if (stepList !== undefined) {
    return stepList;
  }
  const chain = planSequentialChain(trimmed);
  if (chain !== undefined) {
    return chain;
  }
  const parallel = splitSubtasks(trimmed);
  if (parallel) {
    return {
      mode: 'parallel',
      steps: parallel.map((stepText, index) => ({
        id: stepId(index),
        text: stepText,
        dependsOn: [],
      })),
    };
  }
  return null;
}

/** Mode implied by a dependency shape; never taken from the model. */
function deriveMode(steps: CollaborationStep[]): CollaborationMode {
  if (steps.every(step => step.dependsOn.length === 0)) {
    return 'parallel';
  }
  const chained = steps.every(
    (step, index) => index === 0 || step.dependsOn.includes(stepId(index - 1)),
  );
  return chained ? 'sequential' : 'mixed';
}

/** Extracts the outermost JSON object/array from model prose or a fence. */
function extractJson(modelText: string): unknown {
  // Whichever bracket opens first is the likely root; if that slice does
  // not parse (a bracket in the surrounding prose), try the other shape.
  const candidates = [
    { start: modelText.indexOf('{'), close: '}' },
    { start: modelText.indexOf('['), close: ']' },
  ]
    .filter(candidate => candidate.start !== -1)
    .sort((a, b) => a.start - b.start);
  for (const candidate of candidates) {
    const end = modelText.lastIndexOf(candidate.close);
    if (end <= candidate.start) {
      continue;
    }
    try {
      return JSON.parse(modelText.slice(candidate.start, end + 1)) as unknown;
    } catch {
      // Fall through to the other bracket shape.
    }
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A dependency index: an integer, tolerating a numeric string. */
function dependencyIndex(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value;
  }
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
}

/**
 * Parses and validates a classifier-proposed plan:
 * `{"steps":[{"text":"…","agent_id":"…","depends_on":[0]}]}` where
 * `depends_on` holds step indexes. Tolerates a code fence or prose
 * around the JSON, camelCase keys, a bare steps array, and a missing
 * `agent_id`/`depends_on`. Rejects (null) anything else: not 2–4 steps,
 * a step under 4 characters, duplicate steps, an expert outside
 * `validAgentIds`, a dependency that is out of range, self-referential
 * or cyclic. The mode is derived from the dependencies.
 */
export function parseCollaborationPlan(
  modelText: string,
  validAgentIds: Iterable<string>,
): CollaborationPlan | null {
  const parsed = extractJson(modelText);
  const rawSteps: unknown = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed)
      ? parsed.steps
      : undefined;
  if (
    !Array.isArray(rawSteps) ||
    rawSteps.length < COLLABORATION_MIN_STEPS ||
    rawSteps.length > COLLABORATION_MAX_STEPS
  ) {
    return null;
  }
  const validAgents = new Set(validAgentIds);
  const steps: CollaborationStep[] = [];
  for (const [index, raw] of rawSteps.entries()) {
    if (!isRecord(raw) || typeof raw.text !== 'string') {
      return null;
    }
    const text = raw.text.replace(/\s+/g, ' ').trim();
    if (charLength(text) < COLLABORATION_MIN_STEP_LENGTH || charLength(text) > 1000) {
      return null;
    }
    const rawAgent = raw.agent_id ?? raw.agentId;
    let agentId: string | undefined;
    if (rawAgent !== undefined && rawAgent !== null && rawAgent !== '') {
      if (typeof rawAgent !== 'string' || !validAgents.has(rawAgent.trim())) {
        return null;
      }
      agentId = rawAgent.trim();
    }
    const rawDepends = raw.depends_on ?? raw.dependsOn ?? [];
    if (!Array.isArray(rawDepends)) {
      return null;
    }
    const dependsOnIndexes = new Set<number>();
    for (const entry of rawDepends) {
      const dependency = dependencyIndex(entry);
      if (dependency === null || dependency < 0 || dependency >= rawSteps.length) {
        return null;
      }
      if (dependency === index) {
        return null;
      }
      dependsOnIndexes.add(dependency);
    }
    steps.push({
      id: stepId(index),
      text,
      dependsOn: [...dependsOnIndexes].sort((a, b) => a - b).map(stepId),
      ...(agentId === undefined ? {} : { agentId }),
    });
  }
  if (new Set(steps.map(step => step.text)).size !== steps.length) {
    return null;
  }
  const plan: CollaborationPlan = { steps, mode: deriveMode(steps) };
  try {
    topoOrder(plan);
  } catch {
    return null;
  }
  return plan;
}

/**
 * Step ids in dependency order, stable by plan order among steps that
 * are ready at the same time. Plans from `planCollaboration` and
 * `parseCollaborationPlan` are acyclic by construction; a hand-built
 * plan with duplicate ids, an unknown dependency or a cycle is a
 * programmer error and throws rather than silently mis-ordering work.
 */
export function topoOrder(plan: { steps: readonly CollaborationStep[] }): string[] {
  const ids = new Set<string>();
  for (const step of plan.steps) {
    if (ids.has(step.id)) {
      throw new Error(`duplicate collaboration step id: ${step.id}`);
    }
    ids.add(step.id);
    for (const dependency of step.dependsOn) {
      if (!plan.steps.some(candidate => candidate.id === dependency)) {
        throw new Error(`unknown collaboration dependency: ${dependency}`);
      }
    }
  }
  const emitted = new Set<string>();
  const order: string[] = [];
  const remaining = [...plan.steps];
  while (remaining.length > 0) {
    const readyIndex = remaining.findIndex(step =>
      step.dependsOn.every(dependency => emitted.has(dependency)),
    );
    if (readyIndex === -1) {
      throw new Error('collaboration plan has a dependency cycle');
    }
    const [ready] = remaining.splice(readyIndex, 1);
    emitted.add(ready.id);
    order.push(ready.id);
  }
  return order;
}

/**
 * One step's result as a bounded summary: whitespace collapsed, then
 * truncated to `limit` characters (ellipsis included) on a code-point
 * boundary. A non-positive limit yields ''.
 */
export function summarizeStepResult(
  text: string,
  limit: number = COLLABORATION_RESULT_SUMMARY_LIMIT,
): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  const bound = Number.isFinite(limit) ? Math.floor(limit) : COLLABORATION_RESULT_SUMMARY_LIMIT;
  if (bound <= 0) {
    return '';
  }
  const chars = [...collapsed];
  if (chars.length <= bound) {
    return collapsed;
  }
  if (bound === 1) {
    return '…';
  }
  return `${chars
    .slice(0, bound - 1)
    .join('')
    .trimEnd()}…`;
}

/**
 * The text forwarded to a step's expert. With no prior results it is
 * the step text verbatim; otherwise the prior summaries (the caller
 * passes exactly this step's dependencies) are prepended, each bounded
 * to `COLLABORATION_PRIOR_SUMMARY_LIMIT` characters and at most
 * `COLLABORATION_PRIOR_MAX_COUNT` of them, so injection stays bounded
 * however long the earlier experts talked.
 */
export function buildStepForwardText(
  step: CollaborationStep,
  priorResults: readonly CollaborationPriorResult[],
): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const prior of priorResults) {
    if (lines.length >= COLLABORATION_PRIOR_MAX_COUNT || seen.has(prior.stepId)) {
      continue;
    }
    seen.add(prior.stepId);
    const summary = summarizeStepResult(prior.summary, COLLABORATION_PRIOR_SUMMARY_LIMIT);
    if (!summary) {
      continue;
    }
    const agentName = summarizeStepResult(prior.agentName ?? '', 40) || '前置专家';
    lines.push(`- [${agentName}] ${summary}`);
  }
  if (lines.length === 0) {
    return step.text;
  }
  return [
    '以下是前置步骤的结果，请在此基础上完成当前任务：',
    ...lines,
    '',
    `当前任务：${step.text.trim()}`,
  ].join('\n');
}

const STATUS_LABELS: Record<string, string> = {
  pending: '等待中',
  running: '进行中',
  done: '已完成',
  completed: '已完成',
  success: '已完成',
  failed: '失败',
  error: '失败',
  skipped: '已跳过',
};

function isDone(status: string): boolean {
  return status === 'done' || status === 'completed' || status === 'success';
}

function isFailed(status: string): boolean {
  return status === 'failed' || status === 'error';
}

/**
 * The closing summary for a collaboration: one line per step with its
 * expert, status and bounded result summary. Failures are marked
 * 可重试 so the user knows the step can be run again rather than the
 * whole task being lost.
 */
export function collaborationSummary(steps: readonly CollaborationSummaryStep[]): string {
  if (steps.length === 0) {
    return '暂无协同步骤。';
  }
  const doneCount = steps.filter(step => isDone(step.status)).length;
  const lines = steps.map((step, index) => {
    const expert =
      summarizeStepResult(step.agentName ?? '', 40) ||
      summarizeStepResult(step.agentId ?? '', 40) ||
      '未指定专家';
    const failed = isFailed(step.status);
    const label = STATUS_LABELS[step.status] ?? step.status;
    const status = failed ? `${label}（可重试）` : label;
    const task = summarizeStepResult(step.text, 80);
    const detail = summarizeStepResult(
      (failed
        ? (step.error ?? step.result ?? step.summary)
        : (step.summary ?? step.result ?? step.error)) ?? '',
      COLLABORATION_SUMMARY_DETAIL_LIMIT,
    );
    const suffix = detail ? ` — ${detail}` : failed ? ' — 未返回结果' : '';
    return `${index + 1}. [${expert}] ${status}：${task}${suffix}`;
  });
  return [`协同任务汇总：${doneCount}/${steps.length} 已完成`, ...lines].join('\n');
}
