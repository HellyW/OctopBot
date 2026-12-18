import { MermaidParseError, parseMermaid } from '../mermaid-diagram';

describe('parseMermaid flowchart', () => {
  it('lays out a top-down flowchart in layers', () => {
    const layout = parseMermaid(
      [
        'flowchart TD',
        '  A[Start] --> B{Ready?}',
        '  B -->|yes| C[Go]',
        '  B -->|no| D[Wait]',
      ].join('\n'),
    );
    expect(layout.kind).toBe('flowchart');
    if (layout.kind !== 'flowchart') return;
    expect(layout.nodes.map(node => node.label)).toEqual(
      expect.arrayContaining(['Start', 'Ready?', 'Go', 'Wait']),
    );
    const byLabel = new Map(layout.nodes.map(node => [node.label, node]));
    expect(byLabel.get('Ready?')?.shape).toBe('diamond');
    expect(byLabel.get('Start')?.y).toBeLessThan(byLabel.get('Ready?')?.y ?? 0);
    expect(byLabel.get('Go')?.y).toBe(byLabel.get('Wait')?.y);
    const yes = layout.edges.find(edge => edge.label === 'yes');
    expect(yes?.arrow).toBe(true);
    expect(layout.width).toBeGreaterThan(0);
    expect(layout.height).toBeGreaterThan(0);
  });

  it('supports graph LR, chains, dashed and thick edges', () => {
    const layout = parseMermaid('graph LR\n  A((Begin)) -.-> B(Round) ==> C[[Sub]] --> D');
    expect(layout.kind).toBe('flowchart');
    if (layout.kind !== 'flowchart') return;
    expect(layout.nodes).toHaveLength(4);
    expect(layout.nodes[0]?.shape).toBe('circle');
    expect(layout.edges[0]?.dashed).toBe(true);
    expect(layout.edges[1]?.thick).toBe(true);
    // Left-to-right: x grows along the chain.
    const xs = layout.nodes.map(node => node.x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
  });

  it('supports -- label --> edges and & fan-out', () => {
    const layout = parseMermaid('flowchart TD\n  A & B -- both --> C');
    if (layout.kind !== 'flowchart') throw new Error('kind');
    expect(layout.edges).toHaveLength(2);
    expect(layout.edges[0]?.label).toBe('both');
  });

  it('ignores styling directives and flattens subgraphs', () => {
    const layout = parseMermaid(
      [
        'flowchart TD',
        '  subgraph Group',
        '    A --> B',
        '  end',
        '  classDef hot fill:#f00',
        '  class A hot',
        '  B:::hot --> C',
      ].join('\n'),
    );
    if (layout.kind !== 'flowchart') throw new Error('kind');
    expect(layout.nodes.map(node => node.id).sort()).toEqual(['A', 'B', 'C']);
  });

  it('survives cycles', () => {
    const layout = parseMermaid('flowchart TD\n  A --> B\n  B --> A\n  B --> C');
    if (layout.kind !== 'flowchart') throw new Error('kind');
    expect(layout.nodes).toHaveLength(3);
    expect(layout.edges).toHaveLength(3);
  });

  it('keeps CJK labels and quoted labels intact', () => {
    const layout = parseMermaid('flowchart TD\n  A["开始 处理"] --> B[结束]');
    if (layout.kind !== 'flowchart') throw new Error('kind');
    expect(layout.nodes[0]?.label).toBe('开始 处理');
    expect(layout.nodes[1]?.label).toBe('结束');
  });
});

describe('parseMermaid sequence', () => {
  it('lays out participants and messages', () => {
    const layout = parseMermaid(
      [
        'sequenceDiagram',
        '  participant U as User',
        '  participant S as Server',
        '  U->>S: Login',
        '  S-->>U: Token',
        '  Note over U: stored',
      ].join('\n'),
    );
    expect(layout.kind).toBe('sequence');
    if (layout.kind !== 'sequence') return;
    expect(layout.participants.map(p => p.label)).toEqual(['User', 'Server']);
    expect(layout.rows).toHaveLength(3);
    expect(layout.rows[0]?.label).toBe('Login');
    expect(layout.rows[1]?.dashed).toBe(true);
    expect(layout.rows[2]?.kind).toBe('note');
    expect(layout.rows[0]?.y).toBeLessThan(layout.rows[1]?.y ?? 0);
  });

  it('renders alt blocks as dividers', () => {
    const layout = parseMermaid('sequenceDiagram\n  A->>B: hi\n  alt ok\n  B-->>A: yes\n  end');
    if (layout.kind !== 'sequence') throw new Error('kind');
    expect(layout.rows.some(row => row.kind === 'divider')).toBe(true);
  });
});

describe('parseMermaid fallback cases', () => {
  it('throws for unsupported diagram kinds', () => {
    expect(() => parseMermaid('pie title Pets\n  "Dogs" : 40')).toThrow(MermaidParseError);
    expect(() => parseMermaid('gantt\n  title Plan')).toThrow(MermaidParseError);
    expect(() => parseMermaid('classDiagram\n  class A')).toThrow(MermaidParseError);
  });

  it('throws for malformed flowcharts', () => {
    expect(() => parseMermaid('flowchart TD\n  A -->')).toThrow(MermaidParseError);
    expect(() => parseMermaid('')).toThrow(MermaidParseError);
  });
});
