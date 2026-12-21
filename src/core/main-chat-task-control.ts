/**
 * Main-chat task control (alpha.66): in continuous conversation the
 * user cancels / amends / adjusts a task that is still in flight by
 * just saying so — "取消刚才那个", "不要查了", "不是周四是周五",
 * "预算改成 3000". Before this module those messages were ordinary
 * corrections: they queued behind the very task they meant to stop
 * or change, so the expert finished the wrong work first.
 *
 * Three intents, three operations (screen applies them):
 * - cancel: stop the target task now, nothing is forwarded.
 * - amend: the original was wrong — cancel the target and redispatch
 *   original + amendment as one instruction to the same conversation.
 * - adjust: a parameter tweak — pin to the target conversation as a
 *   supplement; the running turn finishes, the adjustment lands next.
 * While the target is still classifying, amend/adjust fold into it
 * (alpha.64) and cancel simply drops it before any expert sees it.
 *
 * The hard part is not claiming business language: "取消订单" /
 * "取消机票" is work FOR an expert, not cancelling a task. A cancel
 * only counts as task control when it points at the task itself
 * (刚才/这个任务/不要查了/停下…) or names no business object at all.
 */

export type TaskControlKind = 'cancel' | 'amend' | 'adjust';

export interface TaskControl {
  kind: TaskControlKind;
  /** True for "全部取消 / 都停下" — every in-flight task. */
  all: boolean;
  /** Raw message, forwarded as the amendment/adjustment text. */
  text: string;
}

/**
 * Business objects a cancel can legitimately target. "取消 + <these>"
 * is an instruction to an expert unless the message also points at
 * the in-flight task itself ("取消刚才查票的那个任务").
 */
const BUSINESS_OBJECT =
  /(订单|机票|火车票|车票|门票|酒店|民宿|预约|预订|订阅|会员|续费|付款|支付|退款|外卖|快递|合同|服务|套餐|课程|挂号|航班|行程|booking|order|subscription|reservation|flight|hotel)/i;

/** The message points at the task/conversation, not a business object. */
const TASK_REFERENCE =
  /(刚才|刚刚|上面|前面|这个任务|那个任务|这条|那条|这个|那个|查的|订的|写的|做的|任务|对话|回复|生成|this task|that task|the last one)/i;

const CANCEL_ALL =
  /^(全部|全都|都|所有).{0,4}(取消|停下|停掉|停止|别做了|不要了)|^(cancel|stop) (all|everything)\b/i;

const CANCEL_LEAD =
  /^(取消|撤销|停下|停掉|停止|别查了|不要查了|别做了|不要做了|不用查了|不用了|算了[，,、]?(别|不要|不用)|算了[。！!]?$|先停|停一下|停[。！!]?$|cancel\b|stop\b|never ?mind\b|forget it\b)/i;

/** Cancel phrasing anywhere, when it clearly targets the task. */
const CANCEL_ANYWHERE =
  /(取消刚才|取消这个任务|取消那个任务|不要刚才那个|别继续了|不用继续了|停下刚才|cancel (that|the last|this task))/i;

/** The original was wrong: supersede it, do not just supplement. */
const AMEND_LEAD =
  /^(不对|不是这样|说错了|我刚才说错|刚才说错|打错了|写错了|发错了|更正|纠正|改成|换成|以这个为准|按这个来|actually\b|correction\b|i meant\b|sorry,? i meant\b)/i;
const AMEND_ANYWHERE =
  /(刚才(说|写|发)错|上一条(说|写|发)错|不是[^，。；]{1,24}[，,]?是|忽略刚才|以(这|上)一条为准)/;

/**
 * Parameter tweaks: budget / time / place / count changes. Verb-led
 * or parameter-led; a bare question about the parameter ("预算怎么
 * 做") is not an adjustment.
 */
