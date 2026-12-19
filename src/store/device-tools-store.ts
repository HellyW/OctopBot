import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import {
  DEVICE_APPROVAL_TIMEOUT_MS,
  enqueueApproval,
  removeApproval,
  unpresentedApprovals,
} from '@/core/device-approval-queue';
import { useSessionSocketStore } from '@/store/session-socket-store';

/** A device-tool call awaiting the user's inline in-conversation approval. */
export interface DeviceConfirmRequest {
  callId: string;
  name: string;
  input: unknown;
  summary: string;
  detail?: string;
  threadId: string | null;
  agentId: string | null;
}

const queueRef: { current: DeviceConfirmRequest[] } = { current: [] };
/**
 * Fork extension: local (main-chat protocol) approvals: the caller awaits the decision
 * in-process instead of receiving a `device_tool_result` over the session
 * socket. A callId with a waiter never touches the socket.
 */
const localWaiters = new Map<string, (approved: boolean) => void>();

function settleLocal(callId: string, approved: boolean): boolean {
  const waiter = localWaiters.get(callId);
  if (!waiter) return false;
  localWaiters.delete(callId);
  waiter(approved);
  return true;
}
const timersRef = new Map<string, ReturnType<typeof setTimeout>>();
const presentedRef: { current: ReadonlyMap<string, number> } = { current: new Map() };

let timedOutMessage = '';
let cancelledMessage = '';

export function bindDeviceToolsStrings(strings: { timedOut: string; cancelled: string }): void {
  timedOutMessage = strings.timedOut;
  cancelledMessage = strings.cancelled;
}

export function clearDeviceToolTimers(): void {
  timersRef.forEach(timer => clearTimeout(timer));
  timersRef.clear();
}

export interface DeviceToolsStoreState {
  queue: DeviceConfirmRequest[];
  presented: ReadonlyMap<string, number>;
  approve: (callId: string) => void;
  cancel: (callId: string) => void;
  present: (threadId: string) => () => void;
  enqueue: (request: DeviceConfirmRequest) => void;
  /** Queue an approval card and await the decision locally. */
  enqueueLocal: (request: DeviceConfirmRequest) => Promise<boolean>;
  take: (callId: string) => DeviceConfirmRequest | null;
  resetQueue: () => void;
  /** Bound by bootstrap to run tool execution after approve. */
  executeCall: (callId: string, name: string, input: unknown) => void;
  setExecuteCall: (fn: (callId: string, name: string, input: unknown) => void) => void;
}

let executeCallImpl: (callId: string, name: string, input: unknown) => void = () => undefined;

function syncQueue(queue: DeviceConfirmRequest[]): void {
  queueRef.current = queue;
  useDeviceToolsStore.setState({ queue });
}

export const useDeviceToolsStore = create<DeviceToolsStoreState>((set, get) => ({
  queue: [],
  presented: new Map(),
  executeCall: (callId, name, input) => executeCallImpl(callId, name, input),
  setExecuteCall: fn => {
    executeCallImpl = fn;
  },
  take: callId => {
    const request = queueRef.current.find(item => item.callId === callId) ?? null;
    if (!request) {
      return null;
    }
    const timer = timersRef.get(callId);
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    timersRef.delete(callId);
    syncQueue(removeApproval(queueRef.current, callId));
    return request;
  },
  enqueue: request => {
    syncQueue(enqueueApproval(queueRef.current, request));
    if (timersRef.has(request.callId)) {
      return;
    }
    timersRef.set(
      request.callId,
      setTimeout(() => {
        timersRef.delete(request.callId);
        if (get().take(request.callId) && !settleLocal(request.callId, false)) {
          useSessionSocketStore.getState().send({
            type: 'device_tool_result',
            call_id: request.callId,
            error: timedOutMessage,
          });
        }
      }, DEVICE_APPROVAL_TIMEOUT_MS),
    );
  },
  enqueueLocal: request =>
    new Promise<boolean>(resolve => {
      localWaiters.set(request.callId, resolve);
      get().enqueue(request);
    }),
  resetQueue: () => {
    clearDeviceToolTimers();
    for (const callId of [...localWaiters.keys()]) {
      settleLocal(callId, false);
    }
    syncQueue([]);
  },
  approve: callId => {
    const request = get().take(callId);
    if (!request) {
      return;
    }
    if (settleLocal(callId, true)) {
      return;
    }
    get().executeCall(request.callId, request.name, request.input);
  },
  cancel: callId => {
    if (get().take(callId) && !settleLocal(callId, false)) {
      useSessionSocketStore.getState().send({
        type: 'device_tool_result',
        call_id: callId,
        error: cancelledMessage,
      });
    }
  },
  present: threadId => {
    const shift = (delta: number) => {
      const prev = presentedRef.current;
      const next = new Map(prev);
      const count = (prev.get(threadId) ?? 0) + delta;
      if (count > 0) {
        next.set(threadId, count);
      } else {
        next.delete(threadId);
      }
      presentedRef.current = next;
      set({ presented: next });
    };
    shift(1);
    return () => shift(-1);
  },
}));

export interface DeviceToolsValue {
  queue: DeviceConfirmRequest[];
  unpresented: DeviceConfirmRequest[];
  approve: (callId: string) => void;
  cancel: (callId: string) => void;
  present: (threadId: string) => () => void;
  online: boolean;
}

export function useDeviceTools(): DeviceToolsValue {
  const status = useSessionSocketStore(s => s.status);
  const state = useDeviceToolsStore(
    useShallow(s => ({
      queue: s.queue,
      presented: s.presented,
      approve: s.approve,
      cancel: s.cancel,
      present: s.present,
    })),
  );
  return {
    queue: state.queue,
    unpresented: unpresentedApprovals(state.queue, state.presented),
    approve: state.approve,
    cancel: state.cancel,
    present: state.present,
    online: status === 'open',
  };
}
