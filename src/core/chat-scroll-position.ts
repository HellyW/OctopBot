/**
 * How the transcript reacts when its content height changes.
 *
 * Opening a conversation (or returning to the main chat) must land on
 * the newest message without a visible top-to-bottom scroll: while the
 * list is still settling — history replay, cache merge, markdown and
 * image measurement all grow the content in steps — every growth is
 * anchored to the bottom instantly, never animated. Once settled,
 * streamed growth follows animated only when the reader is already
 * pinned to the bottom; a reader who scrolled up is never pulled down.
 */
export type ContentScrollAction = 'instant-bottom' | 'animated-bottom' | 'none';

/** Quiet period after the last settling growth before going live. */
export const SCROLL_SETTLE_QUIET_MS = 700;

export function decideContentScroll(input: {
  /** Still positioning after open / return / refresh merge. */
  settling: boolean;
  /** One-shot instant anchor requested (history landing, refocus). */
  instant: boolean;
  /** Reader is pinned to (near) the bottom. */
  nearBottom: boolean;
}): ContentScrollAction {
  if (!input.nearBottom) {
    return 'none';
  }
  if (input.settling || input.instant) {
    return 'instant-bottom';
  }
  return 'animated-bottom';
}
