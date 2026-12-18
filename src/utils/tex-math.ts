/**
 * A small, offline TeX-math parser for chat replies. Pure TypeScript: it
 * turns the LaTeX an expert writes (`$x^2$`, `$$\frac{a}{b}$$`, matrices,
 * Greek letters, big operators) into a layout tree that
 * `src/components/MathView.tsx` draws with themed text and views — no
 * WebView, no bundled fonts, no network, and the same result on every
 * target (AGENTS.md library choice).
 *
 * The supported subset is the mathematics models actually emit. Anything
 * outside it throws `TexParseError`, and the caller falls back to showing
 * the source as a code block rather than a half-rendered formula.
 */

export type TexTextStyle = 'math' | 'roman' | 'bold' | 'italic' | 'mono';

export type TexNode =
  | { kind: 'row'; children: TexNode[] }
  | { kind: 'text'; value: string; style: TexTextStyle; sizeFactor?: number }
  | { kind: 'frac'; numerator: TexNode; denominator: TexNode; rule: boolean }
  | { kind: 'sqrt'; body: TexNode; index?: TexNode }
  | { kind: 'script'; base: TexNode; sup?: TexNode; sub?: TexNode }
  | { kind: 'bigop'; symbol: string; lower?: TexNode; upper?: TexNode }
  | { kind: 'matrix'; rows: TexNode[][]; left: string; right: string }
  | { kind: 'space'; em: number };

export class TexParseError extends Error {}

/** Greek letters and the symbols models reach for most. */
const SYMBOLS: Record<string, string> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'ϑ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  pi: 'π',
  varpi: 'ϖ',
  rho: 'ρ',
  sigma: 'σ',
  varsigma: 'ς',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'φ',
  varphi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Xi: 'Ξ',
  Pi: 'Π',
  Sigma: 'Σ',
  Upsilon: 'Υ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
  infty: '∞',
  partial: '∂',
  nabla: '∇',
  emptyset: '∅',
  varnothing: '∅',
  forall: '∀',
  exists: '∃',
  nexists: '∄',
  neg: '¬',
  lnot: '¬',
  in: '∈',
  notin: '∉',
  ni: '∋',
  subset: '⊂',
  supset: '⊃',
  subseteq: '⊆',
  supseteq: '⊇',
  nsubseteq: '⊈',
  cup: '∪',
  cap: '∩',
  setminus: '∖',
  wedge: '∧',
  vee: '∨',
  land: '∧',
  lor: '∨',
  oplus: '⊕',
  otimes: '⊗',
  odot: '⊙',
  circ: '∘',
  bullet: '•',
  cdot: '·',
  cdots: '⋯',
  ldots: '…',
  dots: '…',
  vdots: '⋮',
  ddots: '⋱',
  times: '×',
  div: '÷',
  pm: '±',
  mp: '∓',
  ast: '∗',
  star: '⋆',
  dagger: '†',
  ddagger: '‡',
  le: '≤',
  leq: '≤',
  ge: '≥',
  geq: '≥',
  ne: '≠',
  neq: '≠',
  approx: '≈',
  equiv: '≡',
  cong: '≅',
  sim: '∼',
  simeq: '≃',
  propto: '∝',
  ll: '≪',
  gg: '≫',
  prec: '≺',
  succ: '≻',
  preceq: '≼',
  succeq: '≽',
  asymp: '≍',
  doteq: '≐',
  to: '→',
  rightarrow: '→',
  leftarrow: '←',
  leftrightarrow: '↔',
  Rightarrow: '⇒',
  Leftarrow: '⇐',
  Leftrightarrow: '⇔',
  iff: '⇔',
  implies: '⇒',
  impliedby: '⇐',
  mapsto: '↦',
  hookrightarrow: '↪',
  uparrow: '↑',
  downarrow: '↓',
  updownarrow: '↕',
  nearrow: '↗',
  searrow: '↘',
  swarrow: '↙',
  nwarrow: '↖',
  longrightarrow: '⟶',
  longleftarrow: '⟵',
  longleftrightarrow: '⟷',
  Longrightarrow: '⟹',
  Longleftarrow: '⟸',
  Longleftrightarrow: '⟺',
  xrightarrow: '→',
  xleftarrow: '←',
  perp: '⊥',
  parallel: '∥',
  angle: '∠',
  triangle: '△',
  square: '□',
  diamond: '◇',
  lozenge: '◊',
  prime: '′',
  degree: '°',
  ell: 'ℓ',
  hbar: 'ℏ',
  Re: 'ℜ',
  Im: 'ℑ',
  aleph: 'ℵ',
  wp: '℘',
  surd: '√',
  top: '⊤',
  bot: '⊥',
  vdash: '⊢',
  dashv: '⊣',
  models: '⊨',
  therefore: '∴',
  because: '∵',
  mid: '∣',
  nmid: '∤',
  vert: '|',
  Vert: '‖',
  langle: '⟨',
  rangle: '⟩',
  lfloor: '⌊',
  rfloor: '⌋',
  lceil: '⌈',
  rceil: '⌉',
  lbrace: '{',
  rbrace: '}',
  lbrack: '[',
  rbrack: ']',
  lparen: '(',
  rparen: ')',
  checkmark: '✓',
  times_: '×',
  ominus: '⊖',
  oslash: '⊘',
  bigcirc: '○',
  triangleleft: '◁',
  triangleright: '▷',
  bowtie: '⋈',
  smile: '⌣',
  frown: '⌢',
  textdegree: '°',
  celsius: '℃',
  ohm: 'Ω',
  micro: 'µ',
};

