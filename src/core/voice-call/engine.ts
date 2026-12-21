/**
 * One live voice call between the phone and the realtime model. Pure
 * TypeScript: the socket, the clock and the timers are injected, so the
 * whole conversation logic runs under Jest.
 *
 * The engine owns what a relay server would otherwise do: it opens the
 * model session with the expert's instructions, forwards microphone audio,
 * turns model events into captions / states / interruptions, hands real
 * work to the expert through the task functions, reconnects quietly after
 * the model's idle close (and loudly after a drop or a voice change, telling
 * the new session what was said), and stops at the time limit.
 */
import {
  buildInstructions,
  noteText,
  shortResult,
  taskArguments,
  taskTitle,
  TASK_CANCEL,
  TASK_CONFIRM,
  TASK_RUN,
  taskToolSpecs,
  type CallLine,
  type CallNote,
  type PersonaFile,
  type PromptLocale,
} from './prompts';
import type { CallState } from './policy';
import {
  CallError,
  eventError,
  handshakeStatus,
  isIdleClose,
  parseEvent,
  realtimeHeaders,
  realtimeUrl,
  sessionConfig,
  statusError,
  type CallErrorCode,
  type RealtimeEndpoint,
  OUTPUT_RATE,
} from './realtime';

export const MAX_CALL_SECONDS = 60 * 60;
export const TIME_LIMIT_WARNING_SECONDS = 60;
export const SESSION_READY_TIMEOUT_MS = 10_000;
/** More drops than this within the window end the call instead of reconnecting again. */
export const MAX_DROPS = 3;
export const DROP_WINDOW_MS = 60_000;
const OUTPUT_BYTES_PER_MS = (OUTPUT_RATE * 2) / 1000;

export interface RealtimeSocket {
  send: (data: string) => void;
  close: () => void;
}

export interface SocketHandlers {
  onOpen: () => void;
  onMessage: (data: unknown) => void;
  /** The socket failed; `message` is the platform's text (it may carry the HTTP status). */
  onError: (message: string | null) => void;
  onClose: (code: number | null) => void;
}

export type ConnectSocket = (
  url: string,
  headers: Record<string, string>,
  handlers: SocketHandlers,
) => RealtimeSocket;

