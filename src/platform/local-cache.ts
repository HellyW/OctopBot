/**
 * The app's cache directory: files opened from chats, read-aloud clips,
 * resized photos and recordings waiting for upload. Everything there can be
 * fetched or made again, so clearing it never touches sign-in, settings or
 * composer drafts (those live in secure storage).
 *
 * The native module is probed before the JS package is required, so a
 * binary without it reports no cache instead of crashing.
 */

import { requireOptionalNativeModule } from 'expo-modules-core';

type FileSystemModule = typeof import('expo-file-system');

function loadFileSystem(): FileSystemModule | null {
  if (!requireOptionalNativeModule('FileSystem')) {
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-file-system') as FileSystemModule;
  } catch {
    return null;
  }
}

/** Bytes in the cache directory, or null when it cannot be measured. */
export function localCacheSize(): number | null {
  const fs = loadFileSystem();
  if (!fs) {
    return null;
  }
  try {
    return fs.Paths.cache.size;
  } catch {
    return null;
  }
}

/**
 * Deletes everything in the cache directory. An entry that cannot be removed
 * (the system holds it open) is left for next time; the rest still go.
 */
export function clearLocalCache(): void {
  const fs = loadFileSystem();
  if (!fs) {
    return;
  }
  let entries: ReturnType<typeof fs.Paths.cache.list>;
  try {
    entries = fs.Paths.cache.list();
  } catch {
    return;
  }
  for (const entry of entries) {
    try {
      entry.delete();
    } catch {
      // Still in use: skipped.
    }
  }
}
