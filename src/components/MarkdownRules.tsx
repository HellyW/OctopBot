import { useMemo, type ReactNode } from 'react';
import { Text } from 'react-native';
import { MarkdownIt } from 'react-native-markdown-display';

import { CodeFence, InlineCode } from '@/components/MarkdownCode';
import { MarkdownTable } from '@/components/MarkdownTable';
import { BlockMath, InlineMath } from '@/components/MathView';
import { MermaidDiagram } from '@/components/MermaidDiagram';
import { useI18n } from '@/i18n/I18nProvider';
import { typeScale, useTokens } from '@/theme';
import { markdownMathPlugin } from '@/utils/markdown-math';

/** Minimal node shape used by the custom rules below. */
export interface MdNode {
  key: string;
  content?: string;
  sourceInfo?: string;
}

export type MdRule = (
  node: MdNode,
  children: ReactNode[],
  parent: MdNode[],
  styles: Record<string, object>,
  inheritedStyles?: object,
) => ReactNode;

export type MdRules = Record<string, MdRule>;

/**
 * A markdown-it parser with bare-URL linkifying and TeX math delimiters.
 * Chat adds the typographer; documents keep the source literal.
 */
export function createMarkdownParser(options: { typographer?: boolean } = {}): MarkdownIt {
  const parser = MarkdownIt({ linkify: true, typographer: options.typographer ?? false });
  markdownMathPlugin(parser);
  return parser;
}

/**
 * The render rules chat replies and knowledge documents share: code fences
 * (```mermaid fences become diagrams), inline code, scrollable tables,
 * TeX math, and remote images refused by default. `selectableText` lets a
 * document passage be copied out; in chat the long-press belongs to the
 * reply menu instead.
 */
export function useMarkdownRules(options: { selectableText?: boolean } = {}): MdRules {
  const tokens = useTokens();
  const { t: strings } = useI18n();
  const selectableText = options.selectableText ?? false;

  return useMemo<MdRules>(() => {
    const rules: MdRules = {
      fence: (node: MdNode) => {
        const language =
          typeof node.sourceInfo === 'string' && node.sourceInfo.length > 0
            ? node.sourceInfo.trim()
            : undefined;
        const code = String(node.content ?? '');
        if (language?.toLowerCase() === 'mermaid') {
          return <MermaidDiagram key={node.key} source={code.replace(/\n$/, '')} />;
        }
        return <CodeFence key={node.key} code={code} language={language} />;
      },
      code_inline: (node, _children, _parent, _styles, inheritedStyles) => (
        <InlineCode
          key={node.key}
          text={String(node.content ?? '')}
          inheritedStyle={inheritedStyles}
        />
      ),
      code_block: (node: MdNode) => <CodeFence key={node.key} code={String(node.content ?? '')} />,
      math_inline: (node: MdNode) => (
        <InlineMath key={node.key} source={String(node.content ?? '')} />
      ),
      math_block: (node: MdNode) => (
        <BlockMath key={node.key} source={String(node.content ?? '')} />
      ),
      table: (node, children, _parent, styles) => (
        <MarkdownTable key={node.key} style={styles._VIEW_SAFE_table}>
          {children}
        </MarkdownTable>
      ),
      // Remote images contact third-party hosts — refuse by default.
      image: (node: MdNode) => (
        <Text key={node.key} style={{ color: tokens.textTertiary, ...typeScale.footnote }}>
          {strings.chat.imageBlocked}
        </Text>
      ),
    };
    if (selectableText) {
      rules.text = (node: MdNode, _children, _parent, styles, inheritedStyles = {}) => (
        <Text key={node.key} selectable style={[inheritedStyles, styles.text]}>
          {node.content}
        </Text>
      );
    }
    return rules;
  }, [selectableText, strings.chat.imageBlocked, tokens.textTertiary]);
}
