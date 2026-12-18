import type { HistoryMessage } from '../../api/types';
import {
  cachedHistoryPage,
  historyCacheKey,
  historySnapshotFromCache,
  historyTurnsUnchanged,
  parseCachedHistoryPage,
  refreshedHistoryRows,
} from '../history-cache';
import type { HistorySnapshot } from '../history-load';
import type { ChatTurn } from '../turn-reducer';

function user(id: string, text: string): HistoryMessage {
  return { id, role: 'user', content: [{ type: 'text', text }] };
}

function assistant(id: string, text: string): HistoryMessage {
  return { id, role: 'assistant', content: [{ type: 'text', text }] };
}

function snapshot(overrides: Partial<HistorySnapshot> = {}): HistorySnapshot {
  return {
    messages: [user('m-1', 'hi'), assistant('m-2', 'hello')],
    hasMore: true,
    limit: 50,
    loading: false,
    retryAfterMs: 1500,
    turnActive: true,
    hitlPending: { pending_id: 'p-1', action_requests: [], review_configs: [] },
    ...overrides,
  };
}

describe('historyCacheKey', () => {
  it('separates experts and threads', () => {
    expect(historyCacheKey('main', 'thr_1')).not.toBe(historyCacheKey('main', 'thr_2'));
    expect(historyCacheKey('main', 'thr_1')).not.toBe(historyCacheKey('other', 'thr_1'));
  });
});

describe('cachedHistoryPage / parseCachedHistoryPage', () => {
  it('keeps only rows and paging facts, never the live server state', () => {
    const cached = cachedHistoryPage(snapshot());
    expect(cached).toEqual({
      messages: snapshot().messages,
      hasMore: true,
      limit: 50,
    });
    expect(parseCachedHistoryPage(JSON.parse(JSON.stringify(cached)) as unknown)).toEqual(cached);
  });

  it('rejects corrupt or foreign values', () => {
    expect(parseCachedHistoryPage(null)).toBeNull();
    expect(parseCachedHistoryPage('rows')).toBeNull();
    expect(parseCachedHistoryPage({ messages: 'nope', hasMore: false, limit: null })).toBeNull();
    expect(parseCachedHistoryPage({ messages: [], hasMore: 'yes', limit: null })).toBeNull();
    expect(parseCachedHistoryPage({ messages: [], hasMore: false, limit: '50' })).toBeNull();
    expect(
      parseCachedHistoryPage({
        messages: [{ role: 'system', content: [] }],
        hasMore: false,
        limit: null,
      }),
    ).toBeNull();
    expect(
      parseCachedHistoryPage({
        messages: [{ role: 'user', content: 'hi' }],
        hasMore: false,
        limit: null,
      }),
    ).toBeNull();
    expect(parseCachedHistoryPage({ messages: [null], hasMore: false, limit: null })).toBeNull();
  });

  it('accepts an empty thread and a missing limit', () => {
    expect(parseCachedHistoryPage({ messages: [], hasMore: false, limit: null })).toEqual({
      messages: [],
      hasMore: false,
      limit: null,
    });
  });
});

describe('historySnapshotFromCache', () => {
  it('renders rows with no pause and nothing streaming', () => {
    const restored = historySnapshotFromCache(cachedHistoryPage(snapshot()));
    expect(restored.messages).toEqual(snapshot().messages);
    expect(restored.hasMore).toBe(true);
    expect(restored.limit).toBe(50);
    expect(restored.loading).toBe(false);
    expect(restored.turnActive).toBe(false);
    expect(restored.hitlPending).toBeNull();
  });
});

describe('refreshedHistoryRows', () => {
  it('replaces untouched cached rows outright, dropping deleted rows', () => {
    const cached = [user('m-1', 'hi'), assistant('m-2', 'hello')];
    const fresh = [user('m-1', 'hi')];
    expect(refreshedHistoryRows(cached, cached, fresh)).toBe(fresh);
  });

  it('keeps older pages joined in front and lets the fresh copy win', () => {
    const cached = [user('m-2', 'newer'), assistant('m-3', 'old answer')];
    const held = [user('m-1', 'older'), ...cached];
    const fresh = [user('m-2', 'newer'), assistant('m-3', 'edited answer'), user('m-4', 'next')];
    const rows = refreshedHistoryRows(held, cached, fresh);
    expect(rows.map(row => row.id)).toEqual(['m-1', 'm-2', 'm-3', 'm-4']);
    expect(rows[2]).toBe(fresh[1]);
  });

  it('joins when there was no cache at all', () => {
    const fresh = [user('m-1', 'hi')];
    expect(refreshedHistoryRows([], null, fresh)).toEqual(fresh);
  });
});

describe('historyTurnsUnchanged', () => {
  const turns: ChatTurn[] = [
    { kind: 'user', id: 'hist:m-1', text: 'hi' },
    { kind: 'assistant', id: 'hist:m-2', text: 'hello' },
  ];

  it('holds for an identical replay', () => {
    expect(
      historyTurnsUnchanged(
        turns,
        turns.map(turn => ({ ...turn })),
      ),
    ).toBe(true);
    expect(historyTurnsUnchanged([], [])).toBe(true);
  });

  it('breaks on a new, edited or reordered turn', () => {
    expect(
      historyTurnsUnchanged(turns, [...turns, { kind: 'user', id: 'hist:m-3', text: 'again' }]),
    ).toBe(false);
    expect(
      historyTurnsUnchanged(turns, [
        turns[0],
        { kind: 'assistant', id: 'hist:m-2', text: 'edited' },
      ]),
    ).toBe(false);
    expect(historyTurnsUnchanged(turns, [turns[1], turns[0]])).toBe(false);
  });

  it('breaks when the process summary moved under the same text', () => {
    const withProcess: ChatTurn[] = [
      turns[0],
      {
        kind: 'assistant',
        id: 'hist:m-2',
        text: 'hello',
        process: { tools: 2, thinking: 1, steps: [] },
      },
    ];
    expect(historyTurnsUnchanged(turns, withProcess)).toBe(false);
    expect(
      historyTurnsUnchanged(
        withProcess,
        withProcess.map(turn => ({ ...turn })),
      ),
    ).toBe(true);
  });
});
