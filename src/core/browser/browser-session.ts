/**
 * The agent browser, as the phone sees it.
 *
 * The Octop server drives a real Chromium over CDP (octop-browser) with one
 * persistent profile per user, and exposes it to clients as a screencast
 * WebSocket (`/api/browser-stream/ws`, ~12 fps JPEG frames) plus a small
 * REST surface (env status, harness sessions, control handoff). The web
 * dashboard's Workbench and in-chat browser panel speak exactly this
 * protocol; this module is the pure-TypeScript half of the same client so
 * the phone can watch — and, after a handoff, drive — the very session the
 * agent is using. No react-native imports: frames, tabs and input events
 * are plain data here, rendering lives in the feature screen.
 */

/** Harness tool names that mean "the agent is driving the browser". */
export const BROWSER_TOOL_NAMES = ['browser_use', 'browser_control'] as const;

/**
 * True for a browser tool call. Names may arrive namespaced (`ns/browser_use`)
 * from MCP-style harnesses, so only the final segment is compared.
 */
export function isBrowserToolName(name: string | undefined | null): boolean {
  if (!name) {
    return false;
  }
  const base = name.trim().split('/').pop()?.toLowerCase() ?? '';
  return (BROWSER_TOOL_NAMES as readonly string[]).includes(base);
}

export type BrowserControlOwner = 'agent' | 'user';

export interface BrowserTab {
  id: string;
  url: string;
  title: string;
  active: boolean;
}

export interface BrowserSessionInfo {
  sessionId: string;
  state: string;
  controlOwner: BrowserControlOwner;
  currentUrl: string;
  conversationId: string;
}

export type BrowserStreamMessage =
  | { kind: 'frame'; data: string }
  | { kind: 'status'; status: string }
  | { kind: 'tabs'; tabs: BrowserTab[] }
  | { kind: 'session'; session: BrowserSessionInfo }
  | { kind: 'error'; message: string };

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Parse one screencast frame; unknown or malformed frames are dropped. */
export function parseBrowserStreamMessage(raw: string): BrowserStreamMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const msg = asRecord(parsed);
  if (!msg) {
    return null;
  }
  switch (msg.type) {
    case 'frame': {
      const data = asString(msg.data);
      return data ? { kind: 'frame', data } : null;
    }
    case 'status': {
      const status = asString(msg.status);
      return status ? { kind: 'status', status } : null;
    }
    case 'tabs': {
      const list = Array.isArray(msg.tabs) ? msg.tabs : [];
      const tabs: BrowserTab[] = [];
      for (const entry of list) {
        const tab = asRecord(entry);
        if (!tab || tab.id === undefined || tab.id === null) {
          continue;
        }
        tabs.push({
          id: String(tab.id),
          url: asString(tab.url),
          title: asString(tab.title),
          active: tab.active === true,
        });
      }
      return { kind: 'tabs', tabs };
    }
    case 'session_update':
      return {
        kind: 'session',
        session: {
          sessionId: asString(msg.session_id),
          state: asString(msg.state),
          controlOwner: msg.control_owner === 'user' ? 'user' : 'agent',
          currentUrl: asString(msg.current_url),
          conversationId: asString(msg.conversation_id),
        },
      };
    case 'error':
      return { kind: 'error', message: asString(msg.message) || 'browser stream error' };
    default:
      return null;
  }
}

/**
 * Address-bar text → navigable URL, mirroring the server's normalizer:
 * a bare host gains `https://`, an explicit http(s) scheme is kept as-is.
 * Anything else (empty, another scheme) is refused rather than guessed.
 */
export function normalizeBrowserUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return null;
  }
  return `https://${trimmed}`;
}

/**
 * Map a touch on the rendered frame back to remote viewport coordinates.
 * The frame is letterboxed (`contain`) inside its box, so touches on the
 * bars clamp to the nearest edge instead of landing outside the page.
 */
export function frameTouchToViewport(
  touch: { x: number; y: number },
  box: { width: number; height: number },
  viewport: { width: number; height: number },
): { x: number; y: number } | null {
  if (box.width <= 0 || box.height <= 0 || viewport.width <= 0 || viewport.height <= 0) {
    return null;
  }
  const scale = Math.min(box.width / viewport.width, box.height / viewport.height);
  const drawnWidth = viewport.width * scale;
  const drawnHeight = viewport.height * scale;
  const offsetX = (box.width - drawnWidth) / 2;
  const offsetY = (box.height - drawnHeight) / 2;
  const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);
  return {
    x: Math.round(clamp((touch.x - offsetX) / scale, viewport.width - 1)),
    y: Math.round(clamp((touch.y - offsetY) / scale, viewport.height - 1)),
  };
}

/** Client → server input events the stream socket accepts. */
export type BrowserInputEvent =
  | { type: 'navigate'; url: string }
  | { type: 'goback' }
  | { type: 'goforward' }
  | { type: 'reload' }
  | { type: 'click'; x: number; y: number }
  | { type: 'mousedown'; x: number; y: number; button: 'left'; buttons: 1 }
  | { type: 'mousemove'; x: number; y: number; button: 'left'; buttons: 1 }
  | { type: 'mouseup'; x: number; y: number; button: 'left'; buttons: 0 }
  | { type: 'scroll'; x: number; y: number; deltaX: number; deltaY: number }
  | { type: 'type'; text: string }
  | { type: 'keydown'; key: string }
  | { type: 'tab_switch'; tab_id: string }
  | { type: 'tab_close'; tab_id: string }
  | { type: 'tab_new' }
  | { type: 'resize'; width: number; height: number };

