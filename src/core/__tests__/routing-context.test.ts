import type { MainChatEntry, MainChatRouteDecision } from '../main-chat';
import {
  TOPIC_SEGMENT_KEYWORD_LIMIT,
  TOPIC_SEGMENT_LIMIT,
  applyContextFallback,
  applyContextPriority,
  applyLeaveContextSelfCheck,
  fingerprintMatchScore,
  isContinuationMessage,
  bestRelatedContext,
  contextRelation,
  mostSimilarContext,
  previousRouteContext,
  recentRouteContexts,
  topicSegmentToContext,
  topicSegments,
  type PreviousRouteContext,
} from '../routing-context';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

function entry(overrides: Partial<MainChatEntry> = {}): MainChatEntry {
  return {
    id: 'e1',
    at: NOW - 60_000,
    userText: 'OpenList 挂载又掉了，qBittorrent 里一堆 missingFiles',
    agentId: 'nas-expert',
    agentName: 'NAS 专家',
    threadId: 'thread-nas',
    threadTitle: '挂载问题',
    reused: true,
    assistantText: '挂载掉了先别 resume，等 openlist-mount 恢复后再校验种子。',
    status: 'done',
    ...overrides,
  };
}

const previous: PreviousRouteContext = {
  agentId: 'nas-expert',
  agentName: 'NAS 专家',
  threadId: 'thread-nas',
  threadTitle: '挂载问题',
  userText: 'OpenList 挂载又掉了，qBittorrent 里一堆 missingFiles',
  assistantText: '挂载掉了先别 resume，等 openlist-mount 恢复后再校验种子。',
  at: NOW - 60_000,
};

const defaultFallback: MainChatRouteDecision = {
  agentId: 'default',
  threadId: null,
  reason: '未找到明确匹配的专家，默认专家兜底',
  suggestedExpert: null,
  source: 'default',
};

describe('previousRouteContext', () => {
  it('returns the last routed exchange', () => {
    const ctx = previousRouteContext(
      [entry({ id: 'old', agentId: 'a', threadId: 't-a' }), entry()],
      NOW,
    );
    expect(ctx?.agentId).toBe('nas-expert');
    expect(ctx?.threadId).toBe('thread-nas');
  });

  it('skips unrouted entries and rejects stale context', () => {
    expect(
      previousRouteContext([entry(), entry({ id: 'x', agentId: '', threadId: '' })], NOW)?.agentId,
    ).toBe('nas-expert');
    expect(previousRouteContext([entry({ at: NOW - 25 * 3_600_000 })], NOW)).toBeNull();
    expect(previousRouteContext([], NOW)).toBeNull();
  });
});

describe('contextRelation', () => {
  it('pins pure and anaphoric follow-ups', () => {
    expect(contextRelation('继续', previous)).toBe('followup');
    expect(contextRelation('那挂载恢复了呢', previous)).toBe('followup');
    expect(contextRelation('刚才那个 missingFiles 怎么办', previous)).toBe('followup');
    expect(contextRelation('它为什么又掉了', previous)).toBe('followup');
  });

  it('marks strong topical overlap as related', () => {
    expect(contextRelation('qBittorrent 的 missingFiles 校验要等多久', previous)).toBe('related');
  });

  it('does not bind a clear new topic to the previous exchange', () => {
    expect(contextRelation('帮我写一首关于秋天的诗', previous)).toBe('new');
    expect(contextRelation('明天去机场要提前几小时', previous)).toBe('new');
    expect(contextRelation('继续', null)).toBe('new');
  });
});

