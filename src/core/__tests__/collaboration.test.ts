import {
  buildStepForwardText,
  COLLABORATION_PRIOR_SUMMARY_LIMIT,
  collaborationSummary,
  parseCollaborationPlan,
  planCollaboration,
  summarizeStepResult,
  topoOrder,
  type CollaborationPlan,
} from '../collaboration';

describe('planCollaboration sequential chains', () => {
  it('chains 先…然后 with a dependency on the previous step', () => {
    expect(planCollaboration('先查一下明天的天气，然后订一张去上海的机票')).toEqual({
      mode: 'sequential',
      steps: [
        { id: 'step-1', text: '查一下明天的天气', dependsOn: [] },
        { id: 'step-2', text: '订一张去上海的机票', dependsOn: ['step-1'] },
      ],
    });
  });

  it('chains 接着/最后 and keeps 帮我 on the first step', () => {
    const plan = planCollaboration(
      '帮我先整理本周的会议纪要，接着把纪要发到项目群里，最后更新下周的排期表',
    );
    expect(plan?.mode).toBe('sequential');
    expect(plan?.steps.map(step => step.text)).toEqual([
      '帮我整理本周的会议纪要',
      '把纪要发到项目群里',
      '更新下周的排期表',
    ]);
    expect(plan?.steps.map(step => step.dependsOn)).toEqual([[], ['step-1'], ['step-2']]);
  });

  it('accepts 再 behind punctuation and 然后再 as one connective', () => {
    expect(
      planCollaboration('先检查服务器的磁盘空间，再清理过期的日志文件')?.steps.map(
        step => step.text,
      ),
    ).toEqual(['检查服务器的磁盘空间', '清理过期的日志文件']);
    expect(
      planCollaboration('先查一下明天的天气，然后再订一张机票')?.steps.map(step => step.text),
    ).toEqual(['查一下明天的天气', '订一张机票']);
  });

  it('allows a later step to point back at the previous result', () => {
    const plan = planCollaboration('先查一下明天的天气，然后把它发到项目群里');
    expect(plan?.steps[1].text).toBe('把它发到项目群里');
  });

  it('chains 第一步…第二步 in Chinese and Arabic numerals', () => {
    expect(
      planCollaboration('第一步：查一下明天的天气；第二步：订一张去上海的机票')?.steps.map(
        step => step.text,
      ),
    ).toEqual(['查一下明天的天气', '订一张去上海的机票']);
    const plan = planCollaboration('第1步整理会议纪要，第2步把纪要发到群里，第3步更新排期表');
    expect(plan?.mode).toBe('sequential');
    expect(plan?.steps).toHaveLength(3);
    expect(plan?.steps[2].dependsOn).toEqual(['step-2']);
  });

  it('accepts a short intro before the markers', () => {
    expect(
      planCollaboration('出差准备：先订一张去上海的机票，然后订一间市中心的酒店')?.steps,
    ).toHaveLength(2);
    expect(
      planCollaboration('以下几件事：第一步查一下天气情况，第二步订一张机票')?.steps,
    ).toHaveLength(2);
  });
});

describe('planCollaboration parallel plans', () => {
  it('turns a numbered list into independent steps', () => {
    expect(planCollaboration('1. 查一下明天的天气 2. 帮我订一张去上海的机票')).toEqual({
      mode: 'parallel',
      steps: [
        { id: 'step-1', text: '查一下明天的天气', dependsOn: [] },
        { id: 'step-2', text: '帮我订一张去上海的机票', dependsOn: [] },
      ],
    });
  });

  it('turns semicolon clauses with a parallel marker into independent steps', () => {
    const plan = planCollaboration('查一下明天的天气；同时帮我订一张去上海的机票');
    expect(plan?.mode).toBe('parallel');
    expect(plan?.steps.every(step => step.dependsOn.length === 0)).toBe(true);
  });
});

describe('planCollaboration refuses to split', () => {
  it('leaves single tasks and ordinary sentences alone', () => {
    expect(planCollaboration('帮我查一下明天的天气')).toBeNull();
    expect(planCollaboration('')).toBeNull();
    expect(planCollaboration('查一下天气，订一张机票，订一间酒店')).toBeNull();
    expect(planCollaboration('查一下明天的天气，然后订一张机票')).toBeNull();
  });

  it('does not split code, URLs, quotes or questions', () => {
    expect(planCollaboration('先运行这段代码 ```\nconst a = 1;\n```，然后把结果发给我')).toBeNull();
    expect(planCollaboration('先打开 https://example.com/page 看看，然后把标题抄下来')).toBeNull();
    expect(planCollaboration('先查一下明天的天气怎么样？然后订一张机票')).toBeNull();
    expect(planCollaboration('他说“先查天气，然后订机票”这两件事')).toBeNull();
  });

  it('does not split short, duplicate or over-long chains', () => {
    expect(planCollaboration('先查一下明天的天气，然后订票')).toBeNull();
    expect(planCollaboration('先查一下明天的天气，然后查一下明天的天气')).toBeNull();
    expect(
      planCollaboration(
        '先查一下天气情况，然后订一张机票，接着订一间酒店，再租一辆车子，最后买一份保险',
      ),
    ).toBeNull();
  });

  it('does not split malformed or mixed-marker structure', () => {
    expect(planCollaboration('先查一下明天的天气，最后订一张机票，然后订一间酒店')).toBeNull();
    expect(planCollaboration('先查一下明天的天气，然后订一张机票；同时订一间酒店')).toBeNull();
    expect(planCollaboration('第一步查一下明天的天气，第三步订一张机票')).toBeNull();
    expect(planCollaboration('第一步先查一下明天的天气')).toBeNull();
  });
});

