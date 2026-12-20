/**
 * Client-side device-tool protocol for the main chat.
 *
 * The Octop server has no device-presence implementation yet (the
 * `device_tools.register` frame is ignored upstream), so the phone
 * orchestrates locally, Muse-style: when a message may need a phone
 * capability, the forwarded text carries a manifest of the consented
 * tools; the expert either answers normally or replies with a single
 * ```octop-device code block naming one tool; the phone executes it
 * (approval card first for writes) and sends the outcome back as a
 * `[device-result]` turn on the same expert thread. High-frequency reads
 * skip the round trip via {@link fastPathCall}.
 *
 * Pure TypeScript — no React Native, no network.
 */

import type { DeviceTool, DeviceToolName } from './device-tools';

/**
 * Upstream-compatibility switch — the ONLY place to flip.
 *
 * The upstream server is expected to merge its `feat/device-tools`
 * device-presence implementation eventually. The register /
 * `device_tool_call` / approval-queue paths in the client are upstream
 * code and stay untouched; this local protocol is a supplement for
 * servers without presence, never a replacement.
 *
 * Switching over when upstream lands: once the server demonstrably
 * supports presence — a `device_tool_call` frame arrives (noted via
 * {@link noteServerDevicePresence} from the bootstrap) or a future
 * registration-ack frame is handled there — {@link localDeviceProtocolEnabled}
 * returns false and the main chat stops attaching manifests / executing
 * locally, so a call can never run twice. If upstream ships an explicit
 * capability signal, wire it to the same flag and delete this module's
 * call sites in the thread screen; nothing else changes.
 */
let serverPresenceSeen = false;

export function noteServerDevicePresence(): void {
  serverPresenceSeen = true;
}

export function localDeviceProtocolEnabled(): boolean {
  return !serverPresenceSeen;
}

/**
 * Fork extension: read-only presence probe for the Connect apps
 * self-check panel. Not reactive — callers re-read on render.
 */
export function serverDevicePresenceSeen(): boolean {
  return serverPresenceSeen;
}

/** Test hook. */
export function resetServerDevicePresenceForTests(): void {
  serverPresenceSeen = false;
}

export interface DeviceCall {
  tool: string;
  input: Record<string, unknown>;
}

export type DeviceOutcome = { ok: true; output: unknown } | { ok: false; error: string };

const RELEVANCE_PATTERNS: RegExp[] = [
  // Location / navigation
  /位置|定位|在哪|附近|导航|路线|怎么去|地图/,
  /\b(location|gps|where am i|nearby|navigate|directions|maps?)\b/i,
  // Calendar / reminders / notifications
  /日历|日程|安排|会议|提醒|待办|闹钟|定时通知/,
  /\b(calendar|schedule|meeting|reminders?|to-?do|alarm)\b/i,
  // Phone / SMS / mail / contacts
  /电话|拨打|呼叫|短信|发消息|邮件|邮箱|通讯录|联系人|号码/,
  /\b(call|dial|phone|sms|text message|e-?mail|contacts?)\b/i,
  // Clipboard / photos / health
  /剪贴板|复制|粘贴|照片|相册|步数|多少步|健康|运动数据/,
  /\b(clipboard|copy|paste|photos?|pictures?|steps|health)\b/i,
  // Open links / apps
  /打开(链接|应用|app|网页|网站)/i,
  /\bopen (the )?(link|url|app|website)\b/i,
];

/** True when the message may need a phone capability. */
export function deviceRelevance(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return RELEVANCE_PATTERNS.some(pattern => pattern.test(trimmed));
}

/**
 * Manifest + protocol instructions appended to the forwarded message.
 * Only attached when {@link deviceRelevance} hits, so ordinary turns
 * never carry the machinery into the expert thread.
 */
export function buildDeviceManifest(tools: readonly DeviceTool[], now: Date = new Date()): string {
  const lines = tools.map(tool => {
    const description = tool.description.slice(0, 240);
    return `- ${tool.name}: ${description} input_schema=${JSON.stringify(tool.inputSchema)}`;
  });
  return [
    '',
    '[手机能力 / phone capabilities]',
    `当前本地时间 / current local time: ${now.toISOString()}`,
    '你可以使用用户手机上的以下能力（已获用户授权，写操作会在手机上弹审批卡）：',
    ...lines,
    '协议：如果完成任务需要调用其中一个能力，你的整条回复只能输出一个代码块，不要任何解释文字：',
    '```octop-device',
    '{"tool":"<工具名>","input":{...}}',
    '```',
    '不需要手机能力时正常回答，不要提及本协议。调用后你会收到一条以 [device-result] 开头的结果消息，收到后继续完成原任务并给出最终答复；除非确有必要，不要重复调用同一工具。结果报错或用户拒绝时，向用户说明并收尾，不要再次请求同一操作。',
  ].join('\n');
}

