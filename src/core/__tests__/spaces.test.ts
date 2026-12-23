import {
  attachSpaceProtocol,
  buildSpaceContextForExpert,
  buildSpaceHtml,
  buildSpaceProtocol,
  buildSpaceRepairPrompt,
  parseSpaceBridgeMessage,
  parseSpaceRegistry,
  filterSpaces,
  isSpaceCreationRequest,
  sortSpacesForList,
  spaceAgeBucket,
  isSpaceHtmlContent,
  shouldAttachSpaceProtocol,
  slugifySpaceName,
  spaceHasErrors,
  spacePlaceholderTitle,
  spaceSlugFromDeliveredFile,
  spaceSlugFromPath,
  titleFromHtml,
  upsertSpace,
  validateSpaceHtml,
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
    expect(spaceSlugFromPath('spaces/nested/x.html')).toBe('x');
    // Delivery spellings that broke alpha.43 discovery:
    expect(spaceSlugFromPath('path:spaces/tracker.html')).toBe('tracker');
    expect(
      spaceSlugFromPath('/api/agents/main/workspace/download?path=spaces%2Ftracker.html'),
    ).toBe('tracker');
    expect(spaceSlugFromDeliveredFile({ key: 'path:spaces/habit.html', name: 'habit.html' })).toBe(
      'habit',
    );
    expect(slugifySpaceName('Habit Tracker.html')).toBe('habit-tracker');
    expect(isSpaceHtmlContent('<script>octopSpace.getState()</script>')).toBe(true);
    expect(isSpaceHtmlContent('<p>report</p>')).toBe(false);
  });

  it('detects space creation requests for the creating placeholder', () => {
    expect(isSpaceCreationRequest('做个习惯打卡空间')).toBe(true);
    expect(isSpaceCreationRequest('帮我创建一个记账仪表盘')).toBe(true);
    expect(isSpaceCreationRequest('打卡空间怎么样了')).toBe(false);
    expect(isSpaceCreationRequest('黄金多少钱一克')).toBe(false);
    expect(spacePlaceholderTitle('做个习惯打卡空间\n要能看连续天数')).toBe('做个习惯打卡空间');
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
    expect(protocol).toContain('必须 GUI');
    expect(protocol).toContain('禁止 localStorage');
    expect(protocol).toContain('octop-page');
    expect(protocol).toContain('模板骨架');
    // Complete technical doc: every component/API + advanced example.
    for (const token of [
      'octop-spacer', 'octop-navbar-title', 'octop-tab-on', 'octop-cells',
      'octop-switch', 'octop-segmented', 'octop-searchbar', 'octop-fab',
      'octop.navigateBack', 'octop.switchTab', 'octop.showModal',
      'octop.showActionSheet', 'octop.setData', 'octop.onData',
      'octop.currentPage', 'octop.reLaunch', '高级示例', 'data-octop-tab',
    ]) {
      expect(protocol).toContain(token);
    }
  });

  it('attaches the spec on every space path, once', () => {
    expect(shouldAttachSpaceProtocol('做一个记账空间')).toBe(true);
    expect(shouldAttachSpaceProtocol('修改空间「打卡」：加个图表')).toBe(true);
    expect(shouldAttachSpaceProtocol('帮我做个记账页面')).toBe(true);
    expect(shouldAttachSpaceProtocol('今天天气怎么样')).toBe(false);
    const once = attachSpaceProtocol('做一个空间');
    expect(once).toContain('[Spaces 空间规范]');
    expect(attachSpaceProtocol(once)).toBe(once);
    const repair = buildSpaceRepairPrompt(
      { title: '打卡', sourcePath: 'spaces/tracker.html' },
      [{ code: 'no-design-system', severity: 'warning' }],
    );
    expect(repair).toContain('[Spaces 空间规范]');
    expect(repair).toContain('octop.navigateTo');
  });

  const goodSpace =
    '<!DOCTYPE html><html><head><title>打卡</title>' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>body{background:var(--octop-bg);color:var(--octop-text)}' +
    '.card{background:var(--octop-surface);border:1px solid var(--octop-border)}' +
    'button{background:var(--octop-accent);min-height:44px}</style></head>' +
    '<body><section data-octop-page="home" data-title="打卡"><main class="octop-page"><header class="octop-header"><h1 class="octop-title">习惯打卡</h1></header><section class="octop-card">' +
    '<p id="empty">还没有记录，点下面按钮开始。</p><ul id="list"></ul>' +
    '<button id="add" class="octop-btn">打卡</button></section></main>' +
    '<script>var state=window.octopSpace.getState()||{days:[]};' +
    'function render(){document.getElementById("list").innerHTML=' +
    'state.days.map(function(d){return "<li>"+d+"</li>"}).join("")}' +
    'document.getElementById("add").addEventListener("click",function(){' +
    'state.days.push(new Date().toISOString());' +
    'window.octopSpace.setState(state);render()});render();</script>' +
    '</section></body></html>';

  it('a complete GUI space passes validation', () => {
    expect(validateSpaceHtml(goodSpace)).toEqual([]);
  });

  it('plain text and placeholder pages are errors, not spaces', () => {
    const text = validateSpaceHtml(
      '<html><head><title>x</title></head><body><p>这是一段纯文本说明，没有界面。</p></body></html>',
    );
    expect(text.map(issue => issue.code)).toContain('no-gui');
    expect(spaceHasErrors(text)).toBe(true);
    const placeholder = validateSpaceHtml(
      goodSpace.replace('习惯打卡', '敬请期待'),
    );
    expect(placeholder.map(issue => issue.code)).toContain('placeholder');
  });

  it('external resources, network and web storage are errors', () => {
    const bad = validateSpaceHtml(
      goodSpace.replace(
        '</body>',
        '<script src="https://cdn.example.com/x.js"></script>' +
          '<script>fetch("/api");localStorage.setItem("a","b")</script></body>',
      ),
    );
    const codes = bad.map(issue => issue.code);
    expect(codes).toContain('external-resource');
    expect(codes).toContain('network-api');
    expect(codes).toContain('web-storage');
  });

  it('missing theme/state/viewport are warnings; repair prompt lists fixes', () => {
    const issues = validateSpaceHtml(
      '<html><body><button>点我</button><p>内容内容内容内容内容内容</p></body></html>',
    );
    const codes = issues.map(issue => issue.code);
    expect(codes).toContain('no-theme-vars');
    expect(codes).toContain('no-state-bridge');
    expect(codes).toContain('no-viewport');
    const prompt = buildSpaceRepairPrompt(
      { title: '打卡', sourcePath: 'spaces/tracker.html' },
      issues,
    );
    expect(prompt).toContain('spaces/tracker.html');
    expect(prompt).toContain('主题变量');
  });

  it('bridge carries ready and script errors, drops the rest', () => {
    expect(parseSpaceBridgeMessage('{"type":"ready"}')).toEqual({ type: 'ready' });
    expect(parseSpaceBridgeMessage('{"type":"error","message":"boom"}')).toEqual({
      type: 'error',
      message: 'boom',
    });
  });

  it('device bridge only allows read-only connected-app tools', () => {
    expect(
      parseSpaceBridgeMessage(
        '{"type":"device.request","id":"d1","tool":"calendar.list","input":{}}',
      ),
    ).toEqual({ type: 'device.request', id: 'd1', tool: 'calendar.list', input: {} });
    expect(
      parseSpaceBridgeMessage(
        '{"type":"device.request","id":"d2","tool":"sms.send","input":{}}',
      ),
    ).toBeNull();
  });

  it('space context goes back to the owning expert only, bounded', () => {
    const mine = { ...record('a', 1), agentId: 'exp1', title: '打卡' };
    const theirs = { ...record('b', 2), agentId: 'exp2', title: '记账' };
    const context = buildSpaceContextForExpert(
      'exp1',
      [mine, theirs],
      new Map([[mine.id, { days: ['2026-12-20'] }]]),
    );
    expect(context).toContain('打卡');
    expect(context).toContain('2026-12-20');
    expect(context).not.toContain('记账');
    expect(buildSpaceContextForExpert('nobody', [mine], new Map())).toBe('');
  });

  it('wrapped html captures errors and guards state size', () => {
    const html = buildSpaceHtml(
      goodSpace,
      { bg: '#000', surface: '#111', text: '#fff', muted: '#888', accent: '#00f', border: '#222', dark: true },
      null,
    );
    expect(html).toContain("addEventListener('error'");
    expect(html).toContain('unhandledrejection');
    expect(html).toContain('State exceeds');
    expect(html).toContain("type:'ready'");
    expect(html).toContain('box-sizing:border-box');
    expect(html).toContain('.octop-card{');
    expect(html).toContain('--octop-radius-l');
    const scaled = buildSpaceHtml(
      goodSpace,
      { bg: '#000', surface: '#111', text: '#fff', muted: '#888', accent: '#00f', border: '#222', dark: true, fontScale: 2 },
      null,
    );
    expect(scaled).toContain('font-size:21px');
  });
});