describe('parseCollaborationPlan', () => {
  const agents = ['weather', 'booking', 'hotel'];

  it('parses a sequential plan with experts and dependencies', () => {
    const plan = parseCollaborationPlan(
      JSON.stringify({
        steps: [
          { text: '查一下明天的天气', agent_id: 'weather', depends_on: [] },
          { text: '根据天气订一张机票', agent_id: 'booking', depends_on: [0] },
        ],
      }),
      agents,
    );
    expect(plan).toEqual({
      mode: 'sequential',
      steps: [
        { id: 'step-1', text: '查一下明天的天气', dependsOn: [], agentId: 'weather' },
        { id: 'step-2', text: '根据天气订一张机票', dependsOn: ['step-1'], agentId: 'booking' },
      ],
    });
  });

  it('tolerates fences, prose, camelCase and missing fields', () => {
    const plan = parseCollaborationPlan(
      '计划如下：\n```json\n{"steps":[{"text":"查一下明天的天气","agentId":"weather"},' +
        '{"text":"订一张去上海的机票","agent_id":"booking","depends_on":["0"]}]}\n```',
      agents,
    );
    expect(plan?.mode).toBe('sequential');
    expect(plan?.steps[1].dependsOn).toEqual(['step-1']);

    const unassigned = parseCollaborationPlan(
      '{"steps":[{"text":"查一下明天的天气"},{"text":"订一张去上海的机票"}]}',
      agents,
    );
    expect(unassigned?.mode).toBe('parallel');
    expect(unassigned?.steps[0].agentId).toBeUndefined();
  });

  it('derives mixed mode from a partial dependency shape', () => {
    const plan = parseCollaborationPlan(
      JSON.stringify({
        steps: [
          { text: '查一下明天的天气', agent_id: 'weather' },
          { text: '根据天气订一张机票', agent_id: 'booking', depends_on: [0] },
          { text: '订一间市中心的酒店', agent_id: 'hotel' },
        ],
      }),
      agents,
    );
    expect(plan?.mode).toBe('mixed');
  });

  it('rejects unknown experts, cycles and bad dependencies', () => {
    const withSteps = (steps: unknown) => JSON.stringify({ steps });
    expect(
      parseCollaborationPlan(
        withSteps([
          { text: '查一下明天的天气', agent_id: 'nobody' },
          { text: '订一张去上海的机票', agent_id: 'booking' },
        ]),
        agents,
      ),
    ).toBeNull();
    expect(
      parseCollaborationPlan(
        withSteps([
          { text: '查一下明天的天气', depends_on: [1] },
          { text: '订一张去上海的机票', depends_on: [0] },
        ]),
        agents,
      ),
    ).toBeNull();
    expect(
      parseCollaborationPlan(
        withSteps([{ text: '查一下明天的天气', depends_on: [0] }, { text: '订一张去上海的机票' }]),
        agents,
      ),
    ).toBeNull();
    expect(
      parseCollaborationPlan(
        withSteps([{ text: '查一下明天的天气' }, { text: '订一张去上海的机票', depends_on: [2] }]),
        agents,
      ),
    ).toBeNull();
    expect(
      parseCollaborationPlan(
        withSteps([
          { text: '查一下明天的天气' },
          { text: '订一张去上海的机票', depends_on: 'step-1' },
        ]),
        agents,
      ),
    ).toBeNull();
  });

  it('rejects wrong step counts, short or duplicate steps, and non-JSON', () => {
    expect(parseCollaborationPlan('{"steps":[{"text":"查一下明天的天气"}]}', agents)).toBeNull();
    expect(
      parseCollaborationPlan(
        JSON.stringify({
          steps: Array.from({ length: 5 }, (_, index) => ({ text: `处理第${index}件具体的事务` })),
        }),
        agents,
      ),
    ).toBeNull();
    expect(
      parseCollaborationPlan('{"steps":[{"text":"查天气"},{"text":"订一张去上海的机票"}]}', agents),
    ).toBeNull();
    expect(
      parseCollaborationPlan(
        '{"steps":[{"text":"查一下明天的天气"},{"text":"查一下明天的天气"}]}',
        agents,
      ),
    ).toBeNull();
    expect(parseCollaborationPlan('我觉得可以分两步做', agents)).toBeNull();
    expect(parseCollaborationPlan('', agents)).toBeNull();
  });
});

