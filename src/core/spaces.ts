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

import {
  buildSpaceRuntimeSpec,
  SPACE_RUNTIME_CSS,
  SPACE_RUNTIME_JS,
} from '@/core/space-runtime';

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
  /** Validation issue codes from validateSpaceHtml at registration time. */
  issues?: SpaceIssueCode[];
  /** Conversation the space was delivered in, for jumping back to it. */
  threadId?: string;
  /**
   * Lifecycle: a space is registered the moment its creation task is
   * dispatched ('creating'), becomes usable on delivery ('ready',
   * the default for delivered records), or 'failed' when the task
   * ended without a delivery — retryable from the space list.
   */
  status?: 'creating' | 'ready' | 'failed';
  /** Original creation request, kept on placeholders for retry. */
  requestText?: string;
  /** User pinned it to the top of the space list. */
  pinned?: boolean;
  /** Last time the user opened it; drives recent-first ordering. */
  lastOpenedAt?: number;
}

export const SPACE_STATE_MAX_BYTES = 256 * 1024;
export const SPACE_HTML_MAX_BYTES = 2 * 1024 * 1024;
/** Recommended ceiling; above it the page is flagged, not rejected. */
export const SPACE_HTML_WARN_BYTES = 512 * 1024;

export type SpaceIssueCode =
  | 'too-large'
  | 'large'
  | 'empty'
  | 'no-title'
  | 'no-gui'
  | 'placeholder'
  | 'external-resource'
  | 'network-api'
  | 'web-storage'
  | 'no-theme-vars'
  | 'no-state-bridge'
  | 'no-viewport'
  | 'no-design-system'
  | 'hardcoded-colors'
  | 'inline-style-heavy'
  | 'blocking-dialog'
  | 'web-page-structure';

export interface SpaceIssue {
  code: SpaceIssueCode;
  /** error = breaks the space contract; warning = works but substandard. */
  severity: 'error' | 'warning';
}

const PLACEHOLDER_RE =
  /lorem ipsum|coming soon|under construction|敬请期待|建设中|占位|待补充|\bTODO\b|\bFIXME\b/i;
