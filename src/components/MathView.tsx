import { memo, useMemo, type ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View, type TextStyle } from 'react-native';

import { CodeFence } from '@/components/MarkdownCode';
import { CODE_FONT } from '@/theme/code-font';
import { radius, typeScale, useTokens } from '@/theme';
import { parseTex, texToPlainText, type TexNode, type TexTextStyle } from '@/utils/tex-math';

/**
 * TeX math drawn from the pure layout tree in `utils/tex-math` — themed
 * text and views, no WebView and no bundled math fonts, so it follows the
 * light/dark tokens and works offline. Formulas outside the supported
 * subset fall back to the source as a code block.
 */

const BASE_SIZE = typeScale.reading.fontSize ?? 17;

function styleFor(style: TexTextStyle, color: string, size: number): TextStyle {
  const base: TextStyle = { color, fontSize: size, lineHeight: Math.round(size * 1.35) };
  switch (style) {
    case 'math':
      return { ...base, fontStyle: 'italic' };
    case 'bold':
      return { ...base, fontWeight: '700' };
    case 'italic':
      return { ...base, fontStyle: 'italic' };
    case 'mono':
      return { ...base, fontFamily: CODE_FONT };
    case 'roman':
      return base;
  }
}

/** Unicode super/subscripts for the simple scripts that fit them. */
const SUPERSCRIPT: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '=': '⁼',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
  x: 'ˣ',
  a: 'ᵃ',
  b: 'ᵇ',
  c: 'ᶜ',
  d: 'ᵈ',
  e: 'ᵉ',
  f: 'ᶠ',
  g: 'ᵍ',
  h: 'ʰ',
  j: 'ʲ',
  k: 'ᵏ',
  l: 'ˡ',
  m: 'ᵐ',
  o: 'ᵒ',
  p: 'ᵖ',
  r: 'ʳ',
  s: 'ˢ',
  t: 'ᵗ',
  u: 'ᵘ',
  v: 'ᵛ',
  w: 'ʷ',
  y: 'ʸ',
  z: 'ᶻ',
  '*': '﹡',
};
const SUBSCRIPT: Record<string, string> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
  '=': '₌',
  '(': '₍',
  ')': '₎',
  a: 'ₐ',
  e: 'ₑ',
  h: 'ₕ',
  i: 'ᵢ',
  j: 'ⱼ',
  k: 'ₖ',
  l: 'ₗ',
  m: 'ₘ',
  n: 'ₙ',
  o: 'ₒ',
  p: 'ₚ',
  r: 'ᵣ',
  s: 'ₛ',
  t: 'ₜ',
  u: 'ᵤ',
  v: 'ᵥ',
  x: 'ₓ',
};

function scriptText(node: TexNode, table: Record<string, string>): string | null {
  const plain = texToPlainText(node);
  if (plain.length === 0 || plain.length > 6) {
    return null;
  }
  let out = '';
  for (const ch of plain) {
    const mapped = table[ch];
    if (!mapped) {
      return null;
    }
    out += mapped;
  }
  return out;
}

