/**
 * Spaces: interactive single-file HTML pages an expert produces, rendered
 * in a sandboxed WebView with local state. Pure TypeScript.
 *
 * Dedicated workspace convention (expert side): the expert writes the page
 * to `spaces/<slug>.html` in its own workspace and delivers it with
 * send_file. The client keeps a dedicated space store — registry, HTML
 * cache and per-space state stored separately (see features/spaces-store)
 * — so an expert updating the HTML never loses the user's state.
 *
 * Sandbox contract: the page runs with no network (CSP default-src
 * 'none'), no token is ever injected, and the only bridge is state
 * read/write through window.octopSpace.
 */

export interface SpaceRecord {
  /** Stable id: agent + slug, so updates from the same expert replace. */
  id: string;
  slug: string;
  title: string;
  agentId: string;
  agentName: string;
  /** Workspace-relative source path, e.g. spaces/tracker.html. */
  sourcePath: string;
  updatedAt: number;
}

export const SPACE_STATE_MAX_BYTES = 256 * 1024;
export const SPACE_HTML_MAX_BYTES = 2 * 1024 * 1024;

/** A delivered file is a space when it lives under spaces/ as .html. */
export function spaceSlugFromPath(path: string): string | null {
  const normalized = path.replace(/\\/g, '/').replace(/^\.?\//, '');
  const match = /(?:^|\/)spaces\/([a-z0-9][a-z0-9-_]*)\.html?$/i.exec(normalized);
  return match ? match[1].toLowerCase() : null;
}

export function spaceId(agentId: string, slug: string): string {
  return `${agentId}\n${slug}`;
}

export function titleFromHtml(html: string, fallback: string): string {
  const match = /<title[^>]*>([^<]{1,80})<\/title>/i.exec(html);
  const title = match?.[1]?.trim();
  return title && title.length > 0 ? title : fallback;
}

/** Insert or replace a space; newest first. State lives elsewhere. */
export function upsertSpace(
  registry: readonly SpaceRecord[],
  record: SpaceRecord,
): SpaceRecord[] {
  return [record, ...registry.filter(item => item.id !== record.id)].sort(
    (a, b) => b.updatedAt - a.updatedAt,
  );
}

export function parseSpaceRegistry(raw: unknown): SpaceRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: SpaceRecord[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const r = item as Partial<SpaceRecord>;
    if (
      typeof r.id === 'string' &&
      typeof r.slug === 'string' &&
      typeof r.title === 'string' &&
      typeof r.agentId === 'string' &&
      typeof r.agentName === 'string' &&
      typeof r.sourcePath === 'string' &&
      typeof r.updatedAt === 'number'
    ) {
      out.push(r as SpaceRecord);
    }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export type SpaceBridgeMessage =
  | { type: 'state.set'; state: unknown }
  | { type: 'state.get' };

/** Whitelist parser for WebView bridge messages; anything else is dropped. */
export function parseSpaceBridgeMessage(raw: string): SpaceBridgeMessage | null {
  if (raw.length > SPACE_STATE_MAX_BYTES) return null;
  try {
    const parsed = JSON.parse(raw) as { type?: unknown; state?: unknown };
    if (parsed.type === 'state.get') return { type: 'state.get' };
    if (parsed.type === 'state.set' && 'state' in parsed) {
      return { type: 'state.set', state: parsed.state };
    }
    return null;
  } catch {
    return null;
  }
}

export interface SpaceThemeVars {
  bg: string;
  surface: string;
  text: string;
  muted: string;
  accent: string;
  border: string;
  dark: boolean;
}

const CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; " +
  "form-action 'none'; base-uri 'none'";

/**
 * Wrap expert HTML for the sandbox: CSP first, theme variables, then the
 * state bridge. The bridge exposes only getState/setState; initial state
 * is embedded so first paint already has it. No credentials, ever.
 */
export function buildSpaceHtml(
  html: string,
  theme: SpaceThemeVars,
  initialState: unknown,
): string {
  const vars =
    `:root{--octop-bg:${theme.bg};--octop-surface:${theme.surface};` +
    `--octop-text:${theme.text};--octop-muted:${theme.muted};` +
    `--octop-accent:${theme.accent};--octop-border:${theme.border};` +
    `color-scheme:${theme.dark ? 'dark' : 'light'}}` +
    `body{background:var(--octop-bg);color:var(--octop-text)}`;
  const stateJson = JSON.stringify(initialState ?? null).replace(/</g, '\\u003c');
  const bridge =
    `<script>window.octopSpace={_state:${stateJson},` +
    `getState:function(){return this._state},` +
    `setState:function(s){this._state=s;` +
    `if(window.ReactNativeWebView){window.ReactNativeWebView.postMessage(` +
    `JSON.stringify({type:'state.set',state:s}))}}};` +
    `document.addEventListener('octop-state',function(e){` +
    `window.octopSpace._state=e.detail;` +
    `if(window.onOctopState)window.onOctopState(e.detail)});</script>`;
  const head = `<meta http-equiv="Content-Security-Policy" content="${CSP}">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">` +
    `<style>${vars}</style>${bridge}`;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, match => `${match}${head}`);
  }
  return `<!DOCTYPE html><html><head>${head}</head><body>${html}</body></html>`;
}

/** Protocol text attached to forwarded main-chat messages. */
export function buildSpaceProtocol(): string {
  return [
    '[Spaces] When the user asks for a tracker, planner, dashboard, calculator,',
    'or any interactive page, build a Space: write ONE self-contained HTML file',
    'to `spaces/<slug>.html` in your workspace (slug: lowercase letters/digits/-)',
    'and deliver it with send_file. Rules: no external resources or network',
    'requests (everything inline, images as data: URIs); use CSS variables',
    '--octop-bg/--octop-surface/--octop-text/--octop-muted/--octop-accent/',
    '--octop-border so it follows light/dark theme; persist user data only via',
    'window.octopSpace.getState()/setState(state) (JSON), never localStorage;',
    'set a clear <title>. Updating the same slug replaces the page and keeps',
    'the user state. Mention the space by title after delivering it.',
  ].join('\n');
}