const ADJUST_LEAD =
  /^(调整一下|调整|改一下|改下|修改一下|预算(改|换|调整|控制|上限)|时间(改|换|调整)|地点(改|换)|日期(改|换)|人数(改|换)|换个|换一个|改到|提前到|推迟到|change\b|adjust\b|switch to\b)/i;
const ADJUST_ANYWHERE = /(预算改|改成[^，。；]{1,16}(元|块|以内|以下)|换成[^，。；]{1,16}的)/;

/**
 * Parse a task-control intent, or null for an ordinary message.
 * Business cancels ("取消订单") return null so an expert does the
 * cancelling; they only become task control with an explicit task
 * reference ("取消刚才那个查订单的任务" — reference wins).
 */
export function parseTaskControl(text: string): TaskControl | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (CANCEL_ALL.test(trimmed)) return { kind: 'cancel', all: true, text: trimmed };
  const businessCancel =
    /取消|撤销|cancel/i.test(trimmed) &&
    BUSINESS_OBJECT.test(trimmed) &&
    !TASK_REFERENCE.test(trimmed.replace(BUSINESS_OBJECT, ''));
  // A question ABOUT cancelling ("取消政策是什么？") is not a cancel.
  const cancelQuestion = /[？?]$/.test(trimmed) && !TASK_REFERENCE.test(trimmed);
  if (
    !businessCancel &&
    !cancelQuestion &&
    (CANCEL_LEAD.test(trimmed) || CANCEL_ANYWHERE.test(trimmed))
  ) {
    // A long message that merely starts with 取消 and then explains a
    // business matter is work for an expert, not a stop button.
    if (trimmed.length <= 40 || TASK_REFERENCE.test(trimmed)) {
      return { kind: 'cancel', all: false, text: trimmed };
    }
    return null;
  }
  if (AMEND_LEAD.test(trimmed) || AMEND_ANYWHERE.test(trimmed.slice(0, 80))) {
    return { kind: 'amend', all: false, text: trimmed };
  }
  if (ADJUST_LEAD.test(trimmed) || ADJUST_ANYWHERE.test(trimmed)) {
    return { kind: 'adjust', all: false, text: trimmed };
  }
  return null;
}

/** One in-flight task the control message may point at. */
export interface ControllableTask {
  entryId: string;
  /** Original user text (summary source). */
  text: string;
  agentName: string;
  phase: 'routing' | 'waiting' | 'running';
  sentAt: number;
}

export interface TaskControlResolution {
  /** Target tasks, most relevant first. Empty = nothing matched. */
  targets: ControllableTask[];
  /** How the target was picked, for the feedback line / tests. */
  via: 'all' | 'expert' | 'keyword' | 'ordinal' | 'latest' | 'none';
}

const ORDINAL: { pattern: RegExp; index: number }[] = [
  { pattern: /(第一个|第一条|最早那个|first one)/i, index: 0 },
  { pattern: /(第二个|第二条|second one)/i, index: 1 },
  { pattern: /(第三个|第三条|third one)/i, index: 2 },
];

/**
 * Content characters for keyword overlap. Character-level, not
 * bigrams: "查票" must match "查周四去南京的票", where verb and
 * object are separated. The ratio threshold in the resolver keeps
 * incidental single-character overlaps from claiming a task.
 */
function contentChars(text: string): Set<string> {
  return new Set(
    text
      .replace(/[\s，。；：、,.!?！？「」『』（）()的了是]/g, '')
      .split('')
      .filter(Boolean),
  );
}

/**
 * Resolve which in-flight task(s) a control message means.
 * Order: all > expert named > ordinal > keyword overlap with the
 * task text ("取消查票的那个") > latest sent. Keyword matching
 * requires a real overlap; a control naming something no task
 * matches resolves to none so the screen can say so instead of
 * cancelling the wrong task.
 */
