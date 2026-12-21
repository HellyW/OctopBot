import {
  buildThreadDescriptionPrompt,
  deriveExpertTopics,
  explainRoute,
  extractKeywords,
  parseRoutingIndex,
  parseThreadDescriptions,
  rankIndexedExperts,
  routingCandidatesFromIndex,
  summarizeTurns,
  type RoutingIndex,
} from '../main-chat-index';

const now = 1_700_000_000_000;

const index: RoutingIndex = {
  version: 1,
  builtAt: now,
  refreshedAt: now,
  complete: true,
  experts: [
    {
      agentId: 'main',
      name: '通用助手',
      description: '日常问答',
      kind: 'expert',
      capabilities: ['规划今天的安排'],
      topics: ['出行', '周末'],
      threadCount: 1,
      lastActiveAt: now,
      threads: [
        {
          threadId: 't-main',
          title: '周末出行计划',
          summary: '问：周末去南京玩两天；答：高铁加酒店行程',
          keywords: ['南京', '高铁', '酒店'],
          lastActiveAt: now,
          pinned: false,
          hasMessages: true,
          summaryPending: false,
          description: '',
          descriptionForLastActiveAt: 0,
          descriptionPending: true,
        },
      ],
    },
    {
      agentId: 'nas',
      name: 'NAS 管家',
      description: '家庭服务器维护',
      kind: 'expert',
      capabilities: ['Docker 容器巡检', '存储池与硬盘健康'],
      topics: ['docker', '容器', '存储池', '硬盘'],
      threadCount: 2,
      lastActiveAt: now,
      threads: [
        {
          threadId: 't-nas-1',
          title: 'openlist-mount 挂载掉线',
          summary: '问：OpenList 挂载又掉了；答：脏 .part 缓存让 rclone 卡死，先清缓存再重启',
          keywords: ['openlist', '挂载', 'rclone', '缓存'],
          lastActiveAt: now - 86_400_000,
          pinned: true,
          hasMessages: true,
          summaryPending: false,
          description: '',
          descriptionForLastActiveAt: 0,
          descriptionPending: true,
        },
        {
          threadId: 't-nas-2',
          title: '群晖存储池告警',
          summary: '问：存储池 2 丢失；答：硬盘在线但卷未挂载，疑似盘位接触',
          keywords: ['存储池', '硬盘', '群晖'],
          lastActiveAt: now - 7 * 86_400_000,
          pinned: false,
          hasMessages: true,
          summaryPending: false,
          description: '',
          descriptionForLastActiveAt: 0,
          descriptionPending: true,
        },
      ],
    },
    {
      agentId: 'money',
      name: '理财参谋',
      description: '基金与黄金',
      kind: 'expert',
      capabilities: ['黄金积存金补仓判断'],
      topics: ['黄金', '基金', '积存'],
      threadCount: 1,
      lastActiveAt: now,
      threads: [
        {
          threadId: 't-money',
          title: '工银积存金补仓线',
          summary: '问：黄金跌到多少补仓；答：720-730 区间第二笔',
          keywords: ['黄金', '积存金', '补仓'],
          lastActiveAt: now - 2 * 86_400_000,
          pinned: false,
          hasMessages: true,
          summaryPending: false,
          description: '',
          descriptionForLastActiveAt: 0,
          descriptionPending: true,
        },
      ],
    },
  ],
};

describe('parseRoutingIndex', () => {
  it('round-trips a valid index and dedupes/sorts threads', () => {
    const parsed = parseRoutingIndex(JSON.parse(JSON.stringify(index)));
    expect(parsed?.experts.map(row => row.agentId)).toEqual(['main', 'nas', 'money']);
    expect(parsed?.experts[1].threads[0].threadId).toBe('t-nas-1');
  });

  it('rejects corrupt or wrong-version copies so the caller rebuilds', () => {
    expect(parseRoutingIndex(null)).toBeNull();
    expect(parseRoutingIndex('garbage')).toBeNull();
    expect(parseRoutingIndex({ version: 99, experts: index.experts })).toBeNull();
    expect(parseRoutingIndex({ version: 1, experts: [{ nope: true }] })).toBeNull();
    expect(parseRoutingIndex({ version: 1, experts: [] })).toBeNull();
  });

  it('caps oversized fields instead of trusting stored rows', () => {
    const bloated = JSON.parse(JSON.stringify(index)) as RoutingIndex;
    bloated.experts[0].threads[0].summary = 'x'.repeat(5000);
    const parsed = parseRoutingIndex(bloated);
    expect(parsed?.experts[0].threads[0].summary.length).toBeLessThanOrEqual(360);
  });
});

