import { memo, useMemo } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import Svg, { Circle, G, Line, Path, Polygon, Rect, Text as SvgText } from 'react-native-svg';

import { CodeFence } from '@/components/MarkdownCode';
import { radius, useTokens, type ThemeTokens } from '@/theme';
import {
  parseMermaid,
  textUnits,
  type FlowEdge,
  type FlowNode,
  type MermaidLayout,
  type SequenceLayout,
} from '@/utils/mermaid-diagram';

/**
 * Mermaid diagrams drawn with react-native-svg from the pure layout in
 * `utils/mermaid-diagram` — offline, theme-token colours for light and
 * dark, no WebView. Unsupported diagram kinds fall back to the source.
 */

const PAD = 14;
const FONT_SIZE = 13;

function wrapLabel(label: string, maxUnits: number): string[] {
  const lines: string[] = [];
  let current = '';
  let units = 0;
  for (const word of label.split(' ')) {
    const wordUnits = textUnits(word);
    if (current.length > 0 && units + 1 + wordUnits > maxUnits) {
      lines.push(current);
      current = word;
      units = wordUnits;
    } else {
      current = current.length > 0 ? `${current} ${word}` : word;
      units += (units > 0 ? 1 : 0) + wordUnits;
    }
    // A single over-long word (common for CJK without spaces) hard-wraps.
    while (textUnits(current) > maxUnits && current.length > 1) {
      let cut = 0;
      let acc = 0;
      for (const ch of current) {
        acc += textUnits(ch);
        if (acc > maxUnits) {
          break;
        }
        cut += ch.length;
      }
      lines.push(current.slice(0, Math.max(1, cut)));
      current = current.slice(Math.max(1, cut));
    }
  }
  if (current.length > 0) {
    lines.push(current);
  }
  return lines.length > 0 ? lines : [label];
}

function NodeShape({ node, tokens }: { node: FlowNode; tokens: ThemeTokens }) {
  const fill = tokens.surface;
  const stroke = tokens.borderStrong;
  const common = { fill, stroke, strokeWidth: 1.2 };
  switch (node.shape) {
    case 'circle':
      return <Circle cx={node.x} cy={node.y} r={node.width / 2} {...common} />;
    case 'diamond':
      return (
        <Polygon
          points={`${node.x},${node.y - node.height / 2} ${node.x + node.width / 2},${node.y} ${node.x},${node.y + node.height / 2} ${node.x - node.width / 2},${node.y}`}
          {...common}
        />
      );
    case 'stadium':
      return (
        <Rect
          x={node.x - node.width / 2}
          y={node.y - node.height / 2}
          width={node.width}
          height={node.height}
          rx={node.height / 2}
          {...common}
        />
      );
    case 'round':
      return (
        <Rect
          x={node.x - node.width / 2}
          y={node.y - node.height / 2}
          width={node.width}
          height={node.height}
          rx={10}
          {...common}
        />
      );
    case 'subroutine':
      return (
        <G>
          <Rect
            x={node.x - node.width / 2}
            y={node.y - node.height / 2}
            width={node.width}
            height={node.height}
            rx={4}
            {...common}
          />
          <Line
            x1={node.x - node.width / 2 + 7}
            y1={node.y - node.height / 2}
            x2={node.x - node.width / 2 + 7}
            y2={node.y + node.height / 2}
            stroke={stroke}
            strokeWidth={1}
          />
          <Line
            x1={node.x + node.width / 2 - 7}
            y1={node.y - node.height / 2}
            x2={node.x + node.width / 2 - 7}
            y2={node.y + node.height / 2}
            stroke={stroke}
            strokeWidth={1}
          />
        </G>
      );
    case 'rect':
      return (
        <Rect
          x={node.x - node.width / 2}
          y={node.y - node.height / 2}
          width={node.width}
          height={node.height}
          rx={6}
          {...common}
        />
      );
  }
}

function ArrowHead({ x, y, angle, color }: { x: number; y: number; angle: number; color: string }) {
  const size = 8;
  const spread = 0.42;
  const p1x = x - size * Math.cos(angle - spread);
  const p1y = y - size * Math.sin(angle - spread);
  const p2x = x - size * Math.cos(angle + spread);
  const p2y = y - size * Math.sin(angle + spread);
  return <Polygon points={`${x},${y} ${p1x},${p1y} ${p2x},${p2y}`} fill={color} />;
}

