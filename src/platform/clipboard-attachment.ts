import * as Clipboard from 'expo-clipboard';

import {
  decodeBase64,
  parsePastedFileRef,
  parsePastedImageData,
  type ClipboardPasteKind,
} from '@/core/composer/clipboard-paste';
import type { PickedImage } from '@/platform/media-picker';

/**
 * Clipboard attachments for the composer — the ONLY place a pasted
 * screenshot / copied file is read off the pasteboard and materialized as
 * a local file the existing upload flow can send (AGENTS.md wrapper
 * hygiene). Probing (`has…`) never reads content, so it cannot trigger the
 * iOS paste-permission prompt; reading does, which is why reads happen
 * only from an explicit paste tap (or the system paste control on iOS,
 * which hands the image over without a prompt — see `paste-button.ios`).
 */

type FileSystemModule = typeof import('expo-file-system');

function loadFileSystem(): FileSystemModule | null {
  try {
    // Lazy, like media-picker: a binary without the module fails closed.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-file-system') as FileSystemModule;
  } catch {
    return null;
  }
}

/**
 * Whether a paste would attach an image right now. Only images are probed:
 * telling a copied file from a copied web link means reading the URL, and
 * reading is what triggers the iOS paste prompt — a focus-time probe must
 * never prompt. Copied files paste through the "+" menu entry instead,
 * where the read is the explicit tap the user just made.
 */
export async function probeClipboardAttachment(): Promise<ClipboardPasteKind | null> {
  try {
    return (await Clipboard.hasImageAsync()) ? 'image' : null;
  } catch {
    // Probe failure reads as an empty clipboard; the "+" menu still works.
    return null;
  }
}

/**
 * Fires when the pasteboard changes, with what it now holds; returns the
 * unsubscribe. The event already carries the content types, so callers can
 * offer/hide paste without a second async probe racing the change.
 */
export function onClipboardChange(callback: (kind: ClipboardPasteKind | null) => void): () => void {
  try {
    const subscription = Clipboard.addClipboardListener(event => {
      callback(event.contentTypes.includes(Clipboard.ContentType.IMAGE) ? 'image' : null);
    });
    return () => subscription.remove();
  } catch {
    return () => undefined;
  }
}

let pasteSeq = 0;

/** Writes pasted image data to the cache as an uploadable file. */
export function materializePastedImage(dataUri: string): PickedImage | null {
  const parsed = parsePastedImageData(dataUri);
  const fs = loadFileSystem();
  if (!parsed || !fs) {
    return null;
  }
  try {
    pasteSeq += 1;
    const filename = `pasted-${Date.now()}-${pasteSeq}.${parsed.extension}`;
    const target = new fs.File(fs.Paths.cache, filename);
    target.create({ overwrite: true });
    target.write(decodeBase64(parsed.base64));
    return { uri: target.uri, filename, mimeType: parsed.mimeType, byteSize: parsed.byteSize };
  } catch {
    return null;
  }
}

/**
 * Reads the pasteboard for an attachment: image data first, then a copied
 * file reference. `null` when there is nothing attachable (or the user
 * declined the iOS paste prompt — indistinguishable from empty).
 */
export async function readClipboardAttachment(): Promise<PickedImage | null> {
  try {
    const image = await Clipboard.getImageAsync({ format: 'png' });
    if (image?.data) {
      return materializePastedImage(image.data);
    }
  } catch {
    // Fall through to the file reference.
  }
  try {
    const url = await Clipboard.getUrlAsync().catch(() => null);
    const ref = parsePastedFileRef(url);
    if (ref) {
      return { uri: ref.uri, filename: ref.filename, mimeType: ref.mimeType };
    }
    // Android file managers put the content URI on the clipboard as text.
    const text = await Clipboard.getStringAsync().catch(() => '');
    const textRef = parsePastedFileRef(text);
    if (textRef) {
      return { uri: textRef.uri, filename: textRef.filename, mimeType: textRef.mimeType };
    }
  } catch {
    return null;
  }
  return null;
}