/** Operators set in roman type: \sin x, \lim, \log_2 … */
const FUNCTIONS = new Set([
  'sin',
  'cos',
  'tan',
  'sec',
  'csc',
  'cot',
  'sinh',
  'cosh',
  'tanh',
  'arcsin',
  'arccos',
  'arctan',
  'arg',
  'deg',
  'det',
  'dim',
  'exp',
  'gcd',
  'hom',
  'inf',
  'ker',
  'lg',
  'ln',
  'log',
  'max',
  'min',
  'Pr',
  'sup',
  'lim',
  'limsup',
  'liminf',
  'mod',
  'bmod',
  'pmod',
  'operatorname',
]);

/** Big operators whose scripts sit under/over in display style. */
const BIGOPS: Record<string, string> = {
  sum: '∑',
  prod: '∏',
  coprod: '∐',
  int: '∫',
  iint: '∬',
  iiint: '∭',
  oint: '∮',
  bigcup: '⋃',
  bigcap: '⋂',
  bigvee: '⋁',
  bigwedge: '⋀',
  bigoplus: '⊕',
  bigotimes: '⊗',
  bigodot: '⊙',
  lim: 'lim',
};

const BLACKBOARD: Record<string, string> = {
  A: '𝔸',
  B: '𝔹',
  C: 'ℂ',
  D: '𝔻',
  E: '𝔼',
  F: '𝔽',
  G: '𝔾',
  H: 'ℍ',
  I: '𝕀',
  J: '𝕁',
  K: '𝕂',
  L: '𝕃',
  M: '𝕄',
  N: 'ℕ',
  O: '𝕆',
  P: 'ℙ',
  Q: 'ℚ',
  R: 'ℝ',
  S: '𝕊',
  T: '𝕋',
  U: '𝕌',
  V: '𝕍',
  W: '𝕎',
  X: '𝕏',
  Y: '𝕐',
  Z: 'ℤ',
};

