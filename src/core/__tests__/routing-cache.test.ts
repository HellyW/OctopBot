import type { MainChatRouteDecision } from '../main-chat';
import {
  ROUTING_CACHE_CONFIDENCE_MIN,
  ROUTING_CACHE_LIMIT,
  ROUTING_CACHE_TTL_MS,
  getCachedDecision,
  isCacheableDecision,
  messageKeywords,
  parseRoutingCache,
  putCachedDecision,
  rosterFingerprint,
  routingCacheKey,
  serializeRoutingCache,
  type RoutingCacheEntry,
  type RoutingCacheRosterEntry,
} from '../routing-cache';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const DEFAULT = 'default';

const roster: RoutingCacheRosterEntry[] = [
  { agentId: 'default', name: '默认专家', description: '通用问题' },
  { agentId: 'nas', name: 'NAS 专家', description: '存储池、挂载与硬盘阵列' },
  { agentId: 'money', name: '理财专家', description: '积存金与基金' },
];

function decision(overrides: Partial<MainChatRouteDecision> = {}): MainChatRouteDecision {
  return {
    agentId: 'nas',
    threadId: 'thread-nas',
    reason: '存储池归 NAS 专家',
    suggestedExpert: null,
    confidence: 0.9,
    threadConfidence: 0.95,
    evidence: '存储池',
    source: 'router',
    ...overrides,
  };
}

describe('fingerprints', () => {
  it('normalises filler, case and word order out of the message key', () => {
    expect(messageKeywords('帮我看看这个存储池告警')).toEqual(messageKeywords('存储池告警'));
    expect(routingCacheKey('帮我看看存储池告警', roster)).toBe(
      routingCacheKey('存储池告警', roster),
    );
    expect(routingCacheKey('GitHub commits please', roster)).toBe(
      routingCacheKey('commits github', roster),
    );
    // A different topic word is a different key.
    expect(routingCacheKey('存储池告警', roster)).not.toBe(routingCacheKey('硬盘告警', roster));
  });

  it('keyword-less and pure follow-up messages have no key', () => {
    expect(routingCacheKey('帮我看看这个', roster)).toBeNull();
    expect(routingCacheKey('', roster)).toBeNull();
    // 继续 belongs to whatever came before; caching it would pin
    // every later follow-up to one stale expert.
    expect(routingCacheKey('继续', roster)).toBeNull();
  });

  it('roster fingerprint ignores order, reacts to remit changes', () => {
    const shuffled = [roster[2], roster[0], roster[1]];
    expect(rosterFingerprint(shuffled)).toBe(rosterFingerprint(roster));
    const redescribed = roster.map(row =>
      row.agentId === 'nas' ? { ...row, description: '只管备份' } : row,
    );
    expect(rosterFingerprint(redescribed)).not.toBe(rosterFingerprint(roster));
    const renamed = roster.map(row => (row.agentId === 'nas' ? { ...row, name: '存储专家' } : row));
    expect(rosterFingerprint(renamed)).not.toBe(rosterFingerprint(roster));
    const shrunk = roster.filter(row => row.agentId !== 'money');
    expect(rosterFingerprint(shrunk)).not.toBe(rosterFingerprint(roster));
  });
});

describe('isCacheableDecision', () => {
  it('pins the confidence gate', () => {
    expect(ROUTING_CACHE_CONFIDENCE_MIN).toBe(0.65);
    expect(isCacheableDecision(decision({ confidence: 0.65 }), DEFAULT)).toBe(true);
    expect(isCacheableDecision(decision({ confidence: 0.64 }), DEFAULT)).toBe(false);
    expect(isCacheableDecision(decision({ confidence: null }), DEFAULT)).toBe(false);
    expect(isCacheableDecision(decision({ confidence: undefined }), DEFAULT)).toBe(false);
  });

  it('never caches the default expert or a suggested expert', () => {
    expect(isCacheableDecision(decision({ agentId: DEFAULT }), DEFAULT)).toBe(false);
    expect(
      isCacheableDecision(
        decision({
          suggestedExpert: { name: '新专家', description: 'd', rolePrompt: 'p' },
        }),
        DEFAULT,
      ),
    ).toBe(false);
  });
});

