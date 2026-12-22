/**
 * Space runtime base (alpha.80) — the mini-program-style foundation every
 * space runs on, injected by the client so experts write pages, not
 * plumbing.
 *
 * Selection (researched 2026-12-22, see docs/spaces-runtime.md): true
 * mini-program containers (FinClip / mPaaS) are commercial native SDKs
 * plus a publishing server and require WXML packages; Lynx needs native
 * host integration and its own bundle toolchain; uni-app / Taro are
 * compile-time frameworks needing a build pipeline per space. None fit
 * expert-generated single-file HTML inside an Expo app. The mature
 * pattern that does fit is Capacitor's (WebView + promise bridge +
 * whitelisted plugins) with WeChat mini-program API naming
 * (navigateTo / showToast / showModal …) and WeUI component anatomy
 * (cell / tabbar / dialog / actionsheet). This module is that thin
 * glue layer only; rendering stays standard HTML/CSS/JS.
 */

export const SPACE_RUNTIME_VERSION = 1;

/** Component CSS beyond the alpha.79 design system: mini-program chrome. */
export const SPACE_RUNTIME_CSS =
  '[data-octop-page]{display:none;min-height:100%}' +
  '[data-octop-page].octop-page-on{display:block;animation:octop-page-in .28s cubic-bezier(.32,.72,.24,1)}' +
  '[data-octop-page].octop-page-back{animation:octop-page-back .28s cubic-bezier(.32,.72,.24,1)}' +
  '@keyframes octop-page-in{from{transform:translateX(36px);opacity:.4}to{transform:none;opacity:1}}' +
  '@keyframes octop-page-back{from{transform:translateX(-24px);opacity:.5}to{transform:none;opacity:1}}' +
  '.octop-navbar{position:sticky;top:0;z-index:20;display:flex;align-items:center;gap:var(--octop-space-2);min-height:52px;padding:0 var(--octop-space-4);background:var(--octop-bg);border-bottom:1px solid var(--octop-border)}' +
  '.octop-navbar-title{flex:1;text-align:center;font-size:17px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
  '.octop-tabbar{position:fixed;left:0;right:0;bottom:0;z-index:30;display:flex;background:var(--octop-surface);border-top:1px solid var(--octop-border);padding-bottom:env(safe-area-inset-bottom)}' +
  '.octop-tab{flex:1;appearance:none;border:0;background:none;min-height:56px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;font-size:12px;color:var(--octop-muted);cursor:pointer}' +
  '.octop-tab-on{color:var(--octop-accent);font-weight:600}' +
  '.octop-tab-badge{position:relative}' +
  '.octop-badge{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:var(--octop-accent);color:#fff;font-size:11px;font-weight:600}' +
  '.octop-cells{background:var(--octop-surface);border:1px solid var(--octop-border);border-radius:var(--octop-radius-l);overflow:hidden}' +
  '.octop-cell{display:flex;align-items:center;gap:var(--octop-space-3);min-height:52px;padding:var(--octop-space-2) var(--octop-space-4);border-bottom:1px solid var(--octop-border)}' +
  '.octop-cell:last-child{border-bottom:0}' +
  '.octop-cell-main{flex:1;min-width:0}' +
  '.octop-cell-title{font-size:16px}' +
  '.octop-cell-desc{font-size:13px;color:var(--octop-muted);margin-top:2px}' +
  '.octop-cell-value{color:var(--octop-muted);font-size:15px}' +
  '.octop-cell-arrow{color:var(--octop-muted);font-size:18px;line-height:1}' +
  '.octop-switch{position:relative;width:52px;height:32px;flex:none;appearance:none;border:0;border-radius:999px;background:var(--octop-border);cursor:pointer;transition:background .2s ease}' +
  '.octop-switch::after{content:"";position:absolute;top:2px;left:2px;width:28px;height:28px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.25);transition:transform .2s ease}' +
  '.octop-switch-on{background:var(--octop-accent)}' +
  '.octop-switch-on::after{transform:translateX(20px)}' +
  '.octop-segmented{display:flex;background:var(--octop-border);border-radius:999px;padding:3px;gap:3px}' +
  '.octop-segment{flex:1;appearance:none;border:0;background:none;min-height:36px;border-radius:999px;font-size:14px;font-weight:500;color:var(--octop-muted);cursor:pointer}' +
  '.octop-segment-on{background:var(--octop-surface);color:var(--octop-text);font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.12)}' +
  '.octop-searchbar{display:flex;align-items:center;gap:var(--octop-space-2);background:var(--octop-surface);border:1px solid var(--octop-border);border-radius:999px;padding:0 var(--octop-space-4);min-height:44px}' +
  '.octop-searchbar input{flex:1;border:0;background:none;outline:none;font-size:16px;min-height:44px}' +
  '.octop-fab{position:fixed;right:20px;bottom:calc(20px + env(safe-area-inset-bottom));z-index:30;width:56px;height:56px;border-radius:50%;border:0;background:var(--octop-accent);color:#fff;font-size:26px;cursor:pointer;box-shadow:0 8px 24px rgba(0,0,0,.22)}' +
  '.octop-fab:active{transform:scale(.96)}' +
  '.octop-toast{position:fixed;left:50%;bottom:calc(88px + env(safe-area-inset-bottom));transform:translate(-50%,12px);z-index:60;background:rgba(20,20,20,.88);color:#fff;font-size:15px;padding:12px 20px;border-radius:14px;opacity:0;pointer-events:none;transition:opacity .22s ease,transform .22s ease;max-width:82vw;text-align:center}' +
  '.octop-toast-on{opacity:1;transform:translate(-50%,0)}' +
  '.octop-mask{position:fixed;inset:0;z-index:50;background:rgba(0,0,0,.42);opacity:0;pointer-events:none;transition:opacity .24s ease}' +
  '.octop-mask-on{opacity:1;pointer-events:auto}' +
  '.octop-dialog{position:fixed;left:50%;top:50%;transform:translate(-50%,-46%) scale(.97);z-index:55;width:min(320px,86vw);background:var(--octop-surface);border-radius:20px;padding:22px 20px 14px;opacity:0;pointer-events:none;transition:opacity .22s ease,transform .22s ease;text-align:center}' +
  '.octop-dialog-on{opacity:1;pointer-events:auto;transform:translate(-50%,-50%) scale(1)}' +
  '.octop-dialog-title{font-size:17px;font-weight:600;margin:0 0 8px}' +
  '.octop-dialog-body{font-size:15px;line-height:1.55;color:var(--octop-muted);margin:0 0 18px}' +
  '.octop-dialog-actions{display:flex;gap:10px}' +
  '.octop-dialog-actions .octop-btn{flex:1}' +
  '.octop-sheet{position:fixed;left:0;right:0;bottom:0;z-index:55;background:var(--octop-surface);border-radius:20px 20px 0 0;padding:10px 16px calc(16px + env(safe-area-inset-bottom));transform:translateY(105%);transition:transform .3s cubic-bezier(.32,.72,.24,1)}' +
  '.octop-sheet-on{transform:none}' +
  '.octop-sheet-grab{width:40px;height:5px;border-radius:999px;background:var(--octop-border);margin:2px auto 12px}' +
  '.octop-sheet-item{display:flex;align-items:center;justify-content:center;width:100%;min-height:52px;appearance:none;border:0;background:none;font-size:16px;cursor:pointer;border-bottom:1px solid var(--octop-border)}' +
  '.octop-sheet-item:last-child{border-bottom:0}' +
  '.octop-loading{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:60;background:rgba(20,20,20,.88);color:#fff;font-size:15px;padding:16px 22px;border-radius:16px;display:none}' +
  '.octop-loading-on{display:block}' +
  '@media (prefers-reduced-motion:reduce){[data-octop-page].octop-page-on,[data-octop-page].octop-page-back{animation:none}.octop-toast,.octop-mask,.octop-dialog,.octop-sheet,.octop-switch,.octop-switch::after{transition:none}}';

