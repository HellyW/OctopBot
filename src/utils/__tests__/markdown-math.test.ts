import { MarkdownIt } from 'react-native-markdown-display';

import { markdownMathPlugin } from '../markdown-math';

interface TokenLike {
  type: string;
  content: string;
  children: TokenLike[] | null;
}

function parse(source: string): TokenLike[] {
  const md = MarkdownIt({ linkify: true });
  markdownMathPlugin(md);
  return md.parse(source, {}) as TokenLike[];
}

function mathTokens(source: string): TokenLike[] {
  const found: TokenLike[] = [];
  const walk = (tokens: TokenLike[]): void => {
    for (const token of tokens) {
      if (token.type === 'math_inline' || token.type === 'math_block') {
        found.push(token);
      }
      if (token.children) {
        walk(token.children);
      }
    }
  };
  walk(parse(source));
  return found;
}

describe('markdownMathPlugin', () => {
  it('recognises inline $…$ math', () => {
    const tokens = mathTokens('The area is $\\pi r^2$ today.');
    expect(tokens).toHaveLength(1);
    expect(tokens[0]?.type).toBe('math_inline');
    expect(tokens[0]?.content).toBe('\\pi r^2');
  });

  it('recognises \\(…\\) inline math', () => {
    const tokens = mathTokens('Euler: \\(e^{i\\pi} + 1 = 0\\) done');
    expect(tokens).toHaveLength(1);
    expect(tokens[0]?.content).toBe('e^{i\\pi} + 1 = 0');
  });

  it('recognises a $$…$$ block', () => {
    const tokens = mathTokens('Before\n\n$$\n\\frac{a}{b}\n$$\n\nAfter');
    expect(tokens).toHaveLength(1);
    expect(tokens[0]?.type).toBe('math_block');
    expect(tokens[0]?.content).toBe('\\frac{a}{b}');
  });

  it('recognises single-line $$…$$ and \\[…\\] blocks', () => {
    expect(mathTokens('$$x^2$$')[0]?.type).toBe('math_block');
    expect(mathTokens('\\[x^2\\]')[0]?.content).toBe('x^2');
  });

  it('keeps currency literal', () => {
    expect(mathTokens('It costs $5 and $10 total.')).toHaveLength(0);
    expect(mathTokens('Range $5-$10 here.')).toHaveLength(0);
    expect(mathTokens('Price is $ 5 today.')).toHaveLength(0);
  });

  it('does not treat escaped dollars as math', () => {
    expect(mathTokens('Pay \\$5 now.')).toHaveLength(0);
  });

  it('does not find math inside code fences or code spans', () => {
    expect(mathTokens('```\n$x$\n```')).toHaveLength(0);
    expect(mathTokens('Use `$x$` literally.')).toHaveLength(0);
  });

  it('leaves unclosed delimiters as prose', () => {
    expect(mathTokens('A lone $ sign here')).toHaveLength(0);
    expect(mathTokens('$$\nx^2\n')).toHaveLength(0);
  });
});
