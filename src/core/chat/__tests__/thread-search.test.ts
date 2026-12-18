import { matchSnippet, searchTurns, stepMatch } from '../thread-search';

const turns = [
  { id: 'a', text: 'Hello world, hello again' },
  { id: 'b', text: 'Nothing here' },
  { id: 'c', text: 'HELLO\nthere' },
];

describe('searchTurns', () => {
  it('finds every occurrence, case-insensitive, in order', () => {
    const matches = searchTurns(turns, 'hello');
    expect(matches.map(m => [m.turnId, m.start])).toEqual([
      ['a', 0],
      ['a', 13],
      ['c', 0],
    ]);
    expect(matches[2].text).toBe('HELLO');
  });
  it('empty query matches nothing', () => {
    expect(searchTurns(turns, '  ')).toEqual([]);
    expect(searchTurns([], 'x')).toEqual([]);
  });
  it('does not overlap occurrences', () => {
    expect(searchTurns([{ id: 'x', text: 'aaa' }], 'aa')).toHaveLength(1);
  });
});

describe('stepMatch', () => {
  it('wraps around both ways', () => {
    expect(stepMatch(2, 3, 1)).toBe(0);
    expect(stepMatch(0, 3, -1)).toBe(2);
    expect(stepMatch(-1, 3, 1)).toBe(0);
    expect(stepMatch(0, 0, 1)).toBe(-1);
  });
});

describe('matchSnippet', () => {
  it('splits around the match and collapses newlines', () => {
    const [match] = searchTurns(turns, 'there');
    const [before, hit, after] = matchSnippet(turns[2].text, match);
    expect(hit).toBe('there');
    expect(before).toContain('HELLO ');
    expect(after).toBe('');
  });
});
