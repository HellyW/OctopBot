/**
 * Persistent stale-while-revalidate store: one JSON file per entry in the
 * cache directory (so Settings → clear cache drops it too), named by a hash
 * of scope+key. Reads never throw — a missing or corrupt entry is a miss.
 * Writes are best-effort and prune the store to its bounds afterwards.
 */

import { requireOptionalNativeModule } from 'expo-modules-core';

import {
  cacheFileName,
  decodeCacheEntry,
  encodeCacheEntry,
  planCachePrune,
  type CacheIndexEntry,
} from '@/core/data-cache';

type FileSystemModule = typeof import('expo-file-system');

const FOLDER = 'data-cache';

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

/** Cached value for scope+key, or null on a miss. Never throws. */
export async function readDataCache<T>(scope: string, key: string): Promise<T | null> {
  const fs = loadFileSystem();
  if (!fs) {
    return null;
  }
  try {
    const file = new fs.File(fs.Paths.cache, FOLDER, cacheFileName(scope, key));
    if (!file.exists) {
      return null;
    }
    const envelope = decodeCacheEntry<T>(await file.text(), Date.now());
    return envelope ? envelope.data : null;
  } catch {
    return null;
  }
}

// Writes to one scope+key serialize with unique partial names, for the
// same reason as the durable store: concurrent writers sharing one
// `.part` file can land an older value last or tear the file.
const writeChains = new Map<string, Promise<void>>();
let writeSeq = 0;

/** Store a value, then prune expired/over-budget entries. Best-effort. */
export function writeDataCache<T>(scope: string, key: string, data: T): Promise<void> {
  const chainKey = `${scope}\n${key}`;
  const run = (writeChains.get(chainKey) ?? Promise.resolve()).then(async () => {
    const fs = loadFileSystem();
    if (!fs) {
      return;
    }
    try {
      const folder = new fs.Directory(fs.Paths.cache, FOLDER);
      folder.create({ intermediates: true, idempotent: true });
      const name = cacheFileName(scope, key);
      const raw = encodeCacheEntry(data, Date.now());
      // A single oversized payload (a huge transcript) is not worth evicting
      // everything else for; skip it and keep the smaller entries.
      if (raw.length > 2 * 1024 * 1024) {
        return;
      }
      const target = new fs.File(folder, name);
      writeSeq += 1;
      const partial = new fs.File(folder, `${name}.${writeSeq}.part`);
      await partial.write(raw);
      await partial.move(target, { overwrite: true });
      const entries: CacheIndexEntry[] = [];
      for (const entry of folder.list()) {
        if (entry instanceof fs.File && entry.name.endsWith('.json')) {
          entries.push({
            name: entry.name,
            bytes: entry.size,
            savedAt: entry.modificationTime ?? 0,
          });
        }
      }
      for (const doomed of planCachePrune(entries, Date.now(), name)) {
        try {
          new fs.File(folder, doomed).delete();
        } catch {
          // Still in use: left for the next prune.
        }
      }
    } catch {
      // Cache writes must never break the screen that produced the data.
    }
  });
  writeChains.set(chainKey, run);
  return run;
}