/**
 * Remote viewport fitted to the on-screen box: same aspect (no letterbox
 * bars wasting half a portrait phone), long edge capped so frames stay
 * light, short edge floored so pages keep a usable layout width.
 */
export function viewportForBox(box: { width: number; height: number }): {
  width: number;
  height: number;
} {
  if (box.width <= 0 || box.height <= 0) {
    return { width: 1280, height: 800 };
  }
  const aspect = box.width / box.height;
  const longEdge = 1280;
  let width = aspect >= 1 ? longEdge : Math.round(longEdge * aspect);
  let height = aspect >= 1 ? Math.round(longEdge / aspect) : longEdge;
  width = Math.max(360, width);
  height = Math.max(360, height);
  const even = (value: number) => value - (value % 2);
  return { width: even(width), height: even(height) };
}

/** Pinch-zoom transform applied to the frame inside its box. */
export interface FrameZoom {
  scale: number;
  /** Translation of the frame centre, in box points. */
  tx: number;
  ty: number;
}

export const IDENTITY_ZOOM: FrameZoom = { scale: 1, tx: 0, ty: 0 };

export function clampZoom(zoom: FrameZoom, box: { width: number; height: number }): FrameZoom {
  const scale = Math.min(4, Math.max(1, zoom.scale));
  const maxTx = (box.width * (scale - 1)) / 2;
  const maxTy = (box.height * (scale - 1)) / 2;
  const clamp = (value: number, max: number) => Math.min(max, Math.max(-max, value));
  return { scale, tx: clamp(zoom.tx, maxTx), ty: clamp(zoom.ty, maxTy) };
}

/** Touch → viewport under a pinch-zoom transform (inverse of the render). */
export function zoomedTouchToViewport(
  touch: { x: number; y: number },
  box: { width: number; height: number },
  viewport: { width: number; height: number },
  zoom: FrameZoom,
): { x: number; y: number } | null {
  if (zoom.scale <= 1) {
    return frameTouchToViewport(touch, box, viewport);
  }
  const unzoomed = {
    x: (touch.x - box.width / 2 - zoom.tx) / zoom.scale + box.width / 2,
    y: (touch.y - box.height / 2 - zoom.ty) / zoom.scale + box.height / 2,
  };
  return frameTouchToViewport(unzoomed, box, viewport);
}

/**
 * Live-typing diff: what to delete and insert so the remote field follows
 * the local one keystroke by keystroke (IME composition included, since
 * only the committed string is compared).
 */
export function typingDiff(previous: string, next: string): { backspaces: number; text: string } {
  let prefix = 0;
  const limit = Math.min(previous.length, next.length);
  while (prefix < limit && previous[prefix] === next[prefix]) {
    prefix += 1;
  }
  return { backspaces: previous.length - prefix, text: next.slice(prefix) };
}

/**
 * A tap as the dashboard sends it: a real press + release pair over CDP
 * mouse events. The stream's `click` verb routes through the harness
 * session's click helper instead, which is not the path the web Workbench
 * exercises — press/release is the proven one, and it also focuses fields
 * so live typing lands.
 */
export function tapInputEvents(point: { x: number; y: number }): BrowserInputEvent[] {
  return [
    { type: 'mousedown', ...point, button: 'left', buttons: 1 },
    { type: 'mouseup', ...point, button: 'left', buttons: 0 },
  ];
}

/** Reconnect backoff: quick first retry, then easing off, capped. */
export function reconnectDelayMs(attempt: number): number {
  return Math.min(15000, 800 * 2 ** Math.max(0, attempt));
}

/**
 * Scroll event from accumulated finger travel, or null when the rounded
 * deltas are both zero — the server treats a zero-delta scroll as a legacy
 * "scroll up 50px" command, so a still finger must send nothing.
 * Deltas use the drawn (letterboxed) scale so both axes match the tap map.
 */
export function scrollInputEvent(
  point: { x: number; y: number },
  pending: { dx: number; dy: number },
  box: { width: number; height: number },
  viewport: { width: number; height: number },
): BrowserInputEvent | null {
  if (box.width <= 0 || box.height <= 0 || viewport.width <= 0 || viewport.height <= 0) {
    return null;
  }
  const drawnScale = Math.min(box.width / viewport.width, box.height / viewport.height);
  const deltaX = Math.round(-pending.dx / drawnScale) + 0;
  const deltaY = Math.round(-pending.dy / drawnScale) + 0;
  if (deltaX === 0 && deltaY === 0) {
    return null;
  }
  return { type: 'scroll', ...point, deltaX, deltaY };
}

/**
 * Pinch zoom anchored at the fingers: the page point under the starting
 * centre stays under the current centre as scale and centre move.
 */
export function pinchZoomAt(
  start: FrameZoom,
  startCentre: { x: number; y: number },
  centre: { x: number; y: number },
  scaleRatio: number,
  box: { width: number; height: number },
): FrameZoom {
  const scale = start.scale * scaleRatio;
  const ratio = scale / start.scale;
  return clampZoom(
    {
      scale,
      tx: centre.x - box.width / 2 - ratio * (startCentre.x - box.width / 2 - start.tx),
      ty: centre.y - box.height / 2 - ratio * (startCentre.y - box.height / 2 - start.ty),
    },
    box,
  );
}
