import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';

import { cleanKey, keyHint as hintFor, type RealtimeEndpoint } from '@/core/voice-call/realtime';
import {
  CALL_ENDPOINT_STORAGE,
  CALL_KEY_STORAGE,
  CALL_PREFS_STORAGE,
  DEFAULT_CALL_ENDPOINT,
  DEFAULT_CALL_PREFS,
  parseCallEndpoint,
  parseCallPrefs,
  serializeCallEndpoint,
  serializeCallPrefs,
  withAgentVoice,
  type CallEndpoint,
  type CallPrefs,
} from '@/core/voice-call/settings';
import type { SecureStorage } from '@/platform/secure-storage';

export interface VoiceCallSettingsStoreState {
  ready: boolean;
  prefs: CallPrefs;
  keyHint: string | null;
  endpoint: CallEndpoint;
  update: (patch: Partial<CallPrefs>) => void;
  setAgentVoice: (agentId: string, voice: string | null) => void;
  saveKey: (key: string) => Promise<void>;
  removeKey: () => Promise<void>;
  saveEndpoint: (endpoint: CallEndpoint) => Promise<void>;
  readEndpoint: () => Promise<RealtimeEndpoint | null>;
  hydrate: () => Promise<void>;
}

let storage: SecureStorage | null = null;
/** Changes made before hydrate finishes; null once storage has answered. */
let pending: ((value: CallPrefs) => CallPrefs)[] | null = [];

export function configureVoiceCallSettingsStore(next: SecureStorage): void {
  storage = next;
}

export const useVoiceCallSettingsStore = create<VoiceCallSettingsStoreState>((set, get) => {
  const commit = (change: (value: CallPrefs) => CallPrefs): void => {
    const next = change(get().prefs);
    set({ prefs: next });
    if (pending) {
      pending.push(change);
      return;
    }
    if (storage) {
      void storage.set(CALL_PREFS_STORAGE, serializeCallPrefs(next)).catch(() => undefined);
    }
  };

  return {
    ready: false,
    prefs: DEFAULT_CALL_PREFS,
    keyHint: null,
    endpoint: DEFAULT_CALL_ENDPOINT,
    update: (patch: Partial<CallPrefs>) => commit(value => ({ ...value, ...patch })),
    setAgentVoice: (agentId: string, voice: string | null) =>
      commit(value => withAgentVoice(value, agentId, voice)),
    saveKey: async (raw: string) => {
      if (!storage) {
        throw new Error('voice call settings store is not configured');
      }
      const key = cleanKey(raw);
      if (!key) {
        throw new Error('invalid key');
      }
      await storage.set(CALL_KEY_STORAGE, key);
      set({ keyHint: hintFor(key) });
    },
    removeKey: async () => {
      if (!storage) {
        throw new Error('voice call settings store is not configured');
      }
      await storage.delete(CALL_KEY_STORAGE);
      set({ keyHint: null });
    },
    saveEndpoint: async (next: CallEndpoint) => {
      if (!storage) {
        throw new Error('voice call settings store is not configured');
      }
      await storage.set(CALL_ENDPOINT_STORAGE, serializeCallEndpoint(next));
      set({ endpoint: next });
    },
    readEndpoint: async (): Promise<RealtimeEndpoint | null> => {
      if (!storage) {
        return null;
      }
      const key = await storage.get(CALL_KEY_STORAGE).catch(() => null);
      const apiKey = key ? cleanKey(key) : null;
      const { endpoint } = get();
      return apiKey ? { apiKey, url: endpoint.url, model: endpoint.model } : null;
    },
    hydrate: async () => {
      if (!storage) {
        pending = null;
        set({ ready: true });
        return;
      }
      const read = (key: string) => storage!.get(key).catch(() => null);
      const [rawPrefs, rawEndpoint, key] = await Promise.all([
        read(CALL_PREFS_STORAGE),
        read(CALL_ENDPOINT_STORAGE),
        read(CALL_KEY_STORAGE),
      ]);
      const queued = pending ?? [];
      pending = null;
      let next = parseCallPrefs(rawPrefs);
      for (const change of queued) {
        next = change(next);
      }
      if (queued.length > 0) {
        void storage.set(CALL_PREFS_STORAGE, serializeCallPrefs(next)).catch(() => undefined);
      }
      set({
        prefs: next,
        endpoint: parseCallEndpoint(rawEndpoint),
        keyHint: key ? hintFor(key) : null,
        ready: true,
      });
    },
  };
});

/** Compatibility hook: full settings object (same shape as the old Context). */
export function useVoiceCallSettings(): Omit<VoiceCallSettingsStoreState, 'hydrate'> {
  return useVoiceCallSettingsStore(
    useShallow(s => ({
      ready: s.ready,
      prefs: s.prefs,
      keyHint: s.keyHint,
      endpoint: s.endpoint,
      update: s.update,
      setAgentVoice: s.setAgentVoice,
      saveKey: s.saveKey,
      removeKey: s.removeKey,
      saveEndpoint: s.saveEndpoint,
      readEndpoint: s.readEndpoint,
    })),
  );
}