export interface Timers {
  set: (run: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
}

const defaultTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: handle => {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

// -- Tasks ------------------------------------------------------------------------------

export type TaskStatus = 'running' | 'confirm' | 'done' | 'failed' | 'cancelled';

/** How a task moved on: `step` a tool's label, `confirm` what needs a yes, `done` the answer. */
export interface TaskEvent {
  kind: 'step' | 'confirm' | 'done' | 'failed' | 'cancelled';
  text: string;
}

export interface TaskHandle {
  cancel: () => void;
  /** Answers the pending approval; false when nothing is waiting. */
  decide: (approve: boolean) => boolean;
  /** The call is over: stop reporting to it. The turn itself carries on in the chat. */
  release: () => void;
}

/** The expert is already answering in this thread (a turn runs, or an approval waits). */
export class TaskBusy extends Error {
  constructor() {
    super('busy');
    this.name = 'TaskBusy';
  }
}

/** (what to do, where to report) → the running task. Throws {@link TaskBusy}. */
export type StartTask = (text: string, onEvent: (event: TaskEvent) => void) => TaskHandle;

/** The task chip on the call screen (the full state each time). */
export interface CallTaskView {
  id: number;
  status: TaskStatus;
  title: string;
  step: string;
  summary: string;
}

export function isTaskActive(task: CallTaskView | null): boolean {
  return task?.status === 'running' || task?.status === 'confirm';
}

// -- Events -----------------------------------------------------------------------------

export type EndReason = 'hangup' | 'time_limit' | 'error';

export type EngineEvent =
  | { type: 'ready' }
  | { type: 'state'; state: CallState }
  /** Drop every queued sample now; audio after this belongs to the next answer. */
  | { type: 'interrupted' }
  /** 24 kHz PCM16LE, base64, in order. */
  | { type: 'audio'; pcm: string }
  | { type: 'transcript'; speaker: 'user' | 'bot'; id: string; text: string; final: boolean }
  | { type: 'notice'; code: 'reconnecting' | 'reconnected' }
  | { type: 'notice'; code: 'time_limit'; secondsLeft: number }
  | { type: 'task'; task: CallTaskView }
  | {
      type: 'ended';
      reason: EndReason;
      seconds: number;
      error: CallErrorCode | null;
      /** What was said, in speaking order (answers cut off unheard are left out). */
      lines: CallLine[];
      voice: string;
    };

export interface CallEngineOptions {
  endpoint: RealtimeEndpoint;
  voice: string;
  greeting: boolean;
  locale: PromptLocale;
  /** The expert's display name. */
  name: string;
  /** The server's timezone, for "It is now …". */
  timezone: string;
  persona: Partial<Record<PersonaFile, string>>;
  /** The thread's recent typed messages, oldest first. */
  recent: readonly CallLine[];
  /** Semantic turn-detection threshold for `smart_turn_v2`. */
  vadThreshold?: number;
  /** Saver mode: the model replies in text; the device reads it aloud. */
  textOnly?: boolean;
  connect: ConnectSocket;
  /** Hands work to the expert as a chat turn; null keeps the call talk-only. */
  startTask?: StartTask | null;
  onEvent: (event: EngineEvent) => void;
  now?: () => number;
  timers?: Timers;
}

interface Line {
  role: 'user' | 'assistant';
  text: string;
  final: boolean;
  /** Assistant lines: whether any of its audio was played. */
  audio: boolean;
  keep: boolean;
}

interface Upstream {
  socket: RealtimeSocket;
  ready: boolean;
}

/** Bytes in a base64 string, without decoding it. */
export function base64Bytes(value: string): number {
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((value.length * 3) / 4) - padding);
}

export class CallEngine {
  private readonly options: CallEngineOptions;
  private readonly now: () => number;
  private readonly timers: Timers;
  private voiceId: string;
  private upstream: Upstream | null = null;
  private startedAt: number | null = null;
  private readonly lines: Line[] = [];
  private readonly linesById = new Map<string, Line>();
  private response: string | null = null;
  private readonly dropped = new Set<string>();
  private playbackUntil = 0;
  private state: CallState = 'listening';
  private ended = false;
  private switching = false;
  private idleClosed = false;
  private drops: number[] = [];
  private task: TaskHandle | null = null;
  private taskView: CallTaskView | null = null;
  private taskSerial = 0;
  private title = '';
  private step = '';
  /** A function result went in: ask for the spoken answer once the current response ends. */
  private answerAfterResponse = false;
  /** Things the model should hear about (a task finished, needs a yes), sent when it is idle. */
  private notes: CallNote[] = [];
  private readonly pending = new Set<unknown>();
  private listenTimer: unknown = null;

  constructor(options: CallEngineOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? defaultTimers;
    this.voiceId = options.voice;
  }

  get voice(): string {
    return this.voiceId;
  }

  get elapsedSeconds(): number {
    return this.startedAt === null ? 0 : Math.floor((this.now() - this.startedAt) / 1000);
  }

  get isEnded(): boolean {
    return this.ended;
  }

  // -- lifecycle ----------------------------------------------------------------------------

  async start(): Promise<void> {
    try {
      await this.connect(this.voiceId, this.options.greeting);
    } catch (error) {
      this.fail(error);
      return;
    }
    if (this.ended) {
      return;
    }
    this.startedAt = this.now();
    this.emit({ type: 'ready' });
    this.emit({ type: 'state', state: this.state });
    this.later(
      () => {
        this.emit({
          type: 'notice',
          code: 'time_limit',
          secondsLeft: TIME_LIMIT_WARNING_SECONDS,
        });
        this.later(() => {
          this.end('time_limit');
        }, TIME_LIMIT_WARNING_SECONDS * 1000);
      },
      (MAX_CALL_SECONDS - TIME_LIMIT_WARNING_SECONDS) * 1000,
    );
  }

