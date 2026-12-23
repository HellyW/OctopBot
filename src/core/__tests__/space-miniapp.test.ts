import {
  applyMiniAppAction,
  buildMiniAppProtocol,
  miniAppInitialState,
  parseMiniApp,
  renderMiniAppTemplate,
} from '@/core/space-miniapp';
import { buildSpaceProtocol, spaceSlugFromPath, validateSpaceHtml } from '@/core/spaces';

const ledger = {
  format: 'octop-miniapp',
  version: 1,
  title: '记账',
  home: 'home',
  tabBar: [
    { page: 'home', label: '记账' },
    { page: 'stats', label: '统计' },
  ],
  data: { amount: '', note: '' },
  records: { ledger: [{ id: 'a', amount: '12.5', note: '午餐' }] },
  pages: [
    {
      id: 'home',
      title: '记账',
      components: [
        { type: 'header', title: '记账' },
        { type: 'statRow', stats: [{ label: '总支出', value: '¥{{sum(ledger.amount)}}' }] },
        { type: 'input', field: 'amount', label: '金额', inputType: 'decimal' },
        { type: 'input', field: 'note', label: '备注' },
        {
          type: 'button',
          label: '记一笔',
          action: { type: 'addRecord', collection: 'ledger', fields: ['amount', 'note'], toast: '已记录' },
        },
        {
          type: 'list',
          collection: 'ledger',
          empty: '还没有记录',
          itemTitle: '{{item.note}}',
          itemValue: '¥{{item.amount}}',
          deletable: true,
        },
      ],
    },
    {
      id: 'stats',
      title: '统计',
      components: [{ type: 'text', text: '共 {{count(ledger)}} 笔' }],
    },
  ],
};

describe('Octop MiniApp spaces (alpha.83)', () => {
  it('parses a valid structured package', () => {
    const { app, issues } = parseMiniApp(JSON.stringify(ledger));
    expect(issues).toEqual([]);
    expect(app?.title).toBe('记账');
    expect(spaceSlugFromPath('spaces/ledger.json')).toBe('ledger');
  });

  it('rejects HTML, unknown components/actions and dangling nav', () => {
    const bad = {
      ...ledger,
      pages: [
        {
          id: 'home',
          title: 'x',
          components: [
            { type: 'webview', html: '<div>hi</div>' },
            { type: 'button', label: 'go', action: { type: 'navigate', page: 'nowhere' } },
            { type: 'text', text: 'see https://example.com' },
          ],
        },
      ],
    };
    const { app, issues } = parseMiniApp(JSON.stringify(bad));
    expect(app).toBeNull();
    const codes = issues.map(i => i.code);
    expect(codes).toContain('bad-component');
    expect(codes).toContain('bad-nav');
    expect(codes).toContain('html-content');
    expect(parseMiniApp('<html><body>page</body></html>').app).toBeNull();
  });

  it('templates and actions are declarative and stateful', () => {
    const { app } = parseMiniApp(JSON.stringify(ledger));
    const state = miniAppInitialState(app!, null);
    expect(renderMiniAppTemplate('¥{{sum(ledger.amount)}} / {{count(ledger)}}', state)).toBe('¥12.5 / 1');
    const filled = { ...state, data: { amount: '7.5', note: '咖啡' } };
    const result = applyMiniAppAction(filled, {
      type: 'addRecord',
      collection: 'ledger',
      fields: ['amount', 'note'],
      toast: '已记录',
    });
    expect(result.changed).toBe(true);
    expect(result.toast).toBe('已记录');
    expect(result.state.records.ledger).toHaveLength(2);
    expect(renderMiniAppTemplate('{{sum(ledger.amount)}}', result.state)).toBe('20');
    // Saved user state wins over seed on re-open.
    const reopened = miniAppInitialState(app!, result.state);
    expect(reopened.records.ledger).toHaveLength(2);
  });

  it('protocol makes MiniApp the only default and bans HTML pages', () => {
    const protocol = buildSpaceProtocol();
    expect(protocol).toBe(buildMiniAppProtocol());
    expect(protocol).toContain('spaces/<slug>.json');
    expect(protocol).toContain('octop-miniapp');
    expect(protocol).toContain('禁止交付 HTML');
    expect(protocol).toContain('octop-advanced-space');
    for (const token of ['statRow', 'addRecord', 'switchTab', 'toggleRecord', '{{sum(ledger.amount)}}']) {
      expect(protocol).toContain(token);
    }
  });

  it('unmarked HTML delivery is an error, marked advanced HTML is not', () => {
    const page =
      '<html><head><title>x</title></head><body><main class="octop-page">' +
      '<button class="octop-btn">点</button><p>内容内容内容内容内容</p></main>' +
      '<script>window.octopSpace.getState()</script></body></html>';
    expect(validateSpaceHtml(page).map(i => i.code)).toContain('html-not-allowed');
    const advanced = `<!-- octop-advanced-space: canvas 绘图 -->${page}`;
    expect(validateSpaceHtml(advanced).map(i => i.code)).not.toContain('html-not-allowed');
  });
});
