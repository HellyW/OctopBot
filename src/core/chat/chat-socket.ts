import { serializeUserTurn } from '../api/attachments';
import type { ClientFrame, ServerFrame, UserTurnFrame } from '../api/types';
import { logConnection, type ConnectionSocket } from '../connection-log';
import type { HandshakeRejection } from './handshake-probe';

export type ChatConnectionStatus =
  'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed' | 'unauthorized';

export interface ChatSocketOptions {
  /** Full chat WS path on the server, e.g. `/api/agents/{id}/chat/ws`. */
  path: string;
  baseUrl: string;
  tokenFactory: () => Promise<string | null>;
  onFrame: (frame: ServerFrame) => void;
  onStatus: (status: ChatConnectionStatus, detail?: string) => void;
  /** Injectable for tests; defaults to the runtime global WebSocket. */
  socketFactory?: (url: string) => WebSocket;
  reconnectDelaysMs?: number[];
  heartbeatMs?: number;
  /** How long a ping may go unanswered before the socket is treated as dead. */
  pongTimeoutMs?: number;
  /** Retries for a socket that has never opened (blip at connect, server restarting). */
  initialAttempts?: number;
  /** How long a handshake may stay unfinished before it counts as refused. */
  handshakeTimeoutMs?: number;
  /**
   * How long a connection must stay open before the reconnect backoff resets.
   * A socket that opens and drops again inside this window is flapping, so
   * its next retry keeps backing off instead of restarting at the first delay.
   */
  stableConnectionMs?: number;
  /** Label used in the connection diagnostics log; defaults to the chat socket. */
  name?: ConnectionSocket;
  /**
   * Asks the server, over HTTP, why a handshake was refused. Servers close
   * unauthorized sockets before accepting them, which the client only sees
   * as a codeless 1006; without this, an expired token would be retried
   * forever. A rejection ends the socket the same way its close code would.
   */
  probeRejection?: () => Promise<HandshakeRejection | null>;
}

const DEFAULT_RECONNECT_DELAYS = [1000, 2000, 5000, 10000, 30000];
const AUTH_CLOSE_CODE = 4001;
// 20s/8s keeps detection well inside any reverse proxy's idle limit (60s is
// the common default) while noticing a dead socket within ~28s.
const HEARTBEAT_MS = 20_000;
const PONG_TIMEOUT_MS = 8_000;
const INITIAL_ATTEMPTS = 6;
// A handshake that never completes (proxy accepted the TCP connection but
// the upgrade stalls, radio half-up) would otherwise sit in `connecting`
// forever: no open, no close, no retry. Bound it like a refused handshake.
const HANDSHAKE_TIMEOUT_MS = 15_000;
const STABLE_CONNECTION_MS = 10_000;

/**
 * Chat WebSocket with application-level heartbeat and backoff reconnect.
 * Pure orchestration — the platform layer supplies the WebSocket itself.
 * Disconnecting does NOT cancel a turn server-side; the UI sends `cancel`
 * explicitly when the user asks for a stop.
 *
 * Robustness contract: a socket that never opened retries in the background
 * (the caller's connect() still rejects so the UI is not blocked), a missed
 * pong is detected within `pongTimeoutMs` instead of the next tick, and
 * `resume()` probes or reconnects immediately when the app returns to the
 * foreground rather than waiting out a backoff timer — also after the
 * first-connection retries ran out — and `reconnect()` lets the user (a tap,
 * a send) start over from any `closed` state except the client's own close.
 */
export class ChatSocket {
  private readonly options: Required<
    Pick<
      ChatSocketOptions,
      | 'reconnectDelaysMs'
      | 'heartbeatMs'
      | 'pongTimeoutMs'
      | 'initialAttempts'
      | 'handshakeTimeoutMs'
      | 'stableConnectionMs'
      | 'name'
    >
  > &
    ChatSocketOptions;
  private socket: WebSocket | null = null;
  private attempt = 0;
  private initialAttempts = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the current socket opened; null while it has not (or no longer). */
  private openedAt: number | null = null;
  /** Set after a ping; cleared on pong. True at the next tick ⇒ dead socket. */
  private awaitingPong = false;
  private state: ChatConnectionStatus = 'idle';
  private subscribedThread: string | null = null;
  private everOpened = false;
  private connectPromise: Promise<void> | null = null;
  /** Bumped on close so a late open after teardown cannot stick. */
  private connectGeneration = 0;
  /**
   * Why the socket is `closed`: the client's own close() is final for this
   * instance; a server rejection (4003/4404, or the handshake probe's
   * answer) only retries when the user asks; spent first-connection retries
   * also retry on foreground.
   */
  private closedBy: 'client' | 'server' | 'retries' | null = null;
  /** Counts opens, so a probe answer that predates an open is discarded. */
  private openCount = 0;
  private probing = false;

