import {
  buildSpaceHtml,
  buildSpaceProtocol,
  parseSpaceBridgeMessage,
  parseSpaceRegistry,
  spaceSlugFromPath,
  titleFromHtml,
  upsertSpace,
  type SpaceRecord,
} from '../spaces';

const record = (id: string, updatedAt: number): SpaceRecord => ({
  id,
  slug: id,
  title: id,
  agentId: 'a1',
  agentName: 'Expert',
  sourcePath: `spaces/${id}.html`,
  updatedAt,
});

describe('spaces core', () => {
  it('recognizes space files under spaces/', () => {
    expect(spaceSlugFromPath('spaces/tracker.html')).toBe('tracker');
    expect(spaceSlugFromPath('/ws/spaces/My-Plan.htm')).toBe('my-plan');
    expect(spaceSlugFromPath('report.html')).toBeNull();
    expect(spaceSlugFromPath('spaces/nested/x.html')).toBeNull();
  });

  it('upserts by id, newest first, keeping other spaces', () => {
    const next = upsertSpace([record('a', 1), record('b', 2)], record('a', 3));
    expect(next.map(item => item.id)).toEqual(['a', 'b']);
  });

  it('parses registry defensively', () => {
    expect(parseSpaceRegistry('nope')).toEqual([]);
    expect(parseSpaceRegistry([record('a', 1), { id: 1 }, null])).toHaveLength(1);
  });

  it('bridge whitelist only allows state messages', () => {
    expect(parseSpaceBridgeMessage('{"type":"state.set","state":{"n":1}}')).toEqual({
      type: 'state.set',
      state: { n: 1 },
    });
    expect(parseSpaceBridgeMessage('{"type":"eval","code":"x"}')).toBeNull();
    expect(parseSpaceBridgeMessage('not json')).toBeNull();
  });

  it('wraps html with CSP, theme vars and bridge, no token', () => {
    const html = buildSpaceHtml(
      '<html><head><title>T</title></head><body>hi</body></html>',
      { bg: '#000', surface: '#111', text: '#fff', muted: '#888', accent: '#00f', border: '#222', dark: true },
      { count: 2 },
    );
    expect(html).toContain("default-src 'none'");
    expect(html).toContain('--octop-bg:#000');
    expect(html).toContain('window.octopSpace');
    expect(html).toContain('"count":2');
    expect(html.toLowerCase()).not.toContain('bearer');
    expect(titleFromHtml(html, 'fallback')).toBe('T');
  });

  it('protocol tells experts the workspace convention', () => {
    const protocol = buildSpaceProtocol();
    expect(protocol).toContain('spaces/<slug>.html');
    expect(protocol).toContain('octopSpace');
  });
});
