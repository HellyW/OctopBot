import {
  frameTouchToViewport,
  isBrowserToolName,
  normalizeBrowserUrl,
  parseBrowserStreamMessage,
} from '../browser-session';

describe('isBrowserToolName', () => {
  it('matches the harness browser tools, namespaced or not', () => {
    expect(isBrowserToolName('browser_use')).toBe(true);
    expect(isBrowserToolName('browser_control')).toBe(true);
    expect(isBrowserToolName('octop/browser_use')).toBe(true);
    expect(isBrowserToolName('browser_open')).toBe(false);
    expect(isBrowserToolName('write_file')).toBe(false);
    expect(isBrowserToolName(undefined)).toBe(false);
    expect(isBrowserToolName(null)).toBe(false);
  });
});

describe('parseBrowserStreamMessage', () => {
  it('parses frames, status, tabs, session updates and errors', () => {
    expect(parseBrowserStreamMessage('{"type":"frame","data":"abc"}')).toEqual({
      kind: 'frame',
      data: 'abc',
    });
    expect(parseBrowserStreamMessage('{"type":"status","status":"streaming"}')).toEqual({
      kind: 'status',
      status: 'streaming',
    });
    expect(
      parseBrowserStreamMessage(
        '{"type":"tabs","tabs":[{"id":3,"url":"https://a.example","title":"A","active":true}]}',
      ),
    ).toEqual({
      kind: 'tabs',
      tabs: [{ id: '3', url: 'https://a.example', title: 'A', active: true }],
    });
    expect(
      parseBrowserStreamMessage(
        '{"type":"session_update","session_id":"p1","state":"streaming","control_owner":"user","current_url":"https://a.example","conversation_id":"p1"}',
      ),
    ).toEqual({
      kind: 'session',
      session: {
        sessionId: 'p1',
        state: 'streaming',
        controlOwner: 'user',
        currentUrl: 'https://a.example',
        conversationId: 'p1',
      },
    });
    expect(parseBrowserStreamMessage('{"type":"error","message":"no chrome"}')).toEqual({
      kind: 'error',
      message: 'no chrome',
    });
  });

  it('defaults an unknown control owner to the agent and drops junk', () => {
    const parsed = parseBrowserStreamMessage(
      '{"type":"session_update","session_id":"p1","control_owner":"nobody"}',
    );
    expect(parsed?.kind).toBe('session');
    if (parsed?.kind === 'session') {
      expect(parsed.session.controlOwner).toBe('agent');
    }
    expect(parseBrowserStreamMessage('not json')).toBeNull();
    expect(parseBrowserStreamMessage('{"type":"frame"}')).toBeNull();
    expect(parseBrowserStreamMessage('{"type":"mystery"}')).toBeNull();
  });
});

describe('normalizeBrowserUrl', () => {
  it('keeps http(s), prefixes bare hosts, refuses the rest', () => {
    expect(normalizeBrowserUrl('https://example.com/a')).toBe('https://example.com/a');
    expect(normalizeBrowserUrl('HTTP://example.com')).toBe('HTTP://example.com');
    expect(normalizeBrowserUrl('example.com')).toBe('https://example.com');
    expect(normalizeBrowserUrl('  example.com/path ')).toBe('https://example.com/path');
    expect(normalizeBrowserUrl('')).toBeNull();
    expect(normalizeBrowserUrl('two words')).toBeNull();
    expect(normalizeBrowserUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeBrowserUrl('file:///etc/passwd')).toBeNull();
  });
});

describe('frameTouchToViewport', () => {
  const viewport = { width: 1280, height: 800 };

  it('maps a centre touch to the viewport centre', () => {
    expect(frameTouchToViewport({ x: 200, y: 250 }, { width: 400, height: 500 }, viewport)).toEqual(
      { x: 640, y: 400 },
    );
  });

  it('clamps letterbox touches to the page edge', () => {
    // 400x500 box, 1280x800 frame: drawn 400x250, bars of 125 top/bottom.
    expect(frameTouchToViewport({ x: 200, y: 10 }, { width: 400, height: 500 }, viewport)).toEqual({
      x: 640,
      y: 0,
    });
    expect(frameTouchToViewport({ x: 399, y: 499 }, { width: 400, height: 500 }, viewport)).toEqual(
      { x: 1277, y: 799 },
    );
  });

  it('refuses degenerate geometry', () => {
    expect(frameTouchToViewport({ x: 0, y: 0 }, { width: 0, height: 10 }, viewport)).toBeNull();
  });
});