const CALLIGRAPHIC: Record<string, string> = {
  A: '𝒜',
  B: 'ℬ',
  C: '𝒞',
  D: '𝒟',
  E: 'ℰ',
  F: 'ℱ',
  G: '𝒢',
  H: 'ℋ',
  I: 'ℐ',
  J: '𝒥',
  K: '𝒦',
  L: 'ℒ',
  M: 'ℳ',
  N: '𝒩',
  O: '𝒪',
  P: '𝒫',
  Q: '𝒬',
  R: 'ℛ',
  S: '𝒮',
  T: '𝒯',
  U: '𝒰',
  V: '𝒱',
  W: '𝒲',
  X: '𝒳',
  Y: '𝒴',
  Z: '𝒵',
  e: 'ℯ',
  g: 'ℊ',
  o: 'ℴ',
};

/** Combining accents: \hat{x} → x̂. */
const ACCENTS: Record<string, string> = {
  hat: '̂',
  widehat: '̂',
  check: '̌',
  tilde: '̃',
  widetilde: '̃',
  acute: '́',
  grave: '̀',
  dot: '̇',
  ddot: '̈',
  breve: '̆',
  bar: '̄',
  vec: '⃗',
  mathring: '̊',
};

const SPACES: Record<string, number> = {
  ',': 0.17,
  ':': 0.22,
  ';': 0.28,
  '!': -0.17,
  ' ': 0.25,
  quad: 1,
  qquad: 2,
  enspace: 0.5,
  thinspace: 0.17,
  medspace: 0.22,
  thickspace: 0.28,
  negthinspace: -0.17,
};

/** Commands that only affect sizing or style — the body renders as-is. */
const TRANSPARENT = new Set([
  'displaystyle',
  'textstyle',
  'scriptstyle',
  'scriptscriptstyle',
  'limits',
  'nolimits',
  'limits_',
  'centering',
  'nonumber',
  'notag',
  'limits',
  'nolimits',
  'left.',
  'right.',
]);

const SIZING: Record<string, number> = {
  big: 1.2,
  Big: 1.5,
  bigg: 1.9,
  Bigg: 2.3,
  bigl: 1.2,
  Bigl: 1.5,
  biggl: 1.9,
  Biggl: 2.3,
  bigr: 1.2,
  Bigr: 1.5,
  biggr: 1.9,
  Biggr: 2.3,
  bigm: 1.2,
  Bigm: 1.5,
  biggm: 1.9,
  Biggm: 2.3,
};

const MATRIX_ENVS: Record<string, [string, string]> = {
  matrix: ['', ''],
  pmatrix: ['(', ')'],
  bmatrix: ['[', ']'],
  Bmatrix: ['{', '}'],
  vmatrix: ['|', '|'],
  Vmatrix: ['‖', '‖'],
  smallmatrix: ['', ''],
  array: ['', ''],
  cases: ['{', ''],
  aligned: ['', ''],
  align: ['', ''],
  alignat: ['', ''],
  gathered: ['', ''],
  split: ['', ''],
  eqnarray: ['', ''],
};

const ROW_ENVS = new Set(['equation', 'equation*', 'displaymath', 'math', 'gather', 'gather*']);

const MAX_SOURCE = 4000;

interface Parser {
  source: string;
  pos: number;
}

function fail(message: string): never {
  throw new TexParseError(message);
}

function peek(p: Parser): string {
  return p.source[p.pos] ?? '';
}

function skipWhitespace(p: Parser): void {
  while (p.pos < p.source.length && /\s/.test(p.source[p.pos] ?? '')) {
    p.pos += 1;
  }
}

/** Reads a `\command` name (letters, or a single non-letter). */
function readCommand(p: Parser): string {
  // p.pos sits on the backslash.
  p.pos += 1;
  const start = p.pos;
  while (p.pos < p.source.length && /[a-zA-Z]/.test(p.source[p.pos] ?? '')) {
    p.pos += 1;
  }
  if (p.pos > start) {
    // A star suffix (\section*) is part of the name for environments.
    if (peek(p) === '*') {
      p.pos += 1;
    }
    return p.source.slice(start, p.pos);
  }
  const single = peek(p);
  if (single === '') {
    fail('trailing backslash');
  }
  p.pos += 1;
  return single;
}