  constructor(options: ChatSocketOptions) {
    this.options = {
      reconnectDelaysMs: DEFAULT_RECONNECT_DELAYS,
      heartbeatMs: HEARTBEAT_MS,
      pongTimeoutMs: PONG_TIMEOUT_MS,
      initialAttempts: INITIAL_ATTEMPTS,
      handshakeTimeoutMs: HANDSHAKE_TIMEOUT_MS,
      stableConnectionMs: STABLE_CONNECTION_MS,
      name: 'chat',
      ...options,
    };
  }

  /**
   * Resolves true once the socket is open, false when `timeoutMs` elapses or
   * the socket is in a terminal state. Lets a send ride out a brief blip
   * instead of failing on the first dropped frame.
   */
  waitUntilOpen(timeoutMs: number): Promise<boolean> {
    if (this.state === 'open') {
      return Promise.resolve(true);
    }
    if (this.state !== 'connecting' && this.state !== 'reconnecting') {
      return Promise.resolve(false);
    }
    return new Promise(resolve => {
      const started = Date.now();
      const poll = () => {
        if (this.state === 'open') {
          resolve(true);
          return;
        }
        if (this.state !== 'connecting' && this.state !== 'reconnecting') {
          resolve(false);
          return;
        }
        if (Date.now() - started >= timeoutMs) {
          resolve(false);
          return;
        }
        setTimeout(poll, 200);
      };
      poll();
    });
  }

  get status(): ChatConnectionStatus {
    return this.state;
  }

  /**
   * Opens the socket. The promise settles on open, or rejects if the
   * handshake is rejected / the socket dies before opening. Concurrent
   * callers share one attempt; call again after a failure.
   */
  connect(): Promise<void> {
    if (this.state === 'open') {
      return Promise.resolve();
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }
    this.connectPromise = this.openSocket();
    return this.connectPromise;
  }

  private clearConnectPromiseIfCurrent(generation: number): void {
    // Never clobber a newer connect()'s shared promise from a stale attempt.
    if (generation === this.connectGeneration) {
      this.connectPromise = null;
    }
  }

