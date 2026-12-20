/**
 * Routing evaluation set: labelled messages over a fixed roster, scored
 * through the deterministic layers (heuristic + confidence-gate fusion).
 * The classifier itself is a model call and cannot run here; what this
 * pins is everything around it — clear specialist tasks must reach the
 * specialist, weak/ambiguous ones must stay on the default, and the
 * gate must fuse signals instead of vetoing to the default.
 */
import { decideRoute } from '../routing/decide';
import {
  applyRouterConfidenceGate,
  buildRouterPrompt,
  heuristicRoute,
  parseRouterDecision,
  type RouteCandidateExpert,
} from '../main-chat';

const roster: RouteCandidateExpert[] = [
  {
    agentId: 'main',
    name: '通用助手',
    description: '日常问答、闲聊与通用安排',
    threads: [{ threadId: 't-main', title: '周末出行计划', summary: '高铁酒店行程安排' }],
  },
  {
    agentId: 'gitlab',
    name: 'GitLab',
    description: null,
    topics: ['提交记录', '流水线', '合并请求'],
    recentConversationTitles: ['本周提交记录汇总', '流水线失败排查'],
    threads: [
      {
        threadId: 't-gl-1',
        title: '本周提交记录汇总',
        summary: '统计各仓库提交记录与合并请求',
        keywords: ['提交记录', '合并请求'],
      },
    ],
  },
  {
    agentId: 'nas',
    name: 'NAS 管家',
    description: '家庭服务器维护：存储、容器、挂载与备份',
    capabilities: ['Docker 容器巡检', '存储池与硬盘健康', 'OpenList 挂载维护'],
    topics: ['存储池', '硬盘', '挂载', '容器'],
    recentConversationTitles: ['openlist-mount 挂载掉线', '群晖存储池告警'],
    threads: [
      {
        threadId: 't-nas-1',
        title: 'openlist-mount 挂载掉线',
        summary: 'OpenList 挂载掉了，脏缓存让 rclone 卡死',
        keywords: ['openlist', '挂载', 'rclone', '缓存'],
      },
      {
        threadId: 't-nas-2',
        title: '群晖存储池告警',
        summary: '存储池丢失，硬盘在线但卷未挂载',
        keywords: ['存储池', '硬盘', '群晖'],
      },
    ],
  },
  {
    agentId: 'money',
    name: '理财参谋',
    description: '基金、黄金与资产配置',
    capabilities: ['黄金积存金补仓判断', '基金调仓提醒'],
    topics: ['黄金', '基金', '积存金', '补仓'],
    threads: [
      {
        threadId: 't-money',
        title: '工银积存金补仓线',
        summary: '黄金跌到多少补仓，720-730 区间第二笔',
        keywords: ['黄金', '积存金', '补仓'],
      },
    ],
  },
  {
    agentId: 'coder',
    name: '代码专家',
    description: '写代码、查 bug、做 code review',
    topics: ['崩溃', '登录页'],
    threads: [{ threadId: 't-code', title: '修复登录页崩溃 bug', summary: '登录页打开就崩溃' }],
  },
  {
    agentId: 'home',
    name: '家庭自动化',
    description: '米家自动化、传感器与灯光场景',
    capabilities: ['漏水传感器提醒', '灯光场景编排'],
    topics: ['传感器', '灯光', '自动化'],
    threads: [
      {
        threadId: 't-home',
        title: '厨房漏水提醒',
        summary: '漏水传感器触发后推送提醒并关阀',
        keywords: ['漏水', '传感器', '厨房'],
      },
    ],
  },
  {
    agentId: 'health',
    name: '健康顾问',
    description: '体重、睡眠与运动记录分析',
    topics: ['体重', '睡眠', '步数'],
    threads: [{ threadId: 't-health', title: '称重记录', summary: '体重变化与断食窗口' }],
  },
];

