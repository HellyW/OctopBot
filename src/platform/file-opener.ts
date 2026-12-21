/**
 * Opens files the assistant sent: download once into the cache directory
 * with the session's auth header, then hand the local copy to the system
 * viewer (Quick Look on iOS, an app chooser for ACTION_VIEW on Android).
 *
 * The ONLY place chat files touch `expo-file-system` (AGENTS.md wrapper
 * hygiene). The native module is probed before the JS package is required,
 * so a stale binary fails closed with `FileOpenError('unavailable')`.
 */

import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform, Share } from 'react-native';

type FileSystemModule = typeof import('expo-file-system');
type FsFile = InstanceType<FileSystemModule['File']>;

export type FileOpenFailure = 'unavailable' | 'download' | 'no-app';

export class FileOpenError extends Error {
  constructor(readonly reason: FileOpenFailure) {
    super(reason);
    this.name = 'FileOpenError';
  }
}

/** Where a file comes from and where its cached copy lives. */
export interface FileSource {
  /** Absolute URL of a server file; fetched with `headers`. */
  url?: string;
  headers?: Record<string, string>;
  /** Inline base64 bytes (no server copy). */
  data?: string;
  /** Cache folder for this file; scope it to server + account + file + delivery. */
  cacheKey: string;
  /** File name in the cache, so the viewer shows it and picks the type. */
  fileName: string;
  mimeType?: string;
}

const CACHE_FOLDER = 'chat-files';

function loadFileSystem(): FileSystemModule {
  if (!requireOptionalNativeModule('FileSystem')) {
    throw new FileOpenError('unavailable');
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-file-system') as FileSystemModule;
  } catch {
    throw new FileOpenError('unavailable');
  }
}

function cacheTarget(fs: FileSystemModule, source: FileSource): FsFile {
  return new fs.File(fs.Paths.cache, CACHE_FOLDER, source.cacheKey, source.fileName);
}

/** Size of an already cached copy, or undefined. Never touches the network. */
export function cachedFileSize(source: FileSource): number | undefined {
  try {
    const file = cacheTarget(loadFileSystem(), source);
    return file.exists && file.size > 0 ? file.size : undefined;
  } catch {
    return undefined;
  }
}

/** Local copy of the file, downloading (or decoding) it on first use. */
export async function fetchToCache(source: FileSource): Promise<{ uri: string; size: number }> {
  const fs = loadFileSystem();
  const target = cacheTarget(fs, source);
  if (target.exists && target.size > 0) {
    return { uri: target.uri, size: target.size };
  }
  try {
    const folder = new fs.Directory(fs.Paths.cache, CACHE_FOLDER, source.cacheKey);
    folder.create({ intermediates: true, idempotent: true });
    // Write next to the target and move it in, so an interrupted transfer
    // never leaves a truncated file that later reads as cached.
    const partial = new fs.File(folder, `${source.fileName}.part`);
    if (source.data) {
      await partial.write(source.data, { encoding: 'base64' });
    } else if (source.url) {
      await fs.File.downloadFileAsync(source.url, partial, {
        headers: source.headers,
        idempotent: true,
      });
    } else {
      throw new FileOpenError('download');
    }
    await partial.move(target, { overwrite: true });
    return { uri: target.uri, size: target.size };
  } catch (cause) {
    if (cause instanceof FileOpenError) {
      throw cause;
    }
    throw new FileOpenError('download');
  }
}

/** Text of a chat file (downloading once into cache first). */
export async function readCachedFileText(source: FileSource): Promise<string> {
  await fetchToCache(source);
  const fs = loadFileSystem();
  return cacheTarget(fs, source).text();
}

/** Bytes of a chat file (downloading once into cache first). */
export async function readCachedFileBytes(source: FileSource): Promise<Uint8Array> {
  await fetchToCache(source);
  const fs = loadFileSystem();
  return new Uint8Array(await cacheTarget(fs, source).arrayBuffer());
}

/**
 * Downloads (once) and hands the file to an external app. This is NOT the
 * tap-to-preview path — taps open the in-app preview (`file-preview.tsx`),
 * whose share button reaches the share sheet. `Share.share` is not a
 * viewer: presenting it on tap showed the share sheet before any preview.
 */
export async function openFile(source: FileSource): Promise<void> {
  await fetchToCache(source);
  const fs = loadFileSystem();
  const file = cacheTarget(fs, source);
  if (Platform.OS === 'ios') {
    throw new FileOpenError('no-app');
  }
  const { Linking } =
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy: only needed for non-iOS file opening
    require('react-native') as typeof import('react-native');
  const opened = await Linking.openURL(file.uri).then(
    () => true,
    () => false,
  );
  if (opened) {
    return;
  }
  throw new FileOpenError('no-app');
}

/**
 * Share sheet for the file (save to Photos / Files, send to an app). Android
 * has no core file share, so the file goes to the system viewer instead,
 * whose own share action takes it from there.
 */
export async function shareFile(source: FileSource): Promise<void> {
  if (Platform.OS === 'ios') {
    const { uri } = await fetchToCache(source);
    await Share.share({ url: uri });
    return;
  }
  await openFile(source);
}
