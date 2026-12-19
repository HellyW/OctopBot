import type { AgentSummary } from '@/core/api/types';

/**
 * Route param that marks a conversation opened straight from the chat home
 * (the user already sees "their" chat, so there is nothing to transition to).
 * The chat stack reads it to skip the screen animation and swap in place.
 */
export const CHAT_ENTER_PARAM = 'enter';
export const CHAT_ENTER_INSTANT = 'instant';

/** True when the route params carry the instant-entry marker. */
export function isInstantChatEntry(params: unknown): boolean {
  return (
    typeof params === 'object' &&
    params !== null &&
    CHAT_ENTER_PARAM in params &&
    (params as Record<string, unknown>)[CHAT_ENTER_PARAM] === CHAT_ENTER_INSTANT
  );
}

let freshChatRisePending = false;
let chatHomeAgentPending: AgentSummary | null = null;
/**
 * The person asked for a blank conversation (the compose button). Stay on
 * the welcome screen until they pick an expert from the roster or relaunch.
 */
let stayOnBlankChat = false;

/**
 * Ask the chat home to replay its bottom-to-top `RiseIn` animation the next
 * time it gains focus (e.g. tapping new conversation from an active thread).
 */
export function markFreshChatRise(): void {
  freshChatRisePending = true;
  stayOnBlankChat = true;
}

/** Keep the welcome screen up, including while a resume is still in flight. */
export function holdBlankChat(): void {
  stayOnBlankChat = true;
}

/** True after an explicit new conversation until an expert is opened from the roster. */
export function wantsBlankChat(): boolean {
  return stayOnBlankChat;
}

/** Consume the pending fresh-chat rise flag (one-shot). */
export function consumeFreshChatRise(): boolean {
  if (!freshChatRisePending) {
    return false;
  }
  freshChatRisePending = false;
  return true;
}

/** A conversation was entered: the blank-chat hold has served its purpose. */
export function clearBlankChat(): void {
  stayOnBlankChat = false;
}

/** Drop a pending new-chat so the next open resumes the bound conversation. */
export function resetChatEntry(): void {
  freshChatRisePending = false;
  chatHomeAgentPending = null;
  stayOnBlankChat = false;
}

/**
 * Hand an expert picked on the Experts tab to the chat home so it resumes
 * that expert's bound conversation.
 */
export function requestChatHomeAgent(agent: AgentSummary): void {
  stayOnBlankChat = false;
  chatHomeAgentPending = agent;
}

/** Consume the expert requested from the Experts tab (one-shot). */
export function consumeChatHomeAgent(): AgentSummary | null {
  const agent = chatHomeAgentPending;
  chatHomeAgentPending = null;
  return agent;
}
