/**
 * Drafts typed while a reply is still running.
 *
 * Send parks the draft on the device. It leaves as an ordinary new turn,
 * one at a time, only after the server releases the current turn. A parked
 * draft can instead be steered into that turn (`steer.ts`), edited back
 * into the composer, or discarded. The screen persists items per conversation; leaving or restarting
 * restores them in order.
 */

import type { ServerFrame, TurnAttachment } from '../api/types';
import type { ChatConnectionStatus } from './chat-socket';
import type { PinnedRoute } from '../main-chat';

/** Matches the web console's cap (`CHAT_QUEUE_MAX_ITEMS`). */
export const MESSAGE_QUEUE_LIMIT = 10;

export interface QueuedMessage {
  id: string;
  text: string;
  attachments?: TurnAttachment[];
  /** Send time, so the bubble keeps its real timestamp when it drains. */
  at?: number;
  /** Main chat: this message corrects / supplements the previous one. */
  correction?: boolean;
  /**
   * Main chat: the expert + conversation this message must go to (the one
   * it corrects). Skips routing classification entirely.
   */
  pinned?: PinnedRoute | null;
  /**
   * Main chat: id of the queued message this one corrects, when that
   * message has not been routed yet. Its pin is filled in once it routes
   * (`pinCorrections`); if it is cancelled, the correction routes normally.
   */
  correctsId?: string | null;
  /** Main chat: exchange id to revive (a retry queued behind a reply). */
  entryId?: string;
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
  | {
      type: 'enqueue';
      text: string;
      attachments?: TurnAttachment[];
      at?: number;
      correction?: boolean;
      pinned?: PinnedRoute | null;
      correctsId?: string | null;
      entryId?: string;
    }
  /** Restore persisted items verbatim (ids/correction links intact). */
  | { type: 'restore'; items: QueuedMessage[]; tombstones?: readonly string[] }
  /** A queued message routed: pin the corrections waiting on it to its thread. */
  | { type: 'pinCorrections'; correctsId: string; pinned: PinnedRoute }
  /** Put a draft back at the head (a steer the server rejected, or a failed send). */
  | { type: 'prepend'; text: string; attachments?: TurnAttachment[] }
  | { type: 'cancel'; id: string }
  /** The draft left the queue to be sent or steered. */
  | { type: 'sent'; id: string }
  | { type: 'frame'; frame: ServerFrame }
  | { type: 'connection'; status: ChatConnectionStatus }
  | { type: 'deliveryFailed' }
  /** The user retries / reconnects explicitly: lift a failure hold. */
  | { type: 'resume' }
  /** Move one draft to the head (send it next, ahead of the rest). */
  | { type: 'promote'; id: string }
  /**
   * The app stopped waiting for the server to end a stopped turn. The reply
   * is released locally, but the server may still count the thread as busy,
   * so the queue keeps waiting for `turn.ended` or an inactive `turn_status`.
   */
  | { type: 'turnAbandoned' }
  /**
   * The routed turn this queue was serializing behind settled locally
   * (main chat): its terminal frame may be `done` with the socket closed
   * before `turn.ended` arrives, so waiting for that frame alone strands
   * the queue behind a finished conversation forever.
   */
  | { type: 'turnSettled' };

export function initialMessageQueueState(): MessageQueueState {
  return { items: [], turnOpen: false, held: false, link: 'idle', seq: 0 };
}

export function reduceMessageQueue(
  state: MessageQueueState,
  action: MessageQueueAction,
): MessageQueueState {
  switch (action.type) {
    case 'enqueue':
      return append(state, action, false);
    case 'restore': {
      // Merge by id, never replace wholesale: the queue has three sources
      // (in-memory, secure-store copy, main-chat snapshot/server copy) and
      // whichever resolves last must not erase messages only another
      // source knew about — an unsynced local draft is exactly the one
      // that exists nowhere else. Existing rows keep their place; rows
      // only the restore knows append in restore order. A pin learned by
      // the other copy fills a local row that does not have one yet.
      const items = mergeQueuedMessages(state.items, action.items, action.tombstones);
      const unchanged =
        items.length === state.items.length &&
        items.every((item, index) => item === state.items[index]);
      if (unchanged) return state;
      const seq = items.reduce((max, item) => {
        const match = /^q-(\d+)$/.exec(item.id);
        return match ? Math.max(max, Number(match[1])) : max;
      }, state.seq);
      return { ...state, items, seq };
    }
    case 'resume':
      return state.held ? { ...state, held: false } : state;
    case 'promote': {
      const index = state.items.findIndex(item => item.id === action.id);
      if (index <= 0) return state;
      const items = [...state.items];
      const [item] = items.splice(index, 1);
      items.unshift(item);
      return { ...state, items, held: false };
    }
    case 'pinCorrections': {
      let changed = false;
      const items = state.items.map(item => {
        if (item.correctsId !== action.correctsId || item.pinned) return item;
        changed = true;
        return { ...item, pinned: action.pinned };
      });
      return changed ? { ...state, items } : state;
    }
    case 'prepend':
      return append(state, action, true);
    case 'cancel':
    case 'sent': {
      // Cancelling a message releases corrections aimed at it: they keep
      // their correction label but route on their own instead of pinning
      // to a conversation that will never receive the original.
      const items = state.items
        .filter(item => item.id !== action.id)
        .map(item =>
          action.type === 'cancel' && item.correctsId === action.id
            ? { ...item, correctsId: null, pinned: null }
            : item,
        );
      const released = items.some(
        (item, index) => item !== state.items.filter(row => row.id !== action.id)[index],
      );
      return items.length === state.items.length && !released ? state : { ...state, items };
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
    case 'turnSettled':
      return state.turnOpen ? { ...state, turnOpen: false } : state;
  }
}

function append(
  state: MessageQueueState,
  action: {
    text: string;
    attachments?: TurnAttachment[];
    at?: number;
    correction?: boolean;
    pinned?: PinnedRoute | null;
    correctsId?: string | null;
    entryId?: string;
  },
  atHead: boolean,
): MessageQueueState {
  const text = action.text.trim();
  const attachments =
    action.attachments && action.attachments.length > 0 ? action.attachments : undefined;
  if (!text && !attachments) {
    return state;
  }
  // The cap bounds new drafts. A prepend is a message coming back (a
  // rejected steer / failed send) — refusing it at the cap would lose a
  // message the user already sent once, so it may exceed the cap by one.
  if (!atHead && state.items.length >= MESSAGE_QUEUE_LIMIT) {
    return state;
  }
  const seq = state.seq + 1;
  const item: QueuedMessage = {
    id: `q-${seq}`,
    text,
    attachments,
    at: action.at,
    correction: action.correction === true,
    pinned: action.pinned ?? null,
    correctsId: action.correctsId ?? null,
    entryId: action.entryId,
  };
  let items: QueuedMessage[];
  if (atHead) {
    items = [item, ...state.items];
  } else if (item.correction && item.correctsId) {
    // A correction belongs immediately after the message it corrects (and
    // after any earlier corrections of it), ahead of unrelated topics
    // queued in between — otherwise the expert works on a stale version
    // while the fix waits behind other work.
    const target = state.items.findIndex(row => row.id === item.correctsId);
    if (target < 0 && item.correctsId === 'active') {
      // Correcting the in-flight message before its target is known:
      // next in line, pin filled in when it routes.
      let insert = 0;
      while (insert < state.items.length && state.items[insert].correctsId === 'active') {
        insert += 1;
      }
      items = [...state.items.slice(0, insert), item, ...state.items.slice(insert)];
    } else if (target < 0) {
      items = [...state.items, item];
    } else {
      let insert = target + 1;
      while (insert < state.items.length && state.items[insert].correctsId === item.correctsId) {
        insert += 1;
      }
      items = [...state.items.slice(0, insert), item, ...state.items.slice(insert)];
    }
  } else if (item.correction && item.pinned) {
    // Correcting the turn that is running right now: next in line, behind
    // only earlier corrections of that same turn.
    let insert = 0;
    while (
      insert < state.items.length &&
      state.items[insert].correction &&
      state.items[insert].pinned?.threadId === item.pinned.threadId
    ) {
      insert += 1;
    }
    items = [...state.items.slice(0, insert), item, ...state.items.slice(insert)];
  } else {
    items = [...state.items, item];
  }
  return {
    ...state,
    seq,
    // A new send means the user is trying again. A restore keeps the hold,
    // so a rejected steer is not fired at a dead socket.
    held: atHead ? state.held : false,
    items,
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
 * Union of two queue copies by id. `local` rows keep their order and win
 * field conflicts except a missing pin/correction link, which the other
 * copy may have learned; rows only `incoming` knows append in its order.
 * The cap keeps every local row first (unsynced drafts exist nowhere
 * else), then incoming rows until the cap — never the reverse.
 */
export function mergeQueuedMessages(
  local: readonly QueuedMessage[],
  incoming: readonly QueuedMessage[],
  tombstones?: readonly string[],
): QueuedMessage[] {
  // Tombstones are ids another copy already sent or cancelled: union
  // merging must not resurrect them into a duplicate send.
  const dead = new Set(tombstones ?? []);
  const byId = new Map<string, QueuedMessage>();
  for (const item of local) {
    if (dead.has(item.id)) continue;
    if (!byId.has(item.id)) byId.set(item.id, item);
  }
  const merged = [...byId.values()];
  for (const item of incoming) {
    if (dead.has(item.id)) continue;
    const existing = byId.get(item.id);
    if (!existing) {
      byId.set(item.id, item);
      merged.push(item);
    } else if ((!existing.pinned && item.pinned) || (!existing.correctsId && item.correctsId)) {
      const filled = {
        ...existing,
        pinned: existing.pinned ?? item.pinned ?? null,
        correctsId: existing.correctsId ?? item.correctsId ?? null,
      };
      byId.set(item.id, filled);
      merged[merged.indexOf(existing)] = filled;
    }
  }
  if (merged.length <= MESSAGE_QUEUE_LIMIT) return merged;
  const localIds = new Set(local.map(item => item.id));
  const kept = merged.filter(item => localIds.has(item.id));
  for (const item of merged) {
    if (kept.length >= MESSAGE_QUEUE_LIMIT) break;
    if (!localIds.has(item.id)) kept.push(item);
  }
  return kept;
}

/** True when a new draft would be refused at the cap (caller must say so). */
export function queueIsFull(state: MessageQueueState): boolean {
  return state.items.length >= MESSAGE_QUEUE_LIMIT;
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
export function nextQueuedMessage(
  state: MessageQueueState,
  busy: boolean,
  options?: { ignoreLink?: boolean },
): QueuedMessage | null {
  // Main chat turns run on their own sockets; the main thread's link state
  // must not strand its queue. Busy/turnOpen still serialize strictly.
  if (busy || state.turnOpen || state.held || (!options?.ignoreLink && state.link !== 'open')) {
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
      at: item.at,
      correction: item.correction === true,
      pinned: item.pinned ?? null,
      correctsId: item.correctsId ?? null,
      entryId: item.entryId,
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
      const rawPinned = rec.pinned as Record<string, unknown> | null | undefined;
      const pinned: PinnedRoute | null =
        rawPinned && typeof rawPinned.agentId === 'string' && typeof rawPinned.threadId === 'string'
          ? {
              agentId: rawPinned.agentId,
              agentName: typeof rawPinned.agentName === 'string' ? rawPinned.agentName : '',
              threadId: rawPinned.threadId,
              threadTitle: typeof rawPinned.threadTitle === 'string' ? rawPinned.threadTitle : '',
            }
          : null;
      const wantedId =
        typeof rec.id === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(rec.id) ? rec.id : null;
      out.push({
        id:
          wantedId && !out.some(item => item.id === wantedId)
            ? wantedId
            : `q-restored-${out.length + 1}`,
        text,
        attachments: attachments && attachments.length > 0 ? attachments : undefined,
        at: typeof rec.at === 'number' && Number.isFinite(rec.at) ? rec.at : undefined,
        correction: rec.correction === true,
        pinned,
        correctsId:
          typeof rec.correctsId === 'string' &&
          (rec.correctsId === 'active' || out.some(item => item.id === rec.correctsId))
            ? rec.correctsId
            : null,
        entryId:
          typeof rec.entryId === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(rec.entryId)
            ? rec.entryId
            : undefined,
      });
      if (out.length >= MESSAGE_QUEUE_LIMIT) break;
    }
    return out;
  } catch {
    return [];
  }
}
