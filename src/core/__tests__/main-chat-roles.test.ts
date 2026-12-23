import {
  buildLessonsDigest,
  buildRoleSeedPrompt,
  buildRoleSkillPack,
  isRoleSeedAck,
  parseRoleSeedRecord,
  roleSeedCurrent,
  ROLE_PACK_VERSION,
  ROLE_SEED_ACK,
} from '@/core/main-chat-roles';
import { parseChatPreferences } from '@/core/chat-preferences';

describe('main-chat roles (alpha.84)', () => {
  it('classifier pack pins assign-only JSON behaviour', () => {
    const pack = buildRoleSkillPack('classifier');
    expect(pack).toContain('只做专家分配判断');
    expect(pack).toContain('非必要不使用默认专家');
    expect(pack).toContain('JSON');
  });

  it('space pack pins MiniApp implementation, never HTML', () => {
    const pack = buildRoleSkillPack('space');
    expect(pack).toContain('只实现、不整理需求');
    expect(pack).toContain('spaces/<slug>.json');
    expect(pack).toContain('不要退回 HTML');
  });

  it('entry pack pins fallback answering', () => {
    expect(buildRoleSkillPack('entry')).toContain('兜底回答');
  });

  it('seed prompt carries pack, migrated memory and ack instruction', () => {
    const prompt = buildRoleSeedPrompt({
      role: 'classifier',
      expertName: '参谋',
      memoryDigest: '分类教训：挂载 → NAS专家',
    });
    expect(prompt).toContain('参谋');
    expect(prompt).toContain('写入你的长期记忆');
    expect(prompt).toContain('挂载 → NAS专家');
    expect(prompt).toContain(ROLE_SEED_ACK);
    expect(isRoleSeedAck(`done ${ROLE_SEED_ACK}`)).toBe(true);
    expect(isRoleSeedAck('done')).toBe(false);
  });

  it('lessons digest is bounded to the newest 30', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `scene${i} → expert`);
    const digest = buildLessonsDigest(lines);
    expect(digest).not.toContain('scene0 ');
    expect(digest).toContain('scene39');
    expect(buildLessonsDigest([])).toBe('');
  });

  it('seed record currency requires same expert and current version', () => {
    const record = parseRoleSeedRecord({ agentId: 'a1', version: ROLE_PACK_VERSION, seededAt: 1 });
    expect(roleSeedCurrent(record, 'a1')).toBe(true);
    expect(roleSeedCurrent(record, 'a2')).toBe(false);
    expect(roleSeedCurrent(parseRoleSeedRecord({ agentId: 'a1', version: 0 }), 'a1')).toBe(false);
    expect(parseRoleSeedRecord(null)).toBeNull();
    expect(parseRoleSeedRecord({ version: 1 })).toBeNull();
  });

  it('preferences parse the three role assignments, defaulting to auto', () => {
    const parsed = parseChatPreferences(
      JSON.stringify({
        mainChatExpertId: 'entry1',
        mainChatClassifierExpertId: 'cls1',
        mainChatSpaceExpertId: 'sp1',
      }),
    );
    expect(parsed.mainChatExpertId).toBe('entry1');
    expect(parsed.mainChatClassifierExpertId).toBe('cls1');
    expect(parsed.mainChatSpaceExpertId).toBe('sp1');
    const auto = parseChatPreferences(JSON.stringify({}));
    expect(auto.mainChatClassifierExpertId).toBeNull();
    expect(auto.mainChatSpaceExpertId).toBeNull();
  });
});