describe('applyContextFallback', () => {
  it('fallback is the previous expert, not the default, on follow-ups', () => {
    const decision = applyContextFallback(defaultFallback, '那恢复了呢', previous, 'default');
    expect(decision.agentId).toBe('nas-expert');
    expect(decision.threadId).toBe('thread-nas');
    expect(decision.source).toBe('followup');
  });

  it('related messages fall back to the previous expert in-thread', () => {
    const decision = applyContextFallback(
      defaultFallback,
      'qBittorrent 的 missingFiles 校验要等多久',
      previous,
      'default',
    );
    expect(decision.agentId).toBe('nas-expert');
    expect(decision.threadId).toBe('thread-nas');
  });

  it('context priority overrides an ordinary rival pick (alpha.40)', () => {
    // Wilson: the previous expert outranks a fresh domain guess on a
    // short related message — this is how 「把文件发我」 switched experts.
    const specialist: MainChatRouteDecision = {
      agentId: 'poet',
      threadId: null,
      reason: null,
      source: 'router',
      confidence: 0.9,
    };
    const decision = applyContextPriority(
      specialist,
      'qBittorrent 的 missingFiles 写成诗',
      previous,
      'default',
    );
    expect(decision.agentId).toBe('nas-expert');
    expect(decision.threadId).toBe('thread-nas');
  });

  it('only a long self-contained message at very high confidence breaks a related claim', () => {
    const specialist: MainChatRouteDecision = {
      agentId: 'poet',
      threadId: null,
      reason: null,
      source: 'router',
      confidence: 0.95,
    };
    const longMessage =
      'qBittorrent 的 missingFiles 和 OpenList 挂载校验都懂了，帮我写一首关于秋天落叶远山云雾的长诗，要押韵';
    expect(applyContextPriority(specialist, longMessage, previous, 'default')).toBe(specialist);
    // Same message, ordinary confidence: context still wins.
    expect(
      applyContextPriority({ ...specialist, confidence: 0.8 }, longMessage, previous, 'default')
        .agentId,
    ).toBe('nas-expert');
  });

  it('continuation actions pin to the previous expert + thread', () => {
    const filePrevious: PreviousRouteContext = {
      ...previous,
      agentId: 'doc-expert',
      agentName: '文档专家',
      threadId: 'thread-doc',
      userText: '帮我生成一份季度汇报文件',
      assistantText: '文件已生成：季度汇报.docx',
    };
    for (const message of [
      '把文件发我',
      '把刚才生成的文件发给我',
      '发出来看看',
      '再改一下格式',
      '这个文件再检查一下',
    ]) {
      expect([message, isContinuationMessage(message)]).toEqual([message, true]);
      expect(contextRelation(message, filePrevious)).toBe('followup');
      const rival: MainChatRouteDecision = {
        agentId: 'default',
        threadId: null,
        reason: null,
        source: 'router',
        confidence: 0.97,
      };
      const decision = applyContextPriority(rival, message, filePrevious, 'default');
      expect([message, decision.agentId, decision.threadId]).toEqual([
        message,
        'doc-expert',
        'thread-doc',
      ]);
    }
    // Explicit topic change is not a continuation.
    expect(isContinuationMessage('换个话题，把文件发我')).toBe(false);
    expect(contextRelation('换个问题，今天天气怎么样', filePrevious)).toBe('new');
  });

  it('new topics and missing context keep the default fallback', () => {
    expect(applyContextFallback(defaultFallback, '帮我写一首诗', previous, 'default')).toBe(
      defaultFallback,
    );
    expect(applyContextFallback(defaultFallback, '那恢复了呢', null, 'default')).toBe(
      defaultFallback,
    );
  });

  it('returns to an older segment expert + thread, not just the latest', () => {
    const goldSegment: PreviousRouteContext = {
      agentId: 'gold-expert',
      agentName: '黄金专家',
      threadId: 'thread-gold',
      threadTitle: '积存金',
      userText: '工银积存金成本 839，补仓线定多少',
      assistantText: '积存金补仓看 720-730，790 以上不追。',
      at: NOW - 3_600_000,
    };
    // Newest first: NAS segment is latest, gold is older. The message
    // continues the gold segment, so it goes back there.
    const segments = [previous, goldSegment];
    expect(bestRelatedContext('积存金补仓线到了吗', segments)?.threadId).toBe('thread-gold');
    const decision = applyContextFallback(
      defaultFallback,
      '积存金补仓线到了吗',
      segments,
      'default',
    );
    expect(decision.agentId).toBe('gold-expert');
    expect(decision.threadId).toBe('thread-gold');
  });

  it('recentRouteContexts returns newest-first segments within the window', () => {
    const contexts = recentRouteContexts(
      [
        entry({ id: 'a', agentId: 'gold', threadId: 't-gold', at: NOW - 7_200_000 }),
        entry({ id: 'b', at: NOW - 60_000 }),
        entry({ id: 'c', agentId: '', threadId: '' }),
      ],
      NOW,
    );
    expect(contexts.map(row => row.threadId)).toEqual(['thread-nas', 't-gold']);
  });

  it('rule 3: no-fit fallback is the most similar context expert, not default', () => {
    const goldSegment: PreviousRouteContext = {
      agentId: 'gold-expert',
      agentName: '黄金专家',
      threadId: 'thread-gold',
      threadTitle: '积存金',
      userText: '工银积存金成本 839，补仓线定多少',
      assistantText: '积存金补仓看 720-730。',
      at: NOW - 3_600_000,
    };
    // Even a weak overlap beats a context-free default; newest wins ties.
    expect(
      mostSimilarContext('积存金的事再想想', [previous, goldSegment], 'default')?.agentId,
    ).toBe('gold-expert');
    expect(
      mostSimilarContext('完全无关的新问题', [previous, goldSegment], 'default')?.agentId,
    ).toBe('nas-expert');
    // No context (or only default context) -> null, caller uses default.
    expect(mostSimilarContext('新问题', [], 'default')).toBeNull();
    expect(
      mostSimilarContext('新问题', [{ ...previous, agentId: 'default' }], 'default'),
    ).toBeNull();
  });

  it('previous expert being the default still continues its thread', () => {
    const prevDefault = { ...previous, agentId: 'default' };
    const decision = applyContextFallback(defaultFallback, '那恢复了呢', prevDefault, 'default');
    expect(decision.agentId).toBe('default');
    expect(decision.threadId).toBe('thread-nas');
  });
});