describe('put / get', () => {
  it('round-trips a confident non-default decision, expert choice only', () => {
    const entries = putCachedDecision([], '存储池告警怎么处理', roster, decision(), DEFAULT, NOW);
    expect(entries).toHaveLength(1);
    const hit = getCachedDecision(entries, '帮我看看存储池告警', roster, DEFAULT, NOW + DAY);
    expect(hit?.decision.agentId).toBe('nas');
    expect(hit?.decision.confidence).toBe(0.9);
    // Thread reuse and suggestions are never replayed from cache.
    expect(hit?.decision.threadId).toBeNull();
    expect(hit?.decision.threadConfidence).toBeNull();
    expect(hit?.decision.suggestedExpert).toBeNull();
  });

  it('stores nothing for default, low-confidence or suggested decisions', () => {
    expect(
      putCachedDecision([], '存储池告警', roster, decision({ agentId: DEFAULT }), DEFAULT, NOW),
    ).toEqual([]);
    expect(
      putCachedDecision([], '存储池告警', roster, decision({ confidence: 0.5 }), DEFAULT, NOW),
    ).toEqual([]);
    expect(
      putCachedDecision(
        [],
        '存储池告警',
        roster,
        decision({ suggestedExpert: { name: 'x', description: 'd', rolePrompt: 'p' } }),
        DEFAULT,
        NOW,
      ),
    ).toEqual([]);
    expect(putCachedDecision([], '帮我看看这个', roster, decision(), DEFAULT, NOW)).toEqual([]);
  });

  it('misses on a changed roster, a vanished expert, or a new default', () => {
    const entries = putCachedDecision([], '存储池告警', roster, decision(), DEFAULT, NOW);
    const redescribed = roster.map(row =>
      row.agentId === 'nas' ? { ...row, description: '只管备份' } : row,
    );
    expect(getCachedDecision(entries, '存储池告警', redescribed, DEFAULT, NOW)).toBeNull();
    expect(getCachedDecision(entries, '存储池告警', roster, 'nas', NOW)).toBeNull();
    expect(getCachedDecision(entries, '硬盘阵列重建', roster, DEFAULT, NOW)).toBeNull();
    expect(getCachedDecision([], '存储池告警', roster, DEFAULT, NOW)).toBeNull();
  });

  it('expires after the 7-day TTL; hits refresh LRU, not the TTL', () => {
    expect(ROUTING_CACHE_TTL_MS).toBe(7 * DAY);
    let entries = putCachedDecision([], '存储池告警', roster, decision(), DEFAULT, NOW);
    const day6 = getCachedDecision(entries, '存储池告警', roster, DEFAULT, NOW + 6 * DAY);
    expect(day6?.decision.agentId).toBe('nas');
    entries = day6?.entries ?? entries;
    expect(entries[0].lastUsedAt).toBe(NOW + 6 * DAY);
    expect(entries[0].at).toBe(NOW);
    expect(
      getCachedDecision(entries, '存储池告警', roster, DEFAULT, NOW + 7 * DAY)?.decision.agentId,
    ).toBe('nas');
    expect(getCachedDecision(entries, '存储池告警', roster, DEFAULT, NOW + 7 * DAY + 1)).toBeNull();
    // Re-storing restarts the TTL.
    const renewed = putCachedDecision(
      entries,
      '存储池告警',
      roster,
      decision(),
      DEFAULT,
      NOW + 7 * DAY,
    );
    expect(renewed).toHaveLength(1);
    expect(
      getCachedDecision(renewed, '存储池告警', roster, DEFAULT, NOW + 14 * DAY)?.decision.agentId,
    ).toBe('nas');
  });

  it('evicts least-recently-used beyond the capacity', () => {
    expect(ROUTING_CACHE_LIMIT).toBe(100);
    let entries: RoutingCacheEntry[] = [];
    for (let i = 0; i < ROUTING_CACHE_LIMIT; i += 1) {
      entries = putCachedDecision(
        entries,
        `topic${i} 存储池`,
        roster,
        decision(),
        DEFAULT,
        NOW + i,
      );
    }
    expect(entries).toHaveLength(ROUTING_CACHE_LIMIT);
    // Touch the oldest entry so it is no longer the eviction victim.
    const touched = getCachedDecision(entries, 'topic0 存储池', roster, DEFAULT, NOW + 1000);
    expect(touched).not.toBeNull();
    entries = touched?.entries ?? entries;
    entries = putCachedDecision(
      entries,
      'brandnew 存储池',
      roster,
      decision(),
      DEFAULT,
      NOW + 1001,
    );
    expect(entries).toHaveLength(ROUTING_CACHE_LIMIT);
    expect(getCachedDecision(entries, 'topic0 存储池', roster, DEFAULT, NOW + 1002)).not.toBeNull();
    expect(getCachedDecision(entries, 'topic1 存储池', roster, DEFAULT, NOW + 1002)).toBeNull();
    expect(
      getCachedDecision(entries, 'brandnew 存储池', roster, DEFAULT, NOW + 1002),
    ).not.toBeNull();
  });
});

