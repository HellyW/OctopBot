import { create } from 'zustand';

/**
 * Fork extension: last local device-tool call, for the Connect apps
 * self-check panel. In-memory only — a diagnostic snapshot, never
 * persisted, and `detail` must never carry tool output content (callers
 * pass an error message or a size/count summary, not the payload).
 */
export interface DeviceCallLogEntry {
  name: string;
  /** Epoch milliseconds when the call settled. */
  at: number;
  ok: boolean;
  detail?: string;
}

const DETAIL_LIMIT = 240;

export interface DeviceCallLogStoreState {
  lastCall: DeviceCallLogEntry | null;
  record: (entry: DeviceCallLogEntry) => void;
  clear: () => void;
}

export const useDeviceCallLogStore = create<DeviceCallLogStoreState>(set => ({
  lastCall: null,
  record: entry =>
    set({
      lastCall: {
        ...entry,
        detail: entry.detail ? entry.detail.slice(0, DETAIL_LIMIT) : undefined,
      },
    }),
  clear: () => set({ lastCall: null }),
}));

/**
 * Record a settled local device-tool call. Wiring point for the formal
 * path: the thread screen's local executor (`executeDeviceCall`) should
 * call this with the dispatch outcome (and with `ok: false` when the
 * approval card is denied), so the self-check panel reflects real calls,
 * not only its own test button.
 */
export function recordDeviceCall(
  name: string,
  ok: boolean,
  detail?: string,
  at: number = Date.now(),
): void {
  useDeviceCallLogStore.getState().record({ name, at, ok, detail });
}

/** Most recent recorded call, or null when none has run this session. */
export function useLastDeviceCall(): DeviceCallLogEntry | null {
  return useDeviceCallLogStore(s => s.lastCall);
}