/**
 * Injected runtime script. Runs after the state bridge (window.octopSpace
 * must exist). Everything is defensive: a space without pages/tabs just
 * gets the API surface, nothing breaks.
 */
export const SPACE_RUNTIME_JS = `(function(){
var post=function(m){if(window.ReactNativeWebView){window.ReactNativeWebView.postMessage(JSON.stringify(m))}};
var pages={};var stack=[];var scrolls={};var showCbs={};var hideCbs={};
function pageEls(){return Array.prototype.slice.call(document.querySelectorAll('[data-octop-page]'))}
function titleOf(id){var el=pages[id];return el?(el.getAttribute('data-title')||''):''}
function emitNav(){post({type:'nav.state',depth:Math.max(1,stack.length),page:stack[stack.length-1]||'',title:titleOf(stack[stack.length-1]||'')})}
function fire(map,id,params){(map[id]||[]).forEach(function(fn){try{fn(params||{})}catch(e){}});document.dispatchEvent(new CustomEvent('octop-page-'+(map===showCbs?'show':'hide'),{detail:{page:id,params:params||{}}}))}
function show(id,params,back){
  var el=pages[id];if(!el)return false;
  var prev=stack[stack.length-1];
  if(prev&&prev!==id){scrolls[prev]=window.scrollY;fire(hideCbs,prev,{})}
  pageEls().forEach(function(p){p.classList.remove('octop-page-on','octop-page-back')});
  el.classList.add('octop-page-on');if(back)el.classList.add('octop-page-back');
  window.scrollTo(0,back?(scrolls[id]||0):0);
  document.querySelectorAll('[data-octop-tab]').forEach(function(t){t.classList.toggle('octop-tab-on',t.getAttribute('data-octop-tab')===id)});
  fire(showCbs,id,params);emitNav();return true;
}
var toastEl=null;var toastTimer=null;
function ensureToast(){if(!toastEl){toastEl=document.createElement('div');toastEl.className='octop-toast';document.body.appendChild(toastEl)}return toastEl}
var maskEl=null;
function ensureMask(){if(!maskEl){maskEl=document.createElement('div');maskEl.className='octop-mask';document.body.appendChild(maskEl)}return maskEl}
var loadingEl=null;
var octop={
  version:${SPACE_RUNTIME_VERSION},
  getState:function(){return window.octopSpace.getState()},
  setState:function(s){window.octopSpace.setState(s)},
  requestDevice:function(tool,input){return window.octopSpace.requestDevice(tool,input)},
  navigateTo:function(id,params){if(!pages[id])return false;stack.push(id);return show(id,params,false)},
  navigateBack:function(){if(stack.length<=1)return false;stack.pop();return show(stack[stack.length-1],{},true)},
  switchTab:function(id){if(!pages[id])return false;stack=[id];return show(id,{},false)},
  reLaunch:function(id){return octop.switchTab(id)},
  currentPage:function(){return stack[stack.length-1]||''},
  pageDepth:function(){return Math.max(1,stack.length)},
  onPageShow:function(id,fn){(showCbs[id]=showCbs[id]||[]).push(fn)},
  onPageHide:function(id,fn){(hideCbs[id]=hideCbs[id]||[]).push(fn)},
  setNavigationBarTitle:function(title){var id=stack[stack.length-1];if(pages[id])pages[id].setAttribute('data-title',String(title));emitNav()},
  showToast:function(title,ms){var el=ensureToast();el.textContent=String(title);el.classList.add('octop-toast-on');clearTimeout(toastTimer);toastTimer=setTimeout(function(){el.classList.remove('octop-toast-on')},ms||1800)},
  showLoading:function(title){if(!loadingEl){loadingEl=document.createElement('div');loadingEl.className='octop-loading';document.body.appendChild(loadingEl)}loadingEl.textContent=String(title||'加载中…');loadingEl.classList.add('octop-loading-on')},
  hideLoading:function(){if(loadingEl)loadingEl.classList.remove('octop-loading-on')},
  showModal:function(opts){opts=opts||{};return new Promise(function(resolve){
    var mask=ensureMask();var box=document.createElement('div');box.className='octop-dialog';
    var h=document.createElement('p');h.className='octop-dialog-title';h.textContent=opts.title||'提示';
    var b=document.createElement('p');b.className='octop-dialog-body';b.textContent=opts.content||'';
    var row=document.createElement('div');row.className='octop-dialog-actions';
    function done(ok){box.classList.remove('octop-dialog-on');mask.classList.remove('octop-mask-on');setTimeout(function(){box.remove()},260);resolve({confirm:ok,cancel:!ok})}
    if(opts.showCancel!==false){var c=document.createElement('button');c.className='octop-btn octop-btn-ghost';c.textContent=opts.cancelText||'取消';c.onclick=function(){done(false)};row.appendChild(c)}
    var okBtn=document.createElement('button');okBtn.className='octop-btn';okBtn.textContent=opts.confirmText||'确定';okBtn.onclick=function(){done(true)};row.appendChild(okBtn);
    box.appendChild(h);box.appendChild(b);box.appendChild(row);document.body.appendChild(box);
    requestAnimationFrame(function(){mask.classList.add('octop-mask-on');box.classList.add('octop-dialog-on')});
  })},
  showActionSheet:function(items){return new Promise(function(resolve){
    var mask=ensureMask();var sheet=document.createElement('div');sheet.className='octop-sheet';
    var grab=document.createElement('div');grab.className='octop-sheet-grab';sheet.appendChild(grab);
    function done(index){sheet.classList.remove('octop-sheet-on');mask.classList.remove('octop-mask-on');mask.onclick=null;setTimeout(function(){sheet.remove()},320);resolve({tapIndex:index})}
    (items||[]).forEach(function(label,i){var btn=document.createElement('button');btn.className='octop-sheet-item';btn.textContent=String(label);btn.onclick=function(){done(i)};sheet.appendChild(btn)});
    var cancel=document.createElement('button');cancel.className='octop-sheet-item';cancel.textContent='取消';cancel.onclick=function(){done(-1)};sheet.appendChild(cancel);
    document.body.appendChild(sheet);mask.onclick=function(){done(-1)};
    requestAnimationFrame(function(){mask.classList.add('octop-mask-on');sheet.classList.add('octop-sheet-on')});
  })},
  vibrate:function(kind){post({type:'ui.haptic',kind:kind||'selection'})}
};
/* setData-style partial state update (mini-program mental model):
   merge patch into persisted state, then notify subscribers. */
var subs=[];
octop.setData=function(patch){var s=window.octopSpace.getState()||{};Object.keys(patch||{}).forEach(function(k){s[k]=patch[k]});window.octopSpace.setState(s);subs.forEach(function(fn){try{fn(s)}catch(e){}});return s};
octop.onData=function(fn){subs.push(fn)};
window.octop=octop;
document.addEventListener('octop-nav-back',function(){octop.navigateBack()});
document.addEventListener('click',function(e){
  var t=e.target;
  var nav=t.closest?t.closest('[data-octop-nav]'):null;
  if(nav){octop.navigateTo(nav.getAttribute('data-octop-nav'));return}
  var tab=t.closest?t.closest('[data-octop-tab]'):null;
  if(tab){octop.switchTab(tab.getAttribute('data-octop-tab'));octop.vibrate('selection');return}
  var back=t.closest?t.closest('[data-octop-back]'):null;
  if(back){octop.navigateBack()}
});
/* Edge swipe back: start within 24px of the left edge, mostly-horizontal
   travel past 72px. Vertical scrolling is never hijacked. */
var touch=null;
document.addEventListener('touchstart',function(e){var t=e.touches[0];touch=t&&t.clientX<24?{x:t.clientX,y:t.clientY}:null},{passive:true});
document.addEventListener('touchend',function(e){if(!touch)return;var t=e.changedTouches[0];var dx=t.clientX-touch.x;var dy=Math.abs(t.clientY-touch.y);touch=null;if(dx>72&&dy<dx*0.6)octop.navigateBack()},{passive:true});
function init(){
  pageEls().forEach(function(el){pages[el.getAttribute('data-octop-page')]=el});
  var first=document.querySelector('[data-octop-page].octop-page-on')||pageEls()[0];
  if(first){stack=[first.getAttribute('data-octop-page')];show(stack[0],{},false)}
  else emitNav();
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();`;

