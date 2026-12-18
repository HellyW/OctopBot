import type { BrowserControlOwner } from '../browser/browser-session';
import type { HttpClient } from './http';

/**
 * The agent browser's REST surface, beside the screencast socket.
 *
 * The server (TencentCloud/Octop, verified against v1.0.3b11) drives one
 * Chromium profile per user over CDP. These endpoints are the same ones the
 * web dashboard's Workbench uses: whether a browser binary exists on the
 * host at all, which harness sessions are alive, and who currently owns
 * control. Watching and driving happen over `/api/browser-stream/ws`.
 */
export interface BrowserEnvStatus {
  playwright: boolean;
  browsers_ok: boolean;
  harness_browser: boolean;
  chrome_path?: string | null;
  error: string | null;
}

export interface BrowserHarnessSession {
  session_id: string;
  profile_name: string;
  conversation_id: string;
  state: string;
  control_owner: BrowserControlOwner;
  current_url: string;
}

export interface BrowserSessionsResponse {
  ok: boolean;
  environment: string;
  sessions: BrowserHarnessSession[];
}

export class BrowserApi {
  constructor(private readonly http: HttpClient) {}

  /** Whether the host can run the agent browser (Chromium installed). */
  envStatus(): Promise<BrowserEnvStatus> {
    return this.http.get('/api/browser/env-status');
  }

  sessions(): Promise<BrowserSessionsResponse> {
    return this.http.get('/api/browser/harness-sessions');
  }

  /**
   * Hand control between the agent and the user. While the user owns the
   * session the agent's browser tool stands down; handing back resumes it.
   */
  handoff(
    sessionId: string,
    target: BrowserControlOwner,
  ): Promise<{ ok: boolean; session: BrowserHarnessSession }> {
    return this.http.post(`/api/browser/sessions/${encodeURIComponent(sessionId)}/handoff`, {
      target,
      reason: '',
    });
  }
}

/**
 * Screencast socket URL for one viewport size. The token rides the query
 * string because WebSocket clients cannot set an Authorization header —
 * the same arrangement as the chat socket.
 */
export function browserStreamUrl(
  baseUrl: string,
  token: string,
  viewport: { width: number; height: number },
): string {
  const http = new URL(baseUrl);
  const scheme = http.protocol === 'http:' ? 'ws' : 'wss';
  const prefix = http.pathname.replace(/\/+$/, '');
  const params = [
    `width=${Math.round(viewport.width)}`,
    `height=${Math.round(viewport.height)}`,
    `token=${encodeURIComponent(token)}`,
  ];
  return `${scheme}://${http.host}${prefix}/api/browser-stream/ws?${params.join('&')}`;
}