function EdgeLine({ edge, tokens }: { edge: FlowEdge; tokens: ThemeTokens }) {
  const color = tokens.textSecondary;
  const angle = Math.atan2(edge.y2 - edge.y1, edge.x2 - edge.x1);
  const selfLoop = edge.from === edge.to;
  return (
    <G>
      {selfLoop ? (
        <Path
          d={`M ${edge.x1} ${edge.y1 - 10} C ${edge.x1 + 42} ${edge.y1 - 44}, ${edge.x2 + 42} ${edge.y2 + 44}, ${edge.x2} ${edge.y2 + 10}`}
          fill="none"
          stroke={color}
          strokeWidth={edge.thick ? 2.4 : 1.3}
          strokeDasharray={edge.dashed ? '5 4' : undefined}
        />
      ) : (
        <Line
          x1={edge.x1}
          y1={edge.y1}
          x2={edge.x2}
          y2={edge.y2}
          stroke={color}
          strokeWidth={edge.thick ? 2.4 : 1.3}
          strokeDasharray={edge.dashed ? '5 4' : undefined}
        />
      )}
      {edge.arrow && !selfLoop ? (
        <ArrowHead x={edge.x2} y={edge.y2} angle={angle} color={color} />
      ) : null}
      {edge.bidirectional ? (
        <ArrowHead x={edge.x1} y={edge.y1} angle={angle + Math.PI} color={color} />
      ) : null}
      {edge.label ? (
        <G>
          <Rect
            x={edge.labelX - textUnits(edge.label) * 3.6 - 5}
            y={edge.labelY - 10}
            width={textUnits(edge.label) * 7.2 + 10}
            height={20}
            rx={5}
            fill={tokens.overlaySubtle}
          />
          <SvgText
            x={edge.labelX}
            y={edge.labelY + 4}
            fontSize={FONT_SIZE - 1}
            fill={tokens.textBody}
            textAnchor="middle"
          >
            {edge.label}
          </SvgText>
        </G>
      ) : null}
    </G>
  );
}

function FlowchartSvg({
  layout,
  tokens,
  scale,
}: {
  layout: Extract<MermaidLayout, { kind: 'flowchart' }>;
  tokens: ThemeTokens;
  scale: number;
}) {
  const width = (layout.width + PAD * 2) * scale;
  const height = (layout.height + PAD * 2) * scale;
  return (
    <Svg
      width={width}
      height={height}
      viewBox={`${-PAD} ${-PAD} ${layout.width + PAD * 2} ${layout.height + PAD * 2}`}
    >
      {layout.edges.map((edge, index) => (
        <EdgeLine key={`e${index}`} edge={edge} tokens={tokens} />
      ))}
      {layout.nodes.map(node => {
        const maxUnits = node.shape === 'diamond' ? 16 : 24;
        const lines = wrapLabel(node.label, maxUnits);
        return (
          <G key={node.id}>
            <NodeShape node={node} tokens={tokens} />
            {lines.map((line, index) => (
              <SvgText
                key={index}
                x={node.x}
                y={node.y + (index - (lines.length - 1) / 2) * 17 + 4.5}
                fontSize={FONT_SIZE}
                fill={tokens.textPrimary}
                textAnchor="middle"
              >
                {line}
              </SvgText>
            ))}
          </G>
        );
      })}
    </Svg>
  );
}