/** [message, expected expert] — specialist tasks, explicit and implicit. */
const specialistCases: [string, string][] = [
  ['rclone 缓存又卡死了，挂载掉线', 'nas'],
  ['存储池又告警了，硬盘还在线吗', 'nas'],
  ['Docker 容器巡检一下有没有挂掉的', 'nas'],
  ['OpenList 挂载维护怎么做', 'nas'],
  ['黄金积存金现在能补仓吗', 'money'],
  ['基金调仓需要提醒吗，黄金和基金比例怎么配', 'money'],
  ['积存金补仓线到了吗', 'money'],
  ['登录页崩溃 bug 还在', 'coder'],
  ['帮我做 code review，查这个崩溃 bug', 'coder'],
  ['厨房漏水传感器又触发了', 'home'],
  ['灯光场景自动化怎么编排', 'home'],
  ['漏水提醒的传感器离线了', 'home'],
  ['体重和睡眠记录分析一下', 'health'],
  ['步数和体重这周变化怎么样', 'health'],
  ['GitLab 上本周提交记录汇总一下', 'gitlab'],
  ['流水线失败了，合并请求也卡住', 'gitlab'],
  ['提交记录和合并请求统计一下', 'gitlab'],
];

/** Weak, generic or ambiguous: must stay on the default, new thread. */
const defaultCases: string[] = [
  '帮我看看这个',
  '今天天气怎么样',
  '讲个冷笑话',
  '性能怎么样',
  '帮我处理一下这个问题',
  '这个文件帮我检查一下',
  '黄金和硬盘都看看',
  '推荐一首歌',
  '明天几点起床好',
  '谢谢',
];

describe('routing eval set', () => {
  it('specialist recall: clear tasks reach the specialist', () => {
    const misses = specialistCases.filter(
      ([message, expected]) => heuristicRoute(message, roster, 'main').agentId !== expected,
    );
    // Report every miss in the failure message; allow at most one.
    expect(misses.map(([message, expected]) => `${message} -> ${expected}`)).toHaveLength(
      Math.min(misses.length, 1),
    );
    expect(misses.length).toBeLessThanOrEqual(1);
  });

  it('default precision: weak and ambiguous messages stay on the default', () => {
    for (const message of defaultCases) {
      const decision = heuristicRoute(message, roster, 'main');
      expect([message, decision.agentId]).toEqual([message, 'main']);
      expect(decision.threadId).toBeNull();
    }
  });

  it('reuses the continuing conversation, opens new for a new task', () => {
    expect(heuristicRoute('rclone 缓存又卡死了，挂载掉线', roster, 'main').threadId).toBe(
      't-nas-1',
    );
    expect(heuristicRoute('Docker 容器巡检一下', roster, 'main').threadId).toBeNull();
  });

  it('gate fusion: classifier parking on default is rescued by overwhelming local evidence', () => {
    const parked = parseRouterDecision(
      '{"agent_id":"main","thread_id":null,"confidence":0.55,"evidence":"日常问题"}',
      roster,
    );
    const gated = applyRouterConfidenceGate(
      parked!,
      roster,
      'rclone 缓存又卡死了，挂载掉线',
      'main',
    );
    expect(gated.agentId).toBe('nas');
  });

  it('gate fusion: hesitant classifier pick with local corroboration is kept', () => {
    const hesitant = parseRouterDecision(
      '{"agent_id":"money","thread_id":null,"confidence":0.55,"evidence":"黄金补仓"}',
      roster,
    );
    expect(
      applyRouterConfidenceGate(hesitant!, roster, '黄金积存金现在能补仓吗', 'main').agentId,
    ).toBe('money');
  });

  it('gate fusion: uncorroborated low confidence still falls to default', () => {
    const guess = parseRouterDecision(
      '{"agent_id":"health","thread_id":null,"confidence":0.55,"evidence":"睡眠"}',
      roster,
    );
    expect(applyRouterConfidenceGate(guess!, roster, '今天天气怎么样', 'main').agentId).toBe(
      'main',
    );
  });

  it('implicit domain ownership survives the gate (name-only expert)', () => {
    const decision = parseRouterDecision(
      '{"agent_id":"gitlab","thread_id":null,"confidence":0.72,"evidence":"提交代码"}',
      roster,
    );
    expect(
      applyRouterConfidenceGate(decision!, roster, '我本周提交了哪些代码', 'main').agentId,
    ).toBe('gitlab');
  });

  it('prompt teaches the decision procedure and keeps every expert visible', () => {
    const prompt = buildRouterPrompt('我本周提交了哪些代码', roster, [], 'main');
    expect(prompt).toContain('判定程序');
    expect(prompt).toContain('默认专家是最后兜底，不是平局裁决者');
    expect(prompt).toContain('GitLab');
    expect(prompt).toContain('本周提交记录汇总');
  });

  it('prompt roster cap keeps the default and strongest contenders, not alphabetical order', () => {
    const many: RouteCandidateExpert[] = [
      { agentId: 'main', name: '通用助手', description: null, threads: [] },
      ...Array.from({ length: 40 }, (_, i) => ({
        agentId: `e${i}`,
        name: `专家${String(i).padStart(2, '0')}`,
        description: null,
        localScore: i === 39 ? 2.5 : 0,
        threads: [],
      })),
    ];
    const prompt = buildRouterPrompt('测试消息', many, [], 'main');
    expect(prompt).toContain('"agent_id":"e39"');
    expect(prompt).toContain('"agent_id":"main"');
  });
});

