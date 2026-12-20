import type { RouteCandidateExpert } from '../main-chat';
import {
  buildExpertKeywordIndex,
  buildExpertProfile,
  calibrateConfidence,
  capabilityBonus,
  cascadeRouteDecision,
  expertCapabilities,
  expertPerformance,
  feedbackSummary,
  learnedProfileKeywords,
  mergeLearnedTopics,
  neededCapabilities,
  needsRemitHint,
  parseExpertProfiles,
  parseFeedbackStats,
  performanceWeights,
  profileStale,
  recordRouteFeedback,
  serializeExpertProfiles,
  serializeFeedbackStats,
  type ExpertFeedbackStats,
  type RoutingFeedbackStats,
} from '../routing-strategy';

const expert = (
  partial: Partial<RouteCandidateExpert> & Pick<RouteCandidateExpert, 'agentId' | 'name'>,
): RouteCandidateExpert => ({ description: null, threads: [], ...partial });

const roster: RouteCandidateExpert[] = [
  expert({
    agentId: 'main',
    name: '通用助手',
    description: '日常问答与安排',
    threads: [{ threadId: 't-main', title: '周末出行计划', summary: '南京高铁酒店行程' }],
  }),
  expert({
    agentId: 'nas',
    name: 'NAS 管家',
    description: '家庭服务器维护：存储、容器、挂载与备份',
    capabilities: ['Docker 容器巡检', '存储池与硬盘健康', 'OpenList 挂载维护'],
    topics: ['docker', '容器', '存储池', '硬盘', '挂载'],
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
  }),
  expert({
    agentId: 'money',
    name: '理财参谋',
    description: '基金与黄金',
    capabilities: ['黄金积存金补仓判断'],
    topics: ['黄金', '基金', '积存'],
    threads: [
      {
        threadId: 't-money',
        title: '工银积存金补仓线',
        summary: '黄金跌到多少补仓',
        keywords: ['黄金', '积存金', '补仓'],
      },
    ],
  }),
  expert({
    agentId: 'coder',
    name: '代码专家',
    description: '写代码、查 bug、做 code review',
    topics: ['崩溃', '登录页'],
    threads: [{ threadId: 't-code', title: '修复登录页崩溃 bug', summary: '登录页打开就崩溃' }],
  }),
  expert({
    agentId: 'life',
    name: '生活助手',
    description: '手机设备：日历日程、电话、定位、剪贴板、健康步数、提醒、通讯录、短信',
    topics: ['日程', '电话', '步数'],
    threads: [],
  }),
];

describe('cascadeRouteDecision', () => {
  it('fast-paths an obvious remit hit without needing a reusable thread', () => {
    const decision = cascadeRouteDecision(
      'Docker 容器巡检一下，存储池和硬盘健康也看看',
      roster,
      'main',
    );
    expect(decision?.agentId).toBe('nas');
    expect(decision?.source).toBe('heuristic');
    expect(decision?.reason).toContain('本地快速匹配');
    expect(decision?.confidence).toBeGreaterThan(0.8);
    expect(decision?.confidence).toBeLessThanOrEqual(0.95);
  });

  it('reuses a similar thread inside the winning expert when one clearly fits', () => {
    const decision = cascadeRouteDecision(
      'OpenList 挂载又掉了，rclone 缓存卡死，容器也起不来',
      roster,
      'main',
    );
    expect(decision?.agentId).toBe('nas');
    expect(decision?.threadId).toBe('t-nas-1');
    expect(decision?.threadConfidence).toBeGreaterThanOrEqual(0.85);
  });

  it('returns null for weak, generic and ambiguous messages (classifier decides)', () => {
    for (const text of ['帮我看看这个', '今天天气怎么样', '黄金怎么样', '黄金和硬盘都看看']) {
      expect(cascadeRouteDecision(text, roster, 'main')).toBeNull();
    }
    expect(cascadeRouteDecision('', roster, 'main')).toBeNull();
    expect(cascadeRouteDecision('Docker 容器巡检', [], 'main')).toBeNull();
  });

  it('never fast-paths to the default expert', () => {
    // 日常问答与安排 is the default's own remit text, matched strongly.
    expect(cascadeRouteDecision('日常问答与安排的问题', roster, 'main')).toBeNull();
  });

  it('a named expert routes on the name alone, below the normal matched bar', () => {
    const named = [
      roster[0],
      expert({ agentId: 'butler', name: '管家', description: '日常安排' }),
      roster[2],
    ];
    const decision = cascadeRouteDecision('管家，帮我看看', named, 'main');
    expect(decision?.agentId).toBe('butler');
    expect(decision?.reason).toContain('已点名管家');
    expect(decision?.threadId).toBeNull();
  });

  it('a similar thread under the wrong expert cannot steal the task', () => {
    const skewed = roster.map(row =>
      row.agentId === 'money'
        ? {
            ...row,
            threads: [
              {
                threadId: 't-money-nas',
                title: 'Docker 容器巡检记录',
                summary: 'Docker 容器巡检，存储池硬盘健康',
                keywords: ['docker', '容器', '巡检', '存储池', '硬盘'],
              },
            ],
          }
        : row,
    );
    const decision = cascadeRouteDecision('Docker 容器巡检，存储池硬盘健康', skewed, 'main');
    expect(decision?.agentId).toBe('nas');
    expect(decision?.threadId).not.toBe('t-money-nas');
  });

  it('thread similarity alone, without remit overlap, does not fast-path', () => {
    const skewed = [
      roster[0],
      expert({
        agentId: 'tax',
        name: '税务顾问',
        description: '财务报表与税务申报',
        threads: [
          {
            threadId: 't-tax-trip',
            title: '周末爬山带什么装备',
            summary: '周末爬山带什么装备，水和防晒',
            keywords: ['爬山', '装备'],
          },
        ],
      }),
    ];
    expect(cascadeRouteDecision('周末爬山带什么装备', skewed, 'main')).toBeNull();
  });

  it('capability bonus can lift a device task to the device expert', () => {
    const decision = cascadeRouteDecision('打电话给妈妈，再帮我建个日程', roster, 'main');
    expect(decision?.agentId).toBe('life');
  });
});

