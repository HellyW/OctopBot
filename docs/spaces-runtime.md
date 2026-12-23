# Spaces Runtime Base — Standard Specification

Version: MiniApp SDUI v1 (alpha.83), superseding the HTML runtime base
(alpha.80) as the default. This is the contract every generated space
follows.

## 0. Default format: Octop MiniApp (alpha.83)

A space is a structured JSON package (`spaces/<slug>.json`,
`format: "octop-miniapp"`, `version: 1`): manifest, pages of
whitelisted components (header/statRow/card/list/cell/button/input/
switch/segmented/progress/empty/…), declarative actions (navigate/
back/switchTab/toast/modal/addRecord/deleteRecord/toggleRecord/
increment/setField/sequence), seed `data`/`records`, and safe template
expressions (`{{field}}`, `{{count(c)}}`, `{{sum(c.f)}}`,
`{{done(c.f)}}`, `{{item.f}}`). The client renders it with native
React Native components — host-owned page stack, tab bar, dialogs,
haptics and design tokens (`src/features/SpaceMiniAppView.tsx`);
schema validation lives in `src/core/space-miniapp.ts`. No expert
HTML/CSS/JS runs for a normal space.

Why: uni-app compiled to mp-weixin still needs a WeChat-compatible
host Octop does not have; the uni mini-program SDK + .wgt route means
a second runtime plus a per-space build service. Borrowing the
mini-program package model and host constraints, rendered by Octop's
own RN components, is the native-feel route that fits this codebase.

HTML is an advanced escape hatch only (canvas/map/game): the file
must carry `<!-- octop-advanced-space: reason -->`, otherwise
validation flags `html-not-allowed` and the repair prompt sends the
expert back to a MiniApp package. The sections below describe that
legacy HTML base.

## 1. Selection: mature solutions first (researched 2026-12-22)

| Candidate | What it is | Verdict |
| --- | --- | --- |
| FinClip / mPaaS | Commercial mini-program container SDK + publishing server; runs WeChat-style WXML packages inside a host app | Rejected for now: paid SDK, native integration, server dependency, experts would have to emit WXML packages instead of one HTML file. Revisit only if spaces become a third-party ecosystem. |
| Lynx (ByteDance) | Embedded native-rendering engine, dual-thread, own bundle toolchain | Rejected: native host integration, no Expo path, expert output is not HTML. |
| uni-app / Taro | Compile-time frameworks to mini-program/H5/app | Rejected: needs a build pipeline per space; spaces are generated at runtime. |
| Capacitor (Ionic, MIT) | WebView native runtime + promise plugin bridge | Adopted as architecture pattern: sandboxed WebView, promise bridge, whitelisted native capabilities. Capacitor itself replaces the app shell, so it cannot embed inside this React Native app. |
| Ionic Framework (@ionic/core, MIT) | Web-component UI kit (ion-nav/ion-tabs/ion-modal) | Rejected as a bundle: ~800KB for all components, lazy chunks need file/network serving, shadow-DOM theming fights the token system. Its navigation model informed the page stack. |
| WeUI (Tencent, MIT) | WeChat official component anatomy (cell/dialog/actionsheet/toast) | Adopted as component specification: class anatomy and naming follow WeUI, implemented on Octop tokens so light/dark and brand stay consistent. |
| WeChat mini-program API | navigateTo/navigateBack/switchTab/showToast/showModal/showActionSheet/setData | Adopted as API naming and mental model (`window.octop.*`), so generated code uses the most widely known mini-program vocabulary. |

Result: a thin injected base (`src/core/space-runtime.ts`) over standard
HTML/CSS/JS — no new native dependency, no server, works offline, and
the expert-facing spec is the mini-program model developers already know.

## 2. Runtime contract

Injected before page scripts run, after the state bridge:

- `window.octopSpace` — state bridge: `getState()`, `setState(state)`,
  `requestDevice(tool, input)` (read-only, user-approved per request).
- `window.octop` — runtime API below. `octop.version` is the base version.

### Pages and navigation

```html
<section data-octop-page="home" data-title="首页">…</section>
<section data-octop-page="detail" data-title="详情">…</section>
<nav class="octop-tabbar">
  <button class="octop-tab" data-octop-tab="home">首页</button>
  <button class="octop-tab" data-octop-tab="detail">详情</button>
</nav>
```

