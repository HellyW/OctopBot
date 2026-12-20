/**
 * Routing evaluation set: labelled messages over a fixed roster, scored
 * through the deterministic layers (heuristic + confidence-gate fusion).
 * The classifier itself is a model call and cannot run here; what this
 * pins is everything around it — clear specialist tasks must reach the
 * specialist, weak/ambiguous ones must stay on the default, and the
 * gate must fuse signals instead of vetoing to the default.
 */
import { decideRoute } from '../routing/decide';
import { makeLesson, mergeLessons } from '../routing-lessons';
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
        suggestedExpert: {
          name: '诗词专家',
          description: '格律诗词创作',
          rolePrompt: '你是诗词专家',
        },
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

describe('context priority (alpha.40, Wilson real-device feedback)', () => {
  const nasContext = {
    agentId: 'nas',
    agentName: 'NAS 管家',
    threadId: 't-nas-1',
    threadTitle: 'openlist-mount 挂载掉线',
    userText: '帮我生成一份挂载状态报告文件',
    assistantText: '报告文件已生成，包含挂载与缓存状态。',
    at: Date.now() - 60_000,
  };

  it('hand-off after generation stays with the generating expert, no classifier', () => {
    for (const message of ['把文件发我', '把刚才生成的文件发给我', '发出来', '再改一下格式']) {
      const result = decideRoute({
        message,
        candidates: roster,
        defaultAgentId: 'main',
        contextSegments: [nasContext],
        // classifierDecision undefined: a continuation must not even ask.
      });
      expect([message, result.needsClassifier]).toEqual([message, false]);
      expect([message, result.decision?.agentId, result.decision?.threadId]).toEqual([
        message,
        'nas',
        't-nas-1',
      ]);
    }
  });

  it('a classifier pick of another expert does not break a related context claim', () => {
    const result = decideRoute({
      message: '挂载报告里缓存那部分再展开说说',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasContext],
      classifierDecision: {
        agentId: 'coder',
        threadId: null,
        reason: null,
        confidence: 0.85,
        suggestedExpert: null,
        source: 'router',
      },
    });
    expect(result.decision?.agentId).toBe('nas');
    expect(result.decision?.threadId).toBe('t-nas-1');
  });

  it('explicit new topic still routes away from the context expert', () => {
    const result = decideRoute({
      message: '换个问题，黄金积存金现在能补仓吗，基金调仓要不要提醒',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasContext],
      classifierDecision: {
        agentId: 'money',
        threadId: null,
        reason: null,
        confidence: 0.9,
        suggestedExpert: null,
        source: 'router',
      },
    });
    expect(result.decision?.agentId).toBe('money');
  });

  it('short follow-up never parks on the default when context exists', () => {
    const result = decideRoute({
      message: '然后呢',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasContext],
    });
    expect(result.decision?.agentId).toBe('nas');
  });
});