  /** Opens a model session told everything said so far; resolves once it is ready. */
  private connect(voice: string, greet = false): Promise<void> {
    const { endpoint } = this.options;
    const canTask = Boolean(this.options.startTask);
    const instructions = buildInstructions({
      name: this.options.name,
      locale: this.options.locale,
      now: new Date(this.now()),
      timezone: this.options.timezone,
      persona: this.options.persona,
      recent: [...this.options.recent, ...this.callLines()],
      tasks: canTask,
      greeting: greet,
    });
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let upstream: Upstream | null = null;
      const timeout = this.timers.set(() => {
        settle(new CallError('NETWORK_ERROR'));
      }, SESSION_READY_TIMEOUT_MS);
      const settle = (error: CallError | null) => {
        if (settled) {
          return;
        }
        settled = true;
        this.timers.clear(timeout);
        if (error) {
          if (upstream) {
            closeQuietly(upstream.socket);
          }
          reject(error);
          return;
        }
        if (upstream && this.ended) {
          // Hung up while connecting.
          closeQuietly(upstream.socket);
        } else if (upstream) {
          upstream.ready = true;
          this.upstream = upstream;
          this.voiceId = voice;
          if (greet) {
            // Answer now, with no user turn: the greeting line in the instructions says what.
            this.sendUpstream({ type: 'response.create' });
          }
        }
        resolve();
      };
      const socket = this.options.connect(realtimeUrl(endpoint), realtimeHeaders(endpoint), {
        onOpen: () => {
          socket.send(
            JSON.stringify({
              type: 'session.update',
              session: sessionConfig({
                instructions,
                voice,
                tools: canTask ? taskToolSpecs() : null,
                vadThreshold: this.options.vadThreshold,
                textOnly: this.options.textOnly,
              }),
            }),
          );
        },
        onMessage: data => {
          const event = parseEvent(data);
          if (!event) {
            return;
          }
          if (!settled) {
            if (event.type === 'session.updated') {
              settle(null);
            } else if (event.type === 'error') {
              settle(eventError(event.error));
            }
            return;
          }
          if (upstream && this.upstream === upstream) {
            this.onEvent(event);
          }
        },
        onError: message => {
          if (!settled) {
            const status = handshakeStatus(message);
            settle(status === null ? new CallError('NETWORK_ERROR') : statusError(status));
          }
        },
        onClose: () => {
          if (!settled) {
            settle(new CallError('NETWORK_ERROR'));
            return;
          }
          if (upstream) {
            this.onUpstreamClosed(upstream);
          }
        },
      });
      upstream = { socket, ready: false };
    });
  }

  /** The user hung up. */
  hangup(): void {
    this.end('hangup');
  }

  /** The phone's side failed (the microphone would not open): end with this code. */
  abort(code: CallErrorCode): void {
    this.end('error', code);
  }

  private end(reason: EndReason, error: CallErrorCode | null = null): void {
    if (this.ended) {
      return;
    }
    this.ended = true;
    if (this.task) {
      // The task goes on in the chat; the call stops following it.
      this.task.release();
      this.task = null;
    }
    for (const handle of this.pending) {
      this.timers.clear(handle);
    }
    this.pending.clear();
    const upstream = this.upstream;
    this.upstream = null;
    if (upstream) {
      closeQuietly(upstream.socket);
    }
    this.emit({
      type: 'ended',
      reason,
      seconds: this.elapsedSeconds,
      error,
      lines: this.callLines(),
      voice: this.voiceId,
    });
  }

  private fail(error: unknown): void {
    const code: CallErrorCode = error instanceof CallError ? error.code : 'NETWORK_ERROR';
    this.end('error', code);
  }

  // -- phone → call -------------------------------------------------------------------------

  /** One 40 ms frame of 16 kHz PCM16LE (base64). Zeros while muted keep the model's timing. */
  audio(pcm: string): void {
    if (!this.upstream || this.switching || !pcm || this.ended) {
      return;
    }
    this.sendUpstream({ type: 'input_audio_buffer.append', audio: pcm });
  }

  /** Tap on the portrait: stop the answer now. */
  interrupt(): void {
    if (this.ended) {
      return;
    }
    this.cutIn(true);
    this.setState('listening');
  }

  /** A new voice: a new model session (the model fixes its voice per session), told what was said. */
  async switchVoice(voice: string): Promise<void> {
    if (voice === this.voiceId || this.switching || this.ended) {
      return;
    }
    await this.reconnect(voice, false);
  }

  /** The 取消 button on the task chip. */
  cancelTask(): void {
    if (!this.task) {
      return;
    }
    this.task.cancel();
    this.note({ kind: 'cancelledOnScreen' });
  }

  /** The 同意 / 拒绝 buttons on the task chip (the user can also answer out loud). */
  confirmTask(approve: boolean): void {
    if (!this.task?.decide(approve)) {
      return;
    }
    this.showTask('running');
    this.note({ kind: approve ? 'approvedOnScreen' : 'rejectedOnScreen' });
  }

  private cutIn(cancel: boolean): void {
    const playing = this.now() < this.playbackUntil;
    if (this.response !== null) {
      this.dropped.add(this.response);
      if (cancel) {
        this.sendUpstream({ type: 'response.cancel' });
      }
    }
    if (playing || this.response !== null) {
      this.emit({ type: 'interrupted' });
    }
    this.response = null;
    this.playbackUntil = 0;
  }

  private async reconnect(voice: string, quiet: boolean): Promise<void> {
    this.switching = true;
    if (!quiet) {
      this.emit({ type: 'notice', code: 'reconnecting' });
    }
    this.cutIn(false);
    const old = this.upstream;
    this.upstream = null;
    if (old) {
      closeQuietly(old.socket);
    }
    try {
      await this.connect(voice);
    } catch (error) {
      this.switching = false;
      if (!this.ended) {
        this.fail(error);
      }
      return;
    }
    this.switching = false;
    if (this.ended) {
      return;
    }
    if (!quiet) {
      this.emit({ type: 'notice', code: 'reconnected' });
    }
    this.setState('listening');
  }

  private onUpstreamClosed(upstream: Upstream): void {
    if (this.ended || this.upstream !== upstream) {
      return;
    }
    // The model dropped mid-call: a new session, told what was said, unless it keeps dropping.
    const now = this.now();
    this.drops = [...this.drops.filter(at => now - at < DROP_WINDOW_MS), now];
    if (this.drops.length > MAX_DROPS) {
      this.fail(new CallError('NETWORK_ERROR'));
      return;
    }
    const quiet = this.idleClosed;
    this.idleClosed = false;
    void this.reconnect(this.voiceId, quiet);
  }

  // -- call → phone -------------------------------------------------------------------------

  private emit(event: EngineEvent): void {
    this.options.onEvent(event);
  }

  private setState(state: CallState): void {
    if (state !== this.state) {
      this.state = state;
      this.emit({ type: 'state', state });
    }
  }

  private sendUpstream(event: Record<string, unknown>): void {
    if (!this.upstream) {
      return;
    }
    try {
      this.upstream.socket.send(JSON.stringify(event));
    } catch {
      // The socket is closing; its close handler reconnects or ends the call.
    }
  }

  private line(id: string, role: Line['role']): Line {
    let line = this.linesById.get(id);
    if (!line) {
      line = { role, text: '', final: false, audio: false, keep: true };
      this.linesById.set(id, line);
      this.lines.push(line);
    }
    return line;
  }

  /** What was said so far, in speaking order. */
  callLines(): CallLine[] {
    return this.lines
      .filter(line => line.keep && line.text.trim())
      .map(line => ({ role: line.role, text: line.text.trim() }));
  }

  private onEvent(event: Record<string, unknown>): void {
    const kind = typeof event.type === 'string' ? event.type : '';
    const str = (value: unknown) => (typeof value === 'string' ? value : '');
    switch (kind) {
      case 'response.audio.delta':
        this.onAudio(str(event.response_id), str(event.delta));
        break;
      case 'input_audio_buffer.speech_started':
        // A real turn started. Side talk stays an ambient event and never arrives here.
        // The model cancels its answer; the phone drops the queued audio.
        this.cutIn(false);
        this.line(str(event.item_id), 'user');
        this.setState('user_speaking');
        break;
      case 'input_audio_buffer.speech_stopped':
        this.setState('thinking');
        break;
      case 'conversation.item.input_audio_transcription.delta': {
        const id = str(event.item_id);
        const line = this.line(id, 'user');
        line.text = `${str(event.text)}${str(event.stash)}`;
        this.emit({ type: 'transcript', speaker: 'user', id, text: line.text, final: false });
        break;
      }
      case 'conversation.item.input_audio_transcription.completed': {
        const id = str(event.item_id);
        const line = this.line(id, 'user');
        line.text = str(event.transcript);
        line.final = true;
        this.emit({ type: 'transcript', speaker: 'user', id, text: line.text, final: true });
        break;
      }
      case 'response.created': {
        const response = (event.response ?? {}) as Record<string, unknown>;
        this.response = str(response.id);
        this.line(this.response, 'assistant');
        this.setState('thinking');
        break;
      }
      case 'response.audio_transcript.delta': {
        const id = str(event.response_id);
        const line = this.line(id, 'assistant');
        line.text += str(event.delta);
        if (line.audio && !this.dropped.has(id)) {
          this.emit({ type: 'transcript', speaker: 'bot', id, text: line.text, final: false });
        }
        break;
      }
      case 'response.text.delta': {
        // Saver mode: text is the answer; the device speaks it (feature layer).
        const id = str(event.response_id);
        const line = this.line(id, 'assistant');
        line.text += str(event.delta);
        line.audio = true;
        this.setState('bot_speaking');
        if (!this.dropped.has(id)) {
          this.emit({ type: 'transcript', speaker: 'bot', id, text: line.text, final: false });
        }
        break;
      }
      case 'response.text.done': {
        const line = this.line(str(event.response_id), 'assistant');
        line.text = str(event.text) || line.text;
        line.audio = true;
        break;
      }
      case 'response.audio_transcript.done': {
        const line = this.line(str(event.response_id), 'assistant');
        line.text = str(event.transcript) || line.text;
        break;
      }
      case 'response.done':
        this.onResponseDone((event.response ?? {}) as Record<string, unknown>);
        break;
      case 'response.function_call_arguments.done':
        this.onFunctionCall(str(event.call_id), str(event.name), event.arguments);
        break;
      case 'error':
        if (isIdleClose(event.error)) {
          this.idleClosed = true;
        }
        break;
      default:
        break;
    }
  }

  private onAudio(response: string, pcm: string): void {
    if (this.dropped.has(response) || !pcm) {
      return;
    }
    const line = this.line(response, 'assistant');
    if (!line.audio) {
      line.audio = true;
      this.setState('bot_speaking');
      if (line.text) {
        this.emit({
          type: 'transcript',
          speaker: 'bot',
          id: response,
          text: line.text,
          final: false,
        });
      }
    }
    const now = this.now();
    this.playbackUntil = Math.max(now, this.playbackUntil) + base64Bytes(pcm) / OUTPUT_BYTES_PER_MS;
    this.emit({ type: 'audio', pcm });
  }

  private onResponseDone(response: Record<string, unknown>): void {
    const id = typeof response.id === 'string' && response.id ? response.id : (this.response ?? '');
    const line = this.linesById.get(id);
    if (line) {
      // An answer cut off before any of it was heard never happened, as far as the user knows.
      line.keep = line.audio || response.status === 'completed';
      line.final = true;
      if (line.audio && !this.dropped.has(id)) {
        this.emit({ type: 'transcript', speaker: 'bot', id, text: line.text, final: true });
      }
    }
    if (this.response === id) {
      this.response = null;
    }
    if (this.answerAfterResponse) {
      this.answerAfterResponse = false;
      this.sendUpstream({ type: 'response.create' });
    } else {
      this.flushNotes();
    }
    this.listeningAfterPlayback();
  }

  private listeningAfterPlayback(): void {
    if (this.listenTimer !== null) {
      this.timers.clear(this.listenTimer);
      this.pending.delete(this.listenTimer);
    }
    this.listenTimer = this.later(
      () => {
        this.listenTimer = null;
        if (
          this.response === null &&
          (this.state === 'bot_speaking' || this.state === 'thinking')
        ) {
          this.setState('listening');
        }
      },
      Math.max(0, this.playbackUntil - this.now()),
    );
  }

  private later(run: () => void, ms: number): unknown {
    const handle = this.timers.set(() => {
      this.pending.delete(handle);
      if (!this.ended) {
        run();
      }
    }, ms);
    this.pending.add(handle);
    return handle;
  }

  // -- tasks --------------------------------------------------------------------------------

  private onFunctionCall(callId: string, name: string, raw: unknown): void {
    if (!callId) {
      return;
    }
    const output = this.runTool(name, taskArguments(raw));
    this.sendUpstream({
      type: 'conversation.item.create',
      item: { type: 'function_call_output', call_id: callId, output },
    });
    // The model speaks again once it has the result; not while its response is still open.
    if (this.response === null) {
      this.sendUpstream({ type: 'response.create' });
    } else {
      this.answerAfterResponse = true;
    }
  }

  private runTool(name: string, args: Record<string, unknown>): string {
    const out = (fields: Record<string, unknown>) => JSON.stringify(fields);
    const start = this.options.startTask;
    if (name === TASK_RUN && start) {
      const text = typeof args.task === 'string' ? args.task.trim() : '';
      if (!text) {
        return out({ ok: false, error: 'empty task' });
      }
      if (this.task) {
        return out({ ok: false, error: 'another task is running', running: this.title });
      }
      let handle: TaskHandle;
      try {
        handle = start(text, event => {
          this.onTaskEvent(handle, event);
        });
      } catch (error) {
        return out({
          ok: false,
          error:
            error instanceof TaskBusy
              ? 'the Bot is busy answering in the chat'
              : 'could not start the task',
        });
      }
      this.task = handle;
      this.taskSerial += 1;
      this.title = taskTitle(text);
      this.step = '';
      this.showTask('running');
      return out({
        ok: true,
        status: 'started',
        note: 'The Bot is on it. Say so in a few words; the result will come as a message.',
      });
    }
    if (name === TASK_CANCEL) {
      if (!this.task) {
        return out({ ok: false, error: 'no task is running' });
      }
      this.task.cancel();
      return out({ ok: true, status: 'cancelled' });
    }
    if (name === TASK_CONFIRM) {
      if (!this.task?.decide(args.approve === true)) {
        return out({ ok: false, error: 'nothing is waiting for approval' });
      }
      this.showTask('running');
      return out({ ok: true, status: 'continuing' });
    }
    return out({ ok: false, error: `unknown function ${name}` });
  }

  private onTaskEvent(handle: TaskHandle, event: TaskEvent): void {
    if (this.ended || this.task !== handle) {
      return;
    }
    if (event.kind === 'step') {
      this.step = event.text;
      this.showTask('running');
    } else if (event.kind === 'confirm') {
      this.showTask('confirm', event.text);
      this.note({ kind: 'confirm', summary: event.text });
    } else {
      this.task = null;
      const result = shortResult(event.text);
      this.showTask(event.kind, result);
      if (event.kind === 'done') {
        this.note({ kind: 'done', result });
      } else if (event.kind === 'failed') {
        this.note({ kind: 'failed', error: result });
      }
    }
  }

  private showTask(status: TaskStatus, summary = ''): void {
    this.taskView = {
      id: this.taskSerial,
      status,
      title: this.title,
      step: this.step,
      summary,
    };
    this.emit({ type: 'task', task: this.taskView });
  }

  private note(note: CallNote): void {
    this.notes.push(note);
    this.flushNotes();
  }

  /** Tell the model, between answers, and have it speak (never over the user). */
  private flushNotes(): void {
    if (
      this.notes.length === 0 ||
      !this.upstream ||
      this.response !== null ||
      this.answerAfterResponse ||
      this.state === 'user_speaking'
    ) {
      return;
    }
    const notes = this.notes;
    this.notes = [];
    for (const note of notes) {
      this.sendUpstream({
        type: 'conversation.item.create',
        item: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: noteText(note, this.options.locale) }],
        },
      });
    }
    this.sendUpstream({ type: 'response.create' });
  }
}

