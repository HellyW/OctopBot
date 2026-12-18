import {
  CACHE_MAX_AGE_MS,
  cacheFileName,
  cacheScope,
  decodeCacheEntry,
  encodeCacheEntry,
  planCachePrune,
} from '@/core/data-cache';

describe('data cache envelope', () => {
  it('round-trips data with its timestamp', () => {
    const raw = encodeCacheEntry({ a: [1, 2] }, 1000);
    expect(decodeCacheEntry(raw, 2000)).toEqual({ v: 1, savedAt: 1000, data: { a: [1, 2] } });
  });

  it('rejects corrupt, foreign and expired entries', () => {
    expect(decodeCacheEntry(null, 0)).toBeNull();
    expect(decodeCacheEntry('not json', 0)).toBeNull();
    expect(decodeCacheEntry(JSON.stringify({ v: 2, savedAt: 0, data: 1 }), 0)).toBeNull();
    expect(decodeCacheEntry(encodeCacheEntry(1, 0), CACHE_MAX_AGE_MS + 1)).toBeNull();
  });

  it('isolates scopes and keys in file names', () => {
    expect(cacheFileName('a', 'k')).not.toBe(cacheFileName('b', 'k'));
    expect(cacheFileName('a', 'k')).not.toBe(cacheFileName('a', 'j'));
    expect(cacheFileName('a', 'k')).toMatch(/^[0-9a-f]{16}\.json$/);
    expect(cacheScope('https://x', 'u1')).toBe('https://x\nu1');
    expect(cacheScope(null, 'u1')).toBeNull();
    expect(cacheScope('https://x', null)).toBeNull();
  });

  it('prunes expired first, then oldest over budget, keeping the fresh entry', () => {
    const now = CACHE_MAX_AGE_MS + 10_000;
    const entries = [
      { name: 'expired.json', bytes: 10, savedAt: 0 },
      { name: 'old.json', bytes: 10, savedAt: now - 3000 },
      { name: 'fresh.json', bytes: 10, savedAt: now },
    ];
    expect(planCachePrune(entries, now, 'fresh.json')).toEqual(['expired.json']);
    const many = Array.from({ length: 130 }, (_, i) => ({
      name: `e${i}.json`,
      bytes: 10,
      savedAt: now - (130 - i),
    }));
    const doomed = planCachePrune(many, now, 'e129.json');
    expect(doomed).toHaveLength(10);
    expect(doomed).not.toContain('e129.json');
  });
});