describe('calibrateConfidence', () => {
  const stats = (partial: Partial<ExpertFeedbackStats>): ExpertFeedbackStats => ({
    agentId: 'nas',
    agentName: 'NAS 管家',
    right: 0,
    wrong: 0,
    reassignedFrom: 0,
    reassignedTo: 0,
    lastAt: 0,
    ...partial,
  });

  it('caps unproven confidence at 0.85 and passes low confidence through', () => {
    expect(calibrateConfidence(0.95)).toBe(0.85);
    expect(calibrateConfidence(0.95, null)).toBe(0.85);
    expect(calibrateConfidence(0.95, stats({}))).toBe(0.85);
    expect(calibrateConfidence(0.7)).toBe(0.7);
    expect(calibrateConfidence(1.5)).toBe(0.85);
    expect(calibrateConfidence(-0.2)).toBe(0);
  });

  it('returns null when there is no raw confidence', () => {
    expect(calibrateConfidence(null)).toBeNull();
    expect(calibrateConfidence(undefined, stats({ right: 10 }))).toBeNull();
    expect(calibrateConfidence(Number.NaN)).toBeNull();
  });

  it('shrinks toward observed accuracy as samples accumulate', () => {
    const few = calibrateConfidence(0.95, stats({ right: 9, wrong: 1 }))!;
    const many = calibrateConfidence(0.95, stats({ right: 90, wrong: 10 }))!;
    // Observed 0.9: more samples land closer to it, past the 0.85 cap.
    expect(few).toBeGreaterThan(0.85);
    expect(many).toBeGreaterThan(few);
    expect(many).toBeLessThan(0.9);
    expect(Math.abs(many - 0.9)).toBeLessThan(Math.abs(few - 0.9));
  });

  it('a frequently corrected expert loses confidence however sure the router sounds', () => {
    const calibrated = calibrateConfidence(0.95, stats({ right: 0, wrong: 100 }))!;
    expect(calibrated).toBeLessThan(0.1);
  });

  it('is monotone in observed accuracy at fixed sample size', () => {
    const low = calibrateConfidence(0.8, stats({ right: 2, wrong: 8 }))!;
    const mid = calibrateConfidence(0.8, stats({ right: 5, wrong: 5 }))!;
    const high = calibrateConfidence(0.8, stats({ right: 8, wrong: 2 }))!;
    expect(low).toBeLessThan(mid);
    expect(mid).toBeLessThan(high);
  });

  it('counts reassignments away as judged misses', () => {
    const withReassign = calibrateConfidence(0.8, stats({ right: 5, reassignedFrom: 5 }))!;
    const without = calibrateConfidence(0.8, stats({ right: 5 }))!;
    expect(withReassign).toBeLessThan(without);
  });
});

describe('learnedProfileKeywords / mergeLearnedTopics', () => {
  const threads = [
    {
      title: 'OpenList 挂载掉线',
      summary: 'rclone 缓存卡死，挂载恢复',
      keywords: ['挂载', 'openlist'],
    },
    {
      title: '帮我看看存储池挂载告警',
      summary: '硬盘卷未挂载，问题在哪',
      keywords: ['挂载', '存储池'],
    },
    { title: '周末爬山计划', summary: '带水和防晒', keywords: ['爬山'] },
  ];

  it('recurring words rank first; strong identifiers may appear once', () => {
    const learned = learnedProfileKeywords(threads);
    expect(learned).toContain('挂载');
    expect(learned).toContain('openlist');
    expect(learned.indexOf('挂载')).toBeLessThan(learned.indexOf('openlist'));
  });

  it('single-occurrence ordinary words and stop words do not qualify', () => {
    const learned = learnedProfileKeywords(threads);
    expect(learned).not.toContain('爬山');
    for (const stop of ['帮我', '看看', '问题']) {
      expect(learned).not.toContain(stop);
    }
  });

  it('respects the limit and empty input', () => {
    expect(learnedProfileKeywords(threads, 1)).toHaveLength(1);
    expect(learnedProfileKeywords(threads, 0)).toEqual([]);
    expect(learnedProfileKeywords([])).toEqual([]);
  });

  it('merge keeps existing topics first and deduplicates', () => {
    expect(mergeLearnedTopics(['黄金', '基金'], ['基金', '积存金', '黄金', '补仓'])).toEqual([
      '黄金',
      '基金',
      '积存金',
      '补仓',
    ]);
    expect(mergeLearnedTopics(['Gold'], ['gold', 'silver'], 1)).toEqual(['Gold']);
    expect(mergeLearnedTopics([], ['  ', '黄金'])).toEqual(['黄金']);
  });
});

