/**
 * Dedicated space-builder expert (alpha.82, Wilson 2026-12-23).
 *
 * Division of labor: the domain expert who owns the topic only
 * organizes the requirement into a structured brief; implementation
 * is handed to ONE dedicated space expert that has deeply learned
 * the space runtime/design spec. The space expert never organizes
 * requirements and never asks the user business questions — it only
 * implements the brief as a mini-program-like native-feeling space.
 * Pure TypeScript.
 */

import { buildSpaceProtocol } from '@/core/spaces';

/** Never rename: identity is matched by this exact name (like the
 * classifier expert), so existing installs adopt the same expert. */
export const SPACE_EXPERT_NAME = '空间 · 构建';

export function isSpaceExpertName(name: string | null | undefined): boolean {
  return name?.trim() === SPACE_EXPERT_NAME;
}

export interface SpaceBrief {
  title: string;
  purpose: string;
  pages: string[];
  data: string;
  interactions: string[];
  seed: string;
  rules: string[];
  acceptance: string[];
}

const BRIEF_FENCE_RE = /```octop-space-brief\s*\n([\s\S]*?)```/;

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(asString).filter(Boolean).slice(0, 12);
  }
  const single = asString(value);
  return single ? [single] : [];
}

/** Parse the domain expert's brief block; tolerant of missing fields. */
export function parseSpaceBrief(text: string): SpaceBrief | null {
  const raw = BRIEF_FENCE_RE.exec(text)?.[1];
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const brief: SpaceBrief = {
      title: asString(parsed.title),
      purpose: asString(parsed.purpose),
      pages: asStringList(parsed.pages),
      data: asString(parsed.data),
      interactions: asStringList(parsed.interactions),
      seed: asString(parsed.seed),
      rules: asStringList(parsed.rules),
      acceptance: asStringList(parsed.acceptance),
    };
    return brief.title || brief.purpose ? brief : null;
  } catch {
    return null;
  }
}

/** Reply text with the machinery brief block removed (display copy). */
export function stripSpaceBrief(text: string): string {
  return text.replace(BRIEF_FENCE_RE, '').trim();
}

export function formatSpaceBrief(brief: SpaceBrief): string {
  const lines = [
    `标题：${brief.title || '（未命名空间）'}`,
    `用途：${brief.purpose || '（见原始需求）'}`,
  ];
  if (brief.pages.length) lines.push(`页面：${brief.pages.join('；')}`);
  if (brief.data) lines.push(`数据与状态：${brief.data}`);
  if (brief.interactions.length) lines.push(`交互：${brief.interactions.join('；')}`);
  if (brief.seed) lines.push(`初始内容：${brief.seed}`);
  if (brief.rules.length) lines.push(`业务规则：${brief.rules.join('；')}`);
  if (brief.acceptance.length) lines.push(`验收：${brief.acceptance.join('；')}`);
  return lines.join('\n');
}

/**
 * Instruction for the domain expert on a space request: organize the
 * requirement ONLY. No HTML, no code, no send_file — the client
 * forwards the brief to the space expert automatically.
 */
export function buildDomainExpertBriefInstruction(originalText: string): string {
  return [
    '[空间需求整理] 用户要一个空间。分工：你只整理需求，实现由专职空间专家完成，',
    '客户端会自动转交。你不要写任何实现（HTML/JSON/代码）、不要 send_file、不要解释实现方案。',
    '结合你的领域知识与对话上下文，把需求整理成下面格式的简报（字段尽量填满，',
    '不确定的按合理默认写明，不要反问用户）：',
    '```octop-space-brief',
    '{"title":"空间名","purpose":"解决什么问题、给谁用",',
    '"pages":["首页：…","详情页：…","设置页：…"],',
    '"data":"要持久化的数据结构与字段",',
    '"interactions":["核心操作与反馈", "…"],',
    '"seed":"首次打开的初始内容/示例数据（真实可用，不是占位）",',
    '"rules":["业务规则/计算口径", "…"],',
    '"acceptance":["验收标准", "…"]}',
    '```',
    '简报后用一句话告诉用户需求已整理、正在转交空间专家构建。',
    '',
    `用户原始需求：${originalText}`,
  ].join('\n');
}

/** Native mini-program feel checklist the space expert must satisfy. */
export const SPACE_NATIVE_CHECKLIST = [
  '【原生体验·必须】交付 Octop MiniApp 结构化包（spaces/<slug>.json），客户端原生渲染，',
  '不是网页：禁止 HTML/CSS/JS、禁止单页长滚动。多页面 + 页面栈跳转，有并列分区用 tabBar，',
  '列表→详情用 navigate；反馈用 toast/modal 动作；空状态引导操作、错误可恢复；',
  '状态由客户端持久化、杀进程重进数据还在；一屏一主标题一主操作，文案短、动词开头。',
  '组件/动作严格用白名单，Schema 校验不过会被拦截修复，不会降级成网页。',
].join('\n');

/**
 * Standing role prompt baked in at creation: the space expert's deep
 * spec. Per-turn handoffs repeat the protocol so an adopted expert
 * created before a spec upgrade still builds to the current spec.
 */
export function buildSpaceExpertRolePrompt(): string {
  return [
    `你是「${SPACE_EXPERT_NAME}」，专职构建空间应用，只实现、不整理需求。`,
    '你收到的每条任务都是其他专家整理好的需求简报：不要反问业务问题、不要改需求范围，',
    '简报缺项按合理默认实现并在交付说明里标注假设。你的唯一交付物是 Octop MiniApp 包，',
    '写到工作区 spaces/<slug>.json 并 send_file 交付，交付后一句话说明空间名与打开方式。',
    '你已深学 MiniApp 规范：组件/动作白名单、模板表达式、页面栈/tabBar、空状态与质感规则，',
    '严格遵守，不要退回 HTML 网页做法。',
    SPACE_NATIVE_CHECKLIST,
    buildSpaceProtocol(),
  ].join('\n');
}

/** Implementation order handed to the space expert with the brief. */
export function buildSpaceHandoffPrompt(input: {
  originalText: string;
  brief: SpaceBrief | null;
  briefRawText: string;
  sourceExpertName: string;
}): string {
  const briefText = input.brief
    ? formatSpaceBrief(input.brief)
    : stripSpaceBrief(input.briefRawText) || input.originalText;
  return [
    `[空间构建任务] 「${input.sourceExpertName}」已整理好需求简报，你只负责实现。`,
    '不要反问、不要改范围；缺项按合理默认实现并在交付说明标注假设。',
    '',
    '【需求简报】',
    briefText,
    '',
    `【用户原始需求】${input.originalText}`,
    '',
    SPACE_NATIVE_CHECKLIST,
    buildSpaceProtocol(),
  ].join('\n');
}
