/**
 * Octop MiniApp (alpha.83): the default space format.
 *
 * A space is a structured JSON package — manifest, pages of whitelisted
 * components, declarative actions — rendered by the client with native
 * React Native components, a native page stack and a native tab bar.
 * The expert never writes HTML/CSS/JS for a normal space: no arbitrary
 * code runs, every component/action is schema-validated, and visual
 * quality comes from the host design system, not the generating model.
 * HTML spaces remain only as an explicitly-marked advanced escape hatch
 * (canvas/map/game) — see validateSpaceHtml in spaces.ts.
 * Pure TypeScript.
 */

export const MINIAPP_FORMAT = 'octop-miniapp';
export const MINIAPP_VERSION = 1;
export const MINIAPP_MAX_BYTES = 512 * 1024;

export type MiniAppAction =
  | { type: 'navigate'; page: string }
  | { type: 'back' }
  | { type: 'switchTab'; page: string }
  | { type: 'toast'; message: string }
  | { type: 'modal'; title: string; message?: string }
  | { type: 'addRecord'; collection: string; fields: string[]; toast?: string }
  | { type: 'deleteRecord'; collection: string }
  | { type: 'toggleRecord'; collection: string; field: string }
  | { type: 'increment'; field: string; by?: number; toast?: string }
  | { type: 'setField'; field: string; value: string | number | boolean }
  | { type: 'sequence'; actions: MiniAppAction[] };

export type MiniAppComponent =
  | { type: 'header'; eyebrow?: string; title: string; subtitle?: string }
  | { type: 'sectionTitle'; text: string }
  | { type: 'text'; text: string; muted?: boolean }
  | { type: 'statRow'; stats: { label: string; value: string }[] }
  | { type: 'card'; children: MiniAppComponent[] }
  | {
      type: 'list';
      collection: string;
      empty: string;
      itemTitle: string;
      itemSubtitle?: string;
      itemValue?: string;
      toggleField?: string;
      deletable?: boolean;
      action?: MiniAppAction;
    }
  | { type: 'cell'; title: string; subtitle?: string; value?: string; action?: MiniAppAction }
  | { type: 'button'; label: string; style?: 'primary' | 'ghost'; action: MiniAppAction }
  | {
      type: 'input';
      field: string;
      label: string;
      placeholder?: string;
      inputType?: 'text' | 'number' | 'decimal';
    }
  | { type: 'switch'; field: string; label: string }
  | { type: 'segmented'; field: string; options: string[] }
  | { type: 'progress'; label: string; value: string; max: string }
  | { type: 'empty'; text: string }
  | { type: 'divider' };

export interface MiniAppPage {
  id: string;
  title: string;
  components: MiniAppComponent[];
}

export interface MiniApp {
  format: typeof MINIAPP_FORMAT;
  version: number;
  title: string;
  home: string;
  tabBar?: { page: string; label: string }[];
  /** Seed form fields / counters. */
  data?: Record<string, string | number | boolean>;
  /** Seed records per collection. */
  records?: Record<string, Record<string, string | number | boolean>[]>;
  pages: MiniAppPage[];
}

export interface MiniAppState {
  data: Record<string, string | number | boolean>;
  records: Record<string, Record<string, string | number | boolean>[]>;
}

export interface MiniAppIssue {
  code: string;
  message: string;
}

const COMPONENT_TYPES = new Set([
  'header', 'sectionTitle', 'text', 'statRow', 'card', 'list', 'cell',
  'button', 'input', 'switch', 'segmented', 'progress', 'empty', 'divider',
]);
const ACTION_TYPES = new Set([
  'navigate', 'back', 'switchTab', 'toast', 'modal', 'addRecord',
  'deleteRecord', 'toggleRecord', 'increment', 'setField', 'sequence',
]);
const ID_RE = /^[a-z][a-z0-9-_]*$/;
const FIELD_RE = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const HTML_RE = /<\/?[a-z][^>]*>|https?:\/\//i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function validateAction(
  raw: unknown,
  pageIds: ReadonlySet<string>,
  issues: MiniAppIssue[],
  path: string,
): void {
  if (!isRecord(raw) || !ACTION_TYPES.has(str(raw.type))) {
    issues.push({ code: 'bad-action', message: `${path}: 动作不在白名单内` });
    return;
  }
  if ((raw.type === 'navigate' || raw.type === 'switchTab') && !pageIds.has(str(raw.page))) {
    issues.push({ code: 'bad-nav', message: `${path}: 跳转到不存在的页面 ${str(raw.page)}` });
  }
  if (raw.type === 'sequence' && Array.isArray(raw.actions)) {
    raw.actions.forEach((a, i) => validateAction(a, pageIds, issues, `${path}[${i}]`));
  }
}