describe('space list experience (alpha.56)', () => {
  it('orders creating, pinned, recent-opened, then updated; failed last', () => {
    const rows = [
      { ...record('old', 100) },
      { ...record('failed', 900), status: 'failed' as const },
      { ...record('recent', 200), lastOpenedAt: 800 },
      { ...record('pinned', 50), pinned: true },
      { ...record('creating', 10), status: 'creating' as const },
    ];
    expect(sortSpacesForList(rows).map(r => r.id)).toEqual([
      'creating',
      'pinned',
      'recent',
      'old',
      'failed',
    ]);
  });
  it('searches title, owner and slug case-insensitively', () => {
    const rows = [record('tracker', 1), { ...record('ledger', 2), title: '记账本' }];
    expect(filterSpaces(rows, '记账').map(r => r.id)).toEqual(['ledger']);
    expect(filterSpaces(rows, 'EXPERT')).toHaveLength(2);
    expect(filterSpaces(rows, '  ')).toHaveLength(2);
  });
  it('buckets relative age', () => {
    const now = 10 * 24 * 3600_000;
    expect(spaceAgeBucket(now - 30_000, now).unit).toBe('now');
    expect(spaceAgeBucket(now - 5 * 60_000, now)).toEqual({ unit: 'minute', value: 5 });
    expect(spaceAgeBucket(now - 3 * 3600_000, now)).toEqual({ unit: 'hour', value: 3 });
    expect(spaceAgeBucket(now - 2 * 24 * 3600_000, now)).toEqual({ unit: 'day', value: 2 });
  });
  it('parses pinned and lastOpenedAt from the registry', () => {
    const parsed = parseSpaceRegistry([
      { ...record('a', 1), pinned: true, lastOpenedAt: 42 },
      { ...record('b', 2), pinned: 'yes', lastOpenedAt: 'x' },
    ]);
    expect(parsed.find(r => r.id === 'a')).toMatchObject({ pinned: true, lastOpenedAt: 42 });
    expect(parsed.find(r => r.id === 'b')?.pinned).toBeUndefined();
  });
});

describe('space design system (alpha.79)', () => {
  it('flags free-form CSS spaces as low quality', () => {
    const issues = validateSpaceHtml(
      '<html><head><title>x</title><meta name="viewport" content="width=device-width"></head>' +
        '<body style="background:#ffffff"><div style="color:#111111">内容</div>' +
        '<button style="background:#ff0000;color:#00ff00;border-color:#0000ff">点</button>' +
        '<p style="color:#123456">更多内容更多内容</p><script>octopSpace.getState()</script></body></html>',
    );
    const codes = issues.map(i => i.code);
    expect(codes).toContain('no-design-system');
    expect(codes).toContain('hardcoded-colors');
  });
});
