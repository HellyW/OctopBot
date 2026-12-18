/**
 * Offline Mermaid rendering support: parse + layout for the two diagram
 * kinds experts actually emit — flowcharts (`flowchart` / `graph`) and
 * sequence diagrams. Pure TypeScript geometry, drawn by
 * `src/components/MermaidDiagram.tsx` with react-native-svg and theme
 * tokens (the bar-chart split: geometry here, drawing in the component).
 *
 * Anything else (pie, gantt, class/state/ER diagrams, oversized graphs,
 * syntax outside the subset) throws `MermaidParseError` and the caller
 * falls back to the source code block.
 */

export class MermaidParseError extends Error {}

export type FlowShape = 'rect' | 'round' | 'diamond' | 'circle' | 'stadium' | 'subroutine';

export interface FlowNode {
  id: string;
  label: string;
  shape: FlowShape;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  dashed: boolean;
  thick: boolean;
  arrow: boolean;
  bidirectional: boolean;
  /** Trimmed endpoints (node border to node border) for the line. */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  labelX: number;
  labelY: number;
}

export interface FlowchartLayout {
  kind: 'flowchart';
  width: number;
  height: number;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export interface SequenceParticipant {
  id: string;
  label: string;
  x: number;
  width: number;
}

export interface SequenceRow {
  kind: 'message' | 'note' | 'divider';
  fromX: number;
  toX: number;
  y: number;
  label: string;
  dashed: boolean;
  arrow: boolean;
  self: boolean;
}

export interface SequenceLayout {
  kind: 'sequence';
  width: number;
  height: number;
  participants: SequenceParticipant[];
  rows: SequenceRow[];
  headerHeight: number;
}

export type MermaidLayout = FlowchartLayout | SequenceLayout;

const MAX_NODES = 60;
const MAX_EDGES = 120;
const MAX_MESSAGES = 80;
const MAX_SOURCE = 8000;

/** Rough text measure: CJK glyphs count double. */
export function textUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    units +=
      /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/.test(
        ch,
      )
        ? 2
        : 1;
  }
  return units;
}

function cleanLabel(raw: string): string {
  return raw
    .trim()
    .replace(/^"(.*)"$/s, '$1')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Strips %% comments and %%{init: …}%% directives. */
function stripComments(source: string): string {
  return source
    .replace(/%%\{[\s\S]*?\}%%/g, '')
    .split('\n')
    .map(line => {
      const comment = line.indexOf('%%');
      return comment >= 0 ? line.slice(0, comment) : line;
    })
    .join('\n');
}

interface RawNode {
  id: string;
  label: string;
  shape: FlowShape;
}

interface RawEdge {
  from: string;
  to: string;
  label?: string;
  dashed: boolean;
  thick: boolean;
  arrow: boolean;
  bidirectional: boolean;
}

const NODE_PATTERNS: { shape: FlowShape; pattern: RegExp }[] = [
  { shape: 'circle', pattern: /^\(\((.*)\)\)$/s },
  { shape: 'stadium', pattern: /^\(\[(.*)\]\)$/s },
  { shape: 'subroutine', pattern: /^\[\[(.*)\]\]$/s },
  { shape: 'diamond', pattern: /^\{(.*)\}$/s },
  { shape: 'rect', pattern: /^\[(.*)\]$/s },
  { shape: 'round', pattern: /^\((.*)\)$/s },
  { shape: 'rect', pattern: /^>(.*)\]$/s },
  { shape: 'rect', pattern: /^\[\/(.*)\/\]$/s },
  { shape: 'rect', pattern: /^\[\\(.*)\\\]$/s },
  { shape: 'rect', pattern: /^\{\{(.*)\}\}$/s },
];

/**
 * Parses one node reference: `A`, `A[Label]`, `B{Decision?}`, `C((Start))`.
 * Returns the node plus the unconsumed rest of the statement.
 */