function validateComponent(
  raw: unknown,
  pageIds: ReadonlySet<string>,
  issues: MiniAppIssue[],
  path: string,
): void {
  if (!isRecord(raw) || !COMPONENT_TYPES.has(str(raw.type))) {
    issues.push({ code: 'bad-component', message: `${path}: 组件不在白名单内（禁止 HTML/自定义组件）` });
    return;
  }
  for (const value of Object.values(raw)) {
    if (typeof value === 'string' && HTML_RE.test(value)) {
      issues.push({ code: 'html-content', message: `${path}: 含 HTML/外链，空间不是网页` });
      break;
    }
  }
  if (raw.type === 'card' && Array.isArray(raw.children)) {
    raw.children.forEach((c, i) => validateComponent(c, pageIds, issues, `${path}.children[${i}]`));
  }
  if ((raw.type === 'button' || raw.type === 'cell' || raw.type === 'list') && raw.action) {
    validateAction(raw.action, pageIds, issues, `${path}.action`);
  }
  if (raw.type === 'button' && !raw.action) {
    issues.push({ code: 'button-no-action', message: `${path}: 按钮必须有 action` });
  }
  if ((raw.type === 'input' || raw.type === 'switch' || raw.type === 'segmented') &&
      !FIELD_RE.test(str(raw.field))) {
    issues.push({ code: 'bad-field', message: `${path}: field 必须是合法字段名` });
  }
}

/**
 * Strict schema validation. Anything outside the whitelist — unknown
 * component, unknown action, HTML, external URL, dangling navigation —
 * is an error the space expert must fix; the client never renders it
 * as a web page instead.
 */