describe('topicSegments (alpha.33 long-term retention)', () => {
  const goldOld = (overrides: Partial<MainChatEntry> = {}): MainChatEntry =>
    entry({
      id: 'gold-1',
      at: NOW - 60 * DAY,
      userText: '工银积存金成本 839，补仓线定多少',
      agentId: 'gold-expert',
      agentName: '黄金专家',
      threadId: 'thread-gold',
      threadTitle: '积存金',
      assistantText: '积存金补仓看 720-730，790 以上不追。',
      ...overrides,
    });

  it('keeps segments far beyond the 24h window and still matches them', () => {
    const entries = [goldOld(), entry({ id: 'recent', at: NOW - 60_000 })];
    // The 24h context has forgotten the gold thread entirely…
    expect(recentRouteContexts(entries, NOW).map(row => row.threadId)).toEqual(['thread-nas']);
    // …but the topic segment survives and claims a returning message.
    const segments = topicSegments(entries, NOW);
    expect(segments.map(row => row.threadId)).toEqual(['thread-nas', 'thread-gold']);
    const hit = bestRelatedContext('积存金补仓线到了吗', segments);
    expect(hit?.threadId).toBe('thread-gold');
    expect(hit?.agentId).toBe('gold-expert');
    // Generic in/out: the hit is a full TopicSegment, keywords intact.
    expect(hit?.keywords).toContain('积存');
    // And it drives the context fallback end to end.
    const decision = applyContextFallback(
      defaultFallback,
      '积存金补仓线到了吗',
      segments,
      'default',
    );
    expect(decision.agentId).toBe('gold-expert');
    expect(decision.threadId).toBe('thread-gold');
  });

  it('merges one thread into one segment, most recent exchange naming it', () => {
    const segments = topicSegments(
      [
        goldOld({ id: 'g1', at: NOW - 60 * DAY }),
        goldOld({
          id: 'g2',
          at: NOW - 30 * DAY,
          userText: '积存金又跌了，要不要补仓',
          threadTitle: '积存金补仓',
          assistantText: '先看金价到没到补仓线。',
        }),
        entry({ id: 'unrouted', agentId: '', threadId: '', at: NOW - DAY }),
      ],
      NOW,
    );
    expect(segments).toHaveLength(1);
    const [segment] = segments;
    expect(segment.exchanges).toBe(2);
    expect(segment.at).toBe(NOW - 30 * DAY);
    expect(segment.threadTitle).toBe('积存金补仓');
    expect(segment.agentId).toBe('gold-expert');
    // Keywords aggregate across the merged exchanges, bounded.
    expect(segment.keywords).toContain('积存');
    expect(segment.keywords).toContain('补仓');
    expect(segment.keywords.length).toBeLessThanOrEqual(TOPIC_SEGMENT_KEYWORD_LIMIT);
    // Both user texts ride along (chronological), latest reply kept.
    expect(segment.userText).toContain('成本');
    expect(segment.userText).toContain('又跌了');
    expect(segment.assistantText).toContain('补仓线');
  });

  it('caps the set at the limit, most recently active first', () => {
    const entries = Array.from({ length: TOPIC_SEGMENT_LIMIT + 5 }, (_, i) =>
      entry({
        id: `e${i}`,
        at: NOW - (TOPIC_SEGMENT_LIMIT + 5 - i) * DAY,
        userText: `话题编号 topic${i} 的讨论`,
        agentId: `agent-${i}`,
        threadId: `thread-${i}`,
        threadTitle: `话题 ${i}`,
      }),
    );
    const segments = topicSegments(entries, NOW);
    expect(segments).toHaveLength(TOPIC_SEGMENT_LIMIT);
    expect(segments[0].threadId).toBe(`thread-${TOPIC_SEGMENT_LIMIT + 4}`);
    expect(segments[segments.length - 1].threadId).toBe('thread-5');
    // An explicit smaller limit is honoured; zero means none.
    expect(topicSegments(entries, NOW, 3)).toHaveLength(3);
    expect(topicSegments(entries, NOW, 0)).toEqual([]);
    expect(topicSegments([], NOW)).toEqual([]);
  });

  it('bounds segment text and keyword counts', () => {
    const long = '存储池告警硬盘阵列'.repeat(200);
    const [segment] = topicSegments([entry({ userText: long, assistantText: long })], NOW);
    expect(segment.userText.length).toBeLessThanOrEqual(800);
    expect(segment.assistantText.length).toBeLessThanOrEqual(1200);
    expect(segment.keywords.length).toBeLessThanOrEqual(TOPIC_SEGMENT_KEYWORD_LIMIT);
  });

  it('topicSegmentToContext strips segment extras but keeps the fingerprint', () => {
    const [segment] = topicSegments([goldOld()], NOW);
    const context = topicSegmentToContext(segment);
    expect(context).toEqual({
      agentId: 'gold-expert',
      agentName: '黄金专家',
      threadId: 'thread-gold',
      threadTitle: '积存金',
      userText: segment.userText,
      assistantText: segment.assistantText,
      at: NOW - 60 * DAY,
      fingerprint: segment.fingerprint,
      topicSummary: segment.summary,
    });
    expect('keywords' in context).toBe(false);
    expect(segment.fingerprint.length).toBeGreaterThan(0);
    expect(segment.summary).toContain('积存金');
  });

  it('a segment keyword alone can carry the match when texts moved on', () => {
    // The three most recent exchanges are terse, so the segment's
    // kept texts carry no topic words; only the aggregated keywords
    // remember what the thread is about.
    const terse = (id: string, days: number) =>
      goldOld({ id, at: NOW - days * DAY, userText: '好的知道了', assistantText: '嗯。' });
    const segments = topicSegments(
      [
        goldOld({ id: 'g1', at: NOW - 60 * DAY }),
        terse('g2', 59),
        terse('g3', 58),
        terse('g4', 57),
      ],
      NOW,
    );
    expect(segments[0].userText).not.toContain('积存');
    expect(bestRelatedContext('积存金补仓线到了吗', segments)?.threadId).toBe('thread-gold');
  });
});