describe('expert-first principle (Wilson 2026-12-20)', () => {
  it('a similar old thread under the wrong expert cannot steal the task', () => {
    // A once discussed the exact topic; B owns the remit. B must win,
    // and reuse (if any) happens only inside B.
    const experts: RouteCandidateExpert[] = [
      { agentId: 'main', name: '通用助手', description: '日常问答', threads: [] },
      {
        agentId: 'chatty',
        name: '闲聊伙伴',
        description: '陪聊、讲故事、日常闲谈',
        topics: ['闲聊', '故事'],
        threads: [
          {
            threadId: 't-chatty-1',
            title: '本周提交记录汇总',
            summary: '统计各仓库提交记录与合并请求流水线',
            keywords: ['提交记录', '合并请求', '流水线'],
          },
        ],
      },
      {
        agentId: 'gitlab',
        name: 'GitLab',
        description: '代码仓库、提交记录、流水线与合并请求管理',
        topics: ['提交记录', '流水线', '合并请求'],
        threads: [],
      },
    ];
    const decision = heuristicRoute('查一下本周提交记录和流水线状态', experts, 'main');
    expect(decision.agentId).toBe('gitlab');
    expect(decision.threadId).toBeNull();
  });

  it('router prompt states expert-first, then thread', () => {
    const prompt = buildRouterPrompt('查提交记录', roster, [], 'main');
    expect(prompt).toContain('先匹配专家、再匹配会话');
    expect(prompt).toContain('跨专家复用会话禁止');
  });
});