  private async openSocket(): Promise<void> {
    const generation = this.connectGeneration;
    this.setStatus('connecting');
    let token: string | null;
    try {
      token = await this.options.tokenFactory();
    } catch (error) {
      // A token lookup failure must not poison the shared connect promise:
      // every later connect() would re-throw the same rejection and the
      // socket could never recover without being rebuilt.
      if (generation === this.connectGeneration) {
        this.clearConnectPromiseIfCurrent(generation);
        this.closedBy = 'retries';
        this.setStatus('closed', 'connection setup failed');
      }
      throw error;
    }
    if (generation !== this.connectGeneration) {
      this.clearConnectPromiseIfCurrent(generation);
      throw new Error('connect aborted');
    }
    if (!token) {
      this.clearConnectPromiseIfCurrent(generation);
      this.setStatus('unauthorized');
      throw new Error('no access token');
    }
    let socket: WebSocket;
    try {
      const url = this.wsUrl(this.options.baseUrl, this.options.path, token);
      const factory = this.options.socketFactory ?? ((u: string) => new WebSocket(u));
      socket = factory(url);
    } catch (error) {
      this.clearConnectPromiseIfCurrent(generation);
      this.closedBy = 'retries';
      this.setStatus('closed', 'connection setup failed');
      throw error;
    }
    if (generation !== this.connectGeneration) {
      this.clearConnectPromiseIfCurrent(generation);
      try {
        socket.close(1000, 'connect aborted');
      } catch {
        // ignore
      }
      throw new Error('connect aborted');
    }
    this.socket = socket;

    let settleOpen: () => void = () => undefined;
    let settleFail: (reason: Error) => void = () => undefined;
    const handshake = new Promise<void>((resolve, reject) => {
      settleOpen = resolve;
      settleFail = reject;
    });

    const isCurrent = () => generation === this.connectGeneration && this.socket === socket;
    let opened = false;

    socket.addEventListener('open', () => {
      if (!isCurrent()) {
        try {
          socket.close(1000, 'connect aborted');
        } catch {
          // ignore
        }
        settleFail(new Error('connect aborted'));
        return;
      }
      opened = true;
      this.clearHandshakeTimer();
      this.openedAt = Date.now();
      this.openCount += 1;
      this.everOpened = true;
      this.closedBy = null;
      // The backoff resets only once this connection proves stable (see
      // the close handler): resetting here would let an accept-then-drop
      // server be retried at the first delay forever.
      this.awaitingPong = false;
      this.setStatus('open');
      this.startHeartbeat();
      if (this.subscribedThread) {
        this.rawSend({ type: 'subscribe', thread_id: this.subscribedThread });
      }
      settleOpen();
    });

    socket.addEventListener('message', event => {
      if (!isCurrent()) {
        return;
      }
      const frame = parseFrame(event.data);
      if (frame) {
        if (frame.type === 'pong') {
          // The heartbeat answer — the connection is alive.
          this.awaitingPong = false;
          if (this.pongTimer !== null) {
            clearTimeout(this.pongTimer);
            this.pongTimer = null;
          }
        }
        this.options.onFrame(frame);
      }
    });

    let closeHandled = false;
    const handleClose = (event: CloseEvent) => {
      if (closeHandled) {
        return;
      }
      closeHandled = true;
      this.clearHandshakeTimer();
      if (!isCurrent() && generation !== this.connectGeneration) {
        // Stale socket from an aborted generation — ignore entirely.
        settleFail(new Error('connect aborted'));
        return;
      }
      this.stopHeartbeat();
      if (this.socket === socket) {
        this.socket = null;
      }
      this.clearConnectPromiseIfCurrent(generation);
      if (this.state === 'closed' || generation !== this.connectGeneration) {
        return;
      }
      if (event.code === AUTH_CLOSE_CODE) {
        // The token was rejected — no retry can succeed before a new sign-in.
        this.setStatus('unauthorized', 'token rejected');
        settleFail(new Error('token rejected'));
        return;
      }
      // Agent-level rejections (4003 forbidden, 4404 not found) never recover
      // on retry — surface them as terminal instead of reconnect-looping.
      if (event.code === 4003 || event.code === 4404) {
        const reason = `server closed the connection: ${event.code}`;
        this.closedBy = 'server';
        this.setStatus('closed', reason);
        settleFail(new Error(reason));
        return;
      }
      if (!opened) {
        // A refused handshake carries no code — ask the server why, while
        // the usual retry runs.
        this.probeRefusal();
      }
      if (!this.everOpened && this.initialAttempts >= this.options.initialAttempts) {
        // Handshake rejected and the background retries ran out (HTTP
        // rejections surface as a generic 1006): stop hammering the server
        // until the app returns to the foreground or the user asks.
        this.closedBy = 'retries';
        this.setStatus('closed', 'connection refused');
        settleFail(new Error('connection refused'));
        return;
      }
      // A refused first handshake is usually transient (radio coming up,
      // network switch, server restarting): reject the caller so the UI is
      // not blocked, but keep retrying in the background so the thread
      // recovers on its own.
      // A connection that stayed up past the stable window earns a fresh
      // backoff; a flap keeps the attempt count it had.
      if (
        opened &&
        this.openedAt !== null &&
        Date.now() - this.openedAt >= this.options.stableConnectionMs
      ) {
        this.attempt = 0;
      }
      this.openedAt = null;
      settleFail(new Error('connection refused'));
      this.scheduleReconnect(closeDetail(event));
    };
    socket.addEventListener('close', handleClose);

    // Bound the handshake: a socket stuck in `connecting` gets closed and,
    // if the platform never delivers the close event for it, the refusal
    // path runs anyway so the retry loop takes over.
    this.clearHandshakeTimer();
    this.handshakeTimer = setTimeout(() => {
      this.handshakeTimer = null;
      if (opened || closeHandled || !isCurrent()) {
        return;
      }
      try {
        socket.close();
      } catch {
        // ignore — the forced refusal below still runs
      }
      if (!closeHandled && isCurrent()) {
        handleClose({ code: 1006, reason: 'handshake timeout' } as CloseEvent);
      }
    }, this.options.handshakeTimeoutMs);

    socket.addEventListener('error', () => {
      // The close event follows with the actionable code; nothing to do here.
    });

    await handshake;
  }

