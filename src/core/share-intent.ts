/**
 * Content shared into the app from other apps (iOS share extension /
 * Android SEND intent, delivered by the platform wrapper). Pure
 * normalization: whatever shape the OS handed over becomes one draft text
 * plus local files to attach. Nothing here auto-sends — shared content
 * lands in the composer for the user to review, like an external prompt.
 */

export interface SharedFile {
  uri: string;
  filename: string;
  mimeType: string;
  byteSize: number | null;
  kind: 'image' | 'file';
}

export interface SharedContent {
  /** Draft text for the composer (title, text and link joined). */
  text: string;
  files: SharedFile[];
}

/** Raw shape from the platform wrapper; every field may be missing. */
export interface RawSharedContent {
  text?: string | null;
  webUrl?: string | null;
  title?: string | null;
  files?:
    | readonly {
        uri?: string | null;
        fileName?: string | null;
        mimeType?: string | null;
        fileSize?: number | null;
      }[]
    | null;
}

export const MAX_SHARED_FILES = 10;
export const MAX_SHARED_TEXT_CHARS = 8000;

function filenameFromUri(uri: string): string {
  const tail = uri.split(/[/?#]/).filter(Boolean).pop();
  return tail ? decodeURIComponentSafe(tail) : 'shared-file';
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Normalizes one share payload, or null when it carries nothing usable
 * (an empty share must not open a blank picker). The link is appended only
 * when the text does not already contain it; the title leads only when it
 * is not already the text.
 */
export function normalizeSharedContent(raw: RawSharedContent): SharedContent | null {
  const text = raw.text?.trim() ?? '';
  const webUrl = raw.webUrl?.trim() ?? '';
  const title = raw.title?.trim() ?? '';

  const parts: string[] = [];
  if (title && title !== text && !text.startsWith(title)) {
    parts.push(title);
  }
  if (text) {
    parts.push(text);
  }
  if (webUrl && !text.includes(webUrl)) {
    parts.push(webUrl);
  }

  const files: SharedFile[] = [];
  for (const file of raw.files ?? []) {
    const uri = file.uri?.trim();
    if (!uri || files.length >= MAX_SHARED_FILES) {
      continue;
    }
    const mimeType = file.mimeType?.trim() || 'application/octet-stream';
    files.push({
      uri,
      filename: file.fileName?.trim() || filenameFromUri(uri),
      mimeType,
      byteSize: typeof file.fileSize === 'number' && file.fileSize > 0 ? file.fileSize : null,
      kind: mimeType.startsWith('image/') ? 'image' : 'file',
    });
  }

  const joined = parts.join('\n\n').slice(0, MAX_SHARED_TEXT_CHARS);
  if (!joined && files.length === 0) {
    return null;
  }
  return { text: joined, files };
}
