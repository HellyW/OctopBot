/**
 * Which cached files the in-app preview can render directly. Everything
 * else still opens the preview sheet (file info + share), it just cannot
 * paint the bytes — the share sheet is never the first thing a tap shows.
 */

const PREVIEWABLE_EXTENSIONS = new Set([
  'pdf',
  'txt',
  'md',
  'markdown',
  'csv',
  'tsv',
  'json',
  'log',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'heic',
  'svg',
  'mp4',
  'mov',
  'm4v',
  'webm',
  'mp3',
  'm4a',
  'wav',
  'aac',
]);

const PREVIEWABLE_MIME_PREFIXES = ['image/', 'video/', 'audio/', 'text/'];

/** True when the embedded viewer can render this file's bytes. */
export function isPreviewableFile(fileName: string, mimeType?: string): boolean {
  if (mimeType) {
    const mime = mimeType.toLowerCase();
    if (mime === 'application/pdf' || mime === 'application/json') {
      return true;
    }
    if (PREVIEWABLE_MIME_PREFIXES.some(prefix => mime.startsWith(prefix))) {
      return true;
    }
  }
  const dot = fileName.lastIndexOf('.');
  if (dot < 0 || dot === fileName.length - 1) {
    return false;
  }
  return PREVIEWABLE_EXTENSIONS.has(fileName.slice(dot + 1).toLowerCase());
}