describe('alpha.32 cascade + capability + context (decideRoute)', () => {
  const phoneExpert: RouteCandidateExpert = {
    agentId: 'life',
    name: '生活助理',
    description: '日历日程、电话拨打、位置与提醒事项',
    capabilities: ['打电话', '建日程', '查位置'],
    topics: ['日程', '电话', '位置'],
    threads: [],
  };
  const roster2 = [...roster, phoneExpert];

  it('cascade skips the classifier on a clear specialist task', () => {
    const result = decideRoute({
      message: 'rclone 缓存又卡死了，挂载掉线，存储池也告警',
      candidates: roster2,
      defaultAgentId: 'main',
      contextSegments: [],
    });
    expect(result.needsClassifier).toBe(false);
    expect(result.decision?.agentId).toBe('nas');
  });

  it('ambiguous messages escalate to the classifier', () => {
    const result = decideRoute({
      message: '帮我看看这个',
      candidates: roster2,
      defaultAgentId: 'main',
      contextSegments: [],
    });
    expect(result.needsClassifier).toBe(true);
    expect(result.decision).toBeNull();
  });

  it('capability need routes to the expert that can act on the phone', () => {
    const result = decideRoute({
      message: '打电话给 10086 查话费，再建个日程明天提醒我',
      candidates: roster2,
      defaultAgentId: 'main',
      contextSegments: [],
      classifierDecision: null,
    });
    expect(result.decision?.agentId).toBe('life');
  });

  it('context follow-up returns to the related segment expert + thread', () => {
    const result = decideRoute({
      message: '那补仓线恢复了吗',
      candidates: roster2,
      defaultAgentId: 'main',
      contextSegments: [
        {
          agentId: 'money',
          agentName: '理财参谋',
          threadId: 't-money',
          threadTitle: '工银积存金补仓线',
          userText: '黄金积存金补仓线到了吗',
          assistantText: '还没到 720-730 区间',
          at: Date.now(),
        },
      ],
      classifierDecision: {
        agentId: 'main',
        threadId: null,
        reason: null,
        confidence: 0.55,
        suggestedExpert: null,
        source: 'default',
      },
    });
    expect(result.decision?.agentId).toBe('money');
    expect(result.decision?.threadId).toBe('t-money');
  });

  it('no-match suggestion passes through for the caller to ask', () => {
    const result = decideRoute({
      message: '帮我写一首七言律诗咏月',
      candidates: roster2,
      defaultAgentId: 'main',
      contextSegments: [],
      classifierDecision: {
        agentId: 'main',
        threadId: null,
        reason: null,
        confidence: 0.8,
        suggestedExpert: { name: '诗词专家', description: '格律诗词创作', rolePrompt: '你是诗词专家' },
        source: 'router',
      },
    });
    expect(result.decision?.suggestedExpert?.name).toBe('诗词专家');
  });

  it('eval accuracy: cascade+heuristic layers keep specialist recall', () => {
    let correct = 0;
    for (const [message, expected] of specialistCases) {
      const result = decideRoute({
        message,
        candidates: roster2,
        defaultAgentId: 'main',
        contextSegments: [],
        classifierDecision: null,
      });
      if (result.decision?.agentId === expected) correct += 1;
    }
    expect(correct / specialistCases.length).toBeGreaterThanOrEqual(0.9);
  });
});

describe('classifier expert exclusion', () => {
  it('never selects the classifier expert, by name or id', () => {
    const withClassifier: RouteCandidateExpert[] = [
      ...roster,
      {
        agentId: 'classifier-1',
        name: '主聊路由 · 分类',
        description: '系统专家：仅供主聊分配消息，请勿手动对话',
        topics: ['黄金', '基金', '积存金', '补仓', '挂载', '存储池'],
        threads: [],
      },
    ];
    for (const message of ['黄金积存金现在能补仓吗', '存储池告警挂载掉线']) {
      const byName = decideRoute({
        message,
        candidates: withClassifier,
        defaultAgentId: 'main',
        contextSegments: [],
        classifierDecision: null,
      });
      expect(byName.decision?.agentId).not.toBe('classifier-1');
      const byId = decideRoute({
        message,
        candidates: withClassifier.map(row =>
          row.agentId === 'classifier-1' ? { ...row, name: '改名了' } : row,
        ),
        defaultAgentId: 'main',
        contextSegments: [],
        classifierAgentId: 'classifier-1',
        classifierDecision: {
          agentId: 'classifier-1',
          threadId: null,
          reason: null,
          confidence: 0.95,
          suggestedExpert: null,
          source: 'router',
        },
      });
      expect(byId.decision?.agentId).not.toBe('classifier-1');
    }
  });
});
