import {
  cosineSimilarity,
  narrowRouterCandidates,
  rankSemanticExperts,
  semanticRouteDecision,
  type SemanticExpertScore,
} from '../semantic-routing';
import type { RouteCandidateExpert } from '../main-chat';

const candidate = (agentId: string, localScore = 0): RouteCandidateExpert => ({
  agentId,
  name: agentId,
  description: null,
  localScore,
  threads: [{ threadId: `${agentId}-t1`, title: `${agentId} topic` }],
});

const ranked = (rows: [string, number][]): SemanticExpertScore[] =>
  rows.map(([agentId, score]) => ({ agentId, score, profileScore: score, threads: [] }));

describe('cosineSimilarity', () => {
  it('scores identical vectors 1 and orthogonal vectors 0', () => {
    expect(cosineSimilarity([1, 2, 3], [1, 2, 3])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
  });

  it('rejects empty, mismatched, zero and non-finite vectors', () => {
    expect(cosineSimilarity([], [])).toBe(0);
    expect(cosineSimilarity([1], [1, 2])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
    expect(cosineSimilarity([Number.NaN], [1])).toBe(0);
  });
});

describe('rankSemanticExperts', () => {
  it('ranks by profile similarity only; thread evidence never lifts an expert', () => {
    const rows = rankSemanticExperts(
      [1, 0],
      [
        { agentId: 'a', profileVector: [0, 1], threads: [] },
        {
          agentId: 'b',
          profileVector: null,
          threads: [{ threadId: 't', title: 'x', vector: [1, 0] }],
        },
        { agentId: 'c', profileVector: [1, 0], threads: [] },
      ],
    );
    expect(rows.map(row => row.agentId)).toEqual(['c', 'a', 'b']);
    expect(rows.find(row => row.agentId === 'b')?.score).toBe(0);
  });
});

describe('semanticRouteDecision (宁可兜底不要错分)', () => {
  const roster = [candidate('main'), candidate('nas'), candidate('code')];

  it('skips the classifier on an overwhelming unambiguous match', () => {
    const decision = semanticRouteDecision(
      ranked([
        ['nas', 0.92],
        ['code', 0.7],
        ['main', 0.6],
      ]),
      roster,
      'main',
      null,
    );
    expect(decision?.agentId).toBe('nas');
    expect(decision?.threadId).toBeNull();
  });

  it('needs keyword agreement below the overwhelming bar', () => {
    const rows = ranked([
      ['nas', 0.83],
      ['code', 0.72],
      ['main', 0.6],
    ]);
    expect(semanticRouteDecision(rows, roster, 'main', null)).toBeNull();
    const agreed = semanticRouteDecision(rows, roster, 'main', {
      agentId: 'nas',
      threadId: null,
      reason: null,
    });
    expect(agreed?.agentId).toBe('nas');
    const disagreed = semanticRouteDecision(rows, roster, 'main', {
      agentId: 'code',
      threadId: null,
      reason: null,
    });
    expect(disagreed).toBeNull();
  });

  it('never shortcuts on a weak or ambiguous match', () => {
    expect(
      semanticRouteDecision(
        ranked([
          ['nas', 0.79],
          ['code', 0.6],
        ]),
        roster,
        'main',
        { agentId: 'nas', threadId: null, reason: null },
      ),
    ).toBeNull();
    expect(
      semanticRouteDecision(
        ranked([
          ['nas', 0.9],
          ['code', 0.87],
        ]),
        roster,
        'main',
        { agentId: 'nas', threadId: null, reason: null },
      ),
    ).toBeNull();
  });

  it('never shortcuts to the default expert', () => {
    expect(
      semanticRouteDecision(
        ranked([
          ['main', 0.95],
          ['nas', 0.6],
        ]),
        roster,
        'main',
        null,
      ),
    ).toBeNull();
  });

  it('reuses a conversation on a same-topic semantic match (alpha.51 bar 0.80)', () => {
    const rows: SemanticExpertScore[] = [
      {
        agentId: 'nas',
        score: 0.92,
        profileScore: 0.85,
        threads: [
          { threadId: 'nas-t1', title: 'nas topic', score: 0.91 },
          { threadId: 'other', title: 'other', score: 0.7 },
        ],
      },
      { agentId: 'main', score: 0.6, profileScore: 0.6, threads: [] },
    ];
    expect(semanticRouteDecision(rows, roster, 'main', null)?.threadId).toBe('nas-t1');
    // Same-topic rewording (0.84) now returns to the conversation.
    rows[0].threads[0].score = 0.84;
    expect(semanticRouteDecision(rows, roster, 'main', null)?.threadId).toBe('nas-t1');
    // Below the session bar it still opens fresh.
    rows[0].threads[0].score = 0.75;
    expect(semanticRouteDecision(rows, roster, 'main', null)?.threadId).toBeNull();
  });
});

describe('narrowRouterCandidates', () => {
  it('keeps the default plus top semantic and keyword contenders', () => {
    const roster = [
      candidate('main'),
      candidate('a'),
      candidate('b'),
      candidate('c'),
      candidate('d', 1.2),
      candidate('e'),
      candidate('f'),
      candidate('g'),
    ];
    const narrowed = narrowRouterCandidates(
      roster,
      ranked([
        ['a', 0.9],
        ['b', 0.8],
        ['c', 0.7],
        ['e', 0.6],
        ['f', 0.5],
        ['g', 0.4],
        ['d', 0.3],
        ['main', 0.2],
      ]),
      'main',
      6,
    );
    expect(narrowed.map(row => row.agentId)).toContain('main');
    expect(narrowed.length).toBeLessThanOrEqual(6);
    expect(narrowed.map(row => row.agentId)).toContain('a');
    expect(narrowed.map(row => row.agentId)).toContain('d');
  });

  it('returns the full roster without a semantic signal', () => {
    const roster = [candidate('main'), candidate('a'), candidate('b')];
    expect(narrowRouterCandidates(roster, [], 'main')).toHaveLength(3);
  });

  it('returns the full roster when the semantic signal is weak', () => {
    const roster = Array.from({ length: 15 }, (_, i) => candidate(`e${i}`));
    const rows = ranked(roster.map((row, i) => [row.agentId, 0.45 - i * 0.01] as [string, number]));
    expect(narrowRouterCandidates(roster, rows, 'e0')).toHaveLength(15);
  });
});

describe('expert-first semantic ranking (Wilson 2026-12-20)', () => {
  it('thread similarity never lifts an expert over a better profile', () => {
    const rankedRows = rankSemanticExperts(
      [1, 0],
      [
        {
          agentId: 'wrong',
          profileVector: [0, 1],
          threads: [{ threadId: 'w1', title: 'exact topic', vector: [1, 0] }],
        },
        {
          agentId: 'right',
          profileVector: [0.9, Math.sqrt(1 - 0.81)],
          threads: [],
        },
      ],
    );
    expect(rankedRows[0].agentId).toBe('right');
    expect(rankedRows.find(row => row.agentId === 'wrong')?.score).toBe(0);
    // Thread scores survive for reuse inside the chosen expert only.
    expect(rankedRows.find(row => row.agentId === 'wrong')?.threads[0].score).toBe(1);
  });
});
