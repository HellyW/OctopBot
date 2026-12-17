/**
 * Drafts typed while a reply is still running.
 *
 * Send parks the draft on the device. It leaves as an ordinary new turn,
 * one at a time, only after the server releases the current turn. A parked
 * draft can instead be steered into that turn (`steer.ts`), edited back
 * into the composer, or discarded. Nothing here is persisted: leaving the
 * thread drops what never reached the server.
 */

import type { ServerFrame, TurnAttachment } from '../api/types';
import type { ChatConnectionStatus } from './chat-socket';

/** Matches the web console's cap (`CHAT_QUEUE_MAX_ITEMS`). */
export const MESSAGE_QUEUE_LIMIT = 10;

export interface QueuedMessage {
  id: string;
  text: string;
  attachments?: TurnAttachment[];
}

export interface MessageQueueState {
  items: QueuedMessage[];
  /**
   * The server has a turn open on this thread: set by `turn.started` /
   * `turn.resumed` (and kept across an approval pause and an abandoned
   * stop), cleared only by `turn.ended` or an inactive `turn_status`.
   * `done` arrives before the server releases the turn, so a message sent
   * on `done` alone can land in the closing turn as a steer.
   */
  turnOpen: boolean;
  /**
   * A send never left the device. Hold the rest until the connection opens
   * again, a turn starts, or the user sends or retries.
   */
  held: boolean;
  /**
   * The socket's own status. The screen's connection label can read
   * "closed" after a failed history load while the socket is open; the
   * queue follows the socket.
   */
  link: ChatConnectionStatus;
  /** Monotonic seed for local ids. */
  seq: number;
}

export type MessageQueueAction =
  /** An explicit send or retry. Also lifts a hold. */
  | { type: 'enqueue'; text: string; attachments?: TurnAttachment[] }
  /** Put a draft back at the head (a steer the server rejected, or a failed send). */
  | { type: 'prepend'; text: string; attachments?: TurnAttachment[] }
  | { type: 'cancel'; id: string }
  /** The draft left the queue to be sent or steered. */
  | { type: 'sent'; id: string }
  | { type: 'frame'; frame: ServerFrame }
  | { type: 'connection'; status: ChatConnectionStatus }
  | { type: 'deliveryFailed' }
  /**
   * The app stopped waiting for the server to end a stopped turn. The reply
   * is released locally, but the server may still count the thread as busy,
   * so the queue keeps waiting for `turn.ended` or an inactive `turn_status`.
   */
  | { type: 'turnAbandoned' };

export function initialMessageQueueState(): MessageQueueState {
  return { items: [], turnOpen: false, held: false, link: 'idle', seq: 0 };
}

export function reduceMessageQueue(
  state: MessageQueueState,
  action: MessageQueueAction,
): MessageQueueState {
  switch (action.type) {
    case 'enqueue':
      return append(state, action.text, action.attachments, false);
    case 'prepend':
      return append(state, action.text, action.attachments, true);
    case 'cancel':
    case 'sent': {
      const items = state.items.filter(item => item.id !== action.id);
      return items.length === state.items.length ? state : { ...state, items };
    }
    case 'frame':
      return applyFrame(state, action.frame);
    case 'connection': {
      const held = action.status === 'open' ? false : state.held;
      return held === state.held && action.status === state.link
        ? state
        : { ...state, held, link: action.status };
    }
    case 'deliveryFailed':
      return state.held ? state : { ...state, held: true };
    case 'turnAbandoned':
      return state.turnOpen ? state : { ...state, turnOpen: true };
  }
}

function append(
  state: MessageQueueState,
  rawText: string,
  rawAttachments: TurnAttachment[] | undefined,
  atHead: boolean,
): MessageQueueState {
  const text = rawText.trim();
  const attachments = rawAttachments && rawAttachments.length > 0 ? rawAttachments : undefined;
  if (!text && !attachments) {
    return state;
  }
  if (state.items.length >= MESSAGE_QUEUE_LIMIT) {
    return state;
  }
  const seq = state.seq + 1;
  const item: QueuedMessage = { id: `q-${seq}`, text, attachments };
  return {
    ...state,
    seq,
    // A new send means the user is trying again. A restore keeps the hold,
    // so a rejected steer is not fired at a dead socket.
    held: atHead ? state.held : false,
    items: atHead ? [item, ...state.items] : [...state.items, item],
  };
}

function applyFrame(state: MessageQueueState, frame: ServerFrame): MessageQueueState {
  switch (frame.type) {
    case 'turn.started':
    case 'turn.resumed':
      // A turn that starts proves the link works again.
      return state.turnOpen && !state.held ? state : { ...state, turnOpen: true, held: false };
    case 'turn.ended': {
      // An approval pause is not the turn ending. Keep the queue parked.
      const paused = (frame as { hitl_paused?: unknown }).hitl_paused === true;
      if (paused) {
        return state.turnOpen ? state : { ...state, turnOpen: true };
      }
      return state.turnOpen ? { ...state, turnOpen: false } : state;
    }
    case 'turn_status': {
      const active = (frame as { active?: unknown }).active === true;
      return state.turnOpen === active ? state : { ...state, turnOpen: active };
    }
    default:
      return state;
  }
}

/**
 * True when a composer send has to wait: a reply is running (or an approval
 * is open), the server has not released the turn yet, or earlier drafts are
 * still waiting — a new one never jumps ahead of them.
 */
export function shouldQueue(state: MessageQueueState, busy: boolean): boolean {
  return busy || state.turnOpen || state.items.length > 0;
}

/**
 * The draft to send now, or null. Only when the thread is idle on both
 * sides and the socket is open. After an error the queue stays put until
 * the socket has reconnected (or the user sends again).
 */
export function nextQueuedMessage(state: MessageQueueState, busy: boolean): QueuedMessage | null {
  if (busy || state.turnOpen || state.held || state.link !== 'open') {
    return null;
  }
  return state.items[0] ?? null;
}

/** Serialized offline queue for one thread (text + attachment refs only). */
export function serializeMessageQueue(items: readonly QueuedMessage[]): string {
  return JSON.stringify(
    items.slice(0, MESSAGE_QUEUE_LIMIT).map(item => ({
      id: item.id,
      text: item.text,
      attachments: item.attachments,
    })),
  );
}

/** Parse a persisted queue; garbage rows drop, ids are re-seeded unique. */
export function parseMessageQueue(raw: string | null): QueuedMessage[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: QueuedMessage[] = [];
    for (const row of parsed) {
      if (typeof row !== 'object' || row === null) continue;
      const rec = row as Record<string, unknown>;
      const text = typeof rec.text === 'string' ? rec.text : '';
      const attachments = Array.isArray(rec.attachments)
        ? (rec.attachments.filter(
            a =>
              typeof a === 'object' &&
              a !== null &&
              typeof (a as { workspace_path?: unknown }).workspace_path === 'string',
          ) as TurnAttachment[])
        : undefined;
      if (!text.trim() && !(attachments && attachments.length > 0)) continue;
      out.push({
        id: `q-restored-${out.length + 1}`,
        text,
        attachments: attachments && attachments.length > 0 ? attachments : undefined,
      });
      if (out.length >= MESSAGE_QUEUE_LIMIT) break;
    }
    return out;
  } catch {
    return [];
  }
}
