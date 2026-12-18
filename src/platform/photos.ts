import { Platform } from 'react-native';

import type { DevicePhoto, ListPhotosInput } from '@/core/device-tools';

/**
 * Platform photo-library reader — the ONLY place expo-media-library is
 * imported (AGENTS.md wrapper hygiene; no HarmonyOS port, so that target
 * resolves to the unsupported reader and the tool is not advertised).
 *
 * Metadata only: filename, dimensions and timestamps. No image bytes, no
 * file URIs and no EXIF location leave the phone through this tool; the
 * consent switch and the in-conversation approval card gate every read.
 */

export type PhotosPermissionState = 'granted' | 'denied' | 'undetermined';

export interface PhotosReader {
  supported: boolean;
  getPermissionStatus: () => Promise<PhotosPermissionState>;
  requestPermissions: () => Promise<PhotosPermissionState>;
  listPhotos: (input: ListPhotosInput) => Promise<DevicePhoto[]>;
}

const supported = Platform.OS === 'ios' || Platform.OS === 'android';

type MediaLibraryModule = typeof import('expo-media-library');

let cached: MediaLibraryModule | null | undefined;

/**
 * Lazy: expo-media-library's entry evaluates
 * `class Query extends ExpoMediaLibraryNext.Query` at import time, and the
 * native module is undefined outside a native runtime — a top-level import
 * crashes Metro's Node-environment server-manifest bundle (release builds)
 * with "Class extends value undefined". Load it only on first native use.
 */
function loadMediaLibrary(): MediaLibraryModule | null {
  if (cached !== undefined) {
    return cached;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cached = require('expo-media-library') as MediaLibraryModule;
  } catch {
    cached = null;
  }
  return cached;
}

function toState(response: { granted?: boolean; status?: string }): PhotosPermissionState {
  if (response.granted) {
    return 'granted';
  }
  if (response.status === 'denied') {
    return 'denied';
  }
  return 'undetermined';
}

const noopReader: PhotosReader = {
  supported: false,
  getPermissionStatus: async () => 'denied',
  requestPermissions: async () => 'denied',
  listPhotos: async () => {
    throw new Error('photos unsupported on this platform');
  },
};

const expoReader: PhotosReader = {
  supported: true,
  getPermissionStatus: async () => {
    try {
      const MediaLibrary = loadMediaLibrary();
      if (!MediaLibrary) return 'denied';
      return toState(await MediaLibrary.getPermissionsAsync(false, ['photo', 'video']));
    } catch {
      return 'denied';
    }
  },
  requestPermissions: async () => {
    try {
      const MediaLibrary = loadMediaLibrary();
      if (!MediaLibrary) return 'denied';
      return toState(await MediaLibrary.requestPermissionsAsync(false, ['photo', 'video']));
    } catch {
      return 'denied';
    }
  },
  listPhotos: async input => {
    const MediaLibrary = loadMediaLibrary();
    if (!MediaLibrary) {
      throw new Error('photos unsupported on this platform');
    }
    const limit = Math.min(100, Math.max(1, Math.round(input.limit ?? 20)));
    let query = new MediaLibrary.Query()
      .orderBy({ key: MediaLibrary.AssetField.CREATION_TIME, ascending: false })
      .limit(limit);
    if (input.mediaType === 'photo' || input.mediaType === undefined) {
      query = query.eq(MediaLibrary.AssetField.MEDIA_TYPE, MediaLibrary.MediaType.IMAGE);
    } else if (input.mediaType === 'video') {
      query = query.eq(MediaLibrary.AssetField.MEDIA_TYPE, MediaLibrary.MediaType.VIDEO);
    }
    if (input.sinceDays !== undefined) {
      const since = Date.now() - input.sinceDays * 86_400_000;
      query = query.gte(MediaLibrary.AssetField.CREATION_TIME, since);
    }
    const assets = await query.exeForMetadata();
    return assets.map(asset => ({
      id: asset.id,
      filename: asset.filename,
      mediaType:
        asset.mediaType === MediaLibrary.MediaType.IMAGE
          ? 'photo'
          : asset.mediaType === MediaLibrary.MediaType.VIDEO
            ? 'video'
            : asset.mediaType === MediaLibrary.MediaType.AUDIO
              ? 'audio'
              : 'unknown',
      width: asset.width,
      height: asset.height,
      creationTime: asset.creationTime,
      duration: asset.duration,
      favorite: asset.isFavorite,
    }));
  },
};

export const photosReader: PhotosReader = supported ? expoReader : noopReader;