describe('serialize / parseRoutingCache', () => {
  it('round-trips through the serialised string', () => {
    const entries = putCachedDecision([], '存储池告警', roster, decision(), DEFAULT, NOW);
    expect(parseRoutingCache(serializeRoutingCache(entries, NOW), NOW)).toEqual(entries);
    expect(
      parseRoutingCache(JSON.parse(serializeRoutingCache(entries, NOW)) as unknown, NOW),
    ).toEqual(entries);
  });

  it('tolerates garbage and drops malformed or sub-gate rows', () => {
    expect(parseRoutingCache(null, NOW)).toEqual([]);
    expect(parseRoutingCache('', NOW)).toEqual([]);
    expect(parseRoutingCache('not json', NOW)).toEqual([]);
    expect(parseRoutingCache('{"a":1}', NOW)).toEqual([]);
    expect(parseRoutingCache(42, NOW)).toEqual([]);
    const good = putCachedDecision([], '存储池告警', roster, decision(), DEFAULT, NOW)[0];
    const parsed = parseRoutingCache(
      [
        good,
        { key: '', decision: { agentId: 'nas', confidence: 0.9 }, at: NOW },
        { key: 'k1', decision: { agentId: '', confidence: 0.9 }, at: NOW },
        { key: 'k2', decision: { agentId: 'nas', confidence: 0.5 }, at: NOW },
        { key: 'k3', decision: { agentId: 'nas', confidence: 'high' }, at: NOW },
        { key: 'k4', decision: { agentId: 'nas', confidence: 0.9 }, at: 'now' },
        null,
        'junk',
      ],
      NOW,
    );
    expect(parsed.map(row => row.key)).toEqual([good.key]);
  });

  it('drops expired rows and cannot smuggle thread/suggestion back in', () => {
    const smuggled = [
      {
        key: 'k',
        keywords: ['存储'],
        decision: {
          agentId: 'nas',
          threadId: 'thread-nas',
          reason: 'r',
          suggestedExpert: { name: 'x', description: 'd', rolePrompt: 'p' },
          confidence: 0.9,
          threadConfidence: 0.99,
        },
        at: NOW,
        lastUsedAt: NOW,
      },
    ];
    const [row] = parseRoutingCache(smuggled, NOW);
    expect(row.decision.threadId).toBeNull();
    expect(row.decision.suggestedExpert).toBeNull();
    expect(row.decision.threadConfidence).toBeNull();
    expect(parseRoutingCache(smuggled, NOW + ROUTING_CACHE_TTL_MS + 1)).toEqual([]);
  });

  it('caps parsed rows at the limit, most recently used first', () => {
    const many = Array.from({ length: ROUTING_CACHE_LIMIT + 5 }, (_, i) => ({
      key: `k${i}`,
      keywords: [],
      decision: { agentId: 'nas', confidence: 0.9 },
      at: NOW,
      lastUsedAt: NOW + i,
    }));
    const parsed = parseRoutingCache(many, NOW);
    expect(parsed).toHaveLength(ROUTING_CACHE_LIMIT);
    expect(parsed[0].key).toBe(`k${ROUTING_CACHE_LIMIT + 4}`);
  });
});
