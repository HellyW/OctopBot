import type { MainChatEntry, MainChatRouteDecision } from '../main-chat';
import {
  applyContextFallback,
  bestRelatedContext,
  contextRelation,
  mostSimilarContext,
  previousRouteContext,
  recentRouteContexts,
  type PreviousRouteContext,
} from '../routing-context';

const NOW = 1_800_000_000_000;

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
    expect(contextRelation('qBittorrent 的 missingFiles 校验要等多久', previous)).toBe(
      'related',
    );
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

  it('a clear new-domain expert is never overridden by context', () => {
    const specialist: MainChatRouteDecision = {
      agentId: 'poet',
      threadId: null,
      reason: null,
      source: 'router',
      confidence: 0.9,
    };
    expect(
      applyContextFallback(specialist, 'qBittorrent 的 missingFiles 写成诗', previous, 'default'),
    ).toBe(specialist);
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
    expect(mostSimilarContext('积存金的事再想想', [previous, goldSegment], 'default')?.agentId).toBe(
      'gold-expert',
    );
    expect(mostSimilarContext('完全无关的新问题', [previous, goldSegment], 'default')?.agentId).toBe(
      'nas-expert',
    );
    // No context (or only default context) -> null, caller uses default.
    expect(mostSimilarContext('新问题', [], 'default')).toBeNull();
    expect(
      mostSimilarContext('新问题', [{ ...previous, agentId: 'default' }], 'default'),
    ).toBeNull();
  });

  it('previous expert being the default changes nothing', () => {
    const prevDefault = { ...previous, agentId: 'default' };
    expect(applyContextFallback(defaultFallback, '那恢复了呢', prevDefault, 'default')).toBe(
      defaultFallback,
    );
  });
});