describe('topoOrder', () => {
  it('orders dependencies first, stable by plan order', () => {
    const plan: CollaborationPlan = {
      mode: 'mixed',
      steps: [
        { id: 'step-1', text: '汇总前面的结果', dependsOn: ['step-3'] },
        { id: 'step-2', text: '查一下天气情况', dependsOn: [] },
        { id: 'step-3', text: '订一张机票', dependsOn: [] },
      ],
    };
    expect(topoOrder(plan)).toEqual(['step-2', 'step-3', 'step-1']);
    const chain = planCollaboration('先查一下明天的天气，然后订一张机票，最后订一间酒店');
    expect(chain && topoOrder(chain)).toEqual(['step-1', 'step-2', 'step-3']);
  });

  it('throws on a cycle or an unknown dependency', () => {
    expect(() =>
      topoOrder({
        steps: [
          { id: 'step-1', text: '第一件事', dependsOn: ['step-2'] },
          { id: 'step-2', text: '第二件事', dependsOn: ['step-1'] },
        ],
      }),
    ).toThrow(/cycle/);
    expect(() =>
      topoOrder({ steps: [{ id: 'step-1', text: '第一件事', dependsOn: ['step-9'] }] }),
    ).toThrow(/unknown/);
  });
});

describe('summarizeStepResult and buildStepForwardText', () => {
  it('collapses whitespace and truncates to the limit', () => {
    expect(summarizeStepResult('  明天晴，\n 最高 25 度  ')).toBe('明天晴， 最高 25 度');
    const summary = summarizeStepResult('长'.repeat(500), 50);
    expect([...summary]).toHaveLength(50);
    expect(summary.endsWith('…')).toBe(true);
    expect(summarizeStepResult('任意文本', 0)).toBe('');
    expect(summarizeStepResult('任意文本', 1)).toBe('…');
  });

  it('forwards the step verbatim when there is no prior result', () => {
    const step = { id: 'step-1', text: '查一下明天的天气', dependsOn: [] };
    expect(buildStepForwardText(step, [])).toBe('查一下明天的天气');
    expect(buildStepForwardText(step, [{ stepId: 'step-0', summary: '   ' }])).toBe(
      '查一下明天的天气',
    );
  });

  it('injects prior summaries ahead of the current task, bounded', () => {
    const step = { id: 'step-2', text: '根据天气订一张机票', dependsOn: ['step-1'] };
    const forwarded = buildStepForwardText(step, [
      { stepId: 'step-1', agentName: '天气专家', summary: '明天晴，最高 25 度' },
    ]);
    expect(forwarded).toContain('[天气专家] 明天晴，最高 25 度');
    expect(forwarded).toContain('当前任务：根据天气订一张机票');

    const long = buildStepForwardText(step, [
      { stepId: 'step-1', agentName: '天气专家', summary: '晴'.repeat(2000) },
    ]);
    expect(long).toContain('…');
    expect([...long].length).toBeLessThan(COLLABORATION_PRIOR_SUMMARY_LIMIT + 100);
  });

  it('caps the number of injected prior results', () => {
    const step = { id: 'step-5', text: '汇总所有前面的结果', dependsOn: [] };
    const forwarded = buildStepForwardText(
      step,
      Array.from({ length: 5 }, (_, index) => ({
        stepId: `step-${index + 1}`,
        agentName: `专家${index + 1}`,
        summary: `第${index + 1}步的结果摘要`,
      })),
    );
    expect(forwarded).toContain('专家3');
    expect(forwarded).not.toContain('专家4');
  });
});

describe('collaborationSummary', () => {
  it('lists expert, status and summary per step, marking failures retryable', () => {
    const summary = collaborationSummary([
      {
        text: '查一下明天的天气',
        agentName: '天气专家',
        status: 'done',
        result: '明天晴，最高 25 度',
      },
      {
        text: '订一张去上海的机票',
        agentName: '订票专家',
        status: 'failed',
        error: '网络超时',
      },
      { text: '订一间市中心的酒店', agentId: 'hotel', status: 'pending' },
    ]);
    expect(summary).toContain('1/3 已完成');
    expect(summary).toContain('[天气专家] 已完成：查一下明天的天气 — 明天晴，最高 25 度');
    expect(summary).toContain('[订票专家] 失败（可重试）：订一张去上海的机票 — 网络超时');
    expect(summary).toContain('[hotel] 等待中：订一间市中心的酒店');
  });

  it('handles no steps and unnamed experts', () => {
    expect(collaborationSummary([])).toBe('暂无协同步骤。');
    expect(collaborationSummary([{ text: '查一下明天的天气', status: 'running' }])).toContain(
      '[未指定专家] 进行中',
    );
  });
});