  /** Sends a user turn; returns false when the socket is not open. */
  sendUserTurn(frame: Omit<UserTurnFrame, 'type'>): boolean {
    // Attachments must travel as `messages[].content` blocks — the server
    // drops a top-level `attachments` field on ChatTurnBody.
    const body: UserTurnFrame = { type: 'user_turn', ...serializeUserTurn(frame) };
    return this.rawSend(body);
  }

  /** (Re)attaches this connection to a thread — used on reconnect and screen switches. */
  subscribe(threadId: string): boolean {
    this.subscribedThread = threadId;
    return this.rawSend({ type: 'subscribe', thread_id: threadId });
  }

  cancel(threadId: string): boolean {
    return this.rawSend({ type: 'cancel', thread_id: threadId });
  }

  /** Publishes this device's tool set for the connected agent session. */
  sendDeviceToolsRegister(
    tools: {
      name: string;
      description: string;
      input_schema: Record<string, unknown>;
      requires_confirmation: boolean;
    }[],
  ): boolean {
    return this.rawSend({ type: 'device_tools.register', tools });
  }

  /** Answers a `device_tool_call` with the on-device execution result. */
  sendDeviceToolResult(callId: string, result: { output?: unknown; error?: string }): boolean {
    return this.rawSend({ type: 'device_tool_result', call_id: callId, ...result });
  }

  ping(): boolean {
    return this.rawSend({ type: 'ping' });
  }

  /** Sends any client frame verbatim — the session socket multiplexes several
   *  concerns (pushes, device presence) over one connection by frame type. */
  sendFrame(frame: ClientFrame): boolean {
    return this.rawSend(frame);
  }

  close(): void {
    this.connectGeneration += 1;
    this.connectPromise = null;
    this.closedBy = 'client';
    this.setStatus('closed');
    this.stopHeartbeat();
    this.clearHandshakeTimer();
    this.openedAt = null;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.socket?.close(1000, 'client closed');
    this.socket = null;
    // A later connect() on this instance is a fresh session: a refused
    // handshake must get the full initial-retry budget again.
    this.everOpened = false;
    this.initialAttempts = 0;
    this.attempt = 0;
  }

  /**
   * App returned to the foreground: probe an open socket right away and
   * reconnect immediately instead of waiting out a pending backoff. Timers
   * are throttled in the background, so without this a socket killed by
   * the OS would only be noticed on the next heartbeat tick.
   */
  resume(): void {
    if (this.state === 'open') {
      this.awaitingPong = false;
      if (this.ping()) {
        this.awaitingPong = true;
        this.armPongTimeout();
      }
      return;
    }
    if (this.state === 'closed' && this.closedBy === 'retries') {
      // The network may be back; start over with a fresh retry budget.
      this.restartRetries();
      this.connectNow();
      return;
    }
    if (this.state !== 'reconnecting' && this.state !== 'connecting') {
      return;
    }
    this.connectNow();
  }

  /**
   * The user asked for a connection (a Reconnect tap, a send): connect now
   * from any `closed` state but the client's own close(), with a fresh retry
   * budget, or skip a pending backoff. An open, connecting or unauthorized
   * socket is left alone.
   */
  reconnect(): void {
    if (this.state === 'closed') {
      if (this.closedBy === 'client') {
        return;
      }
      this.restartRetries();
    } else if (this.state !== 'reconnecting') {
      return;
    }
    this.connectNow();
  }

  private restartRetries(): void {
    this.closedBy = null;
    this.initialAttempts = 0;
    this.attempt = 0;
  }

  private connectNow(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    void this.connect().catch(() => undefined);
  }

  private probeRefusal(): void {
    const probe = this.options.probeRejection;
    if (!probe || this.probing) {
      return;
    }
    this.probing = true;
    const generation = this.connectGeneration;
    const opens = this.openCount;
    void probe()
      .catch(() => null)
      .then(rejection => {
        this.probing = false;
        const stale =
          generation !== this.connectGeneration ||
          opens !== this.openCount ||
          this.state === 'unauthorized';
        if (rejection === null || stale) {
          return;
        }
        this.rejectAfterProbe(rejection);
      });
  }

  /** Ends the socket for a rejection the probe found, as its close code would. */
  private rejectAfterProbe(rejection: HandshakeRejection): void {
    // Abandon a retry in flight and any pending one.
    this.connectGeneration += 1;
    this.connectPromise = null;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopHeartbeat();
    this.clearHandshakeTimer();
    this.openedAt = null;
    const socket = this.socket;
    this.socket = null;
    try {
      socket?.close(1000, 'handshake rejected');
    } catch {
      // ignore
    }
    if (rejection === 'unauthorized') {
      this.closedBy = null;
      this.setStatus('unauthorized', 'token rejected (probe)');
    } else {
      // Like a 4003/4404 close: only the user's reconnect() retries, never
      // resume() — even when the answer lands after the retries ran out.
      this.closedBy = 'server';
      this.setStatus('closed', `server rejected the connection: ${rejection}`);
    }
  }