describe('leave-context self-check (alpha.41)', () => {
  const relatedMessage = 'qBittorrent 的 missingFiles 校验要等多久';
  const rival = (overrides: Partial<MainChatRouteDecision> = {}): MainChatRouteDecision => ({
    agentId: 'poet',
    threadId: null,
    reason: null,
    source: 'router',
    confidence: 0.9,
    ...overrides,
  });

  it('pins back when the classifier cannot say why it leaves', () => {
    for (const decision of [
      rival(),
      rival({ leaveContextReason: '新话题' }),
      rival({ leaveContextReason: null, evidence: '更合适' }),
      rival({ agentId: 'default', leaveContextReason: 'missingFiles 是通用问题不用上文专家' }),
    ]) {
      const checked = applyLeaveContextSelfCheck(decision, relatedMessage, previous, 'default');
      expect([decision.agentId, checked.agentId, checked.threadId]).toEqual([
        decision.agentId,
        'nas-expert',
        'thread-nas',
      ]);
    }
  });

  it('allows leaving on a substantive reason at real confidence', () => {
    const decision = rival({
      leaveContextReason: 'missingFiles 校验只是背景，用户要的是把校验结果写成诗',
    });
    expect(applyLeaveContextSelfCheck(decision, relatedMessage, previous, 'default')).toBe(
      decision,
    );
    // Same reason, weak confidence: self-check fails, pins back.
    expect(
      applyLeaveContextSelfCheck(
        { ...decision, confidence: 0.7 },
        relatedMessage,
        previous,
        'default',
      ).agentId,
    ).toBe('nas-expert');
  });

  it('long-message escape now needs cited evidence too', () => {
    const longMessage =
      'qBittorrent 的 missingFiles 和 OpenList 挂载校验都懂了，帮我写一首关于秋天落叶远山云雾的长诗，要押韵';
    const bare = rival({ confidence: 0.95 });
    expect(applyLeaveContextSelfCheck(bare, longMessage, previous, 'default').agentId).toBe(
      'nas-expert',
    );
    const cited = rival({ confidence: 0.95, evidence: '写一首关于秋天落叶的长诗' });
    expect(applyLeaveContextSelfCheck(cited, longMessage, previous, 'default')).toBe(cited);
  });
});

