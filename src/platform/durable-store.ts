/**
 * Durable JSON store for state that must survive cache clears and long
 * offline gaps (the main-chat snapshot): one hashed file per scope+key in
 * the document directory, unlike the expiring stale-while-revalidate cache.
 * Reads never throw; writes are atomic (partial file + move) and bounded.
 */

import { requireOptionalNativeModule } from 'expo-modules-core';

import { cacheFileName } from '@/core/data-cache';

type FileSystemModule = typeof import('expo-file-system');

const FOLDER = 'durable-store';
const MAX_BYTES = 4 * 1024 * 1024;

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

export async function readDurable<T>(scope: string, key: string): Promise<T | null> {
  const fs = loadFileSystem();
  if (!fs) return null;
  try {
    const file = new fs.File(fs.Paths.document, FOLDER, cacheFileName(scope, key));
    if (!file.exists) return null;
    return JSON.parse(await file.text()) as T;
  } catch {
    return null;
  }
}

export async function writeDurable<T>(scope: string, key: string, data: T): Promise<void> {
  const fs = loadFileSystem();
  if (!fs) return;
  try {
    const raw = JSON.stringify(data);
    if (raw.length > MAX_BYTES) return;
    const folder = new fs.Directory(fs.Paths.document, FOLDER);
    folder.create({ intermediates: true, idempotent: true });
    const name = cacheFileName(scope, key);
    const target = new fs.File(folder, name);
    const partial = new fs.File(folder, `${name}.part`);
    await partial.write(raw);
    await partial.move(target, { overwrite: true });
  } catch {
    // Durable state is best-effort at the storage layer; the in-memory and
    // server copies still carry the session.
  }
}