function closeQuietly(socket: RealtimeSocket | null | undefined): void {
  if (!socket) {
    return;
  }
  try {
    socket.close();
  } catch {
    // already closed
  }
}

/**
 * Opens a session with this key and closes it again; no audio, so nothing is
 * billed. Resolves null when the key works, else the code that explains why not.
 */
export function testRealtimeKey(
  endpoint: RealtimeEndpoint,
  connect: ConnectSocket,
  timers: Timers = defaultTimers,
): Promise<CallErrorCode | null> {
  return new Promise(resolve => {
    let done = false;
    let socket: RealtimeSocket | null = null;
    const finish = (code: CallErrorCode | null) => {
      if (done) {
        return;
      }
      done = true;
      timers.clear(timeout);
      closeQuietly(socket);
      resolve(code);
    };
    const timeout = timers.set(() => {
      finish('NETWORK_ERROR');
    }, SESSION_READY_TIMEOUT_MS);
    socket = connect(realtimeUrl(endpoint), realtimeHeaders(endpoint), {
      onOpen: () => {
        socket?.send(JSON.stringify({ type: 'session.update', session: { modalities: ['text'] } }));
      },
      onMessage: data => {
        const event = parseEvent(data);
        if (event?.type === 'session.updated') {
          finish(null);
        } else if (event?.type === 'error') {
          finish(eventError(event.error).code);
        }
      },
      onError: message => {
        const status = handshakeStatus(message);
        finish(status === null ? 'NETWORK_ERROR' : statusError(status).code);
      },
      onClose: () => {
        finish('NETWORK_ERROR');
      },
    });
  });
}