describe('priority model matrix (alpha.40)', () => {
  const moneyContext = {
    agentId: 'money',
    agentName: '理财参谋',
    threadId: 't-money',
    threadTitle: '工银积存金补仓线',
    userText: '工银积存金成本 839，补仓线定多少',
    assistantText: '积存金补仓看 720-730，790 以上不追。',
    at: Date.now() - 3_600_000,
  };
  const nasContext = {
    agentId: 'nas',
    agentName: 'NAS 管家',
    threadId: 't-nas-1',
    threadTitle: 'openlist-mount 挂载掉线',
    userText: '帮我生成一份挂载状态报告文件',
    assistantText: '报告文件已生成，包含挂载与缓存状态。',
    at: Date.now() - 60_000,
  };

  it('generation chain: every continuation step stays with the generating expert', () => {
    let segments = [nasContext];
    for (const message of [
      '把文件发我',
      '再改一下格式',
      '发出来看看',
      '这个再检查一下',
      '然后呢',
    ]) {
      const result = decideRoute({
        message,
        candidates: roster,
        defaultAgentId: 'main',
        contextSegments: segments,
      });
      expect([message, result.decision?.agentId, result.decision?.threadId]).toEqual([
        message,
        'nas',
        't-nas-1',
      ]);
      segments = [{ ...nasContext, userText: message, at: Date.now() }];
    }
  });

  it('ellipsis and anaphora return to the related older segment, not the latest', () => {
    // Latest is NAS, older is money; 「那补仓线呢」 continues money.
    const result = decideRoute({
      message: '那积存金补仓线呢',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasContext, moneyContext],
      classifierDecision: null,
    });
    expect(result.decision?.agentId).toBe('money');
    expect(result.decision?.threadId).toBe('t-money');
  });

  it('naming another expert breaks the context pin', () => {
    const result = decideRoute({
      message: '让理财参谋把文件发我',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasContext],
      classifierDecision: {
        agentId: 'money',
        threadId: null,
        reason: null,
        confidence: 0.9,
        suggestedExpert: null,
        source: 'router',
      },
    });
    expect(result.decision?.agentId).toBe('money');
  });

  it('topic expert beats context only on a long self-contained high-confidence message', () => {
    const longMessage = '挂载报告先放一边，黄金积存金补仓和基金调仓比例详细分析一下，给出完整方案';
    const strong = decideRoute({
      message: longMessage,
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasContext],
      classifierDecision: {
        agentId: 'money',
        threadId: null,
        reason: null,
        confidence: 0.95,
        suggestedExpert: null,
        source: 'router',
      },
    });
    expect(strong.decision?.agentId).toBe('money');
    const weak = decideRoute({
      message: '挂载报告里缓存再展开',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasContext],
      classifierDecision: {
        agentId: 'money',
        threadId: null,
        reason: null,
        confidence: 0.95,
        suggestedExpert: null,
        source: 'router',
      },
    });
    expect(weak.decision?.agentId).toBe('nas');
  });

  it('default never steals a context continuation; without context it still parks', () => {
    const withContext = decideRoute({
      message: '把文件发我',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasContext],
      classifierDecision: {
        agentId: 'main',
        threadId: null,
        reason: null,
        confidence: 0.9,
        suggestedExpert: null,
        source: 'router',
      },
    });
    expect(withContext.decision?.agentId).toBe('nas');
    const noContext = decideRoute({
      message: '今天天气怎么样',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [],
      classifierDecision: null,
    });
    expect(noContext.decision?.agentId).toBe('main');
  });

  it('new-topic switch: explicit marker + clear domain leaves the context expert', () => {
    const result = decideRoute({
      message: '换个话题，厨房漏水传感器又触发了，灯光场景自动化也看看',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasContext],
      classifierDecision: {
        agentId: 'home',
        threadId: null,
        reason: null,
        confidence: 0.9,
        suggestedExpert: null,
        source: 'router',
      },
    });
    expect(result.decision?.agentId).toBe('home');
  });
});

describe('lesson learning rounds (alpha.40)', () => {
  it('round 1: a reassign lesson redirects the next similar message', () => {
    const lessons = mergeLessons(
      [],
      makeLesson({
        kind: 'reassign',
        message: '存储池告警了硬盘还在线吗',
        fromAgentId: 'main',
        fromAgentName: '通用助手',
        toAgentId: 'nas',
        toAgentName: 'NAS 管家',
        threadId: 't-nas-2',
        threadTitle: '群晖存储池告警',
      }),
    );
    const result = decideRoute({
      message: '存储池又告警，硬盘在线吗',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [],
      lessons,
      classifierDecision: {
        agentId: 'main',
        threadId: null,
        reason: null,
        confidence: 0.9,
        suggestedExpert: null,
        source: 'router',
      },
    });
    expect(result.decision?.agentId).toBe('nas');
    expect(result.decision?.threadId).toBe('t-nas-2');
  });

  it('round 1: manual-thread lesson reuses the chosen conversation', () => {
    const lessons = [
      makeLesson({
        kind: 'manual-thread',
        message: 'openlist 挂载掉线 rclone 缓存卡死',
        toAgentId: 'nas',
        toAgentName: 'NAS 管家',
        threadId: 't-nas-1',
        threadTitle: 'openlist-mount 挂载掉线',
      }),
    ];
    const result = decideRoute({
      message: 'rclone 缓存卡死，挂载又掉线',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [],
      lessons,
      classifierDecision: null,
    });
    expect(result.decision?.agentId).toBe('nas');
    expect(result.decision?.threadId).toBe('t-nas-1');
  });

  it('round 2: multi-expert alternation keeps each continuation with its expert', () => {
    const nasCtx = {
      agentId: 'nas',
      agentName: 'NAS 管家',
      threadId: 't-nas-1',
      threadTitle: '挂载',
      userText: '生成挂载报告文件',
      assistantText: '报告已生成',
      at: Date.now() - 300_000,
    };
    const moneyCtx = {
      agentId: 'money',
      agentName: '理财参谋',
      threadId: 't-money',
      threadTitle: '补仓线',
      userText: '积存金补仓线多少',
      assistantText: '720-730',
      at: Date.now() - 60_000,
    };
    // Latest is money; a bare hand-off goes to money (latest), a
    // topic-worded return goes back to nas.
    const bare = decideRoute({
      message: '把文件发我',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [moneyCtx, nasCtx],
    });
    expect(bare.decision?.agentId).toBe('money');
    const topical = decideRoute({
      message: '那挂载报告文件发我',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [moneyCtx, nasCtx],
    });
    expect(topical.decision?.agentId).toBe('nas');
    expect(topical.decision?.threadId).toBe('t-nas-1');
  });
});