function parseNodeRef(
  text: string,
  nodes: Map<string, RawNode>,
): { id: string; rest: string } | null {
  const idMatch = /^([A-Za-z0-9_][\w-]*)/.exec(text);
  if (!idMatch) {
    return null;
  }
  const id = idMatch[1] ?? '';
  let rest = text.slice(id.length);
  let label: string | undefined;
  let shape: FlowShape = 'rect';
  const opener = rest[0];
  if (opener === '[' || opener === '(' || opener === '{' || opener === '>') {
    // Find the matching closer, honouring quoted labels.
    const closers: Record<string, string> = { '[': ']', '(': ')', '{': '}', '>': ']' };
    let depth = 0;
    let end = -1;
    let quoted = false;
    for (let i = 0; i < rest.length; i += 1) {
      const ch = rest[i] ?? '';
      if (ch === '"') {
        quoted = !quoted;
      } else if (!quoted && ch === opener) {
        depth += 1;
      } else if (!quoted && ch === closers[opener]) {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) {
      return null;
    }
    const bracketed = rest.slice(0, end + 1);
    for (const candidate of NODE_PATTERNS) {
      const match = candidate.pattern.exec(bracketed);
      if (match) {
        shape = candidate.shape;
        label = cleanLabel(match[1] ?? '');
        break;
      }
    }
    if (label === undefined) {
      label = cleanLabel(bracketed.slice(1, -1));
    }
    rest = rest.slice(end + 1);
  }
  const existing = nodes.get(id);
  if (!existing) {
    nodes.set(id, { id, label: label ?? id, shape });
  } else if (label !== undefined) {
    existing.label = label;
    existing.shape = shape;
  }
  return { id, rest: rest.trim() };
}

interface EdgeToken {
  label?: string;
  dashed: boolean;
  thick: boolean;
  arrow: boolean;
  bidirectional: boolean;
  rest: string;
}

/**
 * Parses an edge operator at the start of `text`:
 * `-->`, `---`, `-.->`, `==>`, `-- label -->`, `-->|label|`, `<-->`, `--o`, `--x`.
 */
function parseEdge(text: string): EdgeToken | null {
  let rest = text.trim();
  let label: string | undefined;
  let bidirectional = false;
  if (rest.startsWith('<')) {
    bidirectional = true;
    rest = rest.slice(1);
  }
  const match = /^(-{2,}|-\.+-|={2,}|-\.-|---)(>?|o|x)?/.exec(rest);
  if (!match) {
    return null;
  }
  const shaft = match[1] ?? '';
  const head = match[2] ?? '';
  rest = rest.slice(match[0].length).trim();
  const dashed = shaft.includes('.');
  const thick = shaft.startsWith('=');
  let arrow = head === '>' || bidirectional;
  // `-- label -->` form: the first shaft is followed by text then a second
  // shaft. Only when what follows is not another node-only statement.
  if (head === '' && !rest.startsWith('|')) {
    const labelled = /^(.+?)\s*(-{2,}>|-\.->|={2,}>|---)\s*/.exec(rest);
    if (labelled) {
      label = cleanLabel(labelled[1] ?? '');
      arrow = (labelled[2] ?? '').endsWith('>');
      rest = rest.slice(labelled[0].length).trim();
    }
  }
  if (rest.startsWith('|')) {
    const close = rest.indexOf('|', 1);
    if (close < 0) {
      return null;
    }
    label = cleanLabel(rest.slice(1, close));
    rest = rest.slice(close + 1).trim();
  }
  return { label, dashed, thick, arrow, bidirectional, rest };
}

function parseFlowchart(body: string, direction: string): FlowchartLayout {
  const nodes = new Map<string, RawNode>();
  const edges: RawEdge[] = [];
  const statements = body
    .split('\n')
    .flatMap(line => line.split(';'))
    .map(statement => statement.trim())
    .filter(statement => statement.length > 0);

  for (const statement of statements) {
    if (/^(classDef|class|style|click|linkStyle|direction|accTitle|accDescr)\b/.test(statement)) {
      continue;
    }
    if (/^(subgraph|end)\b/.test(statement)) {
      // Subgraph grouping is flattened: members still render, ungrouped.
      continue;
    }
    // One statement may chain: A --> B --> C, or fan out: A & B --> C.
    let rest = statement;
    let sources: string[] = [];
    let pending: EdgeToken | null = null;
    let guard = 0;
    while (rest.length > 0) {
      guard += 1;
      if (guard > 40) {
        throw new MermaidParseError('statement too complex');
      }
      const group: string[] = [];
      for (;;) {
        const ref = parseNodeRef(rest, nodes);
        if (!ref) {
          throw new MermaidParseError(`cannot parse: ${statement.slice(0, 60)}`);
        }
        group.push(ref.id);
        rest = ref.rest;
        if (rest.startsWith('&')) {
          rest = rest.slice(1).trim();
          continue;
        }
        break;
      }
      if (pending) {
        for (const from of sources) {
          for (const to of group) {
            edges.push({
              from,
              to,
              label: pending.label,
              dashed: pending.dashed,
              thick: pending.thick,
              arrow: pending.arrow,
              bidirectional: pending.bidirectional,
            });
          }
        }
        pending = null;
      }
      sources = group;
      if (rest.length === 0) {
        break;
      }
      // Trailing class assignment: A:::highlight
      if (rest.startsWith(':::')) {
        const classMatch = /^:::[\w-]+/.exec(rest);
        rest = rest.slice(classMatch?.[0].length ?? 3).trim();
        if (rest.length === 0) {
          break;
        }
      }
      pending = parseEdge(rest);
      if (!pending) {
        throw new MermaidParseError(`cannot parse edge: ${statement.slice(0, 60)}`);
      }
      rest = pending.rest;
      if (rest.length === 0) {
        throw new MermaidParseError('edge without target');
      }
    }
  }

  if (nodes.size === 0 || nodes.size > MAX_NODES || edges.length > MAX_EDGES) {
    throw new MermaidParseError('flowchart empty or too large');
  }
  return layoutFlowchart([...nodes.values()], edges, direction);
}

const NODE_PAD_X = 14;
const CHAR_WIDTH = 7.2;
const LINE_HEIGHT = 17;
const LAYER_GAP = 56;
const SIBLING_GAP = 28;

function nodeSize(node: RawNode): { width: number; height: number } {
  const units = textUnits(node.label);
  const maxUnits = node.shape === 'diamond' ? 16 : 24;
  const lines = Math.max(1, Math.ceil(units / maxUnits));
  const lineUnits = Math.min(units, maxUnits);
  let width = Math.max(64, lineUnits * CHAR_WIDTH + NODE_PAD_X * 2);
  let height = lines * LINE_HEIGHT + 18;
  if (node.shape === 'circle') {
    const diameter = Math.max(56, Math.min(120, width));
    width = diameter;
    height = diameter;
  }
  if (node.shape === 'diamond') {
    width += 36;
    height += 22;
  }
  return { width: Math.round(width), height: Math.round(height) };
}

/** Layered layout: longest-path layers, barycentre ordering sweeps. */
function layoutFlowchart(
  rawNodes: RawNode[],
  rawEdges: RawEdge[],
  direction: string,
): FlowchartLayout {
  const horizontal = direction === 'LR' || direction === 'RL';
  const reversed = direction === 'BT' || direction === 'RL';
  const ids = rawNodes.map(node => node.id);
  const outgoing = new Map<string, string[]>(ids.map(id => [id, []]));
  const incoming = new Map<string, string[]>(ids.map(id => [id, []]));
  for (const edge of rawEdges) {
    if (edge.from === edge.to) {
      continue;
    }
    outgoing.get(edge.from)?.push(edge.to);
    incoming.get(edge.to)?.push(edge.from);
  }

  // Layers by longest path; cycles are broken by visiting each node once
  // per DFS stack, so back-edges simply do not push layers further.
  const layer = new Map<string, number>(ids.map(id => [id, 0]));
  const visit = (id: string, depth: number, stack: Set<string>): void => {
    if (depth > (layer.get(id) ?? 0)) {
      layer.set(id, depth);
    }
    if (stack.has(id) || depth > ids.length) {
      return;
    }
    stack.add(id);
    for (const next of outgoing.get(id) ?? []) {
      visit(next, depth + 1, stack);
    }
    stack.delete(id);
  };
  const roots = ids.filter(id => (incoming.get(id) ?? []).length === 0);
  for (const root of roots.length > 0 ? roots : ids.slice(0, 1)) {
    visit(root, 0, new Set());
  }
  // Nodes only reachable through a cycle still need a layer.
  for (const id of ids) {
    if (
      (incoming.get(id) ?? []).every(from => (layer.get(from) ?? 0) === 0) &&
      layer.get(id) === 0
    ) {
      visit(id, 0, new Set());
    }
  }

  const layerCount = Math.max(...ids.map(id => layer.get(id) ?? 0)) + 1;
  const layers: string[][] = Array.from({ length: layerCount }, () => []);
  for (const id of ids) {
    layers[layer.get(id) ?? 0]?.push(id);
  }
  // Barycentre sweeps to reduce crossings.
  const position = new Map<string, number>();
  const reindex = (): void => {
    for (const row of layers) {
      row.forEach((id, index) => position.set(id, index));
    }
  };
  reindex();
  for (let sweep = 0; sweep < 4; sweep += 1) {
    const order = sweep % 2 === 0 ? layers : [...layers].reverse();
    for (const row of order) {
      const barycentre = (id: string): number => {
        const neighbours = [...(incoming.get(id) ?? []), ...(outgoing.get(id) ?? [])];
        if (neighbours.length === 0) {
          return position.get(id) ?? 0;
        }
        return (
          neighbours.reduce((sum, other) => sum + (position.get(other) ?? 0), 0) / neighbours.length
        );
      };
      row.sort((a, b) => barycentre(a) - barycentre(b));
      reindex();
    }
  }

  const sizes = new Map(rawNodes.map(node => [node.id, nodeSize(node)]));
  const mainSize = (id: string): number => {
    const size = sizes.get(id) ?? { width: 64, height: 40 };
    return horizontal ? size.width : size.height;
  };
  const crossSize = (id: string): number => {
    const size = sizes.get(id) ?? { width: 64, height: 40 };
    return horizontal ? size.height : size.width;
  };

  const layerMain: number[] = [];
  const layerCrossTotal: number[] = [];
  let mainCursor = 0;
  layers.forEach((row, index) => {
    const main = Math.max(...row.map(mainSize), 0);
    layerMain[index] = mainCursor + main / 2;
    mainCursor += main + LAYER_GAP;
    layerCrossTotal[index] =
      row.reduce((sum, id) => sum + crossSize(id), 0) + SIBLING_GAP * Math.max(0, row.length - 1);
  });
  const crossExtent = Math.max(...layerCrossTotal, 0);
  const mainExtent = mainCursor - LAYER_GAP;

  const placed = new Map<string, FlowNode>();
  layers.forEach((row, index) => {
    let crossCursor = (crossExtent - (layerCrossTotal[index] ?? 0)) / 2;
    for (const id of row) {
      const raw = rawNodes.find(node => node.id === id);
      const size = sizes.get(id) ?? { width: 64, height: 40 };
      const mainCenter = reversed ? mainExtent - (layerMain[index] ?? 0) : (layerMain[index] ?? 0);
      const crossCenter = crossCursor + crossSize(id) / 2;
      crossCursor += crossSize(id) + SIBLING_GAP;
      placed.set(id, {
        id,
        label: raw?.label ?? id,
        shape: raw?.shape ?? 'rect',
        x: horizontal ? mainCenter : crossCenter,
        y: horizontal ? crossCenter : mainCenter,
        width: size.width,
        height: size.height,
      });
    }
  });

  const width = horizontal ? mainExtent : crossExtent;
  const height = horizontal ? crossExtent : mainExtent;
  const edges = rawEdges.map(edge => {
    const from = placed.get(edge.from);
    const to = placed.get(edge.to);
    if (!from || !to) {
      throw new MermaidParseError('edge to unknown node');
    }
    const start = trimToBorder(from, to.x, to.y);
    const end = trimToBorder(to, from.x, from.y);
    return {
      from: edge.from,
      to: edge.to,
      label: edge.label,
      dashed: edge.dashed,
      thick: edge.thick,
      arrow: edge.arrow,
      bidirectional: edge.bidirectional,
      x1: start.x,
      y1: start.y,
      x2: end.x,
      y2: end.y,
      labelX: (start.x + end.x) / 2,
      labelY: (start.y + end.y) / 2,
    };
  });
  return { kind: 'flowchart', width, height, nodes: [...placed.values()], edges };
}

/** Point where the centre→target ray leaves the node's box. */
function trimToBorder(node: FlowNode, targetX: number, targetY: number): { x: number; y: number } {
  const dx = targetX - node.x;
  const dy = targetY - node.y;
  if (dx === 0 && dy === 0) {
    return { x: node.x, y: node.y };
  }
  const scaleX = dx !== 0 ? node.width / 2 / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const scaleY = dy !== 0 ? node.height / 2 / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const scale = Math.min(scaleX, scaleY, 1);
  return { x: node.x + dx * scale, y: node.y + dy * scale };
}

function parseSequence(body: string): SequenceLayout {
  const participants = new Map<string, string>();
  const order: string[] = [];
  const ensure = (id: string, label?: string): void => {
    if (!participants.has(id)) {
      participants.set(id, label ?? id);
      order.push(id);
    } else if (label) {
      participants.set(id, label);
    }
  };
  interface RawRow {
    kind: 'message' | 'note' | 'divider';
    from: string;
    to: string;
    label: string;
    dashed: boolean;
    arrow: boolean;
  }
  const rawRows: RawRow[] = [];
  const lines = body
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0);

  for (const line of lines) {
    const participant = /^(?:participant|actor)\s+([\w]+(?:-[\w]+)*)(?:\s+as\s+(.+))?$/.exec(line);
    if (participant) {
      ensure(participant[1] ?? '', participant[2] ? cleanLabel(participant[2]) : undefined);
      continue;
    }
    if (/^(activate|deactivate|autonumber|box|end box)\b/.test(line)) {
      continue;
    }
    const block = /^(alt|opt|loop|par|and|else|critical|option|break)\b\s*(.*)$/.exec(line);
    if (block) {
      const label = cleanLabel(`${block[1]} ${block[2] ?? ''}`);
      rawRows.push({ kind: 'divider', from: '', to: '', label, dashed: false, arrow: false });
      continue;
    }
    if (line === 'end') {
      rawRows.push({
        kind: 'divider',
        from: '',
        to: '',
        label: 'end',
        dashed: false,
        arrow: false,
      });
      continue;
    }
    const note =
      /^Note\s+(?:over|left of|right of)\s+([\w]+(?:-[\w]+)*)(?:\s*,\s*[\w]+(?:-[\w]+)*)?\s*:\s*(.*)$/i.exec(
        line,
      );
    if (note) {
      ensure(note[1] ?? '');
      rawRows.push({
        kind: 'note',
        from: note[1] ?? '',
        to: note[1] ?? '',
        label: cleanLabel(note[2] ?? ''),
        dashed: false,
        arrow: false,
      });
      continue;
    }
    const message =
      /^([\w]+(?:-[\w]+)*)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))\s*([+-]?)\s*([\w]+(?:-[\w]+)*)\s*:\s*(.*)$/.exec(
        line,
      );
    if (message) {
      const from = message[1] ?? '';
      const to = message[4] ?? '';
      ensure(from);
      ensure(to);
      rawRows.push({
        kind: 'message',
        from,
        to,
        label: cleanLabel(message[5] ?? ''),
        dashed: (message[2] ?? '').startsWith('--'),
        arrow: (message[2] ?? '').includes('>') || (message[2] ?? '').includes(')'),
      });
      continue;
    }
    throw new MermaidParseError(`cannot parse: ${line.slice(0, 60)}`);
  }

  if (order.length === 0 || rawRows.length > MAX_MESSAGES) {
    throw new MermaidParseError('sequence empty or too large');
  }

  const headerHeight = 40;
  const rowHeight = 44;
  const columnGap = 36;
  const widths = order.map(id => {
    const label = participants.get(id) ?? id;
    return Math.max(72, Math.min(180, textUnits(label) * CHAR_WIDTH + 24));
  });
  const centers: number[] = [];
  let cursor = 0;
  widths.forEach((width, index) => {
    centers[index] = cursor + width / 2;
    cursor += width + columnGap;
  });
  const width = cursor - columnGap;
  const centerOf = (id: string): number => centers[order.indexOf(id)] ?? 0;

  const rows: SequenceRow[] = rawRows.map((row, index) => ({
    kind: row.kind,
    fromX: row.kind === 'divider' ? 0 : centerOf(row.from),
    toX: row.kind === 'divider' ? width : centerOf(row.to),
    y: headerHeight + 28 + index * rowHeight,
    label: row.label,
    dashed: row.dashed,
    arrow: row.arrow,
    self: row.from === row.to && row.kind === 'message',
  }));
  return {
    kind: 'sequence',
    width,
    height: headerHeight + 28 + rawRows.length * rowHeight,
    participants: order.map((id, index) => ({
      id,
      label: participants.get(id) ?? id,
      x: centers[index] ?? 0,
      width: widths[index] ?? 72,
    })),
    rows,
    headerHeight,
  };
}

/**
 * Parses Mermaid source into a layout. Throws `MermaidParseError` for
 * unsupported diagram kinds or syntax — the caller shows the source.
 */
export function parseMermaid(source: string): MermaidLayout {
  const cleaned = stripComments(source).trim();
  if (cleaned.length === 0 || cleaned.length > MAX_SOURCE) {
    throw new MermaidParseError('empty or oversized diagram');
  }
  const lines = cleaned.split('\n');
  const header = (lines[0] ?? '').trim();
  const body = lines.slice(1).join('\n');
  const flowchart = /^(?:flowchart|graph)(?:\s+(TB|TD|BT|LR|RL))?\s*$/.exec(header);
  if (flowchart) {
    return parseFlowchart(body, flowchart[1] ?? 'TD');
  }
  if (/^sequenceDiagram\s*$/.test(header)) {
    return parseSequence(body);
  }
  throw new MermaidParseError(`unsupported diagram: ${header.slice(0, 40)}`);
}
