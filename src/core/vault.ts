/**
 * On-device credential vault + local-browser fill logic (pure TypeScript).
 *
 * Security boundary — the whole point of this module:
 * - Credentials live only in the phone's secure storage (Keychain /
 *   Keystore via `src/platform/vault-store.ts`). They are never sent to
 *   the Octop server, never attached to a chat message, and never shown
 *   to an expert. An expert that one day asks the phone to open a site
 *   receives only an outcome status (opened / filled / refused), never a
 *   username or password.
 * - Fill is origin-locked: a credential saved for `https://example.com`
 *   fills only on that exact host over https. No subdomain inheritance,
 *   no http downgrade — a look-alike or downgraded page gets nothing.
 * - The fill script returns a status word only; the password exists in
 *   the page DOM (that is what filling means) but is never echoed back
 *   through the bridge, logged, or persisted anywhere else.
 * - Saving happens from a native card the user types into, never by
 *   scraping what a page received.
 */

export interface VaultCredential {
  id: string;
  /** Exact https origin, e.g. `https://example.com` (no path). */
  origin: string;
  username: string;
  password: string;
  createdAt: number;
  updatedAt: number;
}

/** What list UIs may show: never the password. */
export interface VaultCredentialSummary {
  id: string;
  origin: string;
  host: string;
  username: string;
  updatedAt: number;
}

export function summarizeCredential(credential: VaultCredential): VaultCredentialSummary {
  return {
    id: credential.id,
    origin: credential.origin,
    host: hostOfOrigin(credential.origin) ?? credential.origin,
    username: credential.username,
    updatedAt: credential.updatedAt,
  };
}

/**
 * Normalize user/page input to an https origin, or null when the input is
 * not a fillable/saveable site. Bare hosts gain https; http is refused
 * outright (localhost excepted for local dev servers).
 */
export function normalizeVaultOrigin(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!host || host.includes(' ')) return null;
  const isLocalhost = host === 'localhost' || host === '127.0.0.1';
  if (url.protocol === 'http:' && !isLocalhost) return null;
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalhost)) return null;
  // Credentials in the URL itself are never stored or trusted.
  if (url.username || url.password) return null;
  return `${url.protocol}//${url.host.toLowerCase()}`;
}

export function hostOfOrigin(origin: string): string | null {
  try {
    return new URL(origin).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * True only when `pageUrl` is on the credential's exact origin. This is
 * the gate every fill must pass, re-checked at fill time against the
 * WebView's current URL (a redirect after the tap must not inherit it).
 */
export function credentialMatchesPage(credential: VaultCredential, pageUrl: string): boolean {
  const pageOrigin = normalizeVaultOrigin(pageUrl);
  return pageOrigin !== null && pageOrigin === credential.origin;
}

export function findCredentialForPage(
  credentials: readonly VaultCredential[],
  pageUrl: string,
): VaultCredential | null {
  return credentials.find(credential => credentialMatchesPage(credential, pageUrl)) ?? null;
}

export type VaultValidationError = 'origin' | 'username' | 'password';

export function validateCredentialInput(input: {
  origin: string;
  username: string;
  password: string;
}): VaultValidationError | null {
  if (!normalizeVaultOrigin(input.origin)) return 'origin';
  if (!input.username.trim()) return 'username';
  if (!input.password) return 'password';
  return null;
}

/** Parse a stored record; anything malformed is dropped, never repaired. */
export function parseVaultCredential(raw: string | null): VaultCredential | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const { id, origin, username, password, createdAt, updatedAt } = record;
  if (
    typeof id !== 'string' ||
    !id ||
    typeof origin !== 'string' ||
    typeof username !== 'string' ||
    typeof password !== 'string' ||
    typeof createdAt !== 'number' ||
    typeof updatedAt !== 'number'
  ) {
    return null;
  }
  const normalized = normalizeVaultOrigin(origin);
  if (!normalized || normalized !== origin) return null;
  return { id, origin, username, password, createdAt, updatedAt };
}

/** Fill outcome reported by the page bridge — status only, no values. */
export type VaultFillStatus = 'filled' | 'no-form' | 'no-username' | 'error';

export function parseVaultFillMessage(data: string): VaultFillStatus | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record.type !== 'octop-vault-fill') return null;
  const status = record.status;
  return status === 'filled' ||
    status === 'no-form' ||
    status === 'no-username' ||
    status === 'error'
    ? status
    : null;
}

/**
 * Script injected into the local WebView to fill the visible login form.
 * Values are JSON-encoded (never string-interpolated raw), set through
 * the native value setter so React/Vue controlled inputs notice, and
 * followed by input/change events. The bridge reply carries only the
 * status. Username field = the text/email/tel input nearest before the
 * password field, preferring autocomplete hints.
 */
export function buildVaultFillScript(credential: { username: string; password: string }): string {
  const username = JSON.stringify(credential.username).replace(/</g, '\\u003c');
  const password = JSON.stringify(credential.password).replace(/</g, '\\u003c');
  return `(function(){try{
var send=function(s){window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify({type:'octop-vault-fill',status:s}));};
var visible=function(el){var r=el.getBoundingClientRect();var st=getComputedStyle(el);return r.width>0&&r.height>0&&st.display!=='none'&&st.visibility!=='hidden'&&!el.disabled&&!el.readOnly;};
var passwords=[].slice.call(document.querySelectorAll('input[type="password"]')).filter(visible);
if(!passwords.length){send('no-form');return;}
var pw=passwords[0];
var candidates=[].slice.call(document.querySelectorAll('input')).filter(function(el){
  var t=(el.getAttribute('type')||'text').toLowerCase();
  return visible(el)&&['text','email','tel',''].indexOf(t)>=0;
});
var hinted=candidates.filter(function(el){
  var a=(el.getAttribute('autocomplete')||'').toLowerCase();
  var n=((el.getAttribute('name')||'')+' '+(el.id||'')+' '+(el.getAttribute('placeholder')||'')).toLowerCase();
  return a==='username'||a==='email'||/user|account|email|phone|mobile|login|账号|账户|邮箱|手机/.test(n);
});
var before=candidates.filter(function(el){return el.compareDocumentPosition(pw)&Node.DOCUMENT_POSITION_FOLLOWING;});
var user=hinted[0]||before[before.length-1]||candidates[0]||null;
var setValue=function(el,value){
  var proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
  var setter=Object.getOwnPropertyDescriptor(proto,'value');
  if(setter&&setter.set){setter.set.call(el,value);}else{el.value=value;}
  el.dispatchEvent(new Event('input',{bubbles:true}));
  el.dispatchEvent(new Event('change',{bubbles:true}));
};
if(user){setValue(user,${username});}
setValue(pw,${password});
pw.focus();
send(user?'filled':'no-username');
}catch(e){try{window.ReactNativeWebView.postMessage(JSON.stringify({type:'octop-vault-fill',status:'error'}));}catch(_){}}})();true;`;
}

/**
 * Address-bar input → URL to load. Full URLs pass through; bare hosts
 * gain https; anything else is treated as a search on a neutral engine
 * the user can see in the bar (no silent query leakage to the server —
 * this browser is local, the query goes to the search engine only).
 */
export function normalizeBrowserInput(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
    } catch {
      return null;
    }
  }
  if (!/\s/.test(trimmed) && /^[^\s]+\.[^\s]{2,}$/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return `https://duckduckgo.com/?q=${encodeURIComponent(trimmed)}`;
}