const GUI_RE =
  /<(button|input|select|textarea|details|canvas|svg|table|ul|ol)\b|onclick\s*=|addEventListener\s*\(/i;
const EXTERNAL_RE =
  /(?:src|href)\s*=\s*["'](?:https?:)?\/\//i;
const CSS_EXTERNAL_RE = /url\(\s*["']?(?:https?:)?\/\//i;
const NETWORK_RE = /\bfetch\s*\(|XMLHttpRequest|new\s+WebSocket|EventSource|sendBeacon/;
const WEB_STORAGE_RE = /localStorage|sessionStorage|indexedDB|document\.cookie/;

/**
 * Validate expert-produced space HTML against the space contract. The
 * client registers flagged pages anyway (with a repair path) instead of
 * silently dropping them; only oversize pages are refused outright.
 * A space MUST be a complete GUI — plain text or a placeholder page is
 * an error, not a space.
 */
export function validateSpaceHtml(html: string): SpaceIssue[] {
  const issues: SpaceIssue[] = [];
  const push = (code: SpaceIssueCode, severity: SpaceIssue['severity']) =>
    issues.push({ code, severity });
  if (html.length > SPACE_HTML_MAX_BYTES) push('too-large', 'error');
  else if (html.length > SPACE_HTML_WARN_BYTES) push('large', 'warning');
  const body = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html)?.[1] ?? html;
  const visibleText = body
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '')
    .trim();
  if (html.trim().length < 200 || visibleText.length === 0) push('empty', 'error');
  if (!/<title[^>]*>[^<]{1,80}<\/title>/i.test(html)) push('no-title', 'warning');
  if (!GUI_RE.test(html)) push('no-gui', 'error');
  if (PLACEHOLDER_RE.test(visibleText)) push('placeholder', 'error');
  if (EXTERNAL_RE.test(html) || CSS_EXTERNAL_RE.test(html) || /@import\b/i.test(html)) {
    push('external-resource', 'error');
  }
  if (NETWORK_RE.test(html)) push('network-api', 'error');
  if (WEB_STORAGE_RE.test(html)) push('web-storage', 'error');
  if (!html.includes('--octop-')) push('no-theme-vars', 'warning');
  if (!html.includes('octopSpace')) push('no-state-bridge', 'warning');
  if (!/name\s*=\s*["']viewport["']/i.test(html)) push('no-viewport', 'warning');
  // Quality gate (alpha.79): spaces must use the injected design system
  // instead of free-form CSS — that is what makes quality consistent
  // regardless of which model wrote the page.
  if (!/class\s*=\s*["'][^"']*octop-/.test(html)) push('no-design-system', 'warning');
  const hexColors = html.match(/#[0-9a-f]{3,8}\b/gi) ?? [];
  if (hexColors.length > 4) push('hardcoded-colors', 'warning');
  const inlineStyles = html.match(/\sstyle\s*=/gi) ?? [];
  if (inlineStyles.length > 8) push('inline-style-heavy', 'warning');
  // Runtime base (alpha.80): feedback goes through octop.showToast /
  // showModal, never blocking browser dialogs.
  if (/\b(?:alert|confirm|prompt)\s*\(/.test(html)) push('blocking-dialog', 'warning');
  // Native structure (alpha.82): a space is a mini-program-like app,
  // not a web page — it needs the runtime page stack or a tab bar.
  if (!html.includes('data-octop-page') && !html.includes('octop-tabbar')) {
    push('web-page-structure', 'warning');
  }
  return issues;
}

export function spaceHasErrors(issues: readonly SpaceIssue[] | undefined): boolean {
  return (issues ?? []).some(issue => issue.severity === 'error');
}

const ERROR_CODES: ReadonlySet<SpaceIssueCode> = new Set([
  'too-large',
  'empty',
  'no-gui',
  'placeholder',
  'external-resource',
  'network-api',
  'web-storage',
]);

export function spaceIssueSeverity(code: SpaceIssueCode): SpaceIssue['severity'] {
  return ERROR_CODES.has(code) ? 'error' : 'warning';
}

/** Repair instructions the user can send back to the expert verbatim. */
export function buildSpaceRepairPrompt(
  record: Pick<SpaceRecord, 'title' | 'sourcePath'>,
  issues: readonly SpaceIssue[],
): string {
  const lines = issues.map(issue => `- ${SPACE_ISSUE_GUIDANCE[issue.code]}`);
  return [
    `空间「${record.title}」（${record.sourcePath}）不符合空间规范，请按下面逐项修复后，用同一 slug 重新交付 send_file，保留已有功能与状态结构：`,
    ...lines,
    '修复后自检：完整 GUI 界面、无外链无网络、状态走 window.octopSpace、主题变量、空/错误状态齐全。',
    '',
    buildSpaceProtocol(),
  ].join('\n');
}

/**
 * Context handed back to the owning expert on the next forwarded
 * message: which spaces it owns and what the user did in them (bounded
 * state JSON). This is what makes spaces part of the conversation
 * instead of an isolated module — the expert can react to check-ins,
 * totals and edits the user made in the page.
 */
export function buildSpaceContextForExpert(
  agentId: string,
  registry: readonly SpaceRecord[],
  states: ReadonlyMap<string, unknown>,
): string {
  const owned = registry.filter(record => record.agentId === agentId).slice(0, 5);
  if (owned.length === 0) return '';
  const lines = owned.map(record => {
    const state = states.get(record.id);
    let summary = '（暂无用户数据）';
    if (state !== undefined && state !== null) {
      try {
        const json = JSON.stringify(state);
        summary = json.length > 600 ? `${json.slice(0, 600)}…` : json;
      } catch {
        summary = '（状态不可读）';
      }
    }
    return `- 「${record.title}」(${record.sourcePath}) 当前状态：${summary}`;
  });
  return [
    '[你拥有的空间] 以下是你之前交付、用户正在使用的空间及最新状态。',
    '用户消息涉及这些空间时，结合状态回答；要改版就更新同 slug 重新交付，状态会保留。',
    ...lines,
  ].join('\n');
}

export const SPACE_ISSUE_GUIDANCE: Record<SpaceIssueCode, string> = {
  'too-large': '页面超过 2MB 上限：压缩内联资源，图片改小尺寸 data URI 或用 CSS/SVG 绘制。',
  large: '页面偏大（>512KB）：精简内联资源，保证打开速度。',
  empty: '页面几乎为空：补齐完整界面内容。',
  'no-title': '缺少 <title>：加上清晰标题。',
  'no-gui': '没有 GUI 界面：必须是完整交互界面（标题区、内容区、控件），不能是纯文本。',
  placeholder: '含占位文案：换成真实功能与内容，不许 TODO/敬请期待。',
  'external-resource': '引用了外部资源：全部内联，图片用 data URI，禁止 http(s) 外链。',
  'network-api': '用了网络 API：空间无网络，数据只走状态桥。',
  'web-storage': '用了 localStorage 等 Web 存储：状态只走 window.octopSpace.getState/setState。',
  'no-theme-vars': '未用主题变量：颜色走 --octop-* 变量跟随深浅色。',
  'no-state-bridge': '未接状态桥：用户数据用 window.octopSpace 持久化，刷新不丢。',
  'no-viewport': '缺少 viewport：按移动端宽度布局。',
  'no-design-system': '未用设计系统：改用注入的 octop-* 组件类（octop-page/card/btn/input/stat/empty 等），不要自由写 CSS。',
  'hardcoded-colors': '写死颜色过多：颜色只用 --octop-* 变量，深浅色自动跟随。',
  'inline-style-heavy': '内联样式过多：样式收进 <style> 并优先用 octop-* 组件类。',
  'blocking-dialog': '用了 alert/confirm：改用底座 octop.showToast / octop.showModal。',
  'web-page-structure': '还是网页结构：改成小程序式多页面（data-octop-page 页面栈 + 列表→详情跳转，必要时 octop-tabbar 底栏），不要单页长滚动网页。',
};

/**
 * A delivered file is a space when it lives under spaces/ as .html.
 * Accepts every spelling delivery produces: workspace-relative
 * (`spaces/x.html`), host-absolute (`/ws/spaces/x.html`), the chat-file
 * key form (`path:spaces/x.html` — the alpha.43 discovery bug: the
 * `path:` prefix broke the old regex, so no delivered space ever
 * registered), and download/preview URLs carrying the path in a
 * `path=`/`source=` query parameter (percent-encoded).
 */
export function spaceSlugFromPath(path: string): string | null {
  let value = path.trim();
  const query = value.split('?')[1];
  if (query) {
    const params = new URLSearchParams(query);
    value = params.get('path') ?? params.get('source') ?? value;
  }
  value = value.replace(/^(?:path|url):/i, '');
  try {
    value = decodeURIComponent(value);
  } catch {
    // A malformed escape still gets the plain-text match below.
  }
  const normalized = value.replace(/\\/g, '/').replace(/^\.?\//, '');
  const match = /(?:^|\/)spaces\/(?:[^/]+\/)*([a-z0-9][a-z0-9-_]*)\.html?$/i.exec(normalized);
  return match ? match[1].toLowerCase() : null;
}

/** Slug from any of a delivered file's spellings (key, name, URL). */
export function spaceSlugFromDeliveredFile(file: {
  key: string;
  name: string;
  url?: string;
}): string | null {
  return (
    spaceSlugFromPath(file.key) ??
    (file.url ? spaceSlugFromPath(file.url) : null) ??
    spaceSlugFromPath(file.name)
  );
}

/** Slugify an HTML filename for spaces delivered outside spaces/. */
export function slugifySpaceName(name: string): string | null {
  const stem = name.replace(/\.html?$/i, '').toLowerCase();
  const slug = stem.replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '');
  return /^[a-z0-9][a-z0-9-_]*$/.test(slug) ? slug : null;
}

/**
 * Content marker: the page was built as a space (state bridge or theme
 * variables), wherever the expert happened to write it. Lets discovery
 * register a space the expert delivered outside spaces/ instead of
 * silently dropping it.
 */
export function isSpaceHtmlContent(html: string): boolean {
  return html.includes('octopSpace') || html.includes('--octop-');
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
      const threadId = typeof r.threadId === 'string' ? r.threadId : undefined;
      const status =
        r.status === 'creating' || r.status === 'failed' || r.status === 'ready'
          ? r.status
          : undefined;
      const requestText = typeof r.requestText === 'string' ? r.requestText : undefined;
      const pinned = r.pinned === true ? true : undefined;
      const lastOpenedAt = typeof r.lastOpenedAt === 'number' ? r.lastOpenedAt : undefined;
      const issues = Array.isArray(r.issues)
        ? r.issues.filter(
            (code): code is SpaceIssueCode =>
              typeof code === 'string' && code in SPACE_ISSUE_GUIDANCE,
          )
        : undefined;
      out.push({ ...(r as SpaceRecord), issues, threadId, status, requestText, pinned, lastOpenedAt });
    }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export type SpaceBridgeMessage =
  | { type: 'state.set'; state: unknown }
  | { type: 'state.get' }
  | { type: 'ready' }
  | { type: 'error'; message: string }
  | { type: 'device.request'; id: string; tool: string; input: unknown }
  | { type: 'nav.state'; depth: number; page: string; title: string }
  | { type: 'ui.haptic'; kind: 'selection' | 'impact' | 'success' | 'warning' | 'error' };

/**
 * Connected-app tools a space may request. Read-only only, and every
 * request still goes through the user's approval card — a space page
 * is expert-generated code, never silently trusted with device data.
 */
export const SPACE_DEVICE_READ_TOOLS: ReadonlySet<string> = new Set([
  'calendar.list',
  'contacts.search',
  'reminders.list',
  'location.current',
  'health.summary',
  'photos.list',
  'clipboard.read',
  'sms.read',
]);

/** Whitelist parser for WebView bridge messages; anything else is dropped. */
export function parseSpaceBridgeMessage(raw: string): SpaceBridgeMessage | null {
  if (raw.length > SPACE_STATE_MAX_BYTES) return null;
  try {
    const parsed = JSON.parse(raw) as {
      type?: unknown;
      state?: unknown;
      message?: unknown;
    };
    if (parsed.type === 'state.get') return { type: 'state.get' };
    if (parsed.type === 'ready') return { type: 'ready' };
    if (parsed.type === 'error' && typeof parsed.message === 'string') {
      return { type: 'error', message: parsed.message.slice(0, 300) };
    }
    if (
      parsed.type === 'device.request' &&
      typeof (parsed as { id?: unknown }).id === 'string' &&
      typeof (parsed as { tool?: unknown }).tool === 'string' &&
      SPACE_DEVICE_READ_TOOLS.has((parsed as { tool: string }).tool)
    ) {
      const request = parsed as { id: string; tool: string; input?: unknown };
      return {
        type: 'device.request',
        id: request.id.slice(0, 64),
        tool: request.tool,
        input: request.input ?? {},
      };
    }
    if (parsed.type === 'nav.state') {
      const nav = parsed as { depth?: unknown; page?: unknown; title?: unknown };
      return {
        type: 'nav.state',
        depth: typeof nav.depth === 'number' ? Math.min(20, Math.max(1, nav.depth)) : 1,
        page: typeof nav.page === 'string' ? nav.page.slice(0, 64) : '',
        title: typeof nav.title === 'string' ? nav.title.slice(0, 80) : '',
      };
    }
    if (parsed.type === 'ui.haptic') {
      const kind = (parsed as { kind?: unknown }).kind;
      return {
        type: 'ui.haptic',
        kind:
          kind === 'impact' || kind === 'success' || kind === 'warning' || kind === 'error'
            ? kind
            : 'selection',
      };
    }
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
  /** System font scale, clamped so layouts survive large Dynamic Type. */
  fontScale?: number;
}


/** Injected design system (alpha.79): one token/component set for every
 * space, so quality does not depend on the generating model. Experts
 * compose with octop-* classes; free-form CSS is the exception. */
export const SPACE_DESIGN_CSS =
  ':root{--octop-space-1:4px;--octop-space-2:8px;--octop-space-3:12px;' +
  '--octop-space-4:16px;--octop-space-5:20px;--octop-space-6:24px;' +
  '--octop-radius-s:10px;--octop-radius-m:14px;--octop-radius-l:20px;' +
  '--octop-shadow:0 1px 2px rgba(0,0,0,.06),0 8px 24px rgba(0,0,0,.06)}' +
  '.octop-page{max-width:720px;margin:0 auto;padding:var(--octop-space-5) var(--octop-space-4) calc(var(--octop-space-6) + env(safe-area-inset-bottom));display:flex;flex-direction:column;gap:var(--octop-space-4)}' +
  '.octop-header{display:flex;flex-direction:column;gap:var(--octop-space-1);padding-top:var(--octop-space-2)}' +
  '.octop-eyebrow{font-size:12px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--octop-accent)}' +
  '.octop-title{font-size:28px;line-height:1.15;font-weight:700;letter-spacing:-.02em;margin:0}' +
  '.octop-subtitle{font-size:15px;line-height:1.5;color:var(--octop-muted);margin:0}' +
  '.octop-card{background:var(--octop-surface);border:1px solid var(--octop-border);border-radius:var(--octop-radius-l);padding:var(--octop-space-4);box-shadow:var(--octop-shadow);display:flex;flex-direction:column;gap:var(--octop-space-3)}' +
  '.octop-section-title{font-size:17px;font-weight:600;margin:0}' +
  '.octop-muted{color:var(--octop-muted);font-size:14px;line-height:1.5}' +
  '.octop-row{display:flex;align-items:center;gap:var(--octop-space-3)}' +
  '.octop-spacer{flex:1}' +
  '.octop-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:var(--octop-space-3)}' +
  '.octop-stat{background:var(--octop-surface);border:1px solid var(--octop-border);border-radius:var(--octop-radius-m);padding:var(--octop-space-4);display:flex;flex-direction:column;gap:2px}' +
  '.octop-stat-value{font-size:26px;font-weight:700;letter-spacing:-.02em;font-variant-numeric:tabular-nums}' +
  '.octop-stat-label{font-size:13px;color:var(--octop-muted)}' +
  '.octop-btn{appearance:none;border:0;border-radius:999px;min-height:48px;padding:0 var(--octop-space-5);font-size:16px;font-weight:600;background:var(--octop-accent);color:#fff;cursor:pointer;transition:transform .12s ease,opacity .12s ease}' +
  '.octop-btn:active{transform:scale(.98);opacity:.9}' +
  '.octop-btn:disabled{opacity:.45;cursor:default}' +
  '.octop-btn-ghost{background:transparent;color:var(--octop-accent);border:1px solid var(--octop-border)}' +
  '.octop-input,.octop-select,.octop-textarea{width:100%;min-height:48px;border:1px solid var(--octop-border);border-radius:var(--octop-radius-m);background:var(--octop-surface);padding:0 var(--octop-space-4);font-size:16px;outline:none}' +
  '.octop-input:focus,.octop-select:focus,.octop-textarea:focus{border-color:var(--octop-accent)}' +
  '.octop-chip{display:inline-flex;align-items:center;min-height:32px;padding:0 var(--octop-space-3);border-radius:999px;border:1px solid var(--octop-border);font-size:13px;font-weight:500}' +
  '.octop-chip-on{background:var(--octop-accent);border-color:var(--octop-accent);color:#fff}' +
  '.octop-list{display:flex;flex-direction:column}' +
  '.octop-list-row{display:flex;align-items:center;gap:var(--octop-space-3);min-height:52px;padding:var(--octop-space-2) 0;border-bottom:1px solid var(--octop-border)}' +
  '.octop-list-row:last-child{border-bottom:0}' +
  '.octop-empty{text-align:center;padding:var(--octop-space-6) var(--octop-space-4);color:var(--octop-muted);font-size:15px;line-height:1.6}' +
  '.octop-progress{height:8px;border-radius:999px;background:var(--octop-border);overflow:hidden}' +
  '.octop-progress>div{height:100%;border-radius:999px;background:var(--octop-accent);transition:width .3s ease}' +
  '@media (prefers-reduced-motion:reduce){.octop-btn,.octop-progress>div{transition:none}}';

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
    `html{font-size:${Math.round(16 * Math.min(1.3, Math.max(0.85, theme.fontScale ?? 1)))}px}` +
    `*{box-sizing:border-box}` +
    `html,body{margin:0;padding:0}` +
    `body{background:var(--octop-bg);color:var(--octop-text);` +
    `transition:background-color .25s ease,color .25s ease;` +
    `font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;` +
    `-webkit-text-size-adjust:100%;-webkit-tap-highlight-color:transparent;` +
    `padding:env(safe-area-inset-top) env(safe-area-inset-right) ` +
    `env(safe-area-inset-bottom) env(safe-area-inset-left)}` +
    `button,input,select,textarea{font:inherit;color:inherit}` +
    `img,svg,canvas,video{max-width:100%}`;
  const stateJson = JSON.stringify(initialState ?? null).replace(/</g, '\\u003c');
  const bridge =
    `<script>(function(){` +
    `function post(m){if(window.ReactNativeWebView){` +
    `window.ReactNativeWebView.postMessage(JSON.stringify(m))}}` +
    `window.addEventListener('error',function(e){` +
    `post({type:'error',message:String(e.message||'Script error')})});` +
    `window.addEventListener('unhandledrejection',function(e){` +
    `post({type:'error',message:String((e.reason&&e.reason.message)||e.reason||'Unhandled rejection')})});` +
    `window.octopSpace={_state:${stateJson},` +
    `getState:function(){return this._state},` +
    `setState:function(s){var text;try{text=JSON.stringify({type:'state.set',state:s})}` +
    `catch(err){post({type:'error',message:'State is not JSON-serializable'});return}` +
    `if(text.length>${SPACE_STATE_MAX_BYTES}){` +
    `post({type:'error',message:'State exceeds ${SPACE_STATE_MAX_BYTES} bytes'});return}` +
    `this._state=s;post(JSON.parse(text))}};` +
    `var pending={};var seq=0;` +
    `window.octopSpace.requestDevice=function(tool,input){` +
    `return new Promise(function(resolve,reject){` +
    `var id='d'+(++seq);pending[id]={resolve:resolve,reject:reject};` +
    `post({type:'device.request',id:id,tool:tool,input:input||{}});` +
    `setTimeout(function(){if(pending[id]){delete pending[id];` +
    `reject(new Error('device request timed out'))}},60000)})};` +
    `document.addEventListener('octop-device-result',function(e){` +
    `var r=e.detail;var p=pending[r.id];if(!p)return;delete pending[r.id];` +
    `if(r.ok)p.resolve(r.output);else p.reject(new Error(r.error||'denied'))});` +
    `document.addEventListener('octop-state',function(e){` +
    `window.octopSpace._state=e.detail;` +
    `if(window.onOctopState)window.onOctopState(e.detail)});` +
    `document.addEventListener('DOMContentLoaded',function(){post({type:'ready'})});` +
    `})();</script>`;
  const head = `<meta http-equiv="Content-Security-Policy" content="${CSP}">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">` +
    `<style>${vars}${SPACE_DESIGN_CSS}${SPACE_RUNTIME_CSS}</style>${bridge}` +
    `<script>${SPACE_RUNTIME_JS}</script>`;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, match => `${match}${head}`);
  }
  return `<!DOCTYPE html><html><head>${head}</head><body>${html}</body></html>`;
}

/**
 * Protocol text attached to forwarded main-chat messages. This is the
 * expert-facing space spec: boundaries are stated as hard rules because
 * the client validates them (validateSpaceHtml) and flags violations.
 */
export function buildSpaceProtocol(): string {
  return [
    '[Spaces 空间规范] 用户要追踪器/计划表/仪表盘/计算器/任何交互页面时，做一个空间：',
    '把 ONE 自包含 HTML 写到工作区 `spaces/<slug>.html`（slug 小写字母/数字/-），send_file 交付。',
    '【必须 GUI】完整界面：标题区+内容区+控件区，打开即可用；禁止纯文本页、占位页、',
    'TODO/敬请期待/示例数据冒充功能。每个控件都要真能用，点了有反馈（按下态/禁用态/结果变化）。',
    '【布局】移动端优先，360–430px 宽自适应，纵向滚动，触控目标 ≥44px，文字 ≥13px 不溢出，',
    '底部操作区留安全距离；深浅色都好看。颜色只用主题变量 --octop-bg/--octop-surface/',
    '--octop-text/--octop-muted/--octop-accent/--octop-border，不写死黑白。',
    '【状态】用户数据只走 window.octopSpace.getState()/setState(state)：启动读状态（可能为 null，',
    '给默认值）、每次变更立刻 setState、状态 JSON 且 <256KB。禁止 localStorage/sessionStorage/',
    'indexedDB/cookie。结构：const state = octopSpace.getState() || 默认值; render(state);',
    '变更后 setState(state) 再 render。更新同 slug 换页不丢状态，改版时兼容旧状态结构。',
    '【边界】无网络：禁止外链资源/CDN/字体、fetch/XHR/WebSocket、表单提交、window.open、alert；',
    '图片 data URI 或 CSS/SVG 绘制。单文件 <512KB（硬上限 2MB）。<title> 写清空间名。',
    '【设计系统·必须】客户端注入统一设计系统，优先用组件类拼界面，不要自由写 CSS：',
    'octop-page（页容器）/octop-header/octop-eyebrow/octop-title/octop-subtitle/octop-card/',
    'octop-section-title/octop-muted/octop-row/octop-spacer/octop-grid/octop-stat+octop-stat-value+octop-stat-label/',
    'octop-btn（主按钮）/octop-btn-ghost/octop-input/octop-select/octop-textarea/octop-chip+octop-chip-on/',
    'octop-list+octop-list-row/octop-empty/octop-progress。间距圆角字号已定版，不要另设；',
    '自定义 CSS 只补布局细节，颜色只用 --octop-* 变量，禁止写死 hex 色值堆砌、禁止内联样式刷屏。',
    '【模板骨架】<body><main class="octop-page"><header class="octop-header">',
    '<div class="octop-eyebrow">分类</div><h1 class="octop-title">标题</h1>',
    '<p class="octop-subtitle">一句话说明</p></header>',
    '<section class="octop-card">…内容/控件…</section></main></body>，在此骨架上填功能。',
    '【质感】信息层级：一屏一个主标题、一个主操作；数字用 stat 大字；列表用 list-row 分隔；',
    '留白用卡片间距不要挤；文案短、动词开头；不要 emoji 当图标、不要渐变彩虹、不要阴影堆叠。',
    '【状态齐全】空状态（无数据时引导操作）、错误状态（输入不合法给提示不崩）、完成/成功反馈都要有；',
    '脚本出错页面不能白屏，关键渲染包 try/catch 并显示可恢复提示。',
    '【连接应用】需要日历/提醒/健康等本机数据时用 await window.octopSpace.requestDevice(tool,input)，',
    '只读工具 calendar.list/reminders.list/health.summary/location.current/contacts.search/photos.list，',
    '每次请求用户会审批，被拒要显示降级界面不能崩。',
    buildSpaceRuntimeSpec(),
    '【高级示例·多页+tab+状态】<section data-octop-page="home" data-title="首页"><main class="octop-page">',
    '<header class="octop-header"><h1 class="octop-title">打卡</h1></header>',
    '<div class="octop-stat"><span class="octop-stat-value" id="n">0</span><span class="octop-stat-label">总次数</span></div>',
    '<button class="octop-btn" id="add">打卡一次</button>',
    '<div class="octop-cells"><div class="octop-cell" data-octop-nav="detail"><div class="octop-cell-main">',
    '<div class="octop-cell-title">详情</div></div><span class="octop-cell-arrow">›</span></div></div></main></section>',
    '<section data-octop-page="detail" data-title="详情"><main class="octop-page">',
    '<button class="octop-btn-ghost octop-btn" data-octop-back>返回</button><div class="octop-empty" id="d">暂无记录</div></main></section>',
    '<nav class="octop-tabbar"><button class="octop-tab" data-octop-tab="home">首页</button>',
    '<button class="octop-tab" data-octop-tab="detail">详情</button></nav>',
    '<script>const st=octop.getState()||{n:0};const render=()=>{n.textContent=st.n};',
    'add.onclick=()=>{st.n++;octop.setData({n:st.n});render();octop.showToast("已打卡");octop.vibrate("success")};render()</script>。',
    '照此结构扩展：列表页→详情页、设置页、统计页都用底座导航与组件，不要自造。',
    '【交付自检】交付前逐项核对：GUI 完整、控件可用、状态刷新不丢、深浅色、无外链、空/错误状态。',
    '交付后用标题告诉用户空间已做好，在抽屉「空间」打开。',
  ].join('\n');
}

const SPACE_CREATION_RE =
  /(做|建|创建|生成|开发|写|搞|弄|create|build|make)[^。！？\n]{0,24}(空间|仪表盘|打卡|追踪器|计划表|记账|计算器|页面|应用|dashboard|tracker|space)/i;
const SPACE_NOUN_RE = /(空间|仪表盘|dashboard)/i;
const SPACE_QUESTION_RE = /(怎么样|如何|是什么|为什么|吗[？?]?\s*$|how|what|why)/i;

/**
 * Is this message asking an expert to create a space? Conservative:
 * a creation verb near a space noun, or an explicit 空间/dashboard
 * ask that is not a question about an existing one. Used to register
 * the 'creating' placeholder at dispatch time.
 */
export function isSpaceCreationRequest(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (SPACE_CREATION_RE.test(trimmed)) return true;
  return SPACE_NOUN_RE.test(trimmed) && !SPACE_QUESTION_RE.test(trimmed) && trimmed.length <= 80;
}

/** Placeholder title from the request: first line, bounded. */
const SPACE_MENTION_RE =
  /(空间|仪表盘|dashboard|tracker|打卡|记账|计划表|追踪器|spaces\/[a-z0-9-_]+\.html)/i;

/**
 * Does this expert-bound message need the full space spec attached?
 * Main-chat forwarding always attaches it; direct expert chat attaches
 * it whenever the ask is about creating/editing/repairing a space, so
 * no expert ever builds one without the technical doc (alpha.81).
 */
export function shouldAttachSpaceProtocol(text: string): boolean {
  return isSpaceCreationRequest(text) || SPACE_MENTION_RE.test(text);
}

/** Attach the full space spec once; idempotent across retries. */
export function attachSpaceProtocol(text: string): string {
  if (text.includes('[Spaces 空间规范]')) return text;
  return `${text}\n\n${buildSpaceProtocol()}`;
}

export function spacePlaceholderTitle(text: string): string {
  const first = text.trim().split(/\n/)[0]?.trim() ?? '';
  return first.length > 24 ? `${first.slice(0, 24)}…` : first || '空间';
}

/**
 * Space-list ordering (alpha.56): in-flight creations first (the user is
 * waiting on them), then pinned, then most recently opened, then most
 * recently updated. Failed placeholders sink below usable spaces.
 */
export function sortSpacesForList(records: readonly SpaceRecord[]): SpaceRecord[] {
  const rank = (r: SpaceRecord) =>
    r.status === 'creating' ? 0 : r.status === 'failed' ? 2 : 1;
  return [...records].sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    const opened = (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0);
    if (opened !== 0) return opened;
    return b.updatedAt - a.updatedAt;
  });
}

/** Title / owner / slug search for the space list. Empty query = all. */
export function filterSpaces(
  records: readonly SpaceRecord[],
  query: string,
): SpaceRecord[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...records];
  return records.filter(r =>
    [r.title, r.agentName, r.slug].some(field => field.toLowerCase().includes(q)),
  );
}

/** Coarse relative-time bucket; the screen renders it in the locale. */
export function spaceAgeBucket(
  at: number,
  now: number,
): { unit: 'now' | 'minute' | 'hour' | 'day'; value: number } {
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  if (minutes < 1) return { unit: 'now', value: 0 };
  if (minutes < 60) return { unit: 'minute', value: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { unit: 'hour', value: hours };
  return { unit: 'day', value: Math.floor(hours / 24) };
}