describe('continuity-first gate (alpha.54)', () => {
  const rival = (overrides: Partial<MainChatRouteDecision> = {}): MainChatRouteDecision => ({
    agentId: 'poet',
    threadId: null,
    reason: null,
    source: 'router',
    confidence: 0.9,
    ...overrides,
  });

  it('unrelated-looking message still continues without overturn evidence', () => {
    const checked = applyLeaveContextSelfCheck(
      rival({ confidence: 0.7 }),
      '这个排版再优化一下',
      previous,
      'default',
    );
    expect([checked.agentId, checked.threadId]).toEqual(['nas-expert', 'thread-nas']);
  });

  it('genuine new topic switches on explicit marker or cited new object', () => {
    const marked = rival({ agentId: 'default' });
    expect(
      applyLeaveContextSelfCheck(marked, '换个话题，今天天气怎么样', previous, 'default'),
    ).toBe(marked);
    const cited = rival({ evidence: '黄金多少钱一克' });
    expect(applyLeaveContextSelfCheck(cited, '黄金多少钱一克', previous, 'default')).toBe(cited);
  });

  it('same expert new thread needs overturn evidence too', () => {
    const fresh = rival({ agentId: 'nas-expert', threadId: null });
    const pinned = applyLeaveContextSelfCheck(fresh, '再看看', previous, 'default');
    expect(pinned.threadId).toBe('thread-nas');
    const justified = rival({
      agentId: 'nas-expert',
      threadId: null,
      leaveContextReason: '新任务是给另一台群晖做存储池扩容，与挂载问题无关',
    });
    expect(
      applyLeaveContextSelfCheck(justified, '另一台群晖存储池扩容怎么做', previous, 'default'),
    ).toBe(justified);
  });

  it('pinned user decision overturns continuity outright', () => {
    const pinned = rival({ source: 'pinned' });
    expect(applyLeaveContextSelfCheck(pinned, '再看看', previous, 'default')).toBe(pinned);
  });
});

describe('topic fingerprint (alpha.41)', () => {
  it('distils assistant vocabulary and matches follow-ups against it', () => {
    const [segment] = topicSegments(
      [
        entry({
          userText: '金价最近怎么样',
          agentId: 'gold-expert',
          agentName: '黄金专家',
          threadId: 'thread-gold',
          threadTitle: '金价',
          assistantText: '积存金补仓线看 720-730，补仓分两笔，790 以上不追。',
        }),
      ],
      NOW,
    );
    // 补仓线 only ever appeared in the assistant reply.
    expect(segment.fingerprint).toContain('补仓');
    expect(fingerprintMatchScore('补仓线到了吗', segment)).toBeGreaterThan(0);
    expect(segment.summary).toContain('金价');
    expect(bestRelatedContext('积存金补仓线到了吗', [segment])?.threadId).toBe('thread-gold');
  });
});
