/**
 * Inbound sharing (iOS share extension / Android SEND intent) behind one
 * hook. The native side is expo-share-intent (SDK-matched 8.x; its config
 * plugin in app.json generates the iOS extension target and the Android
 * intent filters). Targets without the native module (web, HarmonyOS
 * until a port is wired) get a hook that simply never fires.
 *
 * Self-built alternative considered and rejected: a hand-rolled extension
 * target + App Group file handoff + Android intent reader is several
 * hundred lines of Swift/Kotlin/Xcode-project surgery to maintain across
 * every Expo SDK bump, for the same behavior this maintained module ships.
 */
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { useShareIntent } from 'expo-share-intent';

import { normalizeSharedContent, type SharedContent } from '@/core/share-intent';

/**
 * Calls `onShared` once per inbound share with normalized content.
 * The native payload is reset immediately so a remount cannot replay it.
 */
export function useInboundShare(onShared: (content: SharedContent) => void): void {
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntent({
    resetOnBackground: false,
    disabled: Platform.OS !== 'ios' && Platform.OS !== 'android',
  });
  const handlerRef = useRef(onShared);
  useEffect(() => {
    handlerRef.current = onShared;
  }, [onShared]);

  useEffect(() => {
    if (!hasShareIntent) {
      return;
    }
    const content = normalizeSharedContent({
      text: shareIntent.text,
      webUrl: shareIntent.webUrl,
      title: shareIntent.meta?.title,
      files: (shareIntent.files ?? []).map(file => ({
        uri: file.path,
        fileName: file.fileName,
        mimeType: file.mimeType,
        fileSize: file.size,
      })),
    });
    resetShareIntent();
    if (content) {
      handlerRef.current(content);
    }
  }, [hasShareIntent, shareIntent, resetShareIntent]);
}
