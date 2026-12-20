import {
  CORRECTION_BOOST_MAX,
  CORRECTION_BOOST_MIN,
  CORRECTION_HALF_LIFE_MS,
  CORRECTION_KEYWORD_LIMIT,
  CORRECTION_LIMIT,
  CORRECTION_MAX_AGE_MS,
  bestCorrectionAgent,
  correctionAgeWeight,
  correctionBoost,
  extractCorrectionKeywords,
  makeCorrection,
  mergeCorrections,
  parseCorrections,
  serializeCorrections,
  type RoutingCorrection,
} from '@/core/routing-corrections';

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;

function correction(partial: Partial<RoutingCorrection>): RoutingCorrection {
  return {
    id: 'corr-x',
    keywords: ['存储', '储池'],
    agentId: 'nas',
    agentName: 'NAS 专家',
    at: NOW,
    ...partial,
  };
}

describe('extractCorrectionKeywords', () => {
  it('keeps distinctive Chinese topic bigrams, drops filler', () => {
    const keywords = extractCorrectionKeywords('帮我看看这个存储池告警怎么处理');
    expect(keywords).toEqual(['存储', '储池', '池告', '告警']);
    expect(keywords).not.toContain('帮我');
    expect(keywords).not.toContain('这个');
    expect(keywords).not.toContain('看看');
    expect(keywords).not.toContain('怎么');
  });

  it('drops bigrams built on function characters', () => {
    const keywords = extractCorrectionKeywords('我的积存金不是他的');
    expect(keywords).toContain('积存');
    expect(keywords).toContain('存金');
    expect(keywords).not.toContain('我的');
    expect(keywords).not.toContain('不是');
    expect(keywords).not.toContain('他的');
  });

  it('keeps strong latin identifiers first and drops English stopwords', () => {
    const keywords = extractCorrectionKeywords('please check the github commits for me');
    expect(keywords.slice(0, 2).sort()).toEqual(['commits', 'github']);
    expect(keywords).not.toContain('please');
    expect(keywords).not.toContain('the');
    expect(keywords).not.toContain('check');
  });

  it('drops bare numbers and caps the keyword count', () => {
    expect(extractCorrectionKeywords('98 号汽油多少钱')).not.toContain('98');
    const many = extractCorrectionKeywords(
      'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november',
    );
    expect(many).toHaveLength(CORRECTION_KEYWORD_LIMIT);
  });

  it('returns nothing for pure filler', () => {
    expect(extractCorrectionKeywords('帮我看看这个')).toEqual([]);
    expect(extractCorrectionKeywords('')).toEqual([]);
  });
});

describe('makeCorrection', () => {
  it('builds a sample with extracted keywords and a stable id', () => {
    const made = makeCorrection('存储池告警了', 'nas', ' NAS 专家 ', NOW);
    expect(made.agentId).toBe('nas');
    expect(made.agentName).toBe('NAS 专家');
    expect(made.at).toBe(NOW);
    expect(made.keywords).toContain('存储');
    expect(makeCorrection('存储池告警了', 'nas', 'NAS 专家', NOW).id).toBe(made.id);
    expect(makeCorrection('存储池告警了', 'nas', 'NAS 专家', NOW + 1).id).not.toBe(made.id);
  });
});

describe('correctionBoost', () => {
  it('is zero without samples, for other experts, or without hits', () => {
    expect(correctionBoost([], '存储池告警', 'nas', NOW)).toBe(0);
    expect(correctionBoost([correction({})], '存储池告警', 'other', NOW)).toBe(0);
    expect(correctionBoost([correction({})], '今天天气不错', 'nas', NOW)).toBe(0);
    expect(correctionBoost([correction({ keywords: [] })], '存储池告警', 'nas', NOW)).toBe(0);
  });

  it('scales with the fraction of keywords hit, capped at the max', () => {
    const sample = correction({ keywords: ['存储', '储池', '池告', '告警'] });
    const full = correctionBoost([sample], '存储池告警', 'nas', NOW);
    expect(full).toBeCloseTo(CORRECTION_BOOST_MAX);
    const partial = correctionBoost([sample], '存储空间不够了', 'nas', NOW);
    expect(partial).toBeGreaterThan(0);
    expect(partial).toBeLessThan(full);
    // One hit of four keywords is a whisper, not a signal.
    expect(correctionBoost([sample], '告警响了', 'nas', NOW)).toBeLessThan(CORRECTION_BOOST_MIN);
  });

  it('halves a sample at the 90-day half-life', () => {
    const fresh = correction({ id: 'a', at: NOW });
    const stale = correction({ id: 'b', at: NOW - 90 * DAY });
    const boostFresh = correctionBoost([fresh], '存储池', 'nas', NOW);
    const boostStale = correctionBoost([stale], '存储池', 'nas', NOW);
    expect(boostFresh).toBeCloseTo(CORRECTION_BOOST_MAX);
    expect(boostStale).toBeCloseTo(boostFresh / 2);
    expect(boostStale).toBeGreaterThan(0);
  });

  it('combines samples with diminishing returns and never exceeds the cap', () => {
    const samples = Array.from({ length: 6 }, (_, i) =>
      correction({ id: `s${i}`, keywords: ['存储', '储池'], at: NOW - i }),
    );
    const boost = correctionBoost(samples, '存储池告警', 'nas', NOW);
    expect(boost).toBeLessThanOrEqual(CORRECTION_BOOST_MAX);
    expect(boost).toBeGreaterThan(correctionBoost([samples[0]], '存储池告警', 'nas', NOW) * 0.99);
  });

  it('matches stored phrase keywords by substring', () => {
    const sample = correction({ keywords: ['存储池告警'] });
    expect(correctionBoost([sample], '又出现存储池告警了', 'nas', NOW)).toBeCloseTo(
      CORRECTION_BOOST_MAX,
    );
  });
});

