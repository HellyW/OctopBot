import {
  buildSpaceRuntimeSpec,
  SPACE_RUNTIME_CSS,
  SPACE_RUNTIME_JS,
  SPACE_RUNTIME_VERSION,
} from '../space-runtime';
import { buildSpaceHtml, buildSpaceProtocol, parseSpaceBridgeMessage, validateSpaceHtml } from '../spaces';

const theme = {
  bg: '#fff',
  surface: '#fff',
  text: '#111',
  muted: '#666',
  accent: '#07c',
  border: '#ddd',
  dark: false,
};

describe('space runtime base', () => {
  it('exposes the mini-program API surface', () => {
    for (const api of [
      'navigateTo',
      'navigateBack',
      'switchTab',
      'showToast',
      'showModal',
      'showActionSheet',
      'showLoading',
      'setData',
      'onPageShow',
      'setNavigationBarTitle',
      'vibrate',
    ]) {
      expect(SPACE_RUNTIME_JS).toContain(api);
    }
    expect(SPACE_RUNTIME_JS).toContain(`version:${SPACE_RUNTIME_VERSION}`);
    // Edge swipe back + declarative navigation are base-provided.
    expect(SPACE_RUNTIME_JS).toContain('data-octop-nav');
    expect(SPACE_RUNTIME_JS).toContain('touchstart');
  });

  it('ships chrome components and reduced-motion support', () => {
    for (const cls of [
      '.octop-tabbar',
      '.octop-cell',
      '.octop-switch',
      '.octop-segmented',
      '.octop-searchbar',
      '.octop-dialog',
      '.octop-sheet',
      '.octop-toast',
    ]) {
      expect(SPACE_RUNTIME_CSS).toContain(cls);
    }
    expect(SPACE_RUNTIME_CSS).toContain('prefers-reduced-motion');
    expect(SPACE_RUNTIME_CSS).toContain('safe-area-inset-bottom');
  });

  it('is injected into every space after the state bridge', () => {
    const html = buildSpaceHtml('<html><head><title>x</title></head><body>hi</body></html>', theme, null);
    expect(html).toContain('window.octop=');
    expect(html.indexOf('window.octopSpace=')).toBeLessThan(html.indexOf('window.octop='));
    expect(html).toContain('.octop-tabbar');
  });

  it('parses nav/haptic bridge messages and drops junk', () => {
    expect(
      parseSpaceBridgeMessage(JSON.stringify({ type: 'nav.state', depth: 3, page: 'detail', title: '详情' })),
    ).toEqual({ type: 'nav.state', depth: 3, page: 'detail', title: '详情' });
    expect(parseSpaceBridgeMessage(JSON.stringify({ type: 'ui.haptic', kind: 'success' }))).toEqual({
      type: 'ui.haptic',
      kind: 'success',
    });
    expect(parseSpaceBridgeMessage(JSON.stringify({ type: 'ui.haptic', kind: 'bogus' }))).toEqual({
      type: 'ui.haptic',
      kind: 'selection',
    });
    expect(parseSpaceBridgeMessage(JSON.stringify({ type: 'nav.state', depth: 999 }))).toMatchObject({
      depth: 20,
    });
  });

  it('flags blocking dialogs and teaches the runtime in the protocol', () => {
    const codes = validateSpaceHtml(
      '<html><head><title>x</title></head><body><main class="octop-page"><button onclick="alert(1)">go</button></main></body></html>',
    ).map(i => i.code);
    expect(codes).toContain('blocking-dialog');
    // SDUI default (alpha.83): protocol teaches MiniApp, HTML is escape hatch.
    const protocol = buildSpaceProtocol();
    expect(protocol).toContain('octop-miniapp');
    expect(protocol).toContain('禁止交付 HTML');
    expect(buildSpaceRuntimeSpec()).toContain(`v${SPACE_RUNTIME_VERSION}`);
  });
});
