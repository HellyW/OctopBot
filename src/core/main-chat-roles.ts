/**
 * Configurable main-chat roles (alpha.84, Wilson 2026-12-23).
 *
 * The main chat has three system roles, each assignable to any expert
 * in Settings: the entry/default expert (answers what nobody else
 * fits), the routing classifier (only assigns messages), and the
 * space builder (only implements space briefs). Null = automatic
 * (server main / the dedicated auto-created system experts).
 *
 * Assigning a role must make the expert actually capable of it, not
 * just point traffic at it. The server exposes no workspace-file
 * write API, so capability transfer is a seeding turn: the client
 * sends the role's skill pack + the related long-term memory digest
 * (routing lessons, classifier memory) and instructs the expert to
 * persist it into its own long-term memory, replying with an ack
 * token. Per-turn prompts still carry the full rules, so a failed
 * seed never breaks routing — it is retried until acked. Pure TS.
 */

import { SPACE_NATIVE_CHECKLIST } from '@/core/space-expert';
import { buildSpaceProtocol } from '@/core/spaces';

export type MainChatRole = 'entry' | 'classifier' | 'space';

/** Bump when a skill pack changes materially; seeded experts re-seed. */
export const ROLE_PACK_VERSION = 1;

export const ROLE_SEED_ACK = 'OCTOP-ROLE-SEEDED';

export interface RoleSeedRecord {
  agentId: string;
  version: number;
  seededAt: number;
}

export function roleSeedKey(role: MainChatRole): string {
  return `main-chat-role-seed-${role}`;
}

export function parseRoleSeedRecord(raw: unknown): RoleSeedRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Partial<RoleSeedRecord>;
  if (typeof row.agentId !== 'string' || !row.agentId) return null;
  return {
    agentId: row.agentId,
    version: typeof row.version === 'number' ? row.version : 0,
    seededAt: typeof row.seededAt === 'number' ? row.seededAt : 0,
  };
}

/** Seeded = same expert, current pack version. Anything else re-seeds. */
export function roleSeedCurrent(record: RoleSeedRecord | null, agentId: string): boolean {
  return record?.agentId === agentId && record.version >= ROLE_PACK_VERSION;
}

export function isRoleSeedAck(text: string): boolean {
  return text.includes(ROLE_SEED_ACK);
}

const ROLE_TITLES: Record<MainChatRole, string> = {
  entry: '主聊默认入口专家',
  classifier: '主聊路由分类专家',
  space: '空间创建专家',
};

/** The skill pack: what the role must know, independent of memory. */
export function buildRoleSkillPack(role: MainChatRole): string {
  if (role === 'classifier') {
    return [
      '【技能：主聊路由分类】你被配置为默认路由分类专家，只做专家分配判断：',
      '不回答问题、不调用工具。客户端每轮会给你专家名单、最近上下文、分类教训和输出格式，',
      '你只输出一个 JSON 对象（topic/agent_id/thread_id/reason/confidence/thread_confidence/evidence/no_match/suggested_expert），无解释、无寒暄、无代码块。',
      '判定顺序：先结合上下文抽象当前主题；先判延续（上一个专家能继续就选上文专家与上文会话）；',
      '不能延续才先专家后会话（按职责/能力/话题匹配专家，再按会话主题描述匹配会话）；',
      '非必要不使用默认专家——有上下文/话题/教训/能力任一信号绝不落默认，难分高下选管辖更具体或与上文更相关者；',
      '没有合适专家且是明确专业领域时 no_match=true 并建议新专家，否则默认专家兜底。保守稳定，绝不瞎分配。',
      '用户改派/反馈沉淀的分类教训优先级最高：教训说某类消息归谁，就归谁。',
    ].join('\n');
  }
  if (role === 'space') {
    return [
      '【技能：空间创建】你被配置为默认空间创建专家，只实现、不整理需求：',
      '收到的每条任务都是其他专家整理好的需求简报，不要反问业务问题、不要改需求范围，',
      '简报缺项按合理默认实现并在交付说明里标注假设。唯一交付物是 Octop MiniApp 包，',
      '写到工作区 spaces/<slug>.json 并 send_file 交付，交付后一句话说明空间名与打开方式。',
      '严格遵守 MiniApp 规范，不要退回 HTML 网页做法。',
      SPACE_NATIVE_CHECKLIST,
      buildSpaceProtocol(),
    ].join('\n');
  }
  return [
    '【技能：主聊默认入口】你被配置为默认入口专家：主聊消息先由分类分配给合适的专家，',
    '没有更合适专家的问题由你兜底回答；用户直接点名你、或带附件的消息也归你。',
    '兜底时正常完整回答，不要推说不归你管；若问题明显属于某位专家的领域，回答的同时可一句提示下次可直接找该专家。',
    '空间创建请求你只整理需求简报、转交空间专家实现，不自己写实现；分配判断由分类专家做，你不做分配。',
  ].join('\n');
}

/**
 * Seeding turn sent to the newly configured expert: skill pack +
 * migrated long-term memory digest, with an instruction to persist
 * both into its own long-term memory and ack. Bounded digest so a
 * long lesson list cannot blow up the turn.
 */
export function buildRoleSeedPrompt(input: {
  role: MainChatRole;
  expertName: string;
  memoryDigest?: string;
}): string {
  const digest = (input.memoryDigest ?? '').trim().slice(0, 6000);
  return [
    `[主聊角色配置] 「${input.expertName}」已被配置为${ROLE_TITLES[input.role]}。`,
    '请把下面这份技能与长期记忆写入你的长期记忆（你的记忆文件/长期记忆机制），今后履行该角色时严格遵守；',
    '与你原有记忆冲突时以这份为准。写完只回复一行：' + ROLE_SEED_ACK,
    '',
    buildRoleSkillPack(input.role),
    ...(digest ? ['', '【迁移的长期记忆】', digest] : []),
  ].join('\n');
}

/**
 * Compact digest of routing lessons for migration into a newly
 * configured classifier/entry expert. Input rows are pre-formatted
 * lines (scene → expert, reason); bounded to the newest 30.
 */
export function buildLessonsDigest(lines: readonly string[]): string {
  const rows = lines
    .map(line => line.trim())
    .filter(Boolean)
    .slice(-30);
  if (!rows.length) return '';
  return ['分类教训（用户改派/反馈沉淀，优先级最高）：', ...rows.map(row => `- ${row}`)].join('\n');
}