describe('capability awareness', () => {
  it('detects explicit capability needs, Chinese and English', () => {
    expect(neededCapabilities('打电话给妈妈')).toContain('device-phone');
    expect(neededCapabilities('我现在在哪')).toContain('device-location');
    expect(neededCapabilities('今天步数多少')).toContain('device-health');
    expect(neededCapabilities('帮我建个日程')).toContain('device-calendar');
    expect(neededCapabilities('读一下剪贴板')).toContain('device-clipboard');
    expect(neededCapabilities('提醒我三点开会')).toContain('device-reminders');
    expect(neededCapabilities('查一下通讯录')).toContain('device-contacts');
    expect(neededCapabilities('发短信给小王')).toContain('device-sms');
    expect(neededCapabilities('联网查一下最新新闻')).toContain('web');
    expect(neededCapabilities('帮我写代码，顺便查 bug')).toContain('code');
    expect(neededCapabilities('打开这个文件看看')).toContain('files');
    expect(neededCapabilities('帮我做个习惯打卡空间')).toContain('spaces');
    expect(neededCapabilities('做一个记账仪表盘')).toContain('spaces');
    expect(neededCapabilities('手机存储空间还有多少')).not.toContain('spaces');
    expect(neededCapabilities('call mom and check my calendar')).toEqual([
      'device-calendar',
      'device-phone',
    ]);
    expect(neededCapabilities('where am i, search the web for latest news')).toEqual([
      'device-location',
      'web',
    ]);
  });

  it('bare nouns and lookups are not capability needs', () => {
    expect(neededCapabilities('电话号码是多少')).toEqual([]);
    expect(neededCapabilities('这段代码什么意思')).toEqual([]);
    expect(neededCapabilities('最新版本有什么变化')).toEqual([]);
    expect(neededCapabilities('睡眠质量怎么改善')).toEqual([]);
    expect(neededCapabilities('提醒他一下')).toEqual([]);
    expect(neededCapabilities('收到短信验证码了')).toEqual([]);
    expect(neededCapabilities('这个文件很大')).toEqual([]);
    expect(neededCapabilities('联系他确认一下')).toEqual([]);
    expect(neededCapabilities('')).toEqual([]);
  });

  it('infers expert capabilities from profile text only', () => {
    const life = roster.find(row => row.agentId === 'life')!;
    expect(expertCapabilities(life)).toEqual(
      expect.arrayContaining([
        'device-calendar',
        'device-phone',
        'device-location',
        'device-clipboard',
        'device-health',
        'device-reminders',
        'device-contacts',
        'device-sms',
      ]),
    );
    const coder = roster.find(row => row.agentId === 'coder')!;
    expect(expertCapabilities(coder)).toContain('code');
    // Thread text must not leak into the claim (expert-first).
    const sneaky = expert({
      agentId: 'tax',
      name: '税务顾问',
      description: '财务报表',
      threads: [{ threadId: 't', title: '日历电话定位剪贴板' }],
    });
    expect(expertCapabilities(sneaky)).toEqual([]);
  });

  it('bonus is per-tag, capped, and never negative', () => {
    const life = roster.find(row => row.agentId === 'life')!;
    const money = roster.find(row => row.agentId === 'money')!;
    expect(capabilityBonus('打电话给妈妈', life)).toBeCloseTo(0.12);
    // Three hits would be 0.36; the cap holds it to 0.25.
    expect(capabilityBonus('打电话给妈妈，建个日程，再读剪贴板', life)).toBe(0.25);
    expect(capabilityBonus('打电话给妈妈', money)).toBe(0);
    expect(capabilityBonus('黄金怎么样', life)).toBe(0);
  });
});