/** Standard spec handed to experts (full doc: docs/spaces-runtime.md). */
export function buildSpaceRuntimeSpec(): string {
  return [
    `【空间底座 v${SPACE_RUNTIME_VERSION}·类小程序】客户端注入运行时 window.octop，照此写，不要自己实现导航/弹窗/手势：`,
    '多页面：<section data-octop-page="home" data-title="首页">…</section> 多个页面并列，首个默认显示；',
    '跳转 octop.navigateTo("detail",{id})、返回 octop.navigateBack()、切 tab octop.switchTab("home")；',
    '声明式：元素加 data-octop-nav="detail" 点击跳转、data-octop-back 返回；底部 tab 用',
    '<nav class="octop-tabbar"><button class="octop-tab" data-octop-tab="home">首页</button>…</nav>（2–5 个）。',
    '左边缘右滑自动返回、原生顶栏返回钮自动出现，页面滚动位置自动恢复；页面显示/隐藏回调',
    'octop.onPageShow("detail",params=>{…}) / onPageHide；改标题 octop.setNavigationBarTitle("…")。',
    '反馈：octop.showToast("已保存")、await octop.showModal({title,content,confirmText}) 返回 {confirm}、',
    'await octop.showActionSheet(["编辑","删除"]) 返回 {tapIndex}（-1=取消）、showLoading/hideLoading、',
    'octop.vibrate("selection"|"impact"|"success")。禁止 alert/confirm。',
    '状态：octop.getState()/setState(s) 同 octopSpace；局部更新用 octop.setData({count:3})（合并+持久化），',
    'octop.onData(s=>render(s)) 订阅。',
    '组件类（底座注入）：octop-navbar+octop-navbar-title/octop-tabbar+octop-tab（+octop-tab-on 选中态）/octop-cells+octop-cell（列表行，含',
    'octop-cell-main/title/desc/value/arrow）/octop-switch（+octop-switch-on）/octop-segmented+octop-segment',
    '（+octop-segment-on）/octop-searchbar/octop-badge/octop-fab，配合 octop-page/card/btn/input/stat/empty。',
    '其它 API：octop.currentPage()/pageDepth() 查当前页、octop.reLaunch(id) 重置页面栈、octop.version 底座版本。',
    '单页面空间不用 data-octop-page 也能跑；需要详情页/设置页/tab 时必须用底座导航，不要自己 show/hide 造轮子。',
  ].join('\n');
}