export function parseMiniApp(text: string): { app: MiniApp | null; issues: MiniAppIssue[] } {
  const issues: MiniAppIssue[] = [];
  if (text.length > MINIAPP_MAX_BYTES) {
    return { app: null, issues: [{ code: 'too-large', message: 'MiniApp 包超过 512KB' }] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { app: null, issues: [{ code: 'not-json', message: '不是合法 JSON（空间默认格式是 Octop MiniApp JSON 包，不是 HTML）' }] };
  }
  if (!isRecord(raw)) return { app: null, issues: [{ code: 'not-object', message: 'MiniApp 包必须是 JSON 对象' }] };
  if (raw.format !== MINIAPP_FORMAT) {
    issues.push({ code: 'bad-format', message: `format 必须是 "${MINIAPP_FORMAT}"` });
  }
  if (raw.version !== MINIAPP_VERSION) {
    issues.push({ code: 'bad-version', message: `version 必须是 ${MINIAPP_VERSION}` });
  }
  if (!str(raw.title).trim()) issues.push({ code: 'no-title', message: '缺少 title' });
  const pages = Array.isArray(raw.pages) ? raw.pages : [];
  if (pages.length === 0) issues.push({ code: 'no-pages', message: '至少要有一个页面' });
  const pageIds = new Set<string>();
  for (const page of pages) {
    if (!isRecord(page) || !ID_RE.test(str(page.id))) {
      issues.push({ code: 'bad-page-id', message: '页面 id 必须是小写字母开头的标识符' });
      continue;
    }
    if (pageIds.has(str(page.id))) {
      issues.push({ code: 'dup-page', message: `页面 id 重复：${str(page.id)}` });
    }
    pageIds.add(str(page.id));
    if (!str(page.title).trim()) issues.push({ code: 'page-no-title', message: `页面 ${str(page.id)} 缺少 title` });
    const components = Array.isArray(page.components) ? page.components : [];
    if (components.length === 0) {
      issues.push({ code: 'page-empty', message: `页面 ${str(page.id)} 没有组件` });
    }
    components.forEach((c, i) => validateComponent(c, pageIds, issues, `${str(page.id)}[${i}]`));
  }
  // Second pass for nav targets defined later in the file.
  for (const page of pages) {
    if (!isRecord(page)) continue;
    const components = Array.isArray(page.components) ? page.components : [];
    components.forEach((c, i) => {
      if (isRecord(c) && c.action) {
        const before = issues.length;
        validateAction(c.action, pageIds, issues, `${str(page.id)}[${i}].action`);
        // Drop duplicates from the first pass.
        for (let j = issues.length - 1; j >= before; j--) {
          if (issues.slice(0, before).some(x => x.message === issues[j].message)) {
            issues.splice(j, 1);
          }
        }
      }
    });
  }
  if (!pageIds.has(str(raw.home))) {
    issues.push({ code: 'bad-home', message: 'home 必须是已定义的页面 id' });
  }
  if (Array.isArray(raw.tabBar)) {
    if (raw.tabBar.length < 2 || raw.tabBar.length > 5) {
      issues.push({ code: 'bad-tabbar', message: 'tabBar 须为 2–5 个 tab' });
    }
    for (const tab of raw.tabBar) {
      if (!isRecord(tab) || !pageIds.has(str(tab.page)) || !str(tab.label).trim()) {
        issues.push({ code: 'bad-tab', message: 'tabBar 每项须指向已定义页面且有 label' });
      }
    }
  }
  if (issues.length > 0) return { app: null, issues };
  return { app: raw as unknown as MiniApp, issues };
}

export function isMiniAppContent(text: string): boolean {
  return text.includes(`"${MINIAPP_FORMAT}"`);
}

/** Seed state from the package; saved user state wins field by field. */
export function miniAppInitialState(app: MiniApp, saved: unknown): MiniAppState {
  const seed: MiniAppState = {
    data: { ...(app.data ?? {}) },
    records: Object.fromEntries(
      Object.entries(app.records ?? {}).map(([k, v]) => [k, v.map(r => ({ ...r }))]),
    ),
  };
  if (!isRecord(saved)) return seed;
  if (isRecord(saved.data)) {
    for (const [k, v] of Object.entries(saved.data)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        seed.data[k] = v;
      }
    }
  }
  if (isRecord(saved.records)) {
    for (const [k, v] of Object.entries(saved.records)) {
      if (Array.isArray(v)) {
        seed.records[k] = v.filter(isRecord) as Record<string, string | number | boolean>[];
      }
    }
  }
  return seed;
}

function num(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

/**
 * Safe template expressions, the only "logic" a package may carry:
 * {{field}} form field, {{count(collection)}}, {{sum(collection.field)}},
 * {{done(collection.field)}} true-count. No arbitrary JS, ever.
 * Inside a list item, {{item.field}} reads the record.
 */
export function renderMiniAppTemplate(
  template: string,
  state: MiniAppState,
  item?: Record<string, string | number | boolean>,
): string {
  return template.replace(/\{\{([^}]+)\}\}/g, (_m, exprRaw: string) => {
    const expr = exprRaw.trim();
    const agg = /^(count|sum|done)\(([a-zA-Z][a-zA-Z0-9_]*)(?:\.([a-zA-Z][a-zA-Z0-9_]*))?\)$/.exec(expr);
    if (agg) {
      const rows = state.records[agg[2]] ?? [];
      if (agg[1] === 'count') return String(rows.length);
      if (agg[1] === 'sum') return formatNumber(rows.reduce((s, r) => s + num(r[agg[3] ?? '']), 0));
      return String(rows.filter(r => r[agg[3] ?? ''] === true).length);
    }
    if (expr.startsWith('item.') && item) {
      const v = item[expr.slice(5)];
      return v === undefined ? '' : String(v);
    }
    const v = state.data[expr];
    return v === undefined ? '' : String(v);
  });
}

