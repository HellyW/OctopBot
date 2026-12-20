/**
 * Conservative subtask splitting for one main-chat message — pure logic.
 *
 * Splitting a message across experts is only safe when the user visibly
 * enumerated independent tasks. Anything ambiguous returns null and the
 * message routes whole, exactly as today: a missed split costs nothing,
 * a wrong split sends half a thought to the wrong expert. Two shapes
 * qualify, and only two:
 *
 * 1. A numbered list — `1. … 2. …`, `1、… 2、…` or `①… ②…` — sequential
 *    from 1, one marker style throughout, optionally behind a short
 *    intro ("帮我做两件事：").
 * 2. Semicolon-separated clauses where a later clause opens with an
 *    explicit parallel marker （同时 / 另外 / 还有 / 顺便 / 以及 / 一并）.
 *    A bare semicolon is punctuation, not enumeration.
 *
 * Every resulting subtask must stand alone: 2–4 of them, each at least
 * 4 characters, none opening with a pronoun or sequence connective
 * （它 / 这个 / 然后 / 接着 …) that points back at its neighbour, none
 * trailing off mid-phrase. Code fences, quotes, URLs and question
 * series never split — their separators are content, not structure.
 */

/** Fewest / most subtasks a split may produce. */
export const SUBTASK_MIN_COUNT = 2;
export const SUBTASK_MAX_COUNT = 4;
/** A fragment shorter than this is not a standalone task. */
export const SUBTASK_MIN_LENGTH = 4;
/** Semicolon clauses longer than this read as prose, not enumeration. */
const SEMICOLON_SEGMENT_MAX_LENGTH = 80;

/**
 * Openings that make a fragment depend on the previous one: pronouns
 * pointing back, sequence connectives implying order, and parallel
 * markers that presuppose an earlier task. (In the semicolon shape the
 * parallel marker is stripped from later clauses before this check;
 * a first clause opening with one still depends on missing context.)
 */
const DEPENDENT_OPENINGS = [
  '它',
  '他',
  '她',
  '这个',
  '那个',
  '这些',
  '那些',
  '这件事',
  '那件事',
  '这',
  '那',
  '然后',
  '接着',
  '之后',
  '随后',
  '接下来',
  '首先',
  '其次',
  '最后',
  '并且',
  '而且',
  '同时',
  '另外',
  '还有',
  '顺便',
  '以及',
  '一并',
];

/** Parallel markers that turn a semicolon clause into an added task. */
const PARALLEL_MARKERS = ['同时', '另外', '还有', '顺便', '以及', '一并'];

/** Trailing characters that mean the fragment stops mid-phrase. */
const DANGLING_ENDINGS = new Set(['和', '与', '及', '的', '把', '将', '在', '到', '给', '被']);

function charLength(text: string): number {
  return [...text].length;
}

/** Trims a fragment and drops the punctuation that joined it to its list. */
function cleanSegment(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[，,、；;：:\s]+/, '')
    .replace(/[。；;，,、\s]+$/, '')
    .trim();
}

/** True when every fragment can be routed on its own. */
function allStandalone(segments: string[]): boolean {
  if (segments.length < SUBTASK_MIN_COUNT || segments.length > SUBTASK_MAX_COUNT) {
    return false;
  }
  if (new Set(segments).size !== segments.length) {
    return false;
  }
  return segments.every(segment => {
    if (charLength(segment) < SUBTASK_MIN_LENGTH) {
      return false;
    }
    if (DEPENDENT_OPENINGS.some(opening => segment.startsWith(opening))) {
      return false;
    }
    // A bullet the splitter does not understand is list structure it
    // cannot account for, not task text.
    if (/^[-•*+]\s/.test(segment)) {
      return false;
    }
    const last = [...segment].at(-1);
    return last === undefined || !DANGLING_ENDINGS.has(last);
  });
}

/**
 * Content whose separators are not structure: fenced code, block quotes,
 * URLs, quoted speech, and questions (a question series is one ask with
 * several unknowns, not several tasks). Any of these vetoes the split.
 */
function hasVetoContent(text: string): boolean {
  return (
    text.includes('```') ||
    text.includes('~~~') ||
    /^\s*>/m.test(text) ||
    /https?:\/\//i.test(text) ||
    /\bwww\./i.test(text) ||
    /[“”「」『』]/.test(text) ||
    /[?？]/.test(text)
  );
}

type MarkerStyle = 'dot' | 'dun' | 'circled';

interface ListMarker {
  value: number;
  style: MarkerStyle;
  /** Index where the marker starts (after any separator before it). */
  start: number;
  /** Index where the item text starts. */
  textStart: number;
}

const CIRCLED_DIGITS = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';

