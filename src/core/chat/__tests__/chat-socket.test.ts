import { ChatSocket, parseFrame } from '../chat-socket';
import type { ChatConnectionStatus } from '../chat-socket';

class FakeSocket {
  static created: FakeSocket[] = [];
  sent: string[] = [];
  private listeners = new Map<string, ((event: Event) => void)[]>();

  constructor(public url: string) {
    FakeSocket.created.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(): void {
    // Not exercised by the tests.
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.emit('close', closeEvent(1000));
  }

  // --- test helpers -------------------------------------------------------
  open(): void {
    this.emit('open', new Event('open'));
  }

  serverMessage(frame: object): void {
    this.emit('message', new MessageEvent('message', { data: JSON.stringify(frame) }));
  }

  serverClose(code: number): void {
    this.emit('close', closeEvent(code));
  }

  private emit(type: string, event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

function closeEvent(code: number): CloseEvent {
  const event = new Event('close');
  Object.defineProperty(event, 'code', { value: code });
  return event as CloseEvent;
}

function makeSocket(overrides: Partial<ConstructorParameters<typeof ChatSocket>[0]> = {}) {
  const statuses: { status: ChatConnectionStatus; detail?: string }[] = [];
  const frames: unknown[] = [];
  const socket = new ChatSocket({
    baseUrl: 'https://octop.example.com',
    path: '/api/agents/a1/chat/ws',
    tokenFactory: () => Promise.resolve('jwt-token'),
    onFrame: frame => frames.push(frame),
    onStatus: (status, detail) => statuses.push({ status, detail }),
    socketFactory: url => new FakeSocket(url) as unknown as WebSocket,
    reconnectDelaysMs: [10, 20],
    // Pinned so the scenarios below do not depend on production defaults.
    heartbeatMs: 30_000,
    pongTimeoutMs: 10_000,
    ...overrides,
  });
  return { socket, statuses, frames };
}

describe('parseFrame', () => {
  it('passes through typed objects', () => {
    expect(parseFrame('{"type":"token","content":"hi"}')).toMatchObject({
      type: 'token',
      content: 'hi',
    });
  });

  it('keeps unknown frame types for forward compatibility', () => {
    expect(parseFrame('{"type":"future.shiny","x":1}')).toMatchObject({ type: 'future.shiny' });
  });

  it('drops garbage, arrays, and non-strings', () => {
    expect(parseFrame('not json')).toBeNull();
    expect(parseFrame('[1,2]')).toBeNull();
    expect(parseFrame({ type: 'token' })).toBeNull();
  });
});

describe('ChatSocket', () => {
  beforeEach(() => {
    FakeSocket.created = [];
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('builds a wss URL with the token and reaches open', async () => {
    const { socket, statuses } = makeSocket();
    const connecting = socket.connect();
    await Promise.resolve();
    const first = FakeSocket.created[0];
    expect(first.url).toBe('wss://octop.example.com/api/agents/a1/chat/ws?token=jwt-token');
    first.open();
    await connecting;
    expect(statuses.at(-1)?.status).toBe('open');
    socket.close();
  });

  it('uses ws:// for cleartext servers', async () => {
    const socket = new ChatSocket({
      baseUrl: 'http://192.168.1.10:8088',
      path: '/api/agents/a1/chat/ws',
      tokenFactory: () => Promise.resolve('t'),
      onFrame: () => undefined,
      onStatus: () => undefined,
      socketFactory: url => new FakeSocket(url) as unknown as WebSocket,
    });
    const connecting = socket.connect();
    await Promise.resolve();
    FakeSocket.created[0].open();
    await connecting;
    expect(FakeSocket.created[0].url.startsWith('ws://192.168.1.10:8088/')).toBe(true);
    socket.close();
  });

  it('delivers parsed frames and forwards sendUserTurn as JSON', async () => {
    const { socket, frames } = makeSocket();
    const connecting = socket.connect();
    await Promise.resolve();
    const first = FakeSocket.created[0];
    first.open();
    await connecting;

    first.serverMessage({ type: 'token', content: 'hello' });
    expect(frames).toHaveLength(1);

    const sent = socket.sendUserTurn({ text: 'ping?' });
    expect(sent).toBe(true);
    expect(JSON.parse(first.sent[0])).toMatchObject({ type: 'user_turn', text: 'ping?' });

    expect(
      socket.sendUserTurn({
        text: 'with pic',
        thread_id: 't1',
        attachments: [
          {
            type: 'image',
            workspace_path: 'inbound/a.png',
            filename: 'a.png',
            media_type: 'image/png',
            url: '/api/agents/a1/media/preview?source=a',
            local_uri: 'file:///x',
          },
        ],
      }),
    ).toBe(true);
    const withPic = JSON.parse(first.sent[1]) as {
      type: string;
      attachments?: unknown;
      messages?: { role: string; content: { type: string; workspace_path?: string }[] }[];
    };
    expect(withPic.type).toBe('user_turn');
    expect(withPic.attachments).toBeUndefined();
    expect(withPic.messages?.[0]?.role).toBe('user');
    expect(withPic.messages?.[0]?.content[0]).toEqual({ type: 'text', text: 'with pic' });
    expect(withPic.messages?.[0]?.content[1]).toMatchObject({
      type: 'image',
      workspace_path: 'inbound/a.png',
    });
    socket.close();
  });

  it('rejects sends while not open', () => {
    const { socket } = makeSocket();
    expect(socket.sendUserTurn({ text: 'x' })).toBe(false);
  });

  it('re-subscribes the active thread after reconnect', async () => {
    jest.useFakeTimers();
    const { socket } = makeSocket();
    const connecting = socket.connect();
    await Promise.resolve();
    const first = FakeSocket.created[0];
    first.open();
    await connecting;
    socket.subscribe('t-1');
    expect(JSON.parse(first.sent[0])).toMatchObject({ type: 'subscribe', thread_id: 't-1' });

    // Abnormal close → reconnect (first delay 10ms) → subscribe replays on the new socket.
    first.serverClose(1006);
    await jest.advanceTimersByTimeAsync(10);
    const second = FakeSocket.created[1];
    expect(second).toBeDefined();
    second.open();
    expect(JSON.parse(second.sent[0])).toMatchObject({ type: 'subscribe', thread_id: 't-1' });
    socket.close();
  });

  it('records the close code in the reconnect status for diagnostics', async () => {
    jest.useFakeTimers();
    const { socket, statuses } = makeSocket();
    const connecting = socket.connect();
    await Promise.resolve();
    FakeSocket.created[0].open();
    await connecting;
    FakeSocket.created[0].serverClose(1006);
    expect(statuses.at(-1)).toMatchObject({
      status: 'reconnecting',
      detail: 'attempt 1 in 10ms · close 1006',
    });
    socket.close();
  });

  it('sendFrame carries any client frame verbatim (session socket multiplexing)', async () => {
    jest.useFakeTimers();
    const { socket, frames } = makeSocket();
    const connecting = socket.connect();
    await Promise.resolve();
    const first = FakeSocket.created[0];
    first.open();
    await connecting;

    expect(socket.sendFrame({ type: 'device_tools.register', tools: [] })).toBe(true);
    expect(JSON.parse(first.sent.at(-1) ?? '{}')).toEqual({
      type: 'device_tools.register',
      tools: [],
    });
    expect(
      socket.sendFrame({ type: 'device_tool_result', call_id: 'c1', error: 'cancelled' }),
    ).toBe(true);
    socket.close();
    expect(socket.sendFrame({ type: 'ping' })).toBe(false);
    expect(frames).toEqual([]);
  });

  it('waitUntilOpen rides out a reconnect and gives up after the timeout', async () => {
    jest.useFakeTimers();
    const { socket } = makeSocket();
    const connecting = socket.connect();
    await Promise.resolve();
    FakeSocket.created[0].open();
    await connecting;
    FakeSocket.created[0].serverClose(1006);

    // Reconnect in 10ms: a send waiting up to 5s sees the socket come back
    // on the next 200ms poll.
    const waiting = socket.waitUntilOpen(5_000);
    await jest.advanceTimersByTimeAsync(10);
    FakeSocket.created[1].open();
    await jest.advanceTimersByTimeAsync(200);
    await expect(waiting).resolves.toBe(true);

    // A socket that never returns: the wait resolves false at the deadline.
    FakeSocket.created[1].serverClose(1006);
    const timingOut = socket.waitUntilOpen(1_000);
    await jest.advanceTimersByTimeAsync(1_100);
    await expect(timingOut).resolves.toBe(false);

    // Terminal states answer at once instead of waiting.
    socket.close();
    await expect(socket.waitUntilOpen(5_000)).resolves.toBe(false);
  });

  it('marks unauthorized on close 4001 and does not reconnect', async () => {
    const { socket, statuses } = makeSocket();
    const connecting = socket.connect();
    await Promise.resolve();
    FakeSocket.created[0].open();
    await connecting;
    FakeSocket.created[0].serverClose(4001);
    expect(statuses.at(-1)).toMatchObject({ status: 'unauthorized' });
    expect(FakeSocket.created).toHaveLength(1);
  });

  it('stops entirely after an explicit close', async () => {
    const { socket } = makeSocket();
    const connecting = socket.connect();
    await Promise.resolve();
    FakeSocket.created[0].open();
    await connecting;
    socket.close();
    expect(FakeSocket.created).toHaveLength(1);
  });

  it('aborts connect when close() runs while the token is being fetched', async () => {
    let releaseToken: (token: string) => void = () => undefined;
    const statuses: ChatConnectionStatus[] = [];
    const socket = new ChatSocket({
      baseUrl: 'https://octop.example.com',
      path: '/api/agents/a1/chat/ws',
      tokenFactory: () =>
        new Promise<string>(resolve => {
          releaseToken = resolve;
        }),
      onFrame: () => undefined,
      onStatus: status => statuses.push(status),
      socketFactory: url => new FakeSocket(url) as unknown as WebSocket,
    });
    const connecting = socket.connect();
    const settled = expect(connecting).rejects.toThrow('connect aborted');
    socket.close();
    releaseToken('late-token');
    await settled;
    expect(FakeSocket.created).toHaveLength(0);
    expect(statuses.at(-1)).toBe('closed');
    expect(socket.status).toBe('closed');
  });

  it('rejects connect on a refused handshake but keeps retrying in the background until the budget runs out', async () => {
    jest.useFakeTimers();
    const { socket, statuses } = makeSocket();
    const connecting = socket.connect();
    await Promise.resolve();
    // Handshake rejection: close fires without any open (generic 1006).
    FakeSocket.created[0].serverClose(1006);
    await expect(connecting).rejects.toThrow('connection refused');
    // The caller is unblocked, the socket is not given up on.
    expect(statuses.at(-1)).toMatchObject({ status: 'reconnecting' });

    // Every retry is refused too: 6 background attempts, then terminal.
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      await jest.advanceTimersByTimeAsync(30);
      expect(FakeSocket.created).toHaveLength(attempt + 1);
      FakeSocket.created[attempt].serverClose(1006);
    }
    expect(statuses.at(-1)).toMatchObject({ status: 'closed', detail: 'connection refused' });
    await jest.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.created).toHaveLength(7);
    expect(socket.status).toBe('closed');
  });

  /** Drives a fresh socket through a refused handshake and all 6 retries. */
  async function exhaustRetries(socket: ChatSocket): Promise<void> {
    const connecting = socket.connect().catch(() => undefined);
    await Promise.resolve();
    FakeSocket.created[0].serverClose(1006);
    await connecting;
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      await jest.advanceTimersByTimeAsync(30);
      FakeSocket.created[attempt].serverClose(1006);
    }
    expect(socket.status).toBe('closed');
  }

  it('resume() starts over after the first-connection retries ran out', async () => {
    jest.useFakeTimers();
    const { socket, statuses } = makeSocket();
    socket.subscribe('thr-1');
    await exhaustRetries(socket);

    // Back in the foreground (network may be back): a new attempt right away.
    socket.resume();
    await jest.advanceTimersByTimeAsync(0);
    expect(FakeSocket.created).toHaveLength(8);
    FakeSocket.created[7].open();
    expect(statuses.at(-1)?.status).toBe('open');
    expect(JSON.parse(FakeSocket.created[7].sent[0])).toMatchObject({
      type: 'subscribe',
      thread_id: 'thr-1',
    });
    socket.close();
  });

  it('a revived socket gets the full retry budget again', async () => {
    jest.useFakeTimers();
    const { socket } = makeSocket();
    await exhaustRetries(socket);

    socket.reconnect();
    await jest.advanceTimersByTimeAsync(0);
    FakeSocket.created[7].serverClose(1006);
    // Still retrying in the background rather than closing at once.
    expect(socket.status).toBe('reconnecting');
    for (let attempt = 8; attempt <= 13; attempt += 1) {
      await jest.advanceTimersByTimeAsync(30);
      FakeSocket.created[attempt].serverClose(1006);
    }
    expect(socket.status).toBe('closed');
    expect(FakeSocket.created).toHaveLength(14);
  });

  it('resume() leaves a server rejection alone; reconnect() retries it on request', async () => {
    jest.useFakeTimers();
    const { socket } = makeSocket();
    const connecting = socket.connect().catch(() => undefined);
    await Promise.resolve();
    FakeSocket.created[0].serverClose(4404);
    await connecting;
    expect(socket.status).toBe('closed');

    socket.resume();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(FakeSocket.created).toHaveLength(1);

    socket.reconnect();
    await jest.advanceTimersByTimeAsync(0);
    expect(FakeSocket.created).toHaveLength(2);
    FakeSocket.created[1].open();
    expect(socket.status).toBe('open');
    socket.close();
  });

  it('reconnect() skips a pending backoff and never revives a client close', async () => {
    jest.useFakeTimers();
    const { socket } = makeSocket();
    const connecting = socket.connect();
    await Promise.resolve();
    FakeSocket.created[0].open();
    await connecting;
    FakeSocket.created[0].serverClose(1006);
    expect(socket.status).toBe('reconnecting');

    // Open and reconnecting sockets: no extra attempt beyond the skipped wait.
    socket.reconnect();
    await jest.advanceTimersByTimeAsync(0);
    expect(FakeSocket.created).toHaveLength(2);
    FakeSocket.created[1].open();
    socket.reconnect();
    await jest.advanceTimersByTimeAsync(0);
    expect(FakeSocket.created).toHaveLength(2);

    socket.close();
    socket.reconnect();
    socket.resume();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.created).toHaveLength(2);
    expect(socket.status).toBe('closed');
  });

  describe('refused handshake probe', () => {
    function makeProbedSocket(
      probe: () => Promise<'unauthorized' | 'forbidden' | 'not_found' | null>,
    ) {
      const statuses: { status: ChatConnectionStatus; detail?: string }[] = [];
      const probeRejection = jest.fn(probe);
      const socket = new ChatSocket({
        baseUrl: 'https://octop.example.com',
        path: '/api/agents/a1/chat/ws',
        tokenFactory: () => Promise.resolve('jwt-token'),
        onFrame: () => undefined,
        onStatus: (status, detail) => statuses.push({ status, detail }),
        socketFactory: url => new FakeSocket(url) as unknown as WebSocket,
        reconnectDelaysMs: [10, 20],
        heartbeatMs: 30_000,
        pongTimeoutMs: 10_000,
        probeRejection,
      });
      return { socket, statuses, probeRejection };
    }

    it('signs out instead of retrying when the token turned out expired', async () => {
      jest.useFakeTimers();
      const { socket, statuses, probeRejection } = makeProbedSocket(() =>
        Promise.resolve('unauthorized'),
      );
      const connecting = socket.connect().catch(() => undefined);
      await Promise.resolve();
      // Server closed before accept: the client only sees 1006.
      FakeSocket.created[0].serverClose(1006);
      await connecting;
      await jest.advanceTimersByTimeAsync(0);
      expect(probeRejection).toHaveBeenCalledTimes(1);
      expect(statuses.at(-1)?.status).toBe('unauthorized');
      await jest.advanceTimersByTimeAsync(60_000);
      expect(FakeSocket.created).toHaveLength(1);
    });

    it('stops the 30 s loop of a socket that once connected', async () => {
      jest.useFakeTimers();
      let verdict: 'unauthorized' | null = null;
      const { socket, statuses, probeRejection } = makeProbedSocket(() => Promise.resolve(verdict));
      const connecting = socket.connect();
      await Promise.resolve();
      FakeSocket.created[0].open();
      await connecting;
      // An ordinary drop of an open socket asks nothing.
      FakeSocket.created[0].serverClose(1006);
      expect(probeRejection).not.toHaveBeenCalled();

      // The token expired meanwhile: the reconnect handshake is refused.
      verdict = 'unauthorized';
      await jest.advanceTimersByTimeAsync(10);
      FakeSocket.created[1].serverClose(1006);
      await jest.advanceTimersByTimeAsync(0);
      expect(statuses.at(-1)?.status).toBe('unauthorized');
      await jest.advanceTimersByTimeAsync(60_000);
      expect(FakeSocket.created).toHaveLength(2);
    });

    it('ends on a missing expert the way close 4404 does', async () => {
      jest.useFakeTimers();
      const { socket, statuses } = makeProbedSocket(() => Promise.resolve('not_found'));
      const connecting = socket.connect().catch(() => undefined);
      await Promise.resolve();
      FakeSocket.created[0].serverClose(1006);
      await connecting;
      await jest.advanceTimersByTimeAsync(0);
      expect(statuses.at(-1)).toMatchObject({ status: 'closed' });
      await jest.advanceTimersByTimeAsync(60_000);
      expect(FakeSocket.created).toHaveLength(1);
    });

    it('keeps retrying when the probe finds nothing, one probe at a time', async () => {
      jest.useFakeTimers();
      let answer: (value: null) => void = () => undefined;
      const { socket, probeRejection } = makeProbedSocket(
        () =>
          new Promise(resolve => {
            answer = resolve;
          }),
      );
      const connecting = socket.connect().catch(() => undefined);
      await Promise.resolve();
      FakeSocket.created[0].serverClose(1006);
      await connecting;
      // The retry fails again while the first probe is still out.
      await jest.advanceTimersByTimeAsync(10);
      FakeSocket.created[1].serverClose(1006);
      expect(probeRejection).toHaveBeenCalledTimes(1);
      answer(null);
      await jest.advanceTimersByTimeAsync(20);
      expect(socket.status).not.toBe('unauthorized');
      expect(FakeSocket.created).toHaveLength(3);
      FakeSocket.created[2].open();
      expect(socket.status).toBe('open');
      socket.close();
    });

    it('ignores a verdict that arrives after the client closed', async () => {
      let answer: (value: 'unauthorized') => void = () => undefined;
      const { socket, statuses } = makeProbedSocket(
        () =>
          new Promise(resolve => {
            answer = resolve;
          }),
      );
      const connecting = socket.connect().catch(() => undefined);
      await Promise.resolve();
      FakeSocket.created[0].serverClose(1006);
      await connecting;
      socket.close();
      answer('unauthorized');
      await Promise.resolve();
      await Promise.resolve();
      expect(statuses.at(-1)?.status).toBe('closed');
    });

    it('still honours a real 4001 close without probing', async () => {
      const { socket, statuses, probeRejection } = makeProbedSocket(() => Promise.resolve(null));
      const connecting = socket.connect().catch(() => undefined);
      await Promise.resolve();
      FakeSocket.created[0].serverClose(4001);
      await connecting;
      expect(statuses.at(-1)?.status).toBe('unauthorized');
      expect(probeRejection).not.toHaveBeenCalled();
    });

    /** Refuses the first handshake and all 6 retries while one probe is out. */
    async function exhaustWhileProbing(socket: ChatSocket): Promise<void> {
      const connecting = socket.connect().catch(() => undefined);
      await Promise.resolve();
      FakeSocket.created[0].serverClose(1006);
      await connecting;
      for (let attempt = 1; attempt <= 6; attempt += 1) {
        await jest.advanceTimersByTimeAsync(20);
        FakeSocket.created[attempt].serverClose(1006);
      }
      expect(socket.status).toBe('closed');
    }

    it('an expired token found after the retries ran out is not retried again', async () => {
      jest.useFakeTimers();
      let answer: (value: 'unauthorized') => void = () => undefined;
      const { socket, statuses, probeRejection } = makeProbedSocket(
        () =>
          new Promise(resolve => {
            answer = resolve;
          }),
      );
      await exhaustWhileProbing(socket);
      expect(probeRejection).toHaveBeenCalledTimes(1);

      answer('unauthorized');
      await jest.advanceTimersByTimeAsync(0);
      expect(statuses.at(-1)?.status).toBe('unauthorized');

      // Neither the foreground nor a send may revive it into another loop.
      socket.resume();
      socket.reconnect();
      await jest.advanceTimersByTimeAsync(60_000);
      expect(FakeSocket.created).toHaveLength(7);
      expect(socket.status).toBe('unauthorized');
    });

    it('a probe rejection is final for resume() but retried on reconnect()', async () => {
      jest.useFakeTimers();
      let answer: (value: 'forbidden') => void = () => undefined;
      const { socket, statuses } = makeProbedSocket(
        () =>
          new Promise(resolve => {
            answer = resolve;
          }),
      );
      await exhaustWhileProbing(socket);

      answer('forbidden');
      await jest.advanceTimersByTimeAsync(0);
      expect(statuses.at(-1)).toMatchObject({
        status: 'closed',
        detail: 'server rejected the connection: forbidden',
      });

      // Unlike spent retries, coming back to the foreground does not retry.
      socket.resume();
      await jest.advanceTimersByTimeAsync(1_000);
      expect(FakeSocket.created).toHaveLength(7);

      socket.reconnect();
      await jest.advanceTimersByTimeAsync(0);
      expect(FakeSocket.created).toHaveLength(8);
      FakeSocket.created[7].open();
      expect(socket.status).toBe('open');
      socket.close();
    });
  });

  it('recovers from a refused first handshake and re-subscribes on the late open', async () => {
    jest.useFakeTimers();
    const { socket, statuses } = makeSocket();
    // The screen records the thread before connecting, as the thread route does.
    socket.subscribe('thr-1');
    const connecting = socket.connect().catch((error: Error) => error.message);
    await Promise.resolve();
    FakeSocket.created[0].serverClose(1006);
    expect(await connecting).toBe('connection refused');

    // Server comes back (restart, radio up): the retry opens and the thread attaches.
    await jest.advanceTimersByTimeAsync(10);
    const second = FakeSocket.created[1];
    second.open();
    expect(statuses.at(-1)?.status).toBe('open');
    expect(JSON.parse(second.sent[0])).toMatchObject({ type: 'subscribe', thread_id: 'thr-1' });
    socket.close();
  });

  it('keeps a deployment sub-path in the socket URL', async () => {
    const socket = new ChatSocket({
      baseUrl: 'https://corp.example.com/octop/',
      path: '/api/agents/a1/chat/ws',
      tokenFactory: () => Promise.resolve('t'),
      onFrame: () => undefined,
      onStatus: () => undefined,
      socketFactory: url => new FakeSocket(url) as unknown as WebSocket,
    });
    const connecting = socket.connect().catch(() => undefined);
    await Promise.resolve();
    expect(FakeSocket.created[0].url).toBe(
      'wss://corp.example.com/octop/api/agents/a1/chat/ws?token=t',
    );
    socket.close();
    await connecting;
  });
});

describe('ChatSocket heartbeat', () => {
  beforeEach(() => {
    FakeSocket.created = [];
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function openFirstSocket() {
    const { socket, statuses } = makeSocket();
    const connecting = socket.connect();
    await Promise.resolve();
    FakeSocket.created[0].open();
    await connecting;
    return { socket, statuses };
  }

  it('reconnects when a heartbeat ping goes unanswered', async () => {
    const { socket, statuses } = await openFirstSocket();
    // First tick answers nothing yet — sends the ping.
    await jest.advanceTimersByTimeAsync(30_000);
    expect(JSON.parse(FakeSocket.created[0].sent.at(-1) ?? '{}')).toMatchObject({ type: 'ping' });
    // No pong within the pong timeout: half-open socket is force-closed,
    // reconnect is scheduled.
    await jest.advanceTimersByTimeAsync(10_000);
    expect(statuses.at(-1)?.status).toBe('reconnecting');
    // Reconnect delay is 10ms — let it fire.
    await jest.advanceTimersByTimeAsync(10);
    await Promise.resolve();
    expect(FakeSocket.created).toHaveLength(2);
    socket.close();
  });

  it('keeps the connection while pong answers each ping', async () => {
    const { socket, statuses } = await openFirstSocket();
    for (let tick = 0; tick < 4; tick += 1) {
      await jest.advanceTimersByTimeAsync(30_000);
      FakeSocket.created[0].serverMessage({ type: 'pong' });
    }
    expect(FakeSocket.created).toHaveLength(1);
    expect(statuses.at(-1)?.status).toBe('open');
    socket.close();
  });

  it('detects a dead socket within the pong timeout, not at the next tick', async () => {
    const { socket, statuses } = await openFirstSocket();
    await jest.advanceTimersByTimeAsync(30_000); // ping goes out
    // 10s of silence is enough — no need to wait for the next 30s tick.
    await jest.advanceTimersByTimeAsync(10_000);
    expect(statuses.at(-1)?.status).toBe('reconnecting');
    socket.close();
  });

  it('resume() probes an open socket and skips the backoff while reconnecting', async () => {
    const { socket, statuses } = await openFirstSocket();
    socket.resume();
    expect(JSON.parse(FakeSocket.created[0].sent.at(-1) ?? '{}')).toMatchObject({ type: 'ping' });

    FakeSocket.created[0].serverClose(1006);
    expect(statuses.at(-1)?.status).toBe('reconnecting');
    socket.resume(); // foreground return: reconnect now, not after the 10ms delay
    await Promise.resolve(); // the token lookup precedes socket creation
    expect(FakeSocket.created).toHaveLength(2);
    socket.close();
  });

  it('registers device tools and answers device tool calls', async () => {
    const { socket } = await openFirstSocket();
    const tools = [
      {
        name: 'calendar.list_events',
        description: 'Read calendar',
        input_schema: { type: 'object' },
        requires_confirmation: false,
      },
    ];
    expect(socket.sendDeviceToolsRegister(tools)).toBe(true);
    expect(JSON.parse(FakeSocket.created[0].sent.at(-1) ?? '{}')).toEqual({
      type: 'device_tools.register',
      tools,
    });
    expect(socket.sendDeviceToolResult('c1', { output: { events: [] } })).toBe(true);
    expect(JSON.parse(FakeSocket.created[0].sent.at(-1) ?? '{}')).toEqual({
      type: 'device_tool_result',
      call_id: 'c1',
      output: { events: [] },
    });
    socket.close();
  });

  it('treats a handshake that never completes as refused and retries', async () => {
    jest.useFakeTimers();
    const { socket, statuses } = makeSocket({ handshakeTimeoutMs: 5_000 });
    const connecting = socket.connect();
    const rejected = expect(connecting).rejects.toThrow('connection refused');
    await Promise.resolve();
    expect(FakeSocket.created).toHaveLength(1);
    // Neither open nor close ever arrives (stalled upgrade).
    await jest.advanceTimersByTimeAsync(5_000);
    await rejected;
    expect(statuses.at(-1)?.status).toBe('reconnecting');
    await jest.advanceTimersByTimeAsync(10);
    expect(FakeSocket.created).toHaveLength(2);
    FakeSocket.created[1].open();
    expect(statuses.at(-1)?.status).toBe('open');
    socket.close();
  });

  it('keeps backing off while the connection flaps, resets after a stable run', async () => {
    jest.useFakeTimers();
    const { socket, statuses } = makeSocket({ stableConnectionMs: 1_000 });
    const connecting = socket.connect();
    await Promise.resolve();
    FakeSocket.created[0].open();
    await connecting;
    // Opens then drops at once, twice: delays grow 10ms -> 20ms instead of
    // restarting at 10ms on every accept-then-drop cycle.
    FakeSocket.created[0].serverClose(1006);
    expect(statuses.at(-1)?.detail).toContain('in 10ms');
    await jest.advanceTimersByTimeAsync(10);
    FakeSocket.created[1].open();
    FakeSocket.created[1].serverClose(1006);
    expect(statuses.at(-1)?.detail).toContain('in 20ms');
    await jest.advanceTimersByTimeAsync(20);
    FakeSocket.created[2].open();
    // This one stays up past the stable window: backoff resets.
    await jest.advanceTimersByTimeAsync(1_500);
    FakeSocket.created[2].serverClose(1006);
    expect(statuses.at(-1)?.detail).toContain('in 10ms');
    socket.close();
  });

  it('recovers after the token lookup fails instead of caching the rejection', async () => {
    let calls = 0;
    const { socket, statuses } = makeSocket({
      tokenFactory: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new Error('storage unavailable'))
          : Promise.resolve('t');
      },
    });
    await expect(socket.connect()).rejects.toThrow('storage unavailable');
    expect(statuses.at(-1)?.status).toBe('closed');
    const connecting = socket.connect();
    await Promise.resolve();
    expect(FakeSocket.created).toHaveLength(1);
    FakeSocket.created[0].open();
    await connecting;
    expect(statuses.at(-1)?.status).toBe('open');
    socket.close();
  });

  it('reports a frame unsent instead of throwing when the platform socket is closing', async () => {
    const { socket, statuses } = makeSocket();
    const connecting = socket.connect();
    await Promise.resolve();
    const first = FakeSocket.created[0];
    first.open();
    await connecting;
    first.send = () => {
      throw new Error('InvalidStateError');
    };
    expect(socket.ping()).toBe(false);
    // The forced close schedules a reconnect rather than leaving a zombie.
    expect(statuses.at(-1)?.status).toBe('reconnecting');
    socket.close();
  });
});