export interface MiniAppActionResult {
  state: MiniAppState;
  nav?: { kind: 'navigate' | 'back' | 'switchTab'; page?: string };
  toast?: string;
  modal?: { title: string; message?: string };
  changed: boolean;
}

/** Pure action reducer; the renderer owns navigation stack + feedback. */
export function applyMiniAppAction(
  state: MiniAppState,
  action: MiniAppAction,
  item?: Record<string, string | number | boolean>,
): MiniAppActionResult {
  const next: MiniAppState = {
    data: { ...state.data },
    records: Object.fromEntries(Object.entries(state.records).map(([k, v]) => [k, [...v]])),
  };
  let result: MiniAppActionResult = { state: next, changed: false };
  const run = (a: MiniAppAction): void => {
    switch (a.type) {
      case 'navigate':
      case 'switchTab':
        result = { ...result, nav: { kind: a.type, page: a.page } };
        break;
      case 'back':
        result = { ...result, nav: { kind: 'back' } };
        break;
      case 'toast':
        result = { ...result, toast: renderMiniAppTemplate(a.message, next, item) };
        break;
      case 'modal':
        result = { ...result, modal: { title: a.title, message: a.message } };
        break;
      case 'addRecord': {
        const record: Record<string, string | number | boolean> = {
          id: `${Date.now().toString(36)}-${(next.records[a.collection]?.length ?? 0)}`,
        };
        for (const field of a.fields) record[field] = next.data[field] ?? '';
        next.records[a.collection] = [record, ...(next.records[a.collection] ?? [])];
        for (const field of a.fields) next.data[field] = '';
        result = { ...result, changed: true, toast: a.toast ?? result.toast };
        break;
      }
      case 'deleteRecord':
        if (item) {
          next.records[a.collection] = (next.records[a.collection] ?? []).filter(r => r !== item && r.id !== item.id);
          result = { ...result, changed: true };
        }
        break;
      case 'toggleRecord':
        if (item) {
          next.records[a.collection] = (next.records[a.collection] ?? []).map(r =>
            r === item || r.id === item.id ? { ...r, [a.field]: r[a.field] !== true } : r,
          );
          result = { ...result, changed: true };
        }
        break;
      case 'increment':
        next.data[a.field] = num(next.data[a.field]) + (a.by ?? 1);
        result = { ...result, changed: true, toast: a.toast ?? result.toast };
        break;
      case 'setField':
        next.data[a.field] = a.value;
        result = { ...result, changed: true };
        break;
      case 'sequence':
        a.actions.forEach(run);
        break;
    }
  };
  run(action);
  return { ...result, state: next };
}