describe('round 2 probes (alpha.40)', () => {
  const nasCtx = {
    agentId: 'nas',
    agentName: 'NAS 管家',
    threadId: 't-nas-1',
    threadTitle: '挂载',
    userText: '生成挂载报告文件',
    assistantText: '报告已生成，挂载正常',
    at: Date.now() - 60_000,
  };
  const decide = (message: string, classifierAgent = 'main', confidence = 0.9) =>
    decideRoute({
      message,
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasCtx],
      classifierDecision: {
        agentId: classifierAgent,
        threadId: null,
        reason: null,
        confidence,
        evidence: message.slice(0, 12),
        suggestedExpert: null,
        source: 'router' as const,
      },
    }).decision?.agentId;

  it('ellipsis / anaphora / next-step verbs stay with context', () => {
    for (const message of [
      '好了吗',
      '结果怎么样',
      '它为什么又掉了',
      '这个怎么处理',
      '导出一下',
      '保存下来',
      '整理成表格发我',
      '再看看',
      '确认一下没问题吧',
    ]) {
      expect([message, decide(message)]).toEqual([message, 'nas']);
    }
  });

  it('short explicit new topics leave the context expert', () => {
    expect(decide('黄金多少钱一克', 'money')).toBe('money');
    expect(decide('帮我订明天的机票去上海', 'main')).toBe('main');
    expect(decide('厨房漏水传感器离线了', 'home')).toBe('home');
    expect(decide('登录页又崩溃了查一下 bug', 'coder')).toBe('coder');
  });

  it('right-verdict lesson confirms the expert on a similar scene', () => {
    const lessons = [
      makeLesson({
        kind: 'right',
        message: '存储池硬盘健康检查',
        toAgentId: 'nas',
        toAgentName: 'NAS 管家',
        threadId: 't-nas-2',
        threadTitle: '群晖存储池告警',
      }),
    ];
    const result = decideRoute({
      message: '存储池硬盘健康再检查一下',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [],
      lessons,
      classifierDecision: null,
    });
    expect(result.decision?.agentId).toBe('nas');
  });
});

describe('round 3 probes (alpha.40)', () => {
  it('lesson changes later assignment: before parks on default, after goes to the lesson expert', () => {
    const message = '那台机器又报警了';
    const classifier = {
      agentId: 'main',
      threadId: null,
      reason: null,
      confidence: 0.9,
      evidence: '日常问题',
      suggestedExpert: null,
      source: 'router' as const,
    };
    const before = decideRoute({
      message,
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [],
      classifierDecision: classifier,
    });
    expect(before.decision?.agentId).toBe('main');
    const lessons = mergeLessons(
      [],
      makeLesson({
        kind: 'reassign',
        message,
        fromAgentId: 'main',
        fromAgentName: '通用助手',
        toAgentId: 'nas',
        toAgentName: 'NAS 管家',
        threadId: 't-nas-2',
        threadTitle: '群晖存储池告警',
        reason: '复盘：被通用词误导；下次：机器报警归 NAS 管家',
      }),
    );
    const after = decideRoute({
      message: '机器又报警了，看看什么情况',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [],
      lessons,
      classifierDecision: classifier,
    });
    expect(after.decision?.agentId).toBe('nas');
    expect(after.decision?.threadId).toBe('t-nas-2');
  });

  it('three-expert alternation returns to the first segment on topic words', () => {
    const seg = (
      agentId: string,
      agentName: string,
      threadId: string,
      userText: string,
      at: number,
    ) => ({
      agentId,
      agentName,
      threadId,
      threadTitle: userText,
      userText,
      assistantText: '已处理',
      at,
    });
    const segments = [
      seg('home', '家庭自动化', 't-home', '厨房漏水传感器提醒', Date.now() - 60_000),
      seg('money', '理财参谋', 't-money', '积存金补仓线', Date.now() - 300_000),
      seg('nas', 'NAS 管家', 't-nas-1', '挂载报告文件生成', Date.now() - 600_000),
    ];
    const back = decideRoute({
      message: '那挂载报告文件发我',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: segments,
    });
    expect(back.decision?.agentId).toBe('nas');
    const latest = decideRoute({
      message: '好了吗',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: segments,
    });
    expect(latest.decision?.agentId).toBe('home');
  });

  it('classifier prompt keeps ten context lines (longer context, alpha.40)', () => {
    const lines = Array.from({ length: 12 }, (_, i) => `第${i}段上下文→专家${i}`);
    const prompt = buildRouterPrompt('把文件发我', roster, lines, 'main');
    expect(prompt).toContain('第11段上下文');
    expect(prompt).toContain('第2段上下文');
    expect(prompt).not.toContain('第1段上下文');
    expect(prompt).toContain('上下文优先级最高');
  });
});

