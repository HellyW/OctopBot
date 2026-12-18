/**
 * Home/lock-screen widget data — the only place the OctopWidgetData
 * native module is touched. iOS writes the snapshot to the App Group and
 * reloads WidgetKit; Android writes SharedPreferences and broadcasts an
 * AppWidget update. Targets without the module (web, HarmonyOS, older
 * builds) silently skip: the widget simply keeps its last snapshot.
 */
import { requireOptionalNativeModule } from 'expo-modules-core';

import {
  buildWidgetSnapshot,
  serializeWidgetSnapshot,
  type WidgetGroupInput,
} from '@/core/widget-snapshot';

interface WidgetDataNativeModule {
  setSnapshot: (json: string) => Promise<void>;
}

const native = requireOptionalNativeModule<WidgetDataNativeModule>('OctopWidgetData');

let lastWritten = '';

/** Writes a fresh snapshot when the drawer tree changed it. Fire-and-forget. */
export function syncWidgetSnapshot(groups: readonly WidgetGroupInput[]): void {
  if (!native) {
    return;
  }
  const snapshot = buildWidgetSnapshot(groups);
  // updatedAt changes every call; compare without it so an unchanged tree
  // does not reload widget timelines on every drawer render.
  const { updatedAt: _ignored, ...stable } = snapshot;
  const fingerprint = JSON.stringify(stable);
  if (fingerprint === lastWritten) {
    return;
  }
  lastWritten = fingerprint;
  void native.setSnapshot(serializeWidgetSnapshot(snapshot)).catch(() => {
    // A failed write (e.g. App Group entitlement stripped by re-signing)
    // must never break the drawer; the next change retries.
    lastWritten = '';
  });
}
