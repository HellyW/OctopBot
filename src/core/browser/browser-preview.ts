import type { BrowserSessionInfo, BrowserTab } from './browser-session';

/** Display throttle for the in-chat preview: the stream runs ~12 fps, the
 * card only needs to read as alive, so it paints at most twice a second. */
export const PREVIEW_FRAME_INTERVAL_MS = 500;

export function shouldPaintPreviewFrame(lastPaintedAt: number, now: number): boolean {
  return now - lastPaintedAt >= PREVIEW_FRAME_INTERVAL_MS;
}

export interface BrowserPreviewInfo {
  title: string;
  url: string;
  host: string;
  controlOwner: 'agent' | 'user';
}

/** What the card header shows: active tab first, session as fallback. */
export function previewInfo(
  tabs: BrowserTab[],
  session: BrowserSessionInfo | null,
): BrowserPreviewInfo {
  const active = tabs.find(tab => tab.active) ?? tabs[0];
  const url = active?.url || session?.currentUrl || '';
  let host = '';
  try {
    host = url ? new URL(url).host : '';
  } catch {
    host = '';
  }
  return {
    title: active?.title || host,
    url,
    host,
    controlOwner: session?.controlOwner ?? 'agent',
  };
}
