/**
 * Streamed-token coalescing for the thread screen.
 *
 * A model emits tokens far faster than markdown can re-parse a long reply,
 * so deltas collect here and flush on a short cadence (about twenty
 * paints a second — Muse-smooth to read, still cheap to render). The first delta of a turn
 * flushes immediately so the reply starts painting without waiting out a
 * cadence tick, and `flush()` before any structural frame (done, error,
 * approval) puts the complete text on screen at once: the finished reply
 * is never left a tick behind its own ending.
 */

/** Cadence between coalesced paints while a reply streams. */
export const TOKEN_FLUSH_MS = 50;

export interface TokenBuffer {
  /**
   * Adds a delta. Returns the text to paint now — the first delta of a
   * turn — or `null` when the delta only joined the pending paint.
   */
  push: (delta: string) => string | null;
  /** Everything still pending, for a cadence tick or a structural frame. */
  flush: () => string;
  /** Drops pending text and re-arms the immediate first paint. */
  reset: () => void;
  /** Whether anything is waiting for the next paint. */
  pending: () => boolean;
}

export function createTokenBuffer(): TokenBuffer {
  let pendingText = '';
  let paintedThisTurn = false;
  return {
    push: delta => {
      if (!delta) {
        return null;
      }
      if (!paintedThisTurn) {
        paintedThisTurn = true;
        return delta;
      }
      pendingText += delta;
      return null;
    },
    flush: () => {
      const text = pendingText;
      pendingText = '';
      if (text) {
        paintedThisTurn = true;
      }
      return text;
    },
    reset: () => {
      pendingText = '';
      paintedThisTurn = false;
    },
    pending: () => pendingText.length > 0,
  };
}