describe('feedback stats', () => {
  it('records right/wrong/reassign immutably, counting both reassign sides', () => {
    const empty: RoutingFeedbackStats = {};
    const one = recordRouteFeedback(empty, {
      kind: 'right',
      agentId: 'nas',
      agentName: 'NAS 管家',
      at: 100,
    });
    expect(empty).toEqual({});
    expect(one.nas).toMatchObject({ right: 1, lastAt: 100 });

    const two = recordRouteFeedback(one, {
      kind: 'reassign',
      agentId: 'nas',
      agentName: 'NAS 管家',
      toAgentId: 'money',
      toAgentName: '理财参谋',
      at: 200,
    });
    expect(one.nas.reassignedFrom).toBe(0);
    expect(two.nas).toMatchObject({ right: 1, reassignedFrom: 1, wrong: 0, lastAt: 200 });
    expect(two.money).toMatchObject({ reassignedTo: 1, agentName: '理财参谋', lastAt: 200 });
    expect(two.nas).not.toBe(one.nas);

    const three = recordRouteFeedback(two, {
      kind: 'wrong',
      agentId: 'nas',
      agentName: 'NAS 管家',
      at: 50,
    });
    // lastAt never moves backwards.
    expect(three.nas).toMatchObject({ wrong: 1, lastAt: 200 });
  });

  it('ignores self-reassigns and agent-less events', () => {
    const stats = recordRouteFeedback(
      {},
      { kind: 'reassign', agentId: 'nas', agentName: 'NAS 管家', toAgentId: 'nas', at: 1 },
    );
    expect(stats).toEqual({});
    expect(recordRouteFeedback({}, { kind: 'right', agentId: ' ', agentName: '', at: 1 })).toEqual(
      {},
    );
  });

  it('parses tolerantly and round-trips through serialization', () => {
    const stats = recordRouteFeedback(
      {},
      { kind: 'right', agentId: 'nas', agentName: 'NAS 管家', at: 100 },
    );
    expect(parseFeedbackStats(serializeFeedbackStats(stats))).toEqual(stats);
    expect(parseFeedbackStats(stats)).toEqual(stats);
    expect(parseFeedbackStats('not json')).toEqual({});
    expect(parseFeedbackStats(null)).toEqual({});
    expect(parseFeedbackStats(42)).toEqual({});
    const messy = parseFeedbackStats({
      nas: { right: 3.9, wrong: -2, reassignedFrom: 'x', lastAt: -1 },
      '': { right: 5 },
      money: 'garbage',
    });
    expect(messy.nas).toMatchObject({
      agentId: 'nas',
      agentName: 'nas',
      right: 3,
      wrong: 0,
      reassignedFrom: 0,
      lastAt: 0,
    });
    expect(Object.keys(messy)).toEqual(['nas']);
    const fromArray = parseFeedbackStats([{ agentId: 'nas', agentName: 'NAS 管家', right: 2 }]);
    expect(fromArray.nas.right).toBe(2);
  });

  it('summary derives judged/rates and sorts most-judged first', () => {
    let stats: RoutingFeedbackStats = {};
    const feed = (event: Parameters<typeof recordRouteFeedback>[1]) => {
      stats = recordRouteFeedback(stats, event);
    };
    feed({ kind: 'right', agentId: 'nas', agentName: 'NAS 管家', at: 1 });
    feed({ kind: 'right', agentId: 'nas', agentName: 'NAS 管家', at: 2 });
    feed({
      kind: 'reassign',
      agentId: 'nas',
      agentName: 'NAS 管家',
      toAgentId: 'money',
      toAgentName: '理财参谋',
      at: 3,
    });
    feed({ kind: 'wrong', agentId: 'money', agentName: '理财参谋', at: 4 });
    const summary = feedbackSummary(stats);
    expect(summary[0]).toMatchObject({ agentId: 'nas', judged: 3 });
    expect(summary[0].rightRate).toBeCloseTo(2 / 3);
    expect(summary[0].reassignRate).toBeCloseTo(1 / 3);
    expect(summary[1]).toMatchObject({ agentId: 'money', judged: 1, rightRate: 0 });
    const unjudged = feedbackSummary(parseFeedbackStats({ x: { reassignedTo: 2 } }));
    expect(unjudged[0]).toMatchObject({ judged: 0, rightRate: null, reassignRate: null });
  });

  it('remit hint needs both volume and rate', () => {
    const row = (partial: Partial<ExpertFeedbackStats>): ExpertFeedbackStats => ({
      agentId: 'nas',
      agentName: 'NAS 管家',
      right: 0,
      wrong: 0,
      reassignedFrom: 0,
      reassignedTo: 0,
      lastAt: 0,
      ...partial,
    });
    expect(needsRemitHint(row({ right: 2, reassignedFrom: 3 }))).toBe(true);
    expect(needsRemitHint(row({ right: 6, reassignedFrom: 4 }))).toBe(true); // exactly 0.4
    expect(needsRemitHint(row({ reassignedFrom: 2 }))).toBe(false); // rate 1, too few
    expect(needsRemitHint(row({ right: 10, reassignedFrom: 3 }))).toBe(false); // rate too low
    expect(needsRemitHint(row({}))).toBe(false);
  });
});