- First page shows by default; single-page spaces may omit pages entirely.
- `octop.navigateTo(id, params)` pushes, `octop.navigateBack()` pops,
  `octop.switchTab(id)` / `octop.reLaunch(id)` reset the stack.
- Declarative: `data-octop-nav="detail"` (tap to push),
  `data-octop-back` (tap to pop), `data-octop-tab="home"` (tab bar).
- Left-edge swipe back, native header back button and title sync, and
  per-page scroll restoration are provided by the base.
- Lifecycle: `octop.onPageShow(id, params => …)`,
  `octop.onPageHide(id, () => …)`, `octop.setNavigationBarTitle(title)`,
  `octop.currentPage()`, `octop.pageDepth()`.

### Feedback (never `alert`/`confirm`/`prompt`)

- `octop.showToast(title, ms?)`
- `await octop.showModal({ title, content, confirmText, cancelText, showCancel })`
  → `{ confirm, cancel }`
- `await octop.showActionSheet(items)` → `{ tapIndex }` (`-1` = cancelled)
- `octop.showLoading(title?)` / `octop.hideLoading()`
- `octop.vibrate('selection' | 'impact' | 'success' | 'warning' | 'error')`
  — native haptics; always pair with a visual change.

### State

- `octop.getState()` / `octop.setState(state)` — same store as
  `octopSpace`; JSON, under 256KB, persisted per space across updates.
- `octop.setData(patch)` — mini-program style partial merge + persist.
- `octop.onData(state => render(state))` — subscribe to setData.

## 3. Components (injected CSS, token-driven)

Design system (alpha.79): `octop-page/header/eyebrow/title/subtitle/card/
section-title/muted/row/grid/stat(+value/label)/btn/btn-ghost/input/
select/textarea/chip(+on)/list+list-row/empty/progress`.

Runtime chrome (alpha.80): `octop-navbar(+title)`, `octop-tabbar+octop-tab
(+on)`, `octop-cells+octop-cell(main/title/desc/value/arrow)`,
`octop-switch(+on)`, `octop-segmented+octop-segment(+on)`,
`octop-searchbar`, `octop-badge`, `octop-fab`. Dialog/toast/sheet/loading
are created by the API, never hand-written.

Colors only via `--octop-*` variables; spacing/radius/type come from the
injected tokens. Touch targets ≥44px, text ≥13px, reduced-motion honored.

## 4. Sandbox boundaries (validated, flagged in the space list)

No network or external resources, no web storage, no form submission,
single file under 512KB recommended (2MB hard cap), complete GUI with
empty/error states, state only through the bridge. Validation codes and
repair guidance live in `src/core/spaces.ts`; the expert-facing summary
of this document is injected with every forwarded message
(`buildSpaceProtocol` + `buildSpaceRuntimeSpec`).

## 5. Versioning

`SPACE_RUNTIME_VERSION` bumps on breaking API changes; additive APIs do
not bump. Old spaces keep running: every runtime feature is opt-in
(pages, tabs, dialogs), and unknown bridge messages are dropped.

## 6. Dedicated space-builder expert (alpha.82)

Spaces are mini-program-like apps, not web pages, and building them is
a specialist job. Division of labor in main chat:

1. The routed domain expert only organizes the requirement into a
   structured brief (```octop-space-brief JSON: title / purpose /
   pages / data / interactions / seed / rules / acceptance). It writes
   no HTML and delivers no file.
2. The client automatically forwards the brief to the dedicated
   space expert 「空间 · 构建」 (lazily created once, adopted by exact
   name, excluded from ordinary routing like the classifier expert).
   Its standing role prompt carries this full specification; every
   handoff repeats the protocol so spec upgrades apply immediately.
3. The space expert only implements: multi-page structure
   (`data-octop-page` page stack, tab bar when needed, list→detail
   navigation, edge-swipe back), runtime feedback
   (toast/modal/actionsheet/loading + haptics), persisted state, and
   delivery as `spaces/<slug>.html`. It never asks business
   questions; brief gaps get reasonable defaults noted on delivery.
4. If the space expert cannot be created, the domain expert
   implements its own brief as fallback so a request never dead-ends.

Validation flags single-page web structure (`web-page-structure`)
when a delivered space has neither the page stack nor a tab bar.