/** Inline rendering: nested text spans that flow with the paragraph. */
function renderInline(node: TexNode, color: string, size: number, key: string): ReactNode {
  switch (node.kind) {
    case 'text':
      return (
        <Text key={key} style={styleFor(node.style, color, size * (node.sizeFactor ?? 1))}>
          {node.value}
        </Text>
      );
    case 'row':
      return node.children.map((child, index) =>
        renderInline(child, color, size, `${key}.${index}`),
      );
    case 'space':
      return (
        <Text key={key} style={styleFor('roman', color, size)}>
          {' '.repeat(Math.max(1, Math.round(node.em * 3)))}
        </Text>
      );
    case 'frac':
      return (
        <Text key={key}>
          {renderInline(node.numerator, color, size * 0.82, `${key}.n`)}
          <Text style={styleFor('roman', color, size)}>{node.rule ? '⁄' : '/'}</Text>
          {renderInline(node.denominator, color, size * 0.82, `${key}.d`)}
        </Text>
      );
    case 'sqrt':
      return (
        <Text key={key}>
          {node.index ? (
            <Text style={styleFor('roman', color, size * 0.75)}>
              {scriptText(node.index, SUPERSCRIPT) ?? texToPlainText(node.index)}
            </Text>
          ) : null}
          <Text style={styleFor('roman', color, size)}>√(</Text>
          {renderInline(node.body, color, size, `${key}.b`)}
          <Text style={styleFor('roman', color, size)}>)</Text>
        </Text>
      );
    case 'script': {
      const sup = node.sup ? scriptText(node.sup, SUPERSCRIPT) : null;
      const sub = node.sub ? scriptText(node.sub, SUBSCRIPT) : null;
      return (
        <Text key={key}>
          {renderInline(node.base, color, size, `${key}.base`)}
          {node.sup ? (
            sup ? (
              <Text style={styleFor('roman', color, size)}>{sup}</Text>
            ) : (
              <Text>
                <Text style={styleFor('roman', color, size * 0.82)}>^</Text>
                {renderInline(node.sup, color, size * 0.82, `${key}.sup`)}
              </Text>
            )
          ) : null}
          {node.sub ? (
            sub ? (
              <Text style={styleFor('roman', color, size)}>{sub}</Text>
            ) : (
              <Text>
                <Text style={styleFor('roman', color, size * 0.82)}>_</Text>
                {renderInline(node.sub, color, size * 0.82, `${key}.sub`)}
              </Text>
            )
          ) : null}
        </Text>
      );
    }
    case 'bigop': {
      const lower = node.lower ? scriptText(node.lower, SUBSCRIPT) : null;
      const upper = node.upper ? scriptText(node.upper, SUPERSCRIPT) : null;
      return (
        <Text key={key}>
          <Text style={styleFor('roman', color, size * 1.15)}>{node.symbol}</Text>
          {node.lower ? (
            lower ? (
              <Text style={styleFor('roman', color, size)}>{lower}</Text>
            ) : (
              renderInline(node.lower, color, size * 0.82, `${key}.lo`)
            )
          ) : null}
          {node.upper ? (
            upper ? (
              <Text style={styleFor('roman', color, size)}>{upper}</Text>
            ) : (
              renderInline(node.upper, color, size * 0.82, `${key}.hi`)
            )
          ) : null}
        </Text>
      );
    }
    case 'matrix':
      return (
        <Text key={key} style={styleFor('roman', color, size)}>
          {`${node.left}${node.rows
            .map(row => row.map(cell => texToPlainText(cell)).join(', '))
            .join('; ')}${node.right}`}
        </Text>
      );
  }
}

/** Display rendering: two-dimensional layout with views. */
function renderBlock(node: TexNode, color: string, size: number, key: string): ReactNode {
  switch (node.kind) {
    case 'text':
      return (
        <Text key={key} style={styleFor(node.style, color, size * (node.sizeFactor ?? 1))}>
          {node.value}
        </Text>
      );
    case 'row':
      return (
        <View key={key} style={styles.row}>
          {node.children.map((child, index) => renderBlock(child, color, size, `${key}.${index}`))}
        </View>
      );
    case 'space':
      return <View key={key} style={{ width: Math.max(0, node.em * size) }} />;
    case 'frac':
      return (
        <View key={key} style={styles.frac}>
          <View style={styles.fracPart}>
            {renderBlock(node.numerator, color, size * 0.92, `${key}.n`)}
          </View>
          {node.rule ? (
            <View style={[styles.fracRule, { backgroundColor: color }]} />
          ) : (
            <View style={styles.fracGap} />
          )}
          <View style={styles.fracPart}>
            {renderBlock(node.denominator, color, size * 0.92, `${key}.d`)}
          </View>
        </View>
      );
    case 'sqrt':
      return (
        <View key={key} style={styles.row}>
          {node.index ? (
            <View style={styles.sqrtIndex}>
              {renderBlock(node.index, color, size * 0.7, `${key}.i`)}
            </View>
          ) : null}
          <Text style={styleFor('roman', color, size * 1.25)}>√</Text>
          <View style={[styles.sqrtBody, { borderTopColor: color }]}>
            {renderBlock(node.body, color, size, `${key}.b`)}
          </View>
        </View>
      );
    case 'script':
      return (
        <View key={key} style={styles.row}>
          {renderBlock(node.base, color, size, `${key}.base`)}
          <View style={styles.scriptColumn}>
            {node.sup ? (
              <View style={styles.scriptSup}>
                {renderBlock(node.sup, color, size * 0.72, `${key}.sup`)}
              </View>
            ) : null}
            {node.sub ? (
              <View style={styles.scriptSub}>
                {renderBlock(node.sub, color, size * 0.72, `${key}.sub`)}
              </View>
            ) : null}
          </View>
        </View>
      );
    case 'bigop':
      return (
        <View key={key} style={styles.bigop}>
          {node.upper ? renderBlock(node.upper, color, size * 0.72, `${key}.hi`) : null}
          <Text style={styleFor('roman', color, size * (node.symbol === 'lim' ? 1 : 1.6))}>
            {node.symbol}
          </Text>
          {node.lower ? renderBlock(node.lower, color, size * 0.72, `${key}.lo`) : null}
        </View>
      );
    case 'matrix': {
      const delimSize = size * Math.max(1, Math.min(2.6, node.rows.length * 0.85));
      return (
        <View key={key} style={styles.row}>
          {node.left ? <Text style={styleFor('roman', color, delimSize)}>{node.left}</Text> : null}
          <View style={styles.matrix}>
            {node.rows.map((row, rowIndex) => (
              <View key={`${key}.r${rowIndex}`} style={styles.matrixRow}>
                {row.map((cell, cellIndex) => (
                  <View key={`${key}.r${rowIndex}c${cellIndex}`} style={styles.matrixCell}>
                    {renderBlock(cell, color, size, `${key}.r${rowIndex}c${cellIndex}`)}
                  </View>
                ))}
              </View>
            ))}
          </View>
          {node.right ? (
            <Text style={styleFor('roman', color, delimSize)}>{node.right}</Text>
          ) : null}
        </View>
      );
    }
  }
}