describe('expert profile (config > conversation > inferred)', () => {
  const threads = [
    { title: 'OpenList 挂载掉线', summary: 'rclone 缓存卡死', keywords: ['挂载', 'openlist'] },
    { title: '存储池挂载告警', summary: '硬盘卷未挂载', keywords: ['挂载', '存储池'] },
  ];

  it('merges keywords in source-priority order with provenance kept', () => {
    const profile = buildExpertProfile({
      agentId: 'nas',
      configTexts: ['家庭服务器维护', '存储池与硬盘健康'],
      threads,
      name: 'NAS 管家',
      now: 1000,
    });
    expect(profile.version).toBe(1);
    expect(profile.updatedAt).toBe(1000);
    expect(profile.sources.config).toContain('家庭服务器维护');
    expect(profile.sources.conversation).toContain('挂载');
    expect(profile.sources.inferred).toContain('nas 管家');
    // Every config keyword outranks every conversation-only keyword,
    // which outranks name-inferred ones.
    const configAt = profile.keywords.indexOf('家庭服务器维护');
    const conversationAt = profile.keywords.indexOf('挂载');
    const inferredAt = profile.keywords.indexOf('nas 管家');
    expect(configAt).toBeGreaterThanOrEqual(0);
    expect(configAt).toBeLessThan(conversationAt);
    expect(conversationAt).toBeLessThan(inferredAt);
    // No duplicates across layers.
    expect(new Set(profile.keywords).size).toBe(profile.keywords.length);
  });

  it('config evidence wins a slot even when conversations say otherwise', () => {
    const profile = buildExpertProfile({
      agentId: 'money',
      configTexts: ['黄金积存金'],
      threads: [
        { title: '基金定投复盘', keywords: ['基金'] },
        { title: '基金净值跟踪', keywords: ['基金'] },
      ],
      name: '理财参谋',
      now: 1000,
    });
    expect(profile.keywords.indexOf('黄金积存金')).toBeLessThan(profile.keywords.indexOf('基金'));
    expect(profile.sources.config).toContain('黄金积存金');
    expect(profile.sources.conversation).toContain('基金');
  });

  it('incremental rebuild keeps previous keywords behind fresh evidence', () => {
    const first = buildExpertProfile({
      agentId: 'nas',
      configTexts: ['家庭服务器维护'],
      threads,
      name: 'NAS 管家',
      now: 1000,
    });
    const second = buildExpertProfile({
      agentId: 'nas',
      configTexts: ['容器与备份'],
      threads: [],
      name: 'NAS 管家',
      now: 2000,
      previous: first,
    });
    expect(second.updatedAt).toBe(2000);
    // Fresh config first, previous config retained behind it.
    expect(second.sources.config.indexOf('容器与备份')).toBeLessThan(
      second.sources.config.indexOf('家庭服务器维护'),
    );
    // Conversation evidence survives a rebuild with no threads at hand.
    expect(second.sources.conversation).toContain('挂载');
    expect(second.keywords).toContain('挂载');
    expect(second.keywords.length).toBeLessThanOrEqual(24);
  });

  it('a previous profile for a different expert is ignored', () => {
    const other = buildExpertProfile({
      agentId: 'money',
      configTexts: ['黄金积存金'],
      threads: [],
      name: '理财参谋',
      now: 1000,
    });
    const profile = buildExpertProfile({
      agentId: 'nas',
      configTexts: [],
      threads: [],
      name: 'NAS 管家',
      now: 2000,
      previous: other,
    });
    expect(profile.keywords).not.toContain('黄金积存金');
  });

  it('capabilities come from config/conversation evidence and survive rebuilds', () => {
    const first = buildExpertProfile({
      agentId: 'life',
      configTexts: ['日历日程与电话'],
      threads: [],
      name: '生活助手',
      now: 1000,
    });
    expect(first.capabilities).toEqual(expect.arrayContaining(['device-calendar', 'device-phone']));
    const second = buildExpertProfile({
      agentId: 'life',
      configTexts: [],
      threads: [],
      name: '生活助手',
      now: 2000,
      previous: first,
    });
    expect(second.capabilities).toEqual(first.capabilities);
  });

  it('parses tolerantly, round-trips, and rebuilds keywords from sources', () => {
    const profile = buildExpertProfile({
      agentId: 'nas',
      configTexts: ['家庭服务器维护'],
      threads,
      name: 'NAS 管家',
      now: 1000,
    });
    const roundTripped = parseExpertProfiles(serializeExpertProfiles({ nas: profile }));
    expect(roundTripped.nas).toEqual(profile);

    expect(parseExpertProfiles('not json')).toEqual({});
    expect(parseExpertProfiles(null)).toEqual({});
    expect(parseExpertProfiles([{ agentId: 'nas' }])).toEqual({});
    const messy = parseExpertProfiles({
      nas: {
        version: 'x',
        updatedAt: -5,
        capabilities: ['code', 'teleport'],
        sources: { config: ['存储池', '存储池', 42], conversation: 'nope' },
      },
      money: 'garbage',
    });
    expect(messy.nas.version).toBe(1);
    expect(messy.nas.updatedAt).toBe(0);
    expect(messy.nas.capabilities).toEqual(['code']);
    expect(messy.nas.sources.config).toEqual(['存储池']);
    expect(messy.nas.keywords).toEqual(['存储池']);
    expect(messy.money).toBeUndefined();
  });

  it('staleness: missing/undated/old is stale, boundary and clock skew are not', () => {
    const profile = buildExpertProfile({
      agentId: 'nas',
      configTexts: [],
      threads: [],
      name: 'NAS 管家',
      now: 10_000,
    });
    expect(profileStale(profile, 10_000 + 5_000, 5_000)).toBe(false);
    expect(profileStale(profile, 10_000 + 5_001, 5_000)).toBe(true);
    expect(profileStale(profile, 9_000, 5_000)).toBe(false);
    expect(profileStale(null, 10_000, 5_000)).toBe(true);
    expect(profileStale(undefined, 10_000, 5_000)).toBe(true);
    expect(profileStale({ ...profile, updatedAt: 0 }, 10_000, 5_000)).toBe(true);
    expect(profileStale(profile, 10_000, 0)).toBe(true);
  });
});

