import {
  formatUnfinishedTasks,
  parseTaskControl,
  resolveTaskControl,
  type ControllableTask,
} from '../main-chat-task-control';

describe('parseTaskControl', () => {
  it('recognises cancels aimed at the in-flight task', () => {
    for (const text of [
      '取消刚才那个',
      '不要查了',
      '停下',
      '别做了',
      '算了',
      '取消这个任务',
      'stop',
    ]) {
      expect(parseTaskControl(text)?.kind).toBe('cancel');
    }
    expect(parseTaskControl('全部取消')).toMatchObject({ kind: 'cancel', all: true });
    expect(parseTaskControl('都停下')).toMatchObject({ kind: 'cancel', all: true });
  });

  it('does not claim business cancels — those are work for an expert', () => {
    for (const text of [
      '取消订单',
      '帮我取消机票',
      '取消酒店预订',
      '取消订阅续费',
      '我想取消这个会员套餐',
    ]) {
      expect(parseTaskControl(text)).toBeNull();
    }
    // Explicit task reference wins over the business object inside it.
    expect(parseTaskControl('取消刚才那个查订单的任务')?.kind).toBe('cancel');
  });

  it('recognises amends and adjustments', () => {
    expect(parseTaskControl('不是周四，是周五')?.kind).toBe('amend');
    expect(parseTaskControl('改成周五')?.kind).toBe('amend');
    expect(parseTaskControl('刚才说错了，是南京')?.kind).toBe('amend');
    expect(parseTaskControl('预算改成 3000')?.kind).toBe('adjust');
    expect(parseTaskControl('调整一下，时间换到下午')?.kind).toBe('adjust');
    expect(parseTaskControl('换个靠窗的')?.kind).toBe('adjust');
  });

  it('leaves ordinary messages alone', () => {
    for (const text of ['帮我查一下天气', '预算怎么做才合理？', '取消政策是什么？']) {
      expect(parseTaskControl(text)).toBeNull();
    }
  });
});

const tasks: ControllableTask[] = [
  {
    entryId: 'a',
    text: '帮我查周四去南京的票',
    agentName: '出行专家',
    phase: 'running',
    sentAt: 1,
  },
  { entryId: 'b', text: '写一份季度报告', agentName: '写作专家', phase: 'running', sentAt: 2 },
  { entryId: 'c', text: '订周末的酒店', agentName: '出行专家', phase: 'waiting', sentAt: 3 },
];

describe('resolveTaskControl', () => {
  it('defaults to the latest task', () => {
    const control = parseTaskControl('取消刚才那个');
    expect(control && resolveTaskControl(control, tasks)).toMatchObject({
      via: 'latest',
      targets: [{ entryId: 'c' }],
    });
  });

  it('resolves by keyword reference, expert name and ordinal', () => {
    const byKeyword = parseTaskControl('取消查票的那个');
    expect(byKeyword && resolveTaskControl(byKeyword, tasks).targets[0]?.entryId).toBe('a');
    const byExpert = parseTaskControl('停下写作专家的那个');
    expect(byExpert && resolveTaskControl(byExpert, tasks)).toMatchObject({
      via: 'expert',
      targets: [{ entryId: 'b' }],
    });
    const byOrdinal = parseTaskControl('取消第一个');
    expect(byOrdinal && resolveTaskControl(byOrdinal, tasks).targets[0]?.entryId).toBe('a');
  });

  it('all cancels everything; unmatched specific cancel resolves to none', () => {
    const all = parseTaskControl('全部取消');
    expect(all && resolveTaskControl(all, tasks).targets).toHaveLength(3);
    const missing = parseTaskControl('取消订机票去北京的那个');
    expect(missing && resolveTaskControl(missing, tasks)).toEqual({ targets: [], via: 'none' });
  });

  it('amend/adjust fall back to latest when keywords miss', () => {
    const amend = parseTaskControl('不是周四，是周五');
    expect(amend && resolveTaskControl(amend, tasks).targets[0]?.entryId).toBe('c');
    const adjust = parseTaskControl('预算改成 3000');
    expect(adjust && resolveTaskControl(adjust, tasks).targets[0]?.entryId).toBe('c');
  });

  it('no in-flight tasks resolves to none', () => {
    const control = parseTaskControl('停下');
    expect(control && resolveTaskControl(control, [])).toEqual({ targets: [], via: 'none' });
  });
});

describe('formatUnfinishedTasks', () => {
  it('bounds count and summary length, labels phase and age', () => {
    const now = 10 * 60_000;
    const many = Array.from({ length: 9 }, (_, i) => ({
      text: `任务${i} ${'很长'.repeat(60)}`,
      agentName: '专家',
      phase: 'running' as const,
      sentAt: i * 60_000,
    }));
    const note = formatUnfinishedTasks(many, now);
    expect(note.split('\n')).toHaveLength(7); // header + 6 capped rows
    expect(note).toContain('执行中');
    expect(note).toContain('分钟前发送');
    for (const line of note.split('\n').slice(1)) {
      expect(line.length).toBeLessThan(130);
    }
    expect(formatUnfinishedTasks([], now)).toBe('');
  });
});