const DEVICE_BLOCK = /```octop-device[^\S\r\n]*\r?\n([\s\S]*?)```/g;

/**
 * Extracts the first valid device call from an expert reply. Tolerates
 * surrounding whitespace / brief prose; the tool must be in the consented
 * set and `input` (when present) must be an object.
 */
export function parseDeviceCall(text: string, validNames: ReadonlySet<string>): DeviceCall | null {
  DEVICE_BLOCK.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DEVICE_BLOCK.exec(text)) !== null) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[1].trim());
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) continue;
    const record = parsed as Record<string, unknown>;
    const tool =
      typeof record.tool === 'string'
        ? record.tool
        : typeof record.name === 'string'
          ? record.name
          : null;
    if (!tool || !validNames.has(tool)) continue;
    const input = record.input ?? {};
    if (typeof input !== 'object' || input === null || Array.isArray(input)) continue;
    return { tool, input: input as Record<string, unknown> };
  }
  return null;
}

/** Removes protocol blocks so machinery never renders as the answer. */
export function stripDeviceCall(text: string): string {
  return text
    .replace(/```octop-device[^\S\r\n]*\r?\n[\s\S]*?```/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface FastPathRule {
  tool: DeviceToolName;
  pattern: RegExp;
  input: (text: string) => Record<string, unknown>;
}

const FAST_PATH_RULES: FastPathRule[] = [
  {
    tool: 'location.current',
    pattern:
      /(我|手机|当前|现在).{0,6}(在哪|哪里|什么位置|位置)|当前位置|我的位置|获取位置|where am i|my (current )?location|current location/i,
    input: () => ({}),
  },
  {
    tool: 'health.summary',
    pattern: /步数|今天走|健康数据|steps|health (data|summary)/i,
    input: () => ({ days: 7 }),
  },
  {
    tool: 'clipboard.read',
    pattern:
      /(读|看|查看|获取|显示).{0,8}剪贴板|剪贴板.{0,8}(内容|是什么|里有)|read (the )?clipboard|clipboard content/i,
    input: () => ({}),
  },
  {
    tool: 'calendar.list_events',
    pattern:
      /(今天|今日|明天|这周|本周|近期|最近).{0,8}(日程|安排|日历|会议)|(日程|安排).{0,8}(今天|有哪些|是什么)|my (schedule|calendar)|calendar (today|events)/i,
    input: text => ({ days: /这周|本周|近期|最近|week/i.test(text) ? 7 : 2 }),
  },
  {
    tool: 'reminders.list',
    pattern:
      /(查看|看看|列出|显示|有哪些).{0,8}(提醒|待办)|我的(提醒事项|提醒|待办)|提醒事项(列表|有哪些)|list (my )?reminders|my reminders/i,
    input: () => ({}),
  },
];

/**
 * High-frequency read intents executed locally before forwarding, so the
 * expert answers from the result in one turn. Only explicit intents and
 * consented tools hit; writes never take the fast path.
 */
export function fastPathCall(text: string, tools: readonly DeviceTool[]): DeviceCall | null {
  const available = new Set(tools.map(tool => tool.name));
  for (const rule of FAST_PATH_RULES) {
    if (available.has(rule.tool) && rule.pattern.test(text)) {
      return { tool: rule.tool, input: rule.input(text) };
    }
  }
  return null;
}

const RESULT_LIMIT = 6000;

/** Outcome message sent back to the expert (or attached as fast-path context). */
export function formatDeviceResult(name: string, outcome: DeviceOutcome): string {
  if (!outcome.ok) {
    return [
      `[device-result] tool=${name} status=error`,
      outcome.error.slice(0, RESULT_LIMIT),
      '以上手机能力调用失败或被用户拒绝。请向用户说明情况并完成答复，不要再次请求同一操作。',
    ].join('\n');
  }
  let body: string;
  try {
    body = JSON.stringify(outcome.output) ?? 'null';
  } catch {
    body = String(outcome.output);
  }
  if (body.length > RESULT_LIMIT) {
    body = `${body.slice(0, RESULT_LIMIT)}…(truncated)`;
  }
  return [
    `[device-result] tool=${name} status=ok`,
    body,
    '以上是手机能力调用的真实结果。请基于它继续完成用户的原任务并给出最终答复。',
  ].join('\n');
}