/** The strict spec the space expert builds to. Attached on every path. */
export function buildMiniAppProtocol(): string {
  return [
    '[Spaces 空间规范] 空间是 Octop MiniApp 小程序包，由客户端原生渲染，不是网页。',
    '【硬规则】默认且唯一交付格式：把结构化 JSON 写到工作区 `spaces/<slug>.json` 并 send_file。',
    '禁止交付 HTML/CSS/JS 网页、禁止 WXML/Vue 源码、禁止外链/图片 URL/任意代码。',
    '客户端按 Schema 严格校验：未知组件/动作、HTML 内容、跳转到不存在页面都会被拦截并要求修复，',
    '不会降级成网页渲染。只有简报明确需要 Canvas 绘图/地图/游戏等结构化组件无法表达的交互时，',
    '才允许高级逃生舱 `spaces/<slug>.html`，且文件头必须写 <!-- octop-advanced-space: 理由 -->，',
    '否则 HTML 交付会被标为违规。普通追踪/记账/计划/清单/表单/看板一律 MiniApp。',
    '【包结构】{"format":"octop-miniapp","version":1,"title":"空间名","home":"home",',
    '"tabBar":[{"page":"home","label":"首页"},{"page":"stats","label":"统计"}],',
    '"data":{"amount":"","note":""},"records":{"ledger":[]},',
    '"pages":[{"id":"home","title":"记账","components":[…]}]}。',
    '页面 id 小写标识符；home/tabBar 必须指向已定义页面；tabBar 2–5 个；多页面用页面栈跳转，',
    '有并列分区才用 tabBar，列表→详情用 navigate，不要一页长滚动堆完所有功能。',
    '【组件白名单】header{eyebrow?,title,subtitle?} sectionTitle{text} text{text,muted?}',
    'statRow{stats:[{label,value}]} card{children:[…]} list{collection,empty,itemTitle,',
    'itemSubtitle?,itemValue?,toggleField?,deletable?,action?} cell{title,subtitle?,value?,action?}',
    'button{label,style?:primary|ghost,action} input{field,label,placeholder?,inputType?:text|number|decimal}',
    'switch{field,label} segmented{field,options:[…]} progress{label,value,max} empty{text} divider。',
    '【动作白名单】navigate{page} back switchTab{page} toast{message} modal{title,message?}',
    'addRecord{collection,fields:[表单字段…],toast?} deleteRecord{collection}',
    'toggleRecord{collection,field} increment{field,by?,toast?} setField{field,value}',
    'sequence{actions:[…]}。按钮必须有 action；list 的 toggleField 给勾选、deletable 给删除。',
    '【数据与表达式】data 是表单/计数初始值，records 是集合初始记录；用户状态由客户端持久化，',
    '同 slug 更新不丢数据，改版兼容旧字段。文本模板只许：{{field}} 表单字段、',
    '{{count(ledger)}} 记录数、{{sum(ledger.amount)}} 求和、{{done(tasks.done)}} 完成数、',
    '列表项内 {{item.title}}。禁止其他表达式/脚本。',
    '【完整示例·记账】{"format":"octop-miniapp","version":1,"title":"记账","home":"home",',
    '"tabBar":[{"page":"home","label":"记账"},{"page":"stats","label":"统计"}],',
    '"data":{"amount":"","note":""},"records":{"ledger":[]},',
    '"pages":[{"id":"home","title":"记账","components":[',
    '{"type":"header","eyebrow":"本月","title":"记账","subtitle":"随手记一笔"},',
    '{"type":"statRow","stats":[{"label":"总支出","value":"¥{{sum(ledger.amount)}}"},',
    '{"label":"笔数","value":"{{count(ledger)}}"}]},',
    '{"type":"card","children":[{"type":"input","field":"amount","label":"金额","inputType":"decimal","placeholder":"0.00"},',
    '{"type":"input","field":"note","label":"备注","placeholder":"午餐"},',
    '{"type":"button","label":"记一笔","action":{"type":"addRecord","collection":"ledger",',
    '"fields":["amount","note"],"toast":"已记录"}}]},',
    '{"type":"sectionTitle","text":"明细"},',
    '{"type":"list","collection":"ledger","empty":"还没有记录，记第一笔吧",',
    '"itemTitle":"{{item.note}}","itemValue":"¥{{item.amount}}","deletable":true}]},',
    '{"id":"stats","title":"统计","components":[{"type":"header","title":"统计"},',
    '{"type":"statRow","stats":[{"label":"总支出","value":"¥{{sum(ledger.amount)}}"}]},',
    '{"type":"cell","title":"全部明细","subtitle":"共 {{count(ledger)}} 笔",',
    '"action":{"type":"switchTab","page":"home"}}]}]}。照此结构扩展详情页/设置页。',
    '【质感·原生体验】宿主掌握导航栏/页面栈/返回手势/tabBar/弹窗/触感，你只决定信息架构：',
    '一屏一主标题一主操作；数字用 statRow 大字；列表用 list/cell；空状态写清引导；',
    '文案短、动词开头；不要 emoji 当图标、不要占位文案、初始数据真实可用。',
    '【交付自检】JSON 合法、format/version 正确、页面/tab/跳转引用都存在、组件动作全在白名单、',
    '无 HTML 无外链、空状态齐全。交付后一句话告诉用户空间已做好，在抽屉「空间」打开。',
  ].join('\n');
}