describe('bestCorrectionAgent', () => {
  it('names the expert only when the boost clears the threshold', () => {
    const strong = correction({ keywords: ['存储', '储池'] });
    expect(bestCorrectionAgent([strong], '存储池又告警了', NOW)).toEqual({
      agentId: 'nas',
      agentName: 'NAS 专家',
      boost: expect.closeTo(CORRECTION_BOOST_MAX),
    });
    const weak = correction({ keywords: ['存储', '储池', '池告', '告警', '硬盘', '阵列'] });
    expect(bestCorrectionAgent([weak], '存储空间', NOW)).toBeNull();
    expect(bestCorrectionAgent([], '存储池', NOW)).toBeNull();
  });

  it('picks the stronger expert and reports its latest name', () => {
    const samples = [
      correction({ id: 'a', agentName: '旧名字', at: NOW - DAY }),
      correction({ id: 'b', agentName: '新名字', keywords: ['硬盘'], at: NOW }),
      correction({
        id: 'c',
        agentId: 'money',
        agentName: '理财专家',
        keywords: ['存储', '基金'],
        at: NOW,
      }),
    ];
    const best = bestCorrectionAgent(samples, '存储池和硬盘', NOW);
    expect(best?.agentId).toBe('nas');
    expect(best?.agentName).toBe('新名字');
  });
});

describe('correction ageing (alpha.33)', () => {
  it('pins the half-life and expiry constants', () => {
    expect(CORRECTION_HALF_LIFE_MS).toBe(90 * DAY);
    expect(CORRECTION_MAX_AGE_MS).toBe(180 * DAY);
  });

  it('weights fresh 1, 90 days 0.5, 180 days 0.25, past 180 zero', () => {
    expect(correctionAgeWeight(NOW, NOW)).toBe(1);
    expect(correctionAgeWeight(NOW - 90 * DAY, NOW)).toBeCloseTo(0.5);
    expect(correctionAgeWeight(NOW - 180 * DAY, NOW)).toBeCloseTo(0.25);
    expect(correctionAgeWeight(NOW - 180 * DAY - 1, NOW)).toBe(0);
    expect(correctionAgeWeight(NOW - 365 * DAY, NOW)).toBe(0);
    // Clock skew: a future sample counts as fresh, not expired.
    expect(correctionAgeWeight(NOW + DAY, NOW)).toBe(1);
  });

  it('new sample strong, old sample weak, expired sample inert', () => {
    const at = (days: number) => [correction({ at: NOW - days * DAY })];
    const fresh = correctionBoost(at(0), '存储池', 'nas', NOW);
    const month = correctionBoost(at(30), '存储池', 'nas', NOW);
    const quarter = correctionBoost(at(90), '存储池', 'nas', NOW);
    const halfYear = correctionBoost(at(180), '存储池', 'nas', NOW);
    expect(fresh).toBeCloseTo(CORRECTION_BOOST_MAX);
    expect(month).toBeLessThan(fresh);
    expect(quarter).toBeCloseTo(fresh / 2);
    expect(halfYear).toBeCloseTo(fresh / 4);
    expect(correctionBoost(at(181), '存储池', 'nas', NOW)).toBe(0);
    // Even a stack of expired samples cannot vote.
    const expiredStack = Array.from({ length: 6 }, (_, i) =>
      correction({ id: `old${i}`, keywords: [`kw${i}`, '存储', '储池'], at: NOW - 200 * DAY }),
    );
    expect(correctionBoost(expiredStack, '存储池', 'nas', NOW)).toBe(0);
  });

  it('bestCorrectionAgent stops naming an expert as its samples age out', () => {
    const strong = (days: number) =>
      correction({ keywords: ['存储', '储池'], at: NOW - days * DAY });
    expect(bestCorrectionAgent([strong(0)], '存储池又告警了', NOW)?.agentId).toBe('nas');
    expect(bestCorrectionAgent([strong(30)], '存储池又告警了', NOW)?.agentId).toBe('nas');
    // One 90-day sample: boost 0.175, just under the 0.18 bar.
    expect(bestCorrectionAgent([strong(90)], '存储池又告警了', NOW)).toBeNull();
    // Two agreeing 90-day samples still clear it together.
    const pair = [
      strong(90),
      correction({ id: 'b', keywords: ['存储', '储池'], at: NOW - 90 * DAY }),
    ];
    expect(bestCorrectionAgent(pair, '存储池又告警了', NOW)?.agentId).toBe('nas');
    expect(bestCorrectionAgent([strong(181)], '存储池又告警了', NOW)).toBeNull();
  });

  it('defaults now to the wall clock (backwards compatible call shape)', () => {
    const freshNow = correction({ at: Date.now() });
    expect(correctionBoost([freshNow], '存储池', 'nas')).toBeGreaterThan(CORRECTION_BOOST_MIN);
    expect(bestCorrectionAgent([freshNow], '存储池又告警了')?.agentId).toBe('nas');
    // The fixed 2023 fixture time is long past expiry against the
    // real clock, so the same call without `now` is inert.
    expect(correctionBoost([correction({})], '存储池', 'nas')).toBe(0);
    expect(bestCorrectionAgent([correction({})], '存储池又告警了')).toBeNull();
  });
});

