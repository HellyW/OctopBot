/**
 * ZIP central-directory listing for the preview sheet: entry names and
 * uncompressed sizes without decompressing anything. Pure TypeScript —
 * the platform layer only reads the cached bytes and hands them here.
 * Returns null for non-ZIP data (rar/7z/tar list as unsupported).
 */

export interface ArchiveEntry {
  name: string;
  /** Uncompressed size in bytes; 0 for directories / unknown. */
  size: number;
  directory: boolean;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const MAX_ENTRIES = 500;

function u16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function u32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

/** Entries of a ZIP archive, or null when the bytes are not a ZIP. */
export function parseZipEntries(bytes: Uint8Array): ArchiveEntry[] | null {
  if (bytes.length < 22) {
    return null;
  }
  // End of central directory sits in the last 64KiB + 22 bytes.
  const scanStart = Math.max(0, bytes.length - (65536 + 22));
  let eocd = -1;
  for (let i = bytes.length - 22; i >= scanStart; i -= 1) {
    if (u32(bytes, i) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    return null;
  }
  const total = u16(bytes, eocd + 10);
  let offset = u32(bytes, eocd + 16);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const entries: ArchiveEntry[] = [];
  for (let index = 0; index < total && entries.length < MAX_ENTRIES; index += 1) {
    if (offset + 46 > bytes.length || u32(bytes, offset) !== CENTRAL_SIGNATURE) {
      break;
    }
    const size = u32(bytes, offset + 24);
    const nameLength = u16(bytes, offset + 28);
    const extraLength = u16(bytes, offset + 30);
    const commentLength = u16(bytes, offset + 32);
    const nameStart = offset + 46;
    if (nameStart + nameLength > bytes.length) {
      break;
    }
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLength));
    if (name) {
      entries.push({ name, size, directory: name.endsWith('/') });
    }
    offset = nameStart + nameLength + extraLength + commentLength;
  }
  return entries;
}
