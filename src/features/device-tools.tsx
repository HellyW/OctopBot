import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { formatDeviceToolCall } from '@/core/device-tool-summary';
// Fork extension: server-presence detection for the local device protocol.
import { noteServerDevicePresence } from '@/core/device-protocol';
import {
  consentedDeviceTools,
  deviceToolRegisterPayload,
  dispatchDeviceTool,
} from '@/core/device-tools';
import { useAuthStore } from '@/store/auth-store';
import { useCalendarSync } from '@/features/calendar-sync-context';
import {
  bindDeviceToolsStrings,
  clearDeviceToolTimers,
  useDeviceTools,
  useDeviceToolsStore,
} from '@/store/device-tools-store';
import { useSessionSocketStore } from '@/store/session-socket-store';
import { useI18n } from '@/i18n/I18nProvider';
import { buildDeviceTools } from '@/platform/device-tools';
import { haptics } from '@/platform/haptics';

export { useDeviceTools };
export type { DeviceConfirmRequest, DeviceToolsValue } from '@/store/device-tools-store';

/**
 * Device presence: advertise consented tools and park write/actions for
 * inline approval.
 */
export function DeviceToolsBootstrap({ children }: { children: ReactNode }) {
  const { t: strings } = useI18n();
  const { consent } = useCalendarSync();
  const user = useAuthStore(s => s.user);
  const status = useSessionSocketStore(s => s.status);
  const send = useSessionSocketStore(s => s.send);
  const subscribe = useSessionSocketStore(s => s.subscribe);

  const stringsRef = useRef(strings);
  useEffect(() => {
    stringsRef.current = strings;
    bindDeviceToolsStrings({
      timedOut: strings.deviceTools.timedOut,
      cancelled: strings.deviceTools.cancelled,
    });
  }, [strings]);

  const tools = useMemo(() => consentedDeviceTools(buildDeviceTools(), consent), [consent]);
  const toolsRef = useRef(tools);
  useEffect(() => {
    toolsRef.current = tools;
  }, [tools]);

  const sendResult = useCallback(
    (callId: string, result: { output?: unknown; error?: string }) => {
      send({ type: 'device_tool_result', call_id: callId, ...result });
    },
    [send],
  );

  const execute = useCallback(
    async (callId: string, name: string, input: unknown) => {
      const dispatched = await dispatchDeviceTool(toolsRef.current, name, input);
      if (dispatched.ok) {
        sendResult(callId, { output: dispatched.output });
      } else {
        sendResult(callId, { error: dispatched.error });
      }
    },
    [sendResult],
  );

  useEffect(() => {
    useDeviceToolsStore.getState().setExecuteCall((callId, name, input) => {
      haptics.selection();
      void execute(callId, name, input);
    });
  }, [execute]);

  useEffect(() => {
    return () => {
      clearDeviceToolTimers();
    };
  }, []);

  useEffect(() => {
    if (user) {
      return;
    }
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        useDeviceToolsStore.getState().resetQueue();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [user]);

  const handleFrame = useCallback(
    (frame: { type: string; [key: string]: unknown }) => {
      if (frame.type !== 'device_tool_call') {
        return;
      }
      // Fork extension: a real server call proves upstream device
      // presence works — the local protocol layer stands down.
      noteServerDevicePresence();
      const callId = typeof frame.call_id === 'string' ? frame.call_id : '';
      const name = typeof frame.name === 'string' ? frame.name : '';
      if (!callId || !name) {
        return;
      }
      const tool = toolsRef.current.find(candidate => candidate.name === name);
      if (!tool) {
        sendResult(callId, { error: `unknown device tool: ${name}` });
        return;
      }
      if (tool.requiresConfirmation) {
        haptics.notify('warning');
        const text = formatDeviceToolCall(
          tool.name,
          frame.input,
          stringsRef.current.deviceTools.card,
        );
        useDeviceToolsStore.getState().enqueue({
          callId,
          name,
          input: frame.input,
          summary: text.summary,
          detail: text.detail,
          threadId: typeof frame.thread_id === 'string' ? frame.thread_id : null,
          agentId: typeof frame.agent_id === 'string' ? frame.agent_id : null,
        });
      } else {
        void execute(callId, name, frame.input);
      }
    },
    [execute, sendResult],
  );
  const handleFrameRef = useRef(handleFrame);
  useEffect(() => {
    handleFrameRef.current = handleFrame;
  }, [handleFrame]);

  useEffect(
    () =>
      subscribe(frame => {
        if (frame.type === 'device_tool_call') {
          handleFrameRef.current(frame);
        }
      }),
    [subscribe],
  );

  useEffect(() => {
    if (status === 'open') {
      send({ type: 'device_tools.register', tools: deviceToolRegisterPayload(tools) });
    }
  }, [status, tools, send]);

  // The advertised set lives on the server hub keyed by this connection;
  // a hub restart or a silently dropped socket leaves experts reporting
  // "no such capability" while every toggle is on. Re-registering is
  // idempotent (it replaces the set), so refresh on foreground and on a
  // slow timer while open.
  useEffect(() => {
    const register = () => {
      if (useSessionSocketStore.getState().status === 'open') {
        send({
          type: 'device_tools.register',
          tools: deviceToolRegisterPayload(toolsRef.current),
        });
      }
    };
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') register();
    });
    const timer = setInterval(register, 60_000);
    return () => {
      subscription.remove();
      clearInterval(timer);
    };
  }, [send]);

  return children;
}

/** @deprecated Use DeviceToolsBootstrap — kept for import path stability during migration. */
export const DeviceToolsProvider = DeviceToolsBootstrap;
