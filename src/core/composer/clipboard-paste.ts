/**
 * What a clipboard paste can become in the composer: a copied screenshot
 * (image data) or a copied file (a `file://` / `content://` reference).
 * Pure parsing — reading the pasteboard and writing the cache file live in
 * `src/platform/clipboard-attachment.ts`.
 */

export type ClipboardPasteKind = 'image' | 'file';

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  zip: 'application/zip',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export function mimeTypeForFilename(filename: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(filename.trim());
  return (match && MIME_BY_EXTENSION[match[1].toLowerCase()]) || 'application/octet-stream';
}

export interface PastedFileRef {
  uri: string;
  filename: string;
  mimeType: string;
}

/**
 * A copied file reaches the clipboard as a URL string (Files on iOS puts a
 * `file://` URL on the pasteboard; Android file managers use `content://`).
 * Anything else — web links, prose — is not a file paste and stays text.
 */
export function parsePastedFileRef(raw: string | null | undefined): PastedFileRef | null {
  const uri = raw?.trim() ?? '';
  if (!uri.startsWith('file://') && !uri.startsWith('content://')) {
    return null;
  }
  const path = uri.split(/[?#]/)[0];
  const last = path.slice(path.lastIndexOf('/') + 1);
  let filename = last;
  try {
    filename = decodeURIComponent(last);
  } catch {
    // A malformed escape keeps the raw segment; it is only a display name.
  }
  if (!filename || filename === '.' || filename === '..') {
    return null;
  }
  return { uri, filename, mimeType: mimeTypeForFilename(filename) };
}

export interface PastedImageData {
  /** Base64 payload without the `data:` prefix. */
  base64: string;
  mimeType: string;
  extension: string;
  /** Decoded byte count, for the upload-size check. */
  byteSize: number;
}

/** Splits an expo-clipboard image data URI into what a cache file needs. */
export function parsePastedImageData(dataUri: string): PastedImageData | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUri.trim());
  if (!match) {
    return null;
  }
  const mimeType = match[1].toLowerCase();
  const base64 = match[2];
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const byteSize = Math.floor((base64.length * 3) / 4) - padding;
  const subtype = mimeType.slice('image/'.length);
  const extension = subtype === 'jpeg' ? 'jpg' : subtype.replace(/[^a-z0-9]/g, '') || 'png';
  return { base64, mimeType, extension, byteSize };
}

/** Decodes base64 without `atob` (Hermes has it, Jest/node may differ). */
export function decodeBase64(base64: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lookup = new Map([...alphabet].map((char, index) => [char, index]));
  const clean = base64.replace(/=+$/, '');
  const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let offset = 0;
  for (const char of clean) {
    const value = lookup.get(char);
    if (value === undefined) {
      continue;
    }
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[offset] = (buffer >> bits) & 0xff;
      offset += 1;
    }
  }
  return bytes.subarray(0, offset);
}
