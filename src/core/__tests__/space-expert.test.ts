import {
  SPACE_EXPERT_NAME,
  buildDomainExpertBriefInstruction,
  buildSpaceExpertRolePrompt,
  buildSpaceHandoffPrompt,
  formatSpaceBrief,
  isSpaceExpertName,
  parseSpaceBrief,
  stripSpaceBrief,
} from '@/core/space-expert';

const BRIEF_TEXT = [
  '需求已整理，正在转交空间专家构建。',
  '```octop-space-brief',
  '{"title":"记账","purpose":"记录日常收支","pages":["首页：总览","明细页：列表"],',
  '"data":"entries[{id,amount,category,at}]","interactions":["新增一笔后 toast 反馈"],',
  '"seed":"空状态引导记第一笔","rules":["金额两位小数"],"acceptance":["刷新不丢数据"]}',
  '```',
].join('\n');

describe('space expert identity', () => {
  it('matches only the exact dedicated name', () => {
    expect(isSpaceExpertName(SPACE_EXPERT_NAME)).toBe(true);
    expect(isSpaceExpertName(` ${SPACE_EXPERT_NAME} `)).toBe(true);
    expect(isSpaceExpertName('空间专家')).toBe(false);
    expect(isSpaceExpertName(null)).toBe(false);
  });
});

describe('space brief protocol', () => {
  it('parses the fenced brief and formats it for handoff', () => {
    const brief = parseSpaceBrief(BRIEF_TEXT);
    expect(brief?.title).toBe('记账');
    expect(brief?.pages).toHaveLength(2);
    expect(formatSpaceBrief(brief!)).toContain('验收：刷新不丢数据');
  });

  it('rejects missing or malformed briefs and strips machinery', () => {
    expect(parseSpaceBrief('没有简报')).toBeNull();
    expect(parseSpaceBrief('```octop-space-brief\n{bad json}\n```')).toBeNull();
    expect(stripSpaceBrief(BRIEF_TEXT)).toBe('需求已整理，正在转交空间专家构建。');
  });

  it('domain instruction forbids implementation, only organizing', () => {
    const text = buildDomainExpertBriefInstruction('做个记账空间');
    expect(text).toContain('只整理需求');
    expect(text).toContain('不要写任何实现');
    expect(text).toContain('octop-space-brief');
    expect(text).toContain('做个记账空间');
  });

  it('handoff and role prompt carry native checklist + full spec', () => {
    const brief = parseSpaceBrief(BRIEF_TEXT);
    const handoff = buildSpaceHandoffPrompt({
      originalText: '做个记账空间',
      brief,
      briefRawText: BRIEF_TEXT,
      sourceExpertName: '财务专家',
    });
    expect(handoff).toContain('只负责实现');
    expect(handoff).toContain('Octop MiniApp');
    expect(handoff).toContain('禁止 HTML');
    expect(handoff).toContain('[Spaces 空间规范]');
    expect(handoff).toContain('标题：记账');
    const role = buildSpaceExpertRolePrompt();
    expect(role).toContain('只实现、不整理需求');
    expect(role).toContain('[Spaces 空间规范]');
    expect(role).toContain('spaces/<slug>.json');
    expect(role).toContain('不要退回 HTML');
  });

  it('handoff falls back to raw brief text when unparseable', () => {
    const handoff = buildSpaceHandoffPrompt({
      originalText: '做个打卡空间',
      brief: null,
      briefRawText: '页面：首页打卡按钮，数据存次数',
      sourceExpertName: '健康专家',
    });
    expect(handoff).toContain('页面：首页打卡按钮');
  });
});
