/**
 * Avatar URL helpers. Pure TypeScript — no react-native imports.
 */

/**
 * True when the URL's path names an SVG file. The query and fragment are
 * ignored, so a cache-busting `?v=2` does not hide the extension.
 */
export function isSvgUrl(url: string): boolean {
  const path = url.trim().split(/[?#]/, 1)[0];
  return path.toLowerCase().endsWith('.svg');
}

/**
 * Resolves an avatar reference for display: absolute URLs and on-device
 * files (`file://`, `content://`, `data:`) pass through; server-relative
 * paths resolve against the session base URL.
 */
export function resolveAvatarUrl(
  iconUrl: string | null | undefined,
  baseUrl: string | null | undefined,
): string | null {
  if (!iconUrl) {
    return null;
  }
  if (/^(https?|file|content|data):/i.test(iconUrl)) {
    return iconUrl;
  }
  return `${baseUrl ?? ''}${iconUrl}`;
}