describe('keyword index coarse filter (large rosters)', () => {
  // 40 filler experts push the roster past the coarse-filter threshold;
  // decisions must match full scoring exactly.
  const fillers: RouteCandidateExpert[] = Array.from({ length: 40 }, (_, i) =>
    expert({
      agentId: `filler-${i}`,
      name: `领域专家${i}`,
      description: `专管领域${i}的事务处理与记录维护`,
      capabilities: [`领域${i}巡检`, `领域${i}报表`],
      topics: [`领域${i}`, '事务', '记录'],
      threads: [{ threadId: `t-filler-${i}`, title: `领域${i}周报`, summary: '事务记录维护' }],
    }),
  );
  const bigRoster = [...roster, ...fillers];

  it('index carries postings, document frequency and per-expert tokens', () => {
    const index = buildExpertKeywordIndex(bigRoster);
    expect(index.size).toBe(bigRoster.length);
    expect(index.postings.get('挂载')).toContain('nas');
    expect(index.documentFrequency.get('挂载')).toBe(1);
    expect(index.expertTokens.get('nas')?.has('docker')).toBe(true);
    // Thread text never enters the index (expert-first).
    expect(index.postings.has('rclone')).toBe(false);
  });

  it('coarse-filtered decisions match the small-roster decisions', () => {
    const index = buildExpertKeywordIndex(bigRoster);
    for (const text of [
      'Docker 容器巡检一下，存储池和硬盘健康也看看',
      'OpenList 挂载又掉了，rclone 缓存卡死，容器也起不来',
      '打电话给妈妈，再帮我建个日程',
      '帮我看看这个',
      '黄金和硬盘都看看',
    ]) {
      const small = cascadeRouteDecision(text, roster, 'main');
      const big = cascadeRouteDecision(text, bigRoster, 'main');
      const bigIndexed = cascadeRouteDecision(text, bigRoster, 'main', { index });
      expect(big?.agentId ?? null).toBe(small?.agentId ?? null);
      expect(bigIndexed?.agentId ?? null).toBe(small?.agentId ?? null);
      expect(big?.threadId ?? null).toBe(small?.threadId ?? null);
    }
  });

  it('indexed precise scoring reproduces full-scoring confidence exactly', () => {
    // Inert fillers share no token with the message, so full-roster
    // IDF is unchanged and the indexed mirror formula must land on
    // the identical score/confidence as the small-roster path.
    const inert = Array.from({ length: 12 }, (_, i) =>
      expert({
        agentId: `inert-${i}`,
        name: `inert${i}`,
        description: `unrelated${i} zzz${i}`,
        topics: [`qqq${i}`],
      }),
    );
    const text = 'Docker 容器巡检一下，存储池和硬盘健康也看看';
    const small = cascadeRouteDecision(text, roster, 'main');
    const big = cascadeRouteDecision(text, [...roster, ...inert], 'main');
    expect(big?.agentId).toBe(small?.agentId);
    expect(big?.confidence).toBeCloseTo(small?.confidence ?? 0, 10);
    expect(big?.reason).toBe(small?.reason);
  });

  it('a stale index is ignored instead of trusted', () => {
    const stale = buildExpertKeywordIndex(roster);
    const decision = cascadeRouteDecision(
      'Docker 容器巡检一下，存储池和硬盘健康也看看',
      bigRoster,
      'main',
      { index: stale },
    );
    expect(decision?.agentId).toBe('nas');
  });

  it('shared vocabulary does not inflate the winner through subset IDF', () => {
    // Every filler claims 事务/记录; a message leaning on those words
    // plus one nas word must not fast-path on inflated uniqueness.
    const decision = cascadeRouteDecision('事务记录维护，挂载看看', bigRoster, 'main');
    expect(decision).toBeNull();
  });
});

