import { createStore, useStore } from 'zustand';

import {
  initialChatTurnState,
  reduceChatTurn,
  type ChatTurnAction,
  type ChatTurnState,
} from '@/core/chat/turn-reducer';

export type ChatTurnStoreState = ChatTurnState & {
  dispatch: (action: ChatTurnAction) => void;
};

/** Per-thread-screen store; create on mount and discard on unmount. */
export function createChatTurnStore(seed?: Partial<ChatTurnState>) {
  return createStore<ChatTurnStoreState>((set, get) => ({
    ...initialChatTurnState(seed),
    dispatch: (action: ChatTurnAction) => {
      set(reduceChatTurn(get(), action));
    },
  }));
}

export type ChatTurnStore = ReturnType<typeof createChatTurnStore>;

/** Subscribe to a per-screen chat turn store (same role as useReducer state). */
export function useChatTurnStore<T>(
  store: ChatTurnStore,
  selector: (state: ChatTurnStoreState) => T,
): T {
  return useStore(store, selector);
}