  private rawSend(frame: ClientFrame): boolean {
    if (this.state !== 'open' || this.socket === null) {
      return false;
    }
    try {
      this.socket.send(JSON.stringify(frame));
    } catch {
      // The platform socket is already closing/closed even though no close
      // event landed yet. Report the frame as unsent and force the close
      // path so a reconnect is scheduled instead of throwing into callers
      // (heartbeat, send) that only expect a boolean.
      try {
        this.socket.close();
      } catch {
        // ignore
      }
      return false;
    }
    return true;
  }

  private clearHandshakeTimer(): void {
    if (this.handshakeTimer !== null) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
  }

  private scheduleReconnect(reason?: string): void {
    const delay =
      this.options.reconnectDelaysMs[
        Math.min(this.attempt, this.options.reconnectDelaysMs.length - 1)
      ];
    this.attempt += 1;
    if (!this.everOpened) {
      this.initialAttempts += 1;
    }
    const detail = reason
      ? `attempt ${this.attempt} in ${delay}ms · ${reason}`
      : `attempt ${this.attempt} in ${delay}ms`;
    this.setStatus('reconnecting', detail);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      // Internal attempt: no caller holds the promise, and terminal
      // outcomes already surface through onStatus — swallow the rejection
      // (a client close() racing an in-flight attempt aborts it).
      void this.connect().catch(() => undefined);
    }, delay);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.awaitingPong = false;
    this.heartbeat = setInterval(() => {
      if (this.awaitingPong) {
        // The previous ping was never answered — a half-open socket keeps
        // accepting writes with no error while the server side is gone.
        // Force it closed so the close path schedules a reconnect.
        try {
          this.socket?.close();
        } catch {
          // ignore
        }
        return;
      }
      if (this.ping()) {
        this.awaitingPong = true;
        this.armPongTimeout();
      }
    }, this.options.heartbeatMs);
  }

  /**
   * Bound the wait for a pong independently of the heartbeat interval:
   * otherwise a socket that dies right after a tick is only noticed at the
   * next one (a full interval later).
   */
  private armPongTimeout(): void {
    if (this.pongTimer !== null) {
      clearTimeout(this.pongTimer);
    }
    this.pongTimer = setTimeout(() => {
      this.pongTimer = null;
      if (!this.awaitingPong) {
        return;
      }
      try {
        this.socket?.close();
      } catch {
        // ignore
      }
    }, this.options.pongTimeoutMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeat !== null) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    if (this.pongTimer !== null) {
      clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  private setStatus(status: ChatConnectionStatus, detail?: string): void {
    this.state = status;
    logConnection({ socket: this.options.name, status, detail });
    this.options.onStatus(status, detail);
  }

  private wsUrl(baseUrl: string, path: string, token: string): string {
    const http = new URL(baseUrl);
    const scheme = http.protocol === 'http:' ? 'ws' : 'wss';
    // Keep a deployment sub-path (https://corp.example.com/octop/): the
    // socket lives under the same prefix as the REST API.
    const prefix = http.pathname.replace(/\/+$/, '');
    return `${scheme}://${http.host}${prefix}${path}?token=${encodeURIComponent(token)}`;
  }
}

/**
 * Close code and reason for diagnostics when the platform supplies them
 * (an abnormal drop surfaces as 1006 with no reason; proxies that send a
 * reason make field reports far more actionable).
 */
function closeDetail(event: { code?: number; reason?: string }): string | undefined {
  const code = typeof event.code === 'number' ? event.code : undefined;
  const reason = typeof event.reason === 'string' ? event.reason.trim() : '';
  if (code === undefined && !reason) {
    return undefined;
  }
  return reason ? `close ${code ?? ''} (${reason})` : `close ${code}`;
}

/** Parses an inbound frame; unknown frame types pass through (forward-compat), garbage drops. */
export function parseFrame(raw: unknown): ServerFrame | null {
  if (typeof raw !== 'string') {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === 'object' && parsed !== null && 'type' in parsed) {
      return parsed as ServerFrame;
    }
    return null;
  } catch {
    return null;
  }
}
