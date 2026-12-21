/**
 * Decode a text file's bytes for preview.
 *
 * The preview used to hand the cached `file://` copy to the web view,
 * which guesses an encoding for a charset-less `.md` / `.txt` document
 * and mangles CJK into mojibake. Decoding here is deterministic:
 * BOM first (UTF-8 / UTF-16LE / UTF-16BE), then strict UTF-8, then
 * GB18030 for legacy Chinese files when the runtime offers it.
 */

import { decodeUtf8 } from '@/core/api/utf8';

/** True when every sequence is well-formed UTF-8 (no overlongs/surrogates). */
export function isValidUtf8(bytes: Uint8Array): boolean {
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b < 0x80) {
      i += 1;
      continue;
    }
    let need: number;
    let cp: number;
    let min: number;
    if (b >= 0xc2 && b <= 0xdf) {
      need = 1;
      cp = b & 0x1f;
      min = 0x80;
    } else if (b >= 0xe0 && b <= 0xef) {
      need = 2;
      cp = b & 0x0f;
      min = 0x800;
    } else if (b >= 0xf0 && b <= 0xf4) {
      need = 3;
      cp = b & 0x07;
      min = 0x10000;
    } else {
      return false;
    }
    if (i + need >= bytes.length) {
      return false;
    }
    for (let k = 1; k <= need; k += 1) {
      const c = bytes[i + k];
      if ((c & 0xc0) !== 0x80) {
        return false;
      }
      cp = (cp << 6) | (c & 0x3f);
    }
    if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
      return false;
    }
    i += need + 1;
  }
  return true;
}

function decodeUtf16(bytes: Uint8Array, littleEndian: boolean): string {
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const unit = littleEndian ? bytes[i] | (bytes[i + 1] << 8) : (bytes[i] << 8) | bytes[i + 1];
    out += String.fromCharCode(unit);
  }
  return out;
}

/** Best-effort decode of a text file: BOM → UTF-8 → GB18030 → lossy UTF-8. */
export function decodeTextBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return decodeUtf8(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return decodeUtf16(bytes.subarray(2), true);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeUtf16(bytes.subarray(2), false);
  }
  if (isValidUtf8(bytes)) {
    return decodeUtf8(bytes);
  }
  // Legacy GBK/GB18030 Chinese files are not valid UTF-8; decode them
  // properly where the runtime supports it (Node/tests, some Hermes
  // builds) instead of showing replacement characters.
  for (const label of ['gb18030', 'gbk']) {
    try {
      return new TextDecoder(label, { fatal: true }).decode(bytes);
    } catch {
      // Label unsupported in this runtime; try the next one.
    }
  }
  return decodeUtf8(bytes);
}
