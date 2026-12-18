import {
  clampZoom,
  frameTouchToViewport,
  reconnectDelayMs,
  tapInputEvents,
  typingDiff,
  viewportForBox,
  zoomedTouchToViewport,
  isBrowserToolName,
  normalizeBrowserUrl,
  parseBrowserStreamMessage,
  pinchZoomAt,
  scrollInputEvent,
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

describe('viewportForBox', () => {
  it('fits a portrait phone without letterbox waste', () => {
    const viewport = viewportForBox({ width: 390, height: 700 });
    expect(viewport.height).toBe(1280);
    expect(viewport.width / viewport.height).toBeCloseTo(390 / 700, 1);
  });
  it('caps landscape at the long edge and floors tiny boxes', () => {
    expect(viewportForBox({ width: 1200, height: 600 })).toEqual({ width: 1280, height: 640 });
    expect(viewportForBox({ width: 0, height: 0 })).toEqual({ width: 1280, height: 800 });
  });
});

describe('zoom mapping', () => {
  const box = { width: 400, height: 800 };
  const viewport = { width: 720, height: 1280 };
  it('centre stays centre at any zoom', () => {
    expect(
      zoomedTouchToViewport({ x: 200, y: 400 }, box, viewport, { scale: 2, tx: 0, ty: 0 }),
    ).toEqual({ x: 360, y: 640 });
  });
  it('clamps scale and pan to the frame edges', () => {
    expect(clampZoom({ scale: 9, tx: 9999, ty: -9999 }, box)).toEqual({
      scale: 4,
      tx: 600,
      ty: -1200,
    });
    expect(clampZoom({ scale: 0.5, tx: 10, ty: 10 }, box).scale).toBe(1);
  });
});

describe('typingDiff', () => {
  it('appends, deletes and rewrites by common prefix', () => {
    expect(typingDiff('hel', 'hello')).toEqual({ backspaces: 0, text: 'lo' });
    expect(typingDiff('hello', 'hel')).toEqual({ backspaces: 2, text: '' });
    expect(typingDiff('abc', 'axc')).toEqual({ backspaces: 2, text: 'xc' });
    expect(typingDiff('', '')).toEqual({ backspaces: 0, text: '' });
  });
});

describe('reconnectDelayMs', () => {
  it('backs off exponentially with a cap', () => {
    expect(reconnectDelayMs(0)).toBe(800);
    expect(reconnectDelayMs(3)).toBe(6400);
    expect(reconnectDelayMs(20)).toBe(15000);
  });
});

describe('tapInputEvents', () => {
  it('is a press/release pair at the tapped point, like the dashboard', () => {
    expect(tapInputEvents({ x: 120, y: 340 })).toEqual([
      { type: 'mousedown', x: 120, y: 340, button: 'left', buttons: 1 },
      { type: 'mouseup', x: 120, y: 340, button: 'left', buttons: 0 },
    ]);
  });
});

describe('scrollInputEvent', () => {
  const box = { width: 400, height: 800 };
  const viewport = { width: 720, height: 1280 };
  it('refuses zero deltas (server would scroll up 50px)', () => {
    expect(scrollInputEvent({ x: 1, y: 2 }, { dx: 0, dy: 0 }, box, viewport)).toBeNull();
    expect(scrollInputEvent({ x: 1, y: 2 }, { dx: 0.1, dy: -0.1 }, box, viewport)).toBeNull();
  });
  it('inverts finger travel at the drawn scale', () => {
    expect(scrollInputEvent({ x: 360, y: 640 }, { dx: 0, dy: -100 }, box, viewport)).toEqual({
      type: 'scroll',
      x: 360,
      y: 640,
      deltaX: 0,
      deltaY: 180,
    });
  });
});

describe('pinchZoomAt', () => {
  it('keeps the anchored point under the fingers', () => {
    const box = { width: 400, height: 800 };
    const zoom = pinchZoomAt(
      { scale: 1, tx: 0, ty: 0 },
      { x: 100, y: 200 },
      { x: 100, y: 200 },
      2,
      box,
    );
    expect(zoom.scale).toBe(2);
    // Point (100,200) maps to itself: centre + tx + 2*(100-centre) = 100.
    expect(200 + zoom.tx + 2 * (100 - 200)).toBe(100);
    expect(400 + zoom.ty + 2 * (200 - 400)).toBe(200);
  });
});