function useParsedTex(source: string): TexNode | null {
  return useMemo(() => {
    try {
      return parseTex(source);
    } catch {
      return null;
    }
  }, [source]);
}

/** Inline formula inside a paragraph; falls back to literal source text. */
export const InlineMath = memo(function InlineMath({ source }: { source: string }) {
  const tokens = useTokens();
  const parsed = useParsedTex(source);
  if (!parsed) {
    return (
      <Text style={{ color: tokens.textBody, fontFamily: CODE_FONT, fontSize: BASE_SIZE - 2 }}>
        {`$${source}$`}
      </Text>
    );
  }
  return (
    <Text accessibilityLabel={texToPlainText(parsed)}>
      {renderInline(parsed, tokens.textPrimary, BASE_SIZE, 'm')}
    </Text>
  );
});

/** Display formula on its own line, horizontally scrollable when wide. */
export const BlockMath = memo(function BlockMath({ source }: { source: string }) {
  const tokens = useTokens();
  const parsed = useParsedTex(source);
  if (!parsed) {
    return <CodeFence code={`$$\n${source}\n$$`} language="latex" />;
  }
  return (
    <View
      accessibilityLabel={texToPlainText(parsed)}
      style={[
        styles.block,
        { backgroundColor: tokens.overlaySubtle, borderColor: tokens.borderSubtle },
      ]}
      testID="math-block"
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.blockContent}
      >
        {renderBlock(parsed, tokens.textPrimary, BASE_SIZE + 1, 'm')}
      </ScrollView>
    </View>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  frac: {
    alignItems: 'center',
    marginHorizontal: 3,
  },
  fracPart: {
    paddingHorizontal: 5,
    alignItems: 'center',
  },
  fracRule: {
    alignSelf: 'stretch',
    height: 1.2,
    marginVertical: 2,
  },
  fracGap: {
    height: 4,
  },
  sqrtBody: {
    borderTopWidth: 1.2,
    paddingTop: 2,
    paddingHorizontal: 3,
  },
  sqrtIndex: {
    marginRight: -6,
    marginBottom: 10,
  },
  scriptColumn: {
    justifyContent: 'center',
  },
  scriptSup: {
    marginBottom: -4,
  },
  scriptSub: {
    marginTop: -4,
  },
  bigop: {
    alignItems: 'center',
    marginHorizontal: 2,
  },
  matrix: {
    marginHorizontal: 4,
  },
  matrixRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  matrixCell: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    alignItems: 'center',
  },
  block: {
    borderRadius: radius.chip,
    borderWidth: StyleSheet.hairlineWidth,
    marginVertical: 6,
  },
  blockContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
});
