import type { ConversationMode, TurnAttachment } from '@/core/api/types';
import type { SharedFile } from '@/core/share-intent';
import type { ModelChoice } from '@/core/composer/model-choice';

/** Composer settings picked on the chat home for the new conversation. */
export interface ComposerHandoff {
  model?: ModelChoice;
  conversationMode?: ConversationMode;
  knowledgeBaseIds?: string[];
}

/** First message composed on the chat home, carried into the thread screen. */
export interface ChatHandoff {
  id: string;
  text: string;
  attachments: TurnAttachment[];
  /**
   * `send` auto-sends on arrival (composer submit, attachment turns).
   * `draft` seeds the composer without sending — suggestion pills carry
   * prompt templates the user completes before sending.
   */
  mode: 'send' | 'draft';
  composer?: ComposerHandoff;
  /** Local files shared in from another app; uploaded on arrival. */
  localFiles?: SharedFile[];
}

// Single in-memory slot. Attachments never travel through route params, so a
// forged deep link cannot reference workspace files or trigger an auto-send.
let slot: ChatHandoff | null = null;
let counter = 0;

/** Stores the handoff and returns the id to pass as the `handoff` route param. */
export function putChatHandoff(
  text: string,
  attachments: TurnAttachment[],
  mode: 'send' | 'draft' = 'send',
  composer?: ComposerHandoff,
  localFiles?: SharedFile[],
): string {
  counter += 1;
  const id = `h${counter}`;
  slot = {
    id,
    text,
    attachments,
    mode,
    ...(composer ? { composer } : {}),
    ...(localFiles && localFiles.length > 0 ? { localFiles } : {}),
  };
  return id;
}

/** Non-consuming peek (unknown ids resolve to null). */
export function getChatHandoff(id: string | undefined): ChatHandoff | null {
  return id && slot?.id === id ? slot : null;
}

/** Consuming take — clears the slot so remounts cannot re-send. */
export function takeChatHandoff(id: string | undefined): ChatHandoff | null {
  const hit = getChatHandoff(id);
  if (hit) {
    slot = null;
  }
  return hit;
}