describe('alpha.41 optimizations (self-check / performance / fingerprint / lesson decay)', () => {
  const DAY = 86_400_000;
  const nasContext = {
    agentId: 'nas',
    agentName: 'NAS 管家',
    threadId: 't-nas-1',
    threadTitle: 'openlist-mount 挂载掉线',
    userText: '帮我生成一份挂载状态报告文件',
    assistantText: '报告文件已生成，包含挂载与缓存状态。',
    at: Date.now() - 60_000,
  };
  const classifierPick = (overrides: Record<string, unknown> = {}) => ({
    agentId: 'money',
    threadId: null,
    reason: null,
    confidence: 0.9,
    suggestedExpert: null,
    source: 'router' as const,
    ...overrides,
  });

  it('self-check: classifier leaving context without a reason pins back', () => {
    const result = decideRoute({
      message: '挂载报告里缓存那部分，黄金那块也看看',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasContext],
      classifierDecision: classifierPick(),
    });
    expect(result.decision?.agentId).toBe('nas');
    expect(result.decision?.threadId).toBe('t-nas-1');
  });

  it('self-check: a substantive leave reason lets the classifier leave', () => {
    const result = decideRoute({
      message: '挂载报告里缓存那部分，黄金那块也看看',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasContext],
      classifierDecision: classifierPick({
        evidence: '黄金积存金补仓',
        leaveContextReason: '黄金是独立的理财问题，与挂载报告无关，归理财参谋管辖',
      }),
    });
    expect(result.decision?.agentId).toBe('money');
  });

  it('router prompt demands the leave-context self-check', () => {
    const prompt = buildRouterPrompt('把文件发我', roster, [], 'main');
    expect(prompt).toContain('分配前自检');
    expect(prompt).toContain('leave_context_reason');
    const parsed = parseRouterDecision(
      '{"agent_id":"money","thread_id":null,"confidence":0.9,"leave_context_reason":"黄金与上文无关"}',
      roster,
    );
    expect(parsed?.leaveContextReason).toBe('黄金与上文无关');
  });

  it('lesson conflict: latest manual switch decides, decayed lesson does not', () => {
    const now = Date.now();
    const older = makeLesson({
      kind: 'reassign',
      message: '存储池告警了硬盘还在线吗',
      toAgentId: 'nas',
      toAgentName: 'NAS 管家',
      at: now - 10 * DAY,
    });
    const newer = makeLesson({
      kind: 'reassign',
      message: '存储池告警了硬盘还在线吗',
      fromAgentId: 'nas',
      toAgentId: 'home',
      toAgentName: '家庭自动化',
      at: now,
    });
    const conflict = decideRoute({
      message: '存储池又告警，硬盘在线吗',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [],
      lessons: [older, newer],
      now,
      classifierDecision: classifierPick({ agentId: 'main' }),
    });
    expect(conflict.decision?.agentId).toBe('home');

    const decayed = { ...older, at: now - 200 * DAY };
    const stale = decideRoute({
      message: '存储池又告警，硬盘在线吗',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [],
      lessons: [decayed],
      now,
      classifierDecision: classifierPick({ agentId: 'main' }),
    });
    // The stale lesson no longer decides; routing falls through to
    // the ordinary layers (cascade/classifier), not the lesson tier.
    expect(stale.corrected).toBe(false);
  });

  it('fingerprint: follow-up echoing assistant vocabulary returns to that segment', () => {
    const moneySegment = {
      agentId: 'money',
      agentName: '理财参谋',
      threadId: 't-money',
      threadTitle: '金价',
      userText: '金价最近怎么样',
      assistantText: '积存金补仓线看 720-730，补仓分两笔。',
      at: Date.now() - 300_000,
      fingerprint: ['积存', '补仓', '金价', '两笔'],
      topicSummary: '金价：金价最近怎么样：积存金补仓线看 720-730',
    };
    const result = decideRoute({
      message: '积存金补仓线到了吗',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasContext, moneySegment],
      classifierDecision: classifierPick({ agentId: 'main' }),
    });
    expect(result.decision?.agentId).toBe('money');
    expect(result.decision?.threadId).toBe('t-money');
  });
});