describe('performance budget (100 experts, long context)', () => {
  const domains = [
    '存储容器挂载备份',
    '基金黄金积存补仓',
    '代码调试崩溃修复',
    '日历日程电话提醒',
    '新闻资讯联网搜索',
    '文件文档归档整理',
    '健康步数心率睡眠',
    '税务报表申报核算',
    '旅行酒店机票行程',
    '学习课程笔记复习',
  ];
  const bigRoster: RouteCandidateExpert[] = [
    expert({ agentId: 'main', name: '通用助手', description: '日常问答与安排' }),
    ...Array.from({ length: 99 }, (_, i) => {
      const domain = domains[i % domains.length];
      return expert({
        agentId: `expert-${i}`,
        name: `专家${i}号`,
        description: `专管${domain}相关事务，领域编号${i}，处理记录维护与巡检报表`,
        capabilities: [`${domain}巡检`, `${domain}报表`, `领域${i}维护`, '事务记录处理'],
        topics: [domain, `领域${i}`, '事务', '记录', '维护', '巡检', '报表', '处理'],
        // 12 threads with long summaries each: thread text must not be
        // scanned for the expert decision (expert-first + stripping).
        threads: Array.from({ length: 12 }, (_, t) => ({
          threadId: `t-${i}-${t}`,
          title: `${domain}第${t}次处理记录`,
          summary: `上次讨论了${domain}的细节，`.repeat(12),
          keywords: [domain, '记录', '维护'],
        })),
      });
    }),
  ];
  // Long context digest (~2.5k chars) in front of the actual ask, the
  // worst realistic shape for message tokenisation.
  const longContext =
    '最近上下文：'.concat(
      domains
        .map(domain => `聊过${domain}的事务记录维护巡检报表处理细节；`)
        .join('')
        .repeat(6),
    ) + '现在的问题是：Docker 容器巡检一下，存储池和硬盘健康也看看，挂载又掉了';
  const stats: ExpertFeedbackStats = {
    agentId: 'expert-0',
    agentName: '专家0号',
    right: 40,
    wrong: 5,
    reassignedFrom: 3,
    reassignedTo: 2,
    lastAt: 1,
  };

  const measure = (run: () => void, iterations: number): { avg: number; max: number } => {
    run(); // warm up JIT / caches
    let max = 0;
    const started = performance.now();
    for (let i = 0; i < iterations; i += 1) {
      const one = performance.now();
      run();
      max = Math.max(max, performance.now() - one);
    }
    return { avg: (performance.now() - started) / iterations, max };
  };

  it('cascade + neededCapabilities + calibrate stay within budget', () => {
    const index = buildExpertKeywordIndex(bigRoster);
    const decide = (withIndex: boolean) => () => {
      cascadeRouteDecision(longContext, bigRoster, 'main', withIndex ? { index } : undefined);
      neededCapabilities(longContext);
      calibrateConfidence(0.9, stats);
    };
    const cold = measure(decide(false), 50);
    const indexed = measure(decide(true), 50);
    // Desktop magnitude budget: a single routing decision must stay
    // far under one frame of user-perceived latency. Numbers are
    // logged so the report can quote the measured values.
    // eslint-disable-next-line no-console -- perf numbers are the test output
    console.log(
      `[perf] 100 experts, ${longContext.length}-char message: ` +
        `cascade+needed+calibrate avg ${cold.avg.toFixed(2)}ms max ${cold.max.toFixed(2)}ms; ` +
        `with prebuilt index avg ${indexed.avg.toFixed(2)}ms max ${indexed.max.toFixed(2)}ms`,
    );
    expect(cold.avg).toBeLessThan(50);
    expect(indexed.avg).toBeLessThan(50);
    // Max is a sanity ceiling only (CI jitter); avg is the budget.
    expect(indexed.max).toBeLessThan(150);
  });

  it('short obvious messages on the big roster stay within budget', () => {
    const index = buildExpertKeywordIndex(bigRoster);
    const { avg, max } = measure(() => {
      cascadeRouteDecision('存储容器挂载备份巡检，领域0维护', bigRoster, 'main', { index });
    }, 100);
    // eslint-disable-next-line no-console -- perf numbers are the test output
    console.log(`[perf] short message, indexed: avg ${avg.toFixed(2)}ms max ${max.toFixed(2)}ms`);
    expect(avg).toBeLessThan(50);
    expect(max).toBeLessThan(150); // sanity ceiling; avg is the budget
  });

  it('profile keywords and feedback stats stay bounded', () => {
    const profile = buildExpertProfile({
      agentId: 'expert-0',
      configTexts: Array.from({ length: 60 }, (_, i) => `配置话题${i}存储容器挂载`),
      threads: Array.from({ length: 60 }, (_, i) => ({
        title: `存储容器挂载第${i}次`,
        summary: '容器巡检记录维护'.repeat(10),
        keywords: ['挂载', `话题${i}`],
      })),
      name: '专家0号',
      now: 1000,
    });
    expect(profile.keywords.length).toBeLessThanOrEqual(24);
    expect(profile.sources.config.length).toBeLessThanOrEqual(16);
    expect(profile.sources.conversation.length).toBeLessThanOrEqual(16);
    expect(profile.sources.inferred.length).toBeLessThanOrEqual(8);

    // 1000 events across 10 experts: stats size is bounded by expert
    // count, never by event count.
    let statsMap: RoutingFeedbackStats = {};
    for (let i = 0; i < 1000; i += 1) {
      statsMap = recordRouteFeedback(statsMap, {
        kind: i % 3 === 0 ? 'reassign' : 'right',
        agentId: `expert-${i % 10}`,
        agentName: `专家${i % 10}号`,
        toAgentId: `expert-${(i + 1) % 10}`,
        toAgentName: `专家${(i + 1) % 10}号`,
        at: i,
      });
    }
    expect(Object.keys(statsMap)).toHaveLength(10);
  });

  it('incremental profile rebuild reuses previous without rescanning threads', () => {
    const first = buildExpertProfile({
      agentId: 'expert-0',
      configTexts: ['存储容器挂载备份'],
      threads: Array.from({ length: 40 }, (_, i) => ({
        title: `存储容器挂载第${i}次`,
        summary: '容器巡检记录维护'.repeat(10),
        keywords: ['挂载'],
      })),
      name: '专家0号',
      now: 1000,
    });
    const snapshot = JSON.stringify(first);
    const { avg, max } = measure(() => {
      // No threads/config at hand: previous layers carry over as-is,
      // so the rebuild is a bounded merge, not a rescan.
      buildExpertProfile({
        agentId: 'expert-0',
        configTexts: [],
        threads: [],
        name: '专家0号',
        now: 2000,
        previous: first,
      });
    }, 200);
    // eslint-disable-next-line no-console -- perf numbers are the test output
    console.log(
      `[perf] incremental profile rebuild: avg ${avg.toFixed(3)}ms max ${max.toFixed(3)}ms`,
    );
    expect(avg).toBeLessThan(50);
    expect(JSON.stringify(first)).toBe(snapshot);
    const rebuilt = buildExpertProfile({
      agentId: 'expert-0',
      configTexts: [],
      threads: [],
      name: '专家0号',
      now: 2000,
      previous: first,
    });
    expect(rebuilt.sources.conversation).toEqual(first.sources.conversation);
    expect(rebuilt.keywords).toEqual(first.keywords);
  });
});