/** The raw contents of a `{…}` group (nesting-aware), for \text and friends. */
function readGroupRaw(p: Parser): string {
  skipWhitespace(p);
  if (peek(p) !== '{') {
    fail('expected {');
  }
  p.pos += 1;
  const start = p.pos;
  let depth = 1;
  while (p.pos < p.source.length) {
    const ch = p.source[p.pos] ?? '';
    if (ch === '\\') {
      p.pos += 2;
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const raw = p.source.slice(start, p.pos);
        p.pos += 1;
        return raw;
      }
    }
    p.pos += 1;
  }
  return fail('unclosed {');
}

/** Unescapes the handful of escapes that appear inside \text{…}. */
function unescapeText(raw: string): string {
  return raw
    .replace(/\\([%&_#${}])/g, '$1')
    .replace(/\\textbackslash/g, '\\')
    .replace(/~/g, ' ')
    .replace(/\s+/g, ' ');
}

function textNode(value: string, style: TexTextStyle = 'math', sizeFactor?: number): TexNode {
  return sizeFactor === undefined
    ? { kind: 'text', value, style }
    : { kind: 'text', value, style, sizeFactor };
}

function mapAlphabet(raw: string, table: Record<string, string>): string {
  return [...raw].map(ch => table[ch] ?? ch).join('');
}

/** One TeX argument: a group, a command, or a single character. */
function parseArgument(p: Parser): TexNode {
  skipWhitespace(p);
  if (peek(p) === '{') {
    p.pos += 1;
    const node = parseRow(p, '}');
    if (peek(p) !== '}') {
      fail('unclosed {');
    }
    p.pos += 1;
    return node;
  }
  const atom = parseAtom(p);
  if (!atom) {
    fail('missing argument');
  }
  return atom;
}

/** Optional `[…]` argument (e.g. \sqrt[3]{x}); returns its parsed node. */
function parseOptional(p: Parser): TexNode | undefined {
  skipWhitespace(p);
  if (peek(p) !== '[') {
    return undefined;
  }
  p.pos += 1;
  const node = parseRow(p, ']');
  if (peek(p) !== ']') {
    fail('unclosed [');
  }
  p.pos += 1;
  return node;
}

function parseEnvironment(p: Parser, name: string): TexNode {
  const endMarker = `\\end{${name}}`;
  const endIndex = p.source.indexOf(endMarker, p.pos);
  if (endIndex < 0) {
    fail(`unclosed environment ${name}`);
  }
  let body = p.source.slice(p.pos, endIndex);
  p.pos = endIndex + endMarker.length;

  if (ROW_ENVS.has(name)) {
    return parseTex(body);
  }
  const delimiters = MATRIX_ENVS[name];
  if (!delimiters) {
    fail(`unsupported environment ${name}`);
  }
  if (name === 'array') {
    // Drop the column-spec group: \begin{array}{cc} …
    body = body.replace(/^\s*\{[^{}]*\}/, '');
  }
  if (name === 'alignat') {
    body = body.replace(/^\s*\{[^{}]*\}/, '');
  }
  const rows = splitTopLevel(body, '\\\\').map(rowSource =>
    splitTopLevel(rowSource, '&').map(cell => parseTex(cell.replace(/\\hline/g, ''))),
  );
  const cleaned = rows.filter(
    row => !(row.length === 1 && row[0]?.kind === 'row' && row[0].children.length === 0),
  );
  if (cleaned.length === 0) {
    fail(`empty environment ${name}`);
  }
  return { kind: 'matrix', rows: cleaned, left: delimiters[0], right: delimiters[1] };
}

/** Splits on a separator that is not nested inside braces. */
function splitTopLevel(source: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i] ?? '';
    if (ch === '\\' && separator !== '\\\\') {
      i += 1;
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
    } else if (depth === 0 && source.startsWith(separator, i)) {
      // `\\[4pt]` row spacing: swallow the optional length too.
      parts.push(source.slice(start, i));
      i += separator.length - 1;
      if (separator === '\\\\') {
        const spacing = /^\s*\[[^\]]*\]/.exec(source.slice(i + 1));
        if (spacing) {
          i += spacing[0].length;
        }
      }
      start = i + 1;
    }
  }
  parts.push(source.slice(start));
  return parts;
}

