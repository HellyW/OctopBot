/**
 * One shared payload waiting for the user to pick an expert. Single
 * in-memory slot, like the chat handoff: shared content never travels
 * through route params, so a forged deep link cannot inject a draft.
 */
import type { SharedContent } from '@/core/share-intent';

let slot: SharedContent | null = null;

export function putSharedContent(content: SharedContent): void {
  slot = content;
}

export function peekSharedContent(): SharedContent | null {
  return slot;
}

export function takeSharedContent(): SharedContent | null {
  const hit = slot;
  slot = null;
  return hit;
}