describe('default avoidance (alpha.42, 非必要不使用默认专家)', () => {
  const nasSegment = {
    agentId: 'nas',
    agentName: 'NAS 管家',
    threadId: 't-nas-1',
    threadTitle: 'openlist-mount 挂载掉线',
    userText: 'openlist 挂载掉线了',
    assistantText: '脏缓存让 rclone 卡死，已清理',
    at: Date.now() - 60_000,
  };
  const classifierDefault = {
    agentId: 'main',
    threadId: null,
    reason: null,
    confidence: 0.6,
    suggestedExpert: null,
    source: 'default' as const,
  };

  it('classifier parking on default + context expert -> context expert + thread', () => {
    const result = decideRoute({
      message: '帮我看看这个',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasSegment],
      classifierDecision: classifierDefault,
    });
    expect(result.decision?.agentId).toBe('nas');
    expect(result.decision?.threadId).toBe('t-nas-1');
  });

  it('classifier parking on default + weak topic signal -> topic expert', () => {
    const result = decideRoute({
      message: '容器最近怎么样',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [],
      classifierDecision: classifierDefault,
    });
    expect(result.decision?.agentId).toBe('nas');
  });

  it('heuristic fallback (classifier failed) + weak topic signal -> topic expert', () => {
    const result = decideRoute({
      message: '容器最近怎么样',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [],
      classifierDecision: null,
    });
    expect(result.decision?.agentId).toBe('nas');
  });

  it('confidence gate demoting a specialist pick -> pick restored, not default', () => {
    const result = decideRoute({
      message: '那个事情处理得怎么样了',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [],
      classifierDecision: {
        agentId: 'money',
        threadId: null,
        reason: null,
        confidence: 0.45,
        suggestedExpert: null,
        source: 'router',
      },
    });
    expect(result.decision?.agentId).toBe('money');
  });

  it('relevant non-decisive lesson beats the default', () => {
    const lessons = [
      makeLesson({
        kind: 'right',
        message: '存储池硬盘健康检查报告',
        toAgentId: 'nas',
        toAgentName: 'NAS 管家',
        threadId: 't-nas-2',
      }),
    ];
    const result = decideRoute({
      message: '健康检查报告出来了吗',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [],
      lessons,
      classifierDecision: classifierDefault,
    });
    expect(result.decision?.agentId).toBe('nas');
  });

  it('capability hit beats the default', () => {
    const life: RouteCandidateExpert = {
      agentId: 'life',
      name: '生活助理',
      description: '日常事务处理',
      capabilities: ['打电话', '建日程'],
      threads: [],
    };
    const result = decideRoute({
      message: '帮我打个电话给物业',
      candidates: [...roster, life],
      defaultAgentId: 'main',
      contextSegments: [],
      classifierDecision: classifierDefault,
    });
    expect(result.decision?.agentId).toBe('life');
  });

  it('necessary default: no context, no topic, no lesson, no capability', () => {
    const result = decideRoute({
      message: '帮我看看这个',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [],
      classifierDecision: classifierDefault,
    });
    expect(result.decision?.agentId).toBe('main');
  });

  it('necessary default: attachments stay in the default workspace', () => {
    const result = decideRoute({
      message: '存储池告警了看这个文件',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasSegment],
      hasAttachments: true,
      classifierDecision: classifierDefault,
    });
    expect(result.decision?.agentId).toBe('main');
  });

  it('necessary default: pending new-expert suggestion passes through', () => {
    const result = decideRoute({
      message: '帮我写一首七言律诗咏月',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasSegment],
      classifierDecision: {
        ...classifierDefault,
        suggestedExpert: { name: '诗词专家', description: '格律诗词', rolePrompt: '你是诗词专家' },
      },
    });
    expect(result.decision?.agentId).toBe('main');
    expect(result.decision?.suggestedExpert?.name).toBe('诗词专家');
  });

  it('necessary default: user names the default expert explicitly', () => {
    const result = decideRoute({
      message: '让通用助手看看容器',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasSegment],
      classifierDecision: classifierDefault,
    });
    expect(result.decision?.agentId).toBe('main');
  });

  it('necessary default: explicit topic switch with no other signal', () => {
    const result = decideRoute({
      message: '换个话题，今天天气怎么样',
      candidates: roster,
      defaultAgentId: 'main',
      contextSegments: [nasSegment],
      classifierDecision: classifierDefault,
    });
    expect(result.decision?.agentId).toBe('main');
  });

  it('prompt states default avoidance', () => {
    const prompt = buildRouterPrompt('帮我看看这个', roster, [], 'main');
    expect(prompt).toContain('非必要不使用默认专家');
    expect(prompt).toContain('绝不落默认');
  });
});