function parseCommand(p: Parser, name: string): TexNode | null {
  if (name === 'begin') {
    const env = readGroupRaw(p).trim();
    return parseEnvironment(p, env);
  }
  if (name === 'end') {
    fail('stray \\end');
  }
  if (name === 'frac' || name === 'dfrac' || name === 'tfrac' || name === 'cfrac') {
    const numerator = parseArgument(p);
    const denominator = parseArgument(p);
    return { kind: 'frac', numerator, denominator, rule: true };
  }
  if (name === 'binom' || name === 'dbinom' || name === 'tbinom') {
    const numerator = parseArgument(p);
    const denominator = parseArgument(p);
    return {
      kind: 'row',
      children: [
        textNode('(', 'roman', 1.6),
        { kind: 'frac', numerator, denominator, rule: false },
        textNode(')', 'roman', 1.6),
      ],
    };
  }
  if (name === 'sqrt') {
    const index = parseOptional(p);
    const body = parseArgument(p);
    return index ? { kind: 'sqrt', body, index } : { kind: 'sqrt', body };
  }
  if (
    name === 'text' ||
    name === 'textbf' ||
    name === 'textit' ||
    name === 'texttt' ||
    name === 'textsf' ||
    name === 'textrm'
  ) {
    const style: TexTextStyle =
      name === 'textbf'
        ? 'bold'
        : name === 'textit'
          ? 'italic'
          : name === 'texttt'
            ? 'mono'
            : 'roman';
    return textNode(unescapeText(readGroupRaw(p)), style);
  }
  if (
    name === 'mathrm' ||
    name === 'mathbf' ||
    name === 'mathit' ||
    name === 'mathsf' ||
    name === 'mathtt' ||
    name === 'boldsymbol' ||
    name === 'bm'
  ) {
    const style: TexTextStyle =
      name === 'mathbf' || name === 'boldsymbol' || name === 'bm'
        ? 'bold'
        : name === 'mathit'
          ? 'italic'
          : name === 'mathtt'
            ? 'mono'
            : 'roman';
    const inner = parseArgument(p);
    return restyle(inner, style);
  }
  if (name === 'mathbb' || name === 'mathcal' || name === 'mathscr' || name === 'mathfrak') {
    const raw = readGroupRaw(p).trim();
    const table = name === 'mathbb' ? BLACKBOARD : CALLIGRAPHIC;
    return textNode(mapAlphabet(raw, table), 'roman');
  }
  if (name === 'operatorname') {
    return textNode(unescapeText(readGroupRaw(p)), 'roman');
  }
  if (
    name === 'overline' ||
    name === 'underline' ||
    name === 'overbrace' ||
    name === 'underbrace'
  ) {
    const body = parseArgument(p);
    const mark =
      name === 'overline' ? '̅' : name === 'underline' ? '̲' : name === 'overbrace' ? '⏞' : '⏟';
    return appendMark(body, mark);
  }
  if (ACCENTS[name]) {
    return appendMark(parseArgument(p), ACCENTS[name] ?? '');
  }
  if (
    name === 'boxed' ||
    name === 'fbox' ||
    name === 'cancel' ||
    name === 'bcancel' ||
    name === 'xcancel' ||
    name === 'phantom' ||
    name === 'mathstrut' ||
    name === 'strut'
  ) {
    if (name === 'phantom') {
      parseArgument(p);
      return { kind: 'space', em: 0.5 };
    }
    if (name === 'mathstrut' || name === 'strut') {
      return { kind: 'space', em: 0 };
    }
    return parseArgument(p);
  }
  if (name === 'color' || name === 'textcolor' || name === 'colorbox') {
    readGroupRaw(p); // colour name — theme tokens decide the ink instead
    return name === 'color' ? null : parseArgument(p);
  }
  if (
    name === 'hspace' ||
    name === 'vspace' ||
    name === 'kern' ||
    name === 'mkern' ||
    name === 'mskip'
  ) {
    readGroupRaw(p);
    return { kind: 'space', em: 0.5 };
  }
  if (name === 'left' || name === 'right' || SIZING[name] !== undefined) {
    // The delimiter itself is the next token: ( [ \{ | \langle …
    skipWhitespace(p);
    const factor = name === 'left' || name === 'right' ? 1.35 : (SIZING[name] ?? 1);
    if (peek(p) === '.') {
      p.pos += 1;
      return null;
    }
    const delim = parseAtom(p);
    if (!delim) {
      fail(`\\${name} without delimiter`);
    }
    return scaleText(delim, factor);
  }
  if (name === 'middle') {
    const delim = parseAtom(p);
    return delim ? scaleText(delim, 1.35) : null;
  }
  if (BIGOPS[name]) {
    return { kind: 'bigop', symbol: BIGOPS[name] ?? name };
  }
  if (FUNCTIONS.has(name)) {
    return textNode(name === 'pmod' ? 'mod' : name, 'roman');
  }
  if (SYMBOLS[name]) {
    return textNode(SYMBOLS[name] ?? '', 'roman');
  }
  if (SPACES[name] !== undefined) {
    return { kind: 'space', em: SPACES[name] ?? 0 };
  }
  if (TRANSPARENT.has(name)) {
    return null;
  }
  if (name.length === 1 && '%&_#${}|'.includes(name)) {
    return textNode(name, 'roman');
  }
  if (name === '\\') {
    // A row break outside an environment reads as a space.
    return { kind: 'space', em: 0.5 };
  }
  return fail(`unsupported command \\${name}`);
}

