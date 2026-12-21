/**
 * Which cached files the in-app preview can render directly, and how.
 * Everything else still opens the preview sheet (file info + share +
 * open-with), it just cannot paint the bytes — the share sheet is never
 * the first thing a tap shows.
 *
 * Office documents render through the platform web view: WKWebView on
 * iOS paints Word/Excel/PowerPoint (and iWork) natively, like Quick
 * Look. Android's WebView cannot, so the platform preview sheet falls
 * back to open-with there — that split lives in `src/platform/`, this
 * module only classifies.
 */

export type PreviewKind =
  | 'office'
  | 'pdf'
  | 'markdown'
  | 'text'
  | 'code'
  | 'image'
  | 'video'
  | 'audio'
  | 'archive'
  | 'other';

const EXTENSION_KINDS: Record<string, PreviewKind> = {
  // Office three-piece + OpenDocument + iWork + rich text.
  doc: 'office',
  docx: 'office',
  docm: 'office',
  dot: 'office',
  dotx: 'office',
  xls: 'office',
  xlsx: 'office',
  xlsm: 'office',
  xlt: 'office',
  xltx: 'office',
  ppt: 'office',
  pptx: 'office',
  pptm: 'office',
  pot: 'office',
  potx: 'office',
  pps: 'office',
  ppsx: 'office',
  odt: 'office',
  ods: 'office',
  odp: 'office',
  ott: 'office',
  ots: 'office',
  otp: 'office',
  pages: 'office',
  numbers: 'office',
  key: 'office',
  rtf: 'office',
  pdf: 'pdf',
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown',
  txt: 'text',
  text: 'text',
  log: 'text',
  csv: 'text',
  tsv: 'text',
  ini: 'text',
  conf: 'text',
  env: 'text',
  json: 'code',
  jsonc: 'code',
  xml: 'code',
  html: 'code',
  htm: 'code',
  css: 'code',
  js: 'code',
  mjs: 'code',
  cjs: 'code',
  jsx: 'code',
  ts: 'code',
  mts: 'code',
  tsx: 'code',
  py: 'code',
  java: 'code',
  c: 'code',
  h: 'code',
  cpp: 'code',
  cc: 'code',
  hpp: 'code',
  cs: 'code',
  go: 'code',
  rs: 'code',
  rb: 'code',
  php: 'code',
  swift: 'code',
  kt: 'code',
  kts: 'code',
  sh: 'code',
  bash: 'code',
  zsh: 'code',
  sql: 'code',
  yml: 'code',
  yaml: 'code',
  toml: 'code',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  heic: 'image',
  heif: 'image',
  bmp: 'image',
  tif: 'image',
  tiff: 'image',
  svg: 'image',
  ico: 'image',
  avif: 'image',
  mp4: 'video',
  mov: 'video',
  m4v: 'video',
  webm: 'video',
  mkv: 'video',
  avi: 'video',
  '3gp': 'video',
  mp3: 'audio',
  m4a: 'audio',
  wav: 'audio',
  aac: 'audio',
  ogg: 'audio',
  opus: 'audio',
  flac: 'audio',
  zip: 'archive',
  jar: 'archive',
  epub: 'archive',
  rar: 'archive',
  '7z': 'archive',
  tar: 'archive',
  gz: 'archive',
  tgz: 'archive',
  bz2: 'archive',
  xz: 'archive',
};

const OFFICE_MIME_MARKERS = [
  'msword',
  'wordprocessing',
  'ms-excel',
  'spreadsheet',
  'ms-powerpoint',
  'presentation',
  'opendocument',
  'iwork',
  'rtf',
];

/** Preview route for a file: name extension first, then MIME type. */
export function previewKindFor(fileName: string, mimeType?: string): PreviewKind {
  const dot = fileName.lastIndexOf('.');
  if (dot >= 0 && dot < fileName.length - 1) {
    const byExtension = EXTENSION_KINDS[fileName.slice(dot + 1).toLowerCase()];
    if (byExtension) {
      return byExtension;
    }
  }
  const mime = (mimeType ?? '').toLowerCase().split(';')[0].trim();
  if (!mime) {
    return 'other';
  }
  if (mime === 'application/pdf') return 'pdf';
  if (OFFICE_MIME_MARKERS.some(marker => mime.includes(marker))) return 'office';
  if (mime === 'text/markdown') return 'markdown';
  if (mime === 'application/json' || mime.endsWith('+json') || mime.endsWith('+xml')) {
    return 'code';
  }
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('text/')) return 'text';
  if (
    mime.includes('zip') ||
    mime.includes('compressed') ||
    mime.includes('x-tar') ||
    mime === 'application/epub+zip'
  ) {
    return 'archive';
  }
  return 'other';
}

/** True when the preview sheet can paint the bytes (archives list instead). */
export function isPreviewableFile(fileName: string, mimeType?: string): boolean {
  const kind = previewKindFor(fileName, mimeType);
  return kind !== 'archive' && kind !== 'other';
}