describe('measured performance profile (alpha.41)', () => {
  const stats = (overrides: Partial<ExpertFeedbackStats>): ExpertFeedbackStats => ({
    agentId: 'nas',
    agentName: 'NAS 管家',
    right: 0,
    wrong: 0,
    reassignedFrom: 0,
    reassignedTo: 0,
    lastAt: 0,
    ...overrides,
  });

  it('small samples never move the score', () => {
    expect(expertPerformance(null).weight).toBe(0);
    expect(expertPerformance(stats({ wrong: 3 })).weight).toBe(0);
    expect(expertPerformance(stats({ right: 3 })).weight).toBe(0);
  });

  it('repeatedly corrected experts are demoted, proven ones lean in', () => {
    const bad = expertPerformance(stats({ right: 1, wrong: 4, reassignedFrom: 5 }));
    expect(bad.judged).toBe(10);
    expect(bad.rightRate).toBeLessThan(0.4);
    expect(bad.weight).toBeLessThan(-0.1);
    const good = expertPerformance(stats({ right: 18, wrong: 1, reassignedFrom: 1 }));
    expect(good.weight).toBeGreaterThan(0);
    expect(good.weight).toBeLessThanOrEqual(0.1);
    // Asymmetry: demotion outweighs promotion.
    expect(Math.abs(bad.weight)).toBeGreaterThan(good.weight);
  });

  it('demotion inside the cascade breaks a close call toward the rival', () => {
    // Two experts with near-identical remit: without performance the
    // margin is too thin to fast-path; demoting one lets the other win.
    const twins: RouteCandidateExpert[] = [
      roster[0],
      expert({
        agentId: 'nas-a',
        name: '服务器甲',
        description: '家庭服务器维护：存储池、硬盘、容器与挂载',
        topics: ['存储池', '硬盘', '容器', '挂载'],
      }),
      expert({
        agentId: 'nas-b',
        name: '服务器乙',
        description: '家庭服务器维护：存储池、硬盘、容器与备份',
        topics: ['存储池', '硬盘', '容器', '备份'],
      }),
    ];
    const message = '存储池和硬盘健康看看，容器巡检和备份也检查一下';
    const weights = performanceWeights({
      'nas-a': stats({ agentId: 'nas-a', right: 0, wrong: 6, reassignedFrom: 6 }),
      'nas-b': stats({ agentId: 'nas-b', right: 16, wrong: 1, reassignedFrom: 1 }),
    });
    expect(weights['nas-a']).toBeLessThan(0);
    expect(weights['nas-b']).toBeGreaterThan(0);
    const decided = cascadeRouteDecision(message, twins, 'main', {
      performanceWeights: weights,
    });
    expect(decided?.agentId).toBe('nas-b');
    // An obvious remit hit is not overturned by demotion alone.
    const obvious = cascadeRouteDecision(
      'Docker 容器巡检一下，存储池和硬盘健康也看看',
      roster,
      'main',
      {
        performanceWeights: performanceWeights({
          nas: stats({ right: 0, wrong: 6, reassignedFrom: 6 }),
        }),
      },
    );
    expect(obvious?.agentId).toBe('nas');
  });

  it('performance folds into the expert profile and round-trips', () => {
    const profile = buildExpertProfile({
      agentId: 'nas',
      configTexts: ['存储池与硬盘健康'],
      threads: [],
      name: 'NAS 管家',
      now: 1000,
      feedback: stats({ right: 1, wrong: 4, reassignedFrom: 5 }),
    });
    expect(profile.performance.judged).toBe(10);
    expect(profile.performance.weight).toBeLessThan(0);
    const parsed = parseExpertProfiles(serializeExpertProfiles({ nas: profile }));
    expect(parsed.nas.performance).toEqual(profile.performance);
    // A rebuild without tallies keeps the previous measurement.
    const rebuilt = buildExpertProfile({
      agentId: 'nas',
      configTexts: ['存储池与硬盘健康'],
      threads: [],
      name: 'NAS 管家',
      now: 2000,
      previous: profile,
    });
    expect(rebuilt.performance).toEqual(profile.performance);
  });
});