function restyle(node: TexNode, style: TexTextStyle): TexNode {
  switch (node.kind) {
    case 'text':
      return { ...node, style };
    case 'row':
      return { kind: 'row', children: node.children.map(child => restyle(child, style)) };
    default:
      return node;
  }
}

function scaleText(node: TexNode, factor: number): TexNode {
  if (node.kind === 'text') {
    return { ...node, sizeFactor: (node.sizeFactor ?? 1) * factor };
  }
  return node;
}

/** Appends a combining mark to the last text node of a subtree. */
function appendMark(node: TexNode, mark: string): TexNode {
  if (node.kind === 'text') {
    return { ...node, value: node.value + mark };
  }
  if (node.kind === 'row' && node.children.length > 0) {
    const children = [...node.children];
    const last = children[children.length - 1];
    if (last) {
      children[children.length - 1] = appendMark(last, mark);
    }
    return { kind: 'row', children };
  }
  return { kind: 'row', children: [node, textNode(mark, 'roman')] };
}

/** One atom: a group, a command, or a single character. Null at a stop. */
function parseAtom(p: Parser): TexNode | null {
  skipWhitespace(p);
  const ch = peek(p);
  if (ch === '' || ch === '}' || ch === ']' || ch === '^' || ch === '_' || ch === '&') {
    return null;
  }
  if (ch === '{') {
    p.pos += 1;
    const node = parseRow(p, '}');
    if (peek(p) !== '}') {
      fail('unclosed {');
    }
    p.pos += 1;
    return node;
  }
  if (ch === '\\') {
    const name = readCommand(p);
    return parseCommand(p, name);
  }
  p.pos += 1;
  if (/[a-zA-Z]/.test(ch)) {
    return textNode(ch, 'math');
  }
  return textNode(ch, 'roman');
}