describe('summarizeTurns / extractKeywords / deriveExpertTopics', () => {
  it('digests first ask, latest ask and latest answer, code stripped', () => {
    const summary = summarizeTurns([
      { role: 'user', text: '挂载又掉了怎么办' },
      { role: 'assistant', text: '先看日志 ```sh\nls -l\n``` 再清缓存' },
      { role: 'user', text: '清完还是不行' },
      { role: 'assistant', text: '把 .part 文件移走再重启' },
    ]);
    expect(summary).toContain('起：挂载又掉了');
    expect(summary).toContain('问：清完还是不行');
    expect(summary).toContain('答：把 .part 文件移走');
    expect(summary).not.toContain('ls -l');
  });

  it('extracts topic keywords without generic filler', () => {
    const keywords = extractKeywords('帮我看一下 Docker 容器和存储池硬盘的问题');
    expect(keywords).toContain('docker');
    expect(keywords).not.toContain('帮我');
    expect(keywords).not.toContain('问题');
  });

  it('derives expert topics from recurring conversation keywords', () => {
    const topics = deriveExpertTopics(index.experts[1].threads);
    expect(topics).toContain('存储池');
    expect(topics.length).toBeLessThanOrEqual(18);
  });
});

describe('rankIndexedExperts', () => {
  it('assigns by conversation summary even when the title does not match', () => {
    const ranked = rankIndexedExperts('rclone 又卡死了，缓存清了没用', index, now);
    expect(ranked[0].expert.agentId).toBe('nas');
    expect(ranked[0].threads[0].thread.threadId).toBe('t-nas-1');
  });

  it('assigns by capability/topic when no conversation matches', () => {
    const ranked = rankIndexedExperts('黄金现在能补仓吗', index, now);
    expect(ranked[0].expert.agentId).toBe('money');
  });

  it('keeps unrelated messages low everywhere', () => {
    const ranked = rankIndexedExperts('讲个冷笑话', index, now);
    expect(ranked[0].score).toBeLessThan(0.34);
  });
});

describe('routingCandidatesFromIndex', () => {
  it('offers every expert with capabilities/topics but bounded threads', () => {
    const { candidates } = routingCandidatesFromIndex('存储池又告警了', index, now);
    expect(candidates.map(row => row.agentId).sort()).toEqual(['main', 'money', 'nas']);
    const nas = candidates.find(row => row.agentId === 'nas');
    expect(nas?.capabilities).toContain('Docker 容器巡检');
    expect(nas?.topics).toContain('存储池');
    expect(nas?.threads[0].summary).toContain('存储池 2 丢失');
    expect(nas?.threads.length).toBeLessThanOrEqual(8);
  });
});

describe('explainRoute', () => {
  it('names the matched topic and conversation', () => {
    const { ranked } = routingCandidatesFromIndex('rclone 缓存又卡了', index, now);
    const reason = explainRoute(ranked, 'nas', 't-nas-1');
    expect(reason).toContain('openlist-mount');
    expect(reason).toMatch(/rclone|缓存/);
  });

  it('returns null when nothing matched', () => {
    const { ranked } = routingCandidatesFromIndex('讲个冷笑话', index, now);
    expect(explainRoute(ranked, 'main', null)).toBeNull();
  });
});

describe('strict candidate offering', () => {
  it('does not offer recent-but-unrelated threads to the classifier', () => {
    const { candidates } = routingCandidatesFromIndex('讲个冷笑话', index, now);
    for (const candidate of candidates) {
      expect(candidate.threads).toEqual([]);
    }
  });

  it('offers the last routed thread for follow-ups even without keyword overlap', () => {
    const { candidates } = routingCandidatesFromIndex('继续', index, now, 8, ['t-nas-1']);
    const nas = candidates.find(row => row.agentId === 'nas');
    expect(nas?.threads.map(row => row.threadId)).toEqual(['t-nas-1']);
  });

  it('recency alone gives an unrelated thread no relevance', () => {
    const ranked = rankIndexedExperts('讲个冷笑话', index, now);
    for (const row of ranked) {
      for (const thread of row.threads) {
        expect(thread.score).toBe(0);
      }
    }
  });
});