describe('mergeCorrections', () => {
  it('replaces a same expert + keyword set sample with the newer one', () => {
    const old = correction({ id: 'old', at: NOW - DAY });
    const renewed = correction({ id: 'new', keywords: ['储池', '存储'], at: NOW });
    const merged = mergeCorrections([old], renewed);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('new');
  });

  it('keeps different experts and different keyword sets, newest first', () => {
    const merged = mergeCorrections(
      [correction({ id: 'a', at: NOW - DAY })],
      [
        correction({ id: 'b', agentId: 'money', at: NOW }),
        correction({ id: 'c', keywords: ['硬盘'], at: NOW - 2 * DAY }),
      ],
    );
    expect(merged.map(row => row.id)).toEqual(['b', 'a', 'c']);
  });

  it('caps the stored set at the limit, dropping the oldest', () => {
    const many = Array.from({ length: CORRECTION_LIMIT + 10 }, (_, i) =>
      correction({ id: `s${i}`, keywords: [`kw${i}`], at: NOW + i }),
    );
    const merged = mergeCorrections([], many);
    expect(merged).toHaveLength(CORRECTION_LIMIT);
    expect(merged[0].id).toBe(`s${CORRECTION_LIMIT + 9}`);
  });
});

describe('serialize / parseCorrections', () => {
  it('round-trips through the serialised string', () => {
    const samples = [
      correction({ id: 'a', at: NOW }),
      correction({
        id: 'b',
        agentId: 'money',
        agentName: '理财专家',
        keywords: ['积存', '存金'],
        at: NOW - DAY,
      }),
    ];
    expect(parseCorrections(serializeCorrections(samples))).toEqual(samples);
    // Data-cache payloads arrive already parsed.
    expect(parseCorrections(JSON.parse(serializeCorrections(samples)) as unknown)).toEqual(samples);
  });

  it('tolerates garbage and drops malformed rows one by one', () => {
    expect(parseCorrections(null)).toEqual([]);
    expect(parseCorrections(undefined)).toEqual([]);
    expect(parseCorrections('')).toEqual([]);
    expect(parseCorrections('not json')).toEqual([]);
    expect(parseCorrections('{"a":1}')).toEqual([]);
    expect(parseCorrections(42)).toEqual([]);
    const parsed = parseCorrections([
      correction({ id: 'ok' }),
      { agentId: '', keywords: ['存储'], at: NOW },
      { agentId: 'nas', keywords: '存储', at: NOW },
      { agentId: 'nas', keywords: ['存储'], at: 'now' },
      { agentId: 'nas', keywords: [], at: NOW },
      null,
      'junk',
    ]);
    expect(parsed.map(row => row.id)).toEqual(['ok']);
  });

  it('sanitises keywords and synthesises a missing id', () => {
    const parsed = parseCorrections([
      {
        agentId: ' nas ',
        agentName: ' NAS ',
        keywords: [' GitHub ', 'github', 'the', ''],
        at: NOW,
      },
    ]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].agentId).toBe('nas');
    expect(parsed[0].agentName).toBe('NAS');
    expect(parsed[0].keywords).toEqual(['github']);
    expect(parsed[0].id).toMatch(/^corr-/);
  });

  it('caps parsed rows at the limit, newest first', () => {
    const many = Array.from({ length: CORRECTION_LIMIT + 5 }, (_, i) =>
      correction({ id: `s${i}`, keywords: [`kw${i}`], at: NOW + i }),
    );
    const parsed = parseCorrections(many);
    expect(parsed).toHaveLength(CORRECTION_LIMIT);
    expect(parsed[0].at).toBe(NOW + CORRECTION_LIMIT + 4);
  });
});
