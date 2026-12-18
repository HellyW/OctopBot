import { parseTex, texToPlainText, TexParseError, type TexNode } from '../tex-math';

function plain(source: string): string {
  return texToPlainText(parseTex(source));
}

function findKind(node: TexNode, kind: TexNode['kind']): TexNode | null {
  if (node.kind === kind) {
    return node;
  }
  if (node.kind === 'frac') {
    return findKind(node.numerator, kind) ?? findKind(node.denominator, kind);
  }
  if (node.kind === 'row') {
    for (const child of node.children) {
      const found = findKind(child, kind);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

describe('parseTex', () => {
  it('parses variables, operators and digits', () => {
    expect(plain('x + 2y = 3')).toBe('x+2y=3');
  });

  it('parses fractions with grouped arguments', () => {
    const node = parseTex('\\frac{a+b}{2}');
    const frac = findKind(node, 'frac');
    expect(frac?.kind).toBe('frac');
    expect(plain('\\frac{a+b}{2}')).toBe('(a+b)/(2)');
  });

  it('parses nested fractions and square roots with an index', () => {
    expect(plain('\\sqrt[3]{x}')).toBe('√(x)');
    expect(findKind(parseTex('\\frac{1}{\\sqrt{2}}'), 'sqrt')).not.toBeNull();
  });

  it('attaches super- and subscripts to the previous atom', () => {
    expect(plain('x_i^2')).toBe('x^(2)_(i)');
    expect(plain('e^{-i\\pi}')).toBe('e^(-iπ)');
    expect(plain("f'(x)")).toBe('f^(′)(x)');
  });

  it('maps Greek letters and common symbols', () => {
    expect(plain('\\alpha + \\beta \\leq \\gamma \\to \\infty')).toBe('α+β≤γ→∞');
    expect(plain('a \\in \\mathbb{R}')).toBe('a∈ℝ');
    expect(plain('x \\neq y \\approx z \\cdot w \\times v')).toBe('x≠y≈z·w×v');
  });

  it('parses big operators with limits', () => {
    const node = parseTex('\\sum_{i=1}^{n} i');
    const bigop = findKind(node, 'bigop');
    expect(bigop?.kind).toBe('bigop');
    expect(plain('\\sum_{i=1}^{n} i')).toBe('∑_(i=1)^(n)i');
    expect(plain('\\int_0^1 f(x) dx')).toBe('∫_(0)^(1)f(x)dx');
    expect(plain('\\lim_{x \\to 0} f(x)')).toBe('lim_(x→0)f(x)');
  });

  it('parses matrices and cases', () => {
    const node = parseTex('\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}');
    const matrix = findKind(node, 'matrix');
    expect(matrix?.kind).toBe('matrix');
    if (matrix?.kind === 'matrix') {
      expect(matrix.rows).toHaveLength(2);
      expect(matrix.left).toBe('(');
      expect(matrix.right).toBe(')');
    }
    expect(plain('\\begin{cases} x & a \\\\ y & b \\end{cases}')).toBe('x, a; y, b');
  });

  it('parses aligned environments and equation wrappers', () => {
    expect(plain('\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}')).toBe('a, =b; c, =d');
    expect(plain('\\begin{equation} E = mc^2 \\end{equation}')).toBe('E=mc^(2)');
  });

  it('keeps \\text readable and styles roman functions', () => {
    expect(plain('\\text{if } x > 0')).toBe('if x>0');
    expect(plain('\\sin^2 x + \\cos^2 x = 1')).toBe('sin^(2)x+cos^(2)x=1');
  });

  it('handles \\left( \\right) delimiters and spacing commands', () => {
    expect(plain('\\left( \\frac{a}{b} \\right)')).toBe('((a)/(b))');
    expect(plain('a \\quad b')).toBe('a b');
  });

  it('handles accents and overline', () => {
    expect(plain('\\hat{x} + \\bar{y}')).toBe('x̂+ȳ');
  });

  it('throws for unsupported commands so the caller can show the source', () => {
    expect(() => parseTex('\\tikz \\draw (0,0) -- (1,1);')).toThrow(TexParseError);
    expect(() => parseTex('\\unknowncmd{x}')).toThrow(TexParseError);
  });

  it('throws for malformed input', () => {
    expect(() => parseTex('\\frac{a}')).toThrow(TexParseError);
    expect(() => parseTex('{a')).toThrow(TexParseError);
    expect(() => parseTex('')).toThrow(TexParseError);
    expect(() => parseTex('\\begin{pmatrix} a')).toThrow(TexParseError);
  });
});