/**
 * A sequence of atoms with scripts attached, until `stop` (or the end).
 * Scripts on a big operator become its lower/upper limits.
 */
function parseRow(p: Parser, stop: string): TexNode {
  const children: TexNode[] = [];
  for (;;) {
    skipWhitespace(p);
    const ch = peek(p);
    if (ch === '' || ch === stop || ch === '}' || ch === '&') {
      break;
    }
    if (ch === '^' || ch === '_') {
      // Script with no base (e.g. {}^2 handled by the group, _i alone):
      // attach to an empty base so it still renders.
      children.push(parseScripts(p, textNode('', 'roman')));
      continue;
    }
    const atom = parseAtom(p);
    if (atom === null) {
      continue;
    }
    children.push(parseScripts(p, atom));
  }
  return { kind: 'row', children };
}

function parseScripts(p: Parser, base: TexNode): TexNode {
  let sup: TexNode | undefined;
  let sub: TexNode | undefined;
  let primes = 0;
  for (;;) {
    const save = p.pos;
    skipWhitespace(p);
    const ch = peek(p);
    if (ch === "'") {
      primes += 1;
      p.pos += 1;
      continue;
    }
    if (ch !== '^' && ch !== '_') {
      p.pos = save;
      break;
    }
    p.pos += 1;
    const script = parseArgument(p);
    if (ch === '^') {
      sup = script;
    } else {
      sub = script;
    }
  }
  if (primes > 0) {
    const primeNode = textNode('′'.repeat(primes), 'roman');
    sup = sup ? { kind: 'row', children: [primeNode, sup] } : primeNode;
  }
  if (!sup && !sub) {
    return base;
  }
  if (base.kind === 'bigop') {
    return { ...base, lower: sub, upper: sup };
  }
  return { kind: 'script', base, sup, sub };
}

/**
 * Parses TeX math source (without the `$` delimiters) into a layout tree.
 * Throws `TexParseError` for anything outside the supported subset.
 */
export function parseTex(source: string): TexNode {
  const trimmed = source.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SOURCE) {
    fail('empty or oversized formula');
  }
  // Display wrappers models sometimes include inside the delimiters.
  const unwrapped = trimmed
    .replace(/^\\\[|\\\]$/g, '')
    .replace(/^\\\(|\\\)$/g, '')
    .trim();
  const parser: Parser = { source: unwrapped, pos: 0 };
  const node = parseRow(parser, '');
  skipWhitespace(parser);
  if (parser.pos < parser.source.length) {
    fail(`unexpected trailing input at ${parser.pos}`);
  }
  if (node.kind === 'row' && node.children.length === 0) {
    fail('empty formula');
  }
  return node;
}

/** Plain-text reading of a formula, for accessibility labels. */
export function texToPlainText(node: TexNode): string {
  switch (node.kind) {
    case 'text':
      return node.value;
    case 'row':
      return node.children.map(texToPlainText).join('');
    case 'frac':
      return `(${texToPlainText(node.numerator)})/(${texToPlainText(node.denominator)})`;
    case 'sqrt':
      return `√(${texToPlainText(node.body)})`;
    case 'script': {
      const sup = node.sup ? `^(${texToPlainText(node.sup)})` : '';
      const sub = node.sub ? `_(${texToPlainText(node.sub)})` : '';
      return `${texToPlainText(node.base)}${sup}${sub}`;
    }
    case 'bigop': {
      const lower = node.lower ? `_(${texToPlainText(node.lower)})` : '';
      const upper = node.upper ? `^(${texToPlainText(node.upper)})` : '';
      return `${node.symbol}${lower}${upper}`;
    }
    case 'matrix':
      return node.rows.map(row => row.map(texToPlainText).join(', ')).join('; ');
    case 'space':
      return ' ';
  }
}
