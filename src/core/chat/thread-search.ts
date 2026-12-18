/**
 * In-conversation search — find every occurrence of a query across the
 * loaded turns of one thread. Pure: the screen owns scrolling/highlighting,
 * this module owns matching, counting and prev/next arithmetic.
 */

export interface SearchableTurn {
  id: string;
  text: string;
}

export interface ThreadSearchMatch {
  /** Index into the turns array the search ran over. */
  turnIndex: number;
  turnId: string;
  /** Character offset of this occurrence inside the turn text. */
  start: number;
  /** The matched text as it appears (original casing). */
  text: string;
}

/** Occurrences past this are not collected; the count still says "many". */
export const MAX_SEARCH_MATCHES = 500;

/**
 * All non-overlapping occurrences, case-insensitive. An empty or
 * whitespace-only query matches nothing (a stray space must not light up
 * the whole transcript).
 */
export function searchTurns(turns: readonly SearchableTurn[], query: string): ThreadSearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [];
  }
  const matches: ThreadSearchMatch[] = [];
  for (let turnIndex = 0; turnIndex < turns.length; turnIndex += 1) {
    const turn = turns[turnIndex];
    const haystack = turn.text.toLowerCase();
    let from = 0;
    for (;;) {
      const start = haystack.indexOf(needle, from);
      if (start === -1) {
        break;
      }
      matches.push({
        turnIndex,
        turnId: turn.id,
        start,
        text: turn.text.slice(start, start + needle.length),
      });
      if (matches.length >= MAX_SEARCH_MATCHES) {
        return matches;
      }
      from = start + needle.length;
    }
  }
  return matches;
}

/** Next match index with wrap-around; -1 when there are no matches. */
export function stepMatch(current: number, total: number, direction: 1 | -1): number {
  if (total <= 0) {
    return -1;
  }
  if (current < 0 || current >= total) {
    return direction === 1 ? 0 : total - 1;
  }
  return (current + direction + total) % total;
}

/**
 * A one-line snippet around a match for the search bar, split so the UI can
 * highlight the matched part: [before, matched, after] with ellipses where
 * the turn text was cut. Newlines collapse to spaces.
 */
export function matchSnippet(
  turnText: string,
  match: ThreadSearchMatch,
  radius = 24,
): [string, string, string] {
  const flat = (s: string) => s.replace(/\s+/g, ' ');
  const start = Math.max(0, match.start - radius);
  const end = Math.min(turnText.length, match.start + match.text.length + radius);
  const before = `${start > 0 ? '…' : ''}${flat(turnText.slice(start, match.start))}`;
  const after = `${flat(turnText.slice(match.start + match.text.length, end))}${end < turnText.length ? '…' : ''}`;
  return [before, flat(match.text), after];
}