export function resolveTaskControl(
  control: TaskControl,
  tasks: readonly ControllableTask[],
): TaskControlResolution {
  if (tasks.length === 0) return { targets: [], via: 'none' };
  const bySendOrder = [...tasks].sort((a, b) => a.sentAt - b.sentAt);
  if (control.all) return { targets: bySendOrder, via: 'all' };

  const named = bySendOrder.filter(task => task.agentName && control.text.includes(task.agentName));
  if (named.length > 0) return { targets: [named[named.length - 1]], via: 'expert' };

  for (const ordinal of ORDINAL) {
    if (ordinal.pattern.test(control.text)) {
      const target = bySendOrder[ordinal.index];
      return target ? { targets: [target], via: 'ordinal' } : { targets: [], via: 'none' };
    }
  }

  // Keyword reference: strip the control verbs, overlap what remains
  // ("查票的那个" -> 查票) against each task's original text.
  const reference = control.text
    .replace(
      /取消|撤销|停下|停掉|停止|不要|别|不用了|算了|刚才|刚刚|上面|前面|这个|那个|任务|对话|的了|了/g,
      '',
    )
    .trim();
  if (reference.length >= 2 && !/^(查|做|写|订|生成|回复)$/.test(reference)) {
    const wanted = contentChars(reference);
    let best: ControllableTask | null = null;
    let bestScore = 0;
    for (const task of bySendOrder) {
      const have = contentChars(task.text);
      let matched = 0;
      for (const ch of wanted) if (have.has(ch)) matched += 1;
      const score = wanted.size > 0 ? matched / wanted.size : 0;
      // Later tasks win ties: "刚才" is the common case.
      if (score > 0.5 && score >= bestScore) {
        best = task;
        bestScore = score;
      }
    }
    if (best) return { targets: [best], via: 'keyword' };
    // A cancel naming a specific thing nothing matches: do not
    // guess-cancel the latest task. Amend/adjust always continue
    // the latest task when no keyword hits (continuity default).
    if (control.kind === 'cancel' && reference.length >= 3) {
      return { targets: [], via: 'none' };
    }
  }

  return { targets: [bySendOrder[bySendOrder.length - 1]], via: 'latest' };
}

/** Short task summary for feedback lines and the classifier note. */
export function taskSummary(text: string, max = 24): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max)}…`;
}

/**
 * Unfinished-task note for the classifier prompt (alpha.66).
 *
 * Worth it, bounded: recent context already shows the last exchanges,
 * but not which are still running — so a supplement/cancel/amend
 * could classify as a fresh topic while its task is mid-flight.
 * This list (summary + expert + phase + age) lets the classifier
 * route such messages back to the owning expert/conversation.
 * Cost is capped hard (≤6 tasks, ≤80-char summaries, no assistant
 * text, no attachments) and it only appears when something is
 * actually unfinished; the summaries are the user's own messages,
 * already present in recent context, so no new data class is sent.
 */
export const UNFINISHED_TASK_LIMIT = 6;
export const UNFINISHED_SUMMARY_MAX = 80;

export interface UnfinishedTaskNote {
  text: string;
  agentName: string;
  phase: 'routing' | 'waiting' | 'running';
  sentAt: number;
}

export function formatUnfinishedTasks(tasks: readonly UnfinishedTaskNote[], now: number): string {
  const rows = [...tasks]
    .sort((a, b) => a.sentAt - b.sentAt)
    .slice(-UNFINISHED_TASK_LIMIT)
    .map(task => {
      const minutes = Math.max(0, Math.round((now - task.sentAt) / 60_000));
      const age = minutes <= 0 ? '刚刚' : `${minutes}分钟前`;
      const phase =
        task.phase === 'routing' ? '分配中' : task.phase === 'waiting' ? '排队中' : '执行中';
      return `- 「${taskSummary(task.text, UNFINISHED_SUMMARY_MAX)}」→ ${task.agentName || '待分配'}（${phase}，${age}发送）`;
    });
  if (rows.length === 0) return '';
  return `未完成任务（用户可能在补充/修正/取消其中之一；若新消息指向某个未完成任务，分配给它的专家并复用其会话）：\n${rows.join('\n')}`;
}
