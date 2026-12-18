/**
 * markdown-it plugin that recognises TeX math delimiters and emits
 * `math_inline` / `math_block` tokens (content = the TeX source) for the
 * render rules in `src/components/MarkdownRules.tsx`.
 *
 * Supported: `$…$`, `\(…\)` inline; `$$…$$`, `\[…\]` as a block (or inline
 * when they appear mid-paragraph). Currency guards keep prices literal:
 * an opening `$` may not be followed by whitespace, a closing `$` may not
 * be preceded by whitespace or followed by a digit — so "$5 and $10"
 * stays prose. Escaped `\$` never starts math.
 *
 * Typed structurally so this module needs no markdown-it types of its own;
 * the parser instance comes from react-native-markdown-display.
 */

interface MathToken {
  type: string;
  tag: string;
  nesting: number;
  content: string;
  markup: string;
  block: boolean;
  map: [number, number] | null;
}

interface InlineState {
  src: string;
  pos: number;
  posMax: number;
  push: (type: string, tag: string, nesting: number) => MathToken;
}

interface BlockState {
  src: string;
  bMarks: number[];
  eMarks: number[];
  tShift: number[];
  sCount: number[];
  blkIndent: number;
  line: number;
  lineMax: number;
  push: (type: string, tag: string, nesting: number) => MathToken;
}

interface MarkdownItLike {
  inline: {
    ruler: {
      before: (
        beforeName: string,
        ruleName: string,
        rule: (state: InlineState, silent: boolean) => boolean,
      ) => void;
    };
  };
  block: {
    ruler: {
      before: (
        beforeName: string,
        ruleName: string,
        rule: (state: BlockState, startLine: number, endLine: number, silent: boolean) => boolean,
        options?: { alt: string[] },
      ) => void;
    };
  };
}

function isSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

/** Finds a valid closing single `$` for inline math starting the search at `from`. */
function findInlineClose(src: string, from: number, posMax: number): number {
  for (let i = from; i < posMax; i += 1) {
    const ch = src[i] ?? '';
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '\n') {
      // Inline math does not cross a blank line; a single newline is fine
      // only when the next line continues the formula.
      if (src[i + 1] === '\n') {
        return -1;
      }
      continue;
    }
    if (ch === '$') {
      const before = src[i - 1] ?? '';
      const after = src[i + 1] ?? '';
      if (isSpace(before) || /[0-9]/.test(after)) {
        continue;
      }
      return i;
    }
  }
  return -1;
}

function mathInlineRule(state: InlineState, silent: boolean): boolean {
  const { src, pos, posMax } = state;
  const ch = src[pos] ?? '';

  // \( … \) and \[ … \] (the latter inline when mid-paragraph).
  if (ch === '\\' && (src[pos + 1] === '(' || src[pos + 1] === '[')) {
    const closer = src[pos + 1] === '(' ? '\\)' : '\\]';
    const close = src.indexOf(closer, pos + 2);
    if (close < 0 || close + 2 > posMax) {
      return false;
    }
    const content = src.slice(pos + 2, close);
    if (content.trim().length === 0) {
      return false;
    }
    if (!silent) {
      const token = state.push('math_inline', '', 0);
      token.content = content.trim();
      token.markup = src.slice(pos, pos + 2);
    }
    state.pos = close + 2;
    return true;
  }

  if (ch !== '$') {
    return false;
  }
  // $$ … $$ mid-paragraph still renders as math.
  if (src[pos + 1] === '$') {
    const close = src.indexOf('$$', pos + 2);
    if (close < 0 || close + 2 > posMax) {
      return false;
    }
    const content = src.slice(pos + 2, close);
    if (content.trim().length === 0) {
      return false;
    }
    if (!silent) {
      const token = state.push('math_inline', '', 0);
      token.content = content.trim();
      token.markup = '$$';
    }
    state.pos = close + 2;
    return true;
  }
  const next = src[pos + 1] ?? '';
  if (next === '' || isSpace(next)) {
    return false;
  }
  const close = findInlineClose(src, pos + 1, posMax);
  if (close < 0) {
    return false;
  }
  const content = src.slice(pos + 1, close);
  if (content.trim().length === 0) {
    return false;
  }
  if (!silent) {
    const token = state.push('math_inline', '', 0);
    token.content = content;
    token.markup = '$';
  }
  state.pos = close + 1;
  return true;
}

function lineText(state: BlockState, line: number): string {
  const start = (state.bMarks[line] ?? 0) + (state.tShift[line] ?? 0);
  const end = state.eMarks[line] ?? start;
  return state.src.slice(start, end);
}

function mathBlockRule(
  state: BlockState,
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean {
  if ((state.sCount[startLine] ?? 0) - state.blkIndent >= 4) {
    return false; // indented code block territory
  }
  const first = lineText(state, startLine).trim();
  const opener = first.startsWith('$$') ? '$$' : first.startsWith('\\[') ? '\\[' : null;
  if (!opener) {
    return false;
  }
  const closer = opener === '$$' ? '$$' : '\\]';

  // Single-line: $$x^2$$ or \[x^2\]
  const afterOpener = first.slice(opener.length);
  const singleClose = afterOpener.indexOf(closer);
  if (singleClose >= 0) {
    const content = afterOpener.slice(0, singleClose).trim();
    const trailing = afterOpener.slice(singleClose + closer.length).trim();
    if (content.length === 0 || trailing.length > 0) {
      return false;
    }
    if (!silent) {
      const token = state.push('math_block', '', 0);
      token.content = content;
      token.markup = opener;
      token.block = true;
      token.map = [startLine, startLine + 1];
    }
    state.line = startLine + 1;
    return true;
  }

  // Multi-line: collect until a line containing the closer.
  const parts: string[] = [];
  if (afterOpener.trim().length > 0) {
    parts.push(afterOpener);
  }
  let line = startLine + 1;
  let closed = false;
  for (; line < endLine; line += 1) {
    const text = lineText(state, line);
    const closeIndex = text.indexOf(closer);
    if (closeIndex >= 0) {
      const before = text.slice(0, closeIndex);
      if (before.trim().length > 0) {
        parts.push(before);
      }
      closed = true;
      break;
    }
    parts.push(text);
  }
  if (!closed) {
    return false;
  }
  const content = parts.join('\n').trim();
  if (content.length === 0) {
    return false;
  }
  if (!silent) {
    const token = state.push('math_block', '', 0);
    token.content = content;
    token.markup = opener;
    token.block = true;
    token.map = [startLine, line + 1];
  }
  state.line = line + 1;
  return true;
}

/** Applies the math rules to a markdown-it instance. */
export function markdownMathPlugin(md: MarkdownItLike): void {
  md.inline.ruler.before('escape', 'math_inline', mathInlineRule);
  md.block.ruler.before('fence', 'math_block', mathBlockRule, {
    alt: ['paragraph', 'reference', 'blockquote', 'list'],
  });
}