describe('alpha.48 shadow + load awareness + explanation', () => {
  const nasTwin: RouteCandidateExpert = {
    agentId: 'nas2',
    name: '服务器助手',
    description: '家庭服务器维护：存储、容器、挂载与备份',
    capabilities: ['Docker 容器巡检', '存储池与硬盘健康', 'OpenList 挂载维护'],
    topics: ['存储池', '硬盘', '挂载', '容器'],
    threads: [],
  };
  const roster48 = [...roster, nasTwin];

  it('busy topic winner yields to idle same-remit expert', () => {
    const result = decideRoute({
      message: 'rclone 缓存又卡死了，挂载掉线，存储池也告警',
      candidates: roster48,
      defaultAgentId: 'main',
      contextSegments: [],
      busyAgentIds: ['nas'],
      classifierDecision: {
        agentId: 'nas',
        threadId: null,
        reason: '挂载与存储池归 NAS 管家',
        confidence: 0.9,
        suggestedExpert: null,
        source: 'router',
      },
    });
    expect(result.decision?.agentId).toBe('nas2');
    expect(result.explanation.join('\n')).toContain('正忙');
  });

  it('busy context pin never moves (continuation stays)', () => {
    const result = decideRoute({
      message: '把文件发我',
      candidates: roster48,
      defaultAgentId: 'main',
      contextSegments: [
        {
          agentId: 'nas',
          agentName: 'NAS 管家',
          threadId: 't-nas-1',
          threadTitle: 'openlist-mount 挂载掉线',
          userText: '生成一份挂载巡检报告文件',
          assistantText: '报告已生成',
          at: Date.now(),
        },
      ],
      busyAgentIds: ['nas'],
    });
    expect(result.decision?.agentId).toBe('nas');
    expect(result.decision?.threadId).toBe('t-nas-1');
  });

  it('shadow records runner-up and margin; explanation cites evidence', () => {
    const result = decideRoute({
      message: 'rclone 缓存又卡死了，挂载掉线，存储池也告警',
      candidates: roster48,
      defaultAgentId: 'main',
      contextSegments: [],
      classifierDecision: {
        agentId: 'nas',
        threadId: null,
        reason: '挂载与存储池归 NAS 管家',
        confidence: 0.9,
        suggestedExpert: null,
        source: 'router',
      },
    });
    expect(result.shadow?.winnerAgentId).toBe(result.decision?.agentId);
    expect(result.shadow?.runnerUpAgentId).toBeTruthy();
    expect(result.shadow?.runnerUpAgentId).not.toBe(result.decision?.agentId);
    expect(result.explanation.join('\n')).toContain('第二名');
    expect(result.explanation.join('\n')).toContain('话题证据');
  });

  it('no idle comparable expert: busy winner keeps the task', () => {
    const result = decideRoute({
      message: '黄金积存金现在能补仓吗，基金调仓也看看',
      candidates: roster48,
      defaultAgentId: 'main',
      contextSegments: [],
      busyAgentIds: ['money'],
    });
    expect(result.decision?.agentId).toBe('money');
  });
});