/**
 * Finds numbered-list markers. A marker must sit at the start or right
 * after whitespace / sentence punctuation, so decimals (`1.5倍`),
 * versions (`升级到2.0`) and dates never register; `1.` followed by a
 * digit is a decimal, not a marker.
 */
function findMarkers(text: string): ListMarker[] {
  const markers: ListMarker[] = [];
  const arabic = /(^|[\s；;。：:\n])([1-9]\d?)([.．、])\s*/g;
  for (let match = arabic.exec(text); match !== null; match = arabic.exec(text)) {
    const [, separator, digits, punct] = match;
    const textStart = match.index + match[0].length;
    if ((punct === '.' || punct === '．') && /\d/.test(text[textStart] ?? '')) {
      continue;
    }
    markers.push({
      value: Number(digits),
      style: punct === '、' ? 'dun' : 'dot',
      start: match.index + separator.length,
      textStart,
    });
  }
  const circled = new RegExp(`(^|[\\s；;。：:\\n])([${CIRCLED_DIGITS}])\\s*`, 'g');
  for (let match = circled.exec(text); match !== null; match = circled.exec(text)) {
    markers.push({
      value: CIRCLED_DIGITS.indexOf(match[2]) + 1,
      style: 'circled',
      start: match.index + match[1].length,
      textStart: match.index + match[0].length,
    });
  }
  return markers.sort((a, b) => a.start - b.start);
}

/**
 * Text before the first marker may only be a short intro announcing the
 * list ("帮我做两件事：", "以下几件事"). Anything sentence-like is a task
 * of its own that a split would silently drop.
 */
function isListIntro(prefix: string): boolean {
  const intro = prefix.trim();
  if (!intro) {
    return true;
  }
  if (charLength(intro) > 24 || /[。；;！!]/.test(intro)) {
    return false;
  }
  return /[:：]$/.test(intro) || /以下|如下|下列|两件事|三件事|四件事|几件事|这些事/.test(intro);
}

function splitNumberedList(text: string): string[] | null {
  const markers = findMarkers(text);
  if (markers.length < SUBTASK_MIN_COUNT) {
    return null;
  }
  const [first] = markers;
  // One style, sequential from 1: `1. … 3. …`, `2. … 3. …` (an excerpt
  // of a longer list) and mixed `1. … ②…` are not clean enumerations.
  const sequential = markers.every(
    (marker, index) => marker.value === index + 1 && marker.style === first.style,
  );
  if (!sequential || !isListIntro(text.slice(0, first.start))) {
    return null;
  }
  const segments = markers.map((marker, index) =>
    cleanSegment(text.slice(marker.textStart, markers[index + 1]?.start ?? text.length)),
  );
  return allStandalone(segments) ? segments : null;
}

function splitSemicolonClauses(text: string): string[] | null {
  if (!/[；;]/.test(text)) {
    return null;
  }
  const rawClauses = text.split(/[；;]/);
  // A trailing semicolon leaves an empty tail, which is punctuation,
  // not a clause; an empty clause anywhere else is malformed.
  if (rawClauses.length > 1 && !rawClauses[rawClauses.length - 1].trim()) {
    rawClauses.pop();
  }
  if (rawClauses.some(clause => !clause.trim())) {
    return null;
  }
  let sawParallelMarker = false;
  const segments = rawClauses.map((clause, index) => {
    let segment = cleanSegment(clause);
    if (index > 0) {
      const marker = PARALLEL_MARKERS.find(word => segment.startsWith(word));
      if (marker) {
        sawParallelMarker = true;
        // The marker is the joinery, not part of the task; a following
        // 再 ("另外再订…") is sequence glue of the same kind.
        segment = cleanSegment(segment.slice(marker.length).replace(/^再/, ''));
      }
    }
    return segment;
  });
  if (!sawParallelMarker) {
    return null;
  }
  if (segments.some(segment => charLength(segment) > SEMICOLON_SEGMENT_MAX_LENGTH)) {
    return null;
  }
  return allStandalone(segments) ? segments : null;
}

/**
 * Splits one message into independent subtasks, or returns null when the
 * message is not an explicit enumeration of standalone tasks and must
 * route whole. Returned subtasks are trimmed, with list markers, joining
 * punctuation and parallel connectives removed.
 */
export function splitSubtasks(text: string): string[] | null {
  const trimmed = text.trim();
  if (!trimmed || hasVetoContent(trimmed)) {
    return null;
  }
  // A message carrying list markers is judged as a list or not at all:
  // falling through to the semicolon shape would keep a stray "1." glued
  // to the first fragment of a list that failed validation.
  if (findMarkers(trimmed).length > 0) {
    return splitNumberedList(trimmed);
  }
  return splitSemicolonClauses(trimmed);
}