function SequenceSvg({
  layout,
  tokens,
  scale,
}: {
  layout: SequenceLayout;
  tokens: ThemeTokens;
  scale: number;
}) {
  const width = (layout.width + PAD * 2) * scale;
  const height = (layout.height + PAD * 2) * scale;
  return (
    <Svg
      width={width}
      height={height}
      viewBox={`${-PAD} ${-PAD} ${layout.width + PAD * 2} ${layout.height + PAD * 2}`}
    >
      {layout.participants.map(participant => (
        <G key={participant.id}>
          <Line
            x1={participant.x}
            y1={layout.headerHeight}
            x2={participant.x}
            y2={layout.height - 8}
            stroke={tokens.borderStrong}
            strokeWidth={1.1}
            strokeDasharray="4 4"
          />
          <Rect
            x={participant.x - participant.width / 2}
            y={0}
            width={participant.width}
            height={layout.headerHeight}
            rx={8}
            fill={tokens.surface}
            stroke={tokens.borderStrong}
            strokeWidth={1.2}
          />
          <SvgText
            x={participant.x}
            y={layout.headerHeight / 2 + 4.5}
            fontSize={FONT_SIZE}
            fontWeight="600"
            fill={tokens.textPrimary}
            textAnchor="middle"
          >
            {participant.label}
          </SvgText>
        </G>
      ))}
      {layout.rows.map((row, index) => {
        if (row.kind === 'divider') {
          return (
            <G key={index}>
              <Rect
                x={0}
                y={row.y - 14}
                width={layout.width}
                height={28}
                rx={6}
                fill={tokens.overlaySubtle}
              />
              <SvgText
                x={layout.width / 2}
                y={row.y + 4}
                fontSize={FONT_SIZE - 1}
                fill={tokens.textSecondary}
                textAnchor="middle"
              >
                {row.label}
              </SvgText>
            </G>
          );
        }
        if (row.kind === 'note') {
          const noteWidth = Math.min(220, textUnits(row.label) * 7.2 + 20);
          return (
            <G key={index}>
              <Rect
                x={row.fromX - noteWidth / 2}
                y={row.y - 15}
                width={noteWidth}
                height={30}
                rx={6}
                fill={tokens.accentSoft}
              />
              <SvgText
                x={row.fromX}
                y={row.y + 4}
                fontSize={FONT_SIZE - 1}
                fill={tokens.textBody}
                textAnchor="middle"
              >
                {row.label}
              </SvgText>
            </G>
          );
        }
        const direction = row.toX >= row.fromX ? 1 : -1;
        return (
          <G key={index}>
            {row.self ? (
              <Path
                d={`M ${row.fromX} ${row.y - 12} h 34 v 24 h -34`}
                fill="none"
                stroke={tokens.textSecondary}
                strokeWidth={1.3}
                strokeDasharray={row.dashed ? '5 4' : undefined}
              />
            ) : (
              <Line
                x1={row.fromX}
                y1={row.y}
                x2={row.toX}
                y2={row.y}
                stroke={tokens.textSecondary}
                strokeWidth={1.3}
                strokeDasharray={row.dashed ? '5 4' : undefined}
              />
            )}
            {row.arrow ? (
              <ArrowHead
                x={row.self ? row.fromX : row.toX}
                y={row.self ? row.y + 12 : row.y}
                angle={row.self ? Math.PI : direction > 0 ? 0 : Math.PI}
                color={tokens.textSecondary}
              />
            ) : null}
            <SvgText
              x={row.self ? row.fromX + 40 : (row.fromX + row.toX) / 2}
              y={row.y - 7}
              fontSize={FONT_SIZE - 1}
              fill={tokens.textBody}
              textAnchor={row.self ? 'start' : 'middle'}
            >
              {row.label}
            </SvgText>
          </G>
        );
      })}
    </Svg>
  );
}

/** A ```mermaid fence rendered as a diagram, or its source when unsupported. */
export const MermaidDiagram = memo(function MermaidDiagram({ source }: { source: string }) {
  const tokens = useTokens();
  const { width: windowWidth } = useWindowDimensions();
  const layout = useMemo<MermaidLayout | null>(() => {
    try {
      return parseMermaid(source);
    } catch {
      return null;
    }
  }, [source]);

  if (!layout) {
    return <CodeFence code={source} language="mermaid" />;
  }
  // Fit the reading column when the diagram is only a little wider;
  // genuinely wide diagrams keep natural size and scroll sideways.
  const naturalWidth = layout.width + PAD * 2;
  const available = Math.max(240, windowWidth - 64);
  const scale =
    naturalWidth > available && naturalWidth < available * 1.6 ? available / naturalWidth : 1;

  return (
    <View
      style={[
        styles.frame,
        { backgroundColor: tokens.overlaySubtle, borderColor: tokens.borderSubtle },
      ]}
      testID="mermaid-diagram"
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.content}
      >
        {layout.kind === 'flowchart' ? (
          <FlowchartSvg layout={layout} tokens={tokens} scale={scale} />
        ) : (
          <SequenceSvg layout={layout} tokens={tokens} scale={scale} />
        )}
      </ScrollView>
    </View>
  );
});

const styles = StyleSheet.create({
  frame: {
    borderRadius: radius.chip,
    borderWidth: StyleSheet.hairlineWidth,
    marginVertical: 6,
  },
  content: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
  },
});