describe('classifier remit evidence', () => {
  it('carries thread count and recent conversation titles per expert', () => {
    const { candidates } = routingCandidatesFromIndex('讲个冷笑话', index, now);
    const nas = candidates.find(row => row.agentId === 'nas');
    expect(nas?.threadCount).toBe(2);
    expect(nas?.recentConversationTitles).toContain('openlist-mount 挂载掉线');
    // Remit evidence only: unrelated threads stay unoffered for reuse.
    expect(nas?.threads).toEqual([]);
  });
});

describe('thread topic descriptions (alpha.52)', () => {
  it('builds a bounded batch prompt asking for abstract descriptions', () => {
    const prompt = buildThreadDescriptionPrompt(index.experts[1].threads);
    expect(prompt).toContain('t-nas-1');
    expect(prompt).toContain('对象+事情+当前进展');
    expect(prompt).toContain('不要摘录原文');
  });

  it('parses descriptions tolerantly, dropping unknown ids and junk', () => {
    const parsed = parseThreadDescriptions(
      '好的 [{"thread_id":"t-nas-1","description":"fnOS OpenList 挂载掉线排查，已定位脏 .part 缓存"},' +
        '{"thread_id":"ghost","description":"不存在的对话描述内容"},' +
        '{"thread_id":"t-nas-2","description":"短"},{"nope":true}]',
      new Set(['t-nas-1', 't-nas-2']),
    );
    expect(parsed.get('t-nas-1')).toContain('OpenList 挂载掉线');
    expect(parsed.has('ghost')).toBe(false);
    expect(parsed.has('t-nas-2')).toBe(false);
    expect(parseThreadDescriptions('不是 JSON', new Set(['t-nas-1'])).size).toBe(0);
  });

  it('pre-alpha.52 stored rows parse with description pending (fallback)', () => {
    const legacy = JSON.parse(JSON.stringify(index)) as RoutingIndex;
    for (const expert of legacy.experts) {
      for (const thread of expert.threads) {
        const row = thread as unknown as Record<string, unknown>;
        delete row.description;
        delete row.descriptionForLastActiveAt;
        delete row.descriptionPending;
      }
    }
    const parsed = parseRoutingIndex(legacy);
    expect(parsed?.experts[1].threads[0].description).toBe('');
    expect(parsed?.experts[1].threads[0].descriptionPending).toBe(true);
    expect(parsed?.experts[1].threads[0].summary).toContain('OpenList');
  });

  it('context alone surfaces the original conversation as a candidate', () => {
    // New message shares no words with the mount thread; the recent
    // context does — joint scoring must offer it to the classifier.
    const { candidates } = routingCandidatesFromIndex(
      '那现在恢复了没有',
      index,
      now,
      8,
      [],
      'openlist-mount 挂载掉线 rclone 缓存 .part 文件',
    );
    const nas = candidates.find(row => row.agentId === 'nas');
    expect(nas?.threads.map(row => row.threadId)).toContain('t-nas-1');
    // Without context the same message offers nothing (old behaviour).
    const bare = routingCandidatesFromIndex('那现在恢复了没有', index, now);
    expect(bare.candidates.find(row => row.agentId === 'nas')?.threads).toEqual([]);
  });

  it('description text carries candidate matching for reworded follow-ups', () => {
    const withDescription = JSON.parse(JSON.stringify(index)) as RoutingIndex;
    withDescription.experts[1].threads[0].description =
      'fnOS OpenList 云盘挂载掉线排查，脏缓存文件导致同步卡死';
    withDescription.experts[1].threads[0].descriptionPending = false;
    const { candidates } = routingCandidatesFromIndex('云盘同步又卡死了', withDescription, now);
    const nas = candidates.find(row => row.agentId === 'nas');
    expect(nas?.threads[0].threadId).toBe('t-nas-1');
    expect(nas?.threads[0].description).toContain('云盘挂载掉线');
  });
});
