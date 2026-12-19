import type { AttachSource } from '@/core/api/attachments';
import { RESIZED_JPEG_QUALITY, planImageResize, type ResizePlan } from '@/core/image-resize';

/**
 * Image selection for chat attachments.
 *
 * The ONLY place expo-image-picker / expo-image-manipulator / expo-file-system
 * are imported for attachments (AGENTS.md wrapper hygiene). Native modules are
 * required lazily so a rebuild lag does not crash the app at import time —
 * pick then fails closed with `unavailable`, and downscaling is skipped.
 */

export interface PickedImage {
  /** Local file URI the upload client can append to FormData. */
  uri: string;
  filename: string;
  mimeType: string;
  /** Bytes on disk; absent when neither the picker nor the file system knew. */
  byteSize?: number;
}

export type MediaPickerErrorCode = 'denied' | 'unavailable';

/** Thrown for permission refusal or a missing native module. Cancel is `[]`, not an error. */
export class MediaPickerError extends Error {
  constructor(readonly code: MediaPickerErrorCode) {
    super(code);
    this.name = 'MediaPickerError';
  }
}

const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
};

const PICKER_OPTIONS = { mediaTypes: ['images' as const], quality: 0.85 };

type ImagePickerModule = typeof import('expo-image-picker');
type ImagePickerResult = import('expo-image-picker').ImagePickerResult;
type ImagePickerAsset = import('expo-image-picker').ImagePickerAsset;
type ImageManipulatorModule = typeof import('expo-image-manipulator');
type ImageManipulatorContext = import('expo-image-manipulator').ImageManipulatorContext;
type ImageRef = import('expo-image-manipulator').ImageRef;

function loadImagePicker(): ImagePickerModule {
  try {
    // Lazy: ExpoImagePicker is only linked after a native rebuild.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-image-picker') as ImagePickerModule;
  } catch {
    throw new MediaPickerError('unavailable');
  }
}

function extensionOf(name: string): string | null {
  const match = /\.([a-z0-9]+)(?:\?|$)/i.exec(name);
  return match?.[1]?.toLowerCase() ?? null;
}

/** Fills in the filename / MIME type the picker may leave empty. */
export function describeAsset(
  asset: { uri: string; fileName?: string | null; mimeType?: string; fileSize?: number },
  index: number,
  now: number = Date.now(),
): PickedImage {
  const ext = extensionOf(asset.fileName ?? '') ?? extensionOf(asset.uri) ?? 'jpg';
  const mimeType =
    asset.mimeType && asset.mimeType.startsWith('image/')
      ? asset.mimeType
      : (MIME_BY_EXTENSION[ext] ?? 'image/jpeg');
  const filename =
    asset.fileName && asset.fileName.length > 0 ? asset.fileName : `image-${now}-${index}.${ext}`;
  return { uri: asset.uri, filename, mimeType, byteSize: asset.fileSize };
}

async function withByteSize(image: PickedImage): Promise<PickedImage> {
  if (image.byteSize !== undefined) {
    return image;
  }
  try {
    // Lazy: native module may be absent under Jest / web.
    const { getInfoAsync } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- optional legacy module, loaded only when it exists
      require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
    const info = await getInfoAsync(image.uri);
    return info.exists ? { ...image, byteSize: info.size } : image;
  } catch {
    // Size is advisory; the server still enforces its own limit.
    return image;
  }
}

/**
 * Re-encodes a large photo so its longest edge is `MAX_IMAGE_EDGE`. The bound
 * is applied while decoding (orientation already baked in), so a 12 MP image
 * is never fully held in memory. Any failure — including a build without the
 * native module — uploads the original instead.
 */
async function downscale(image: PickedImage, plan: ResizePlan): Promise<PickedImage> {
  let manipulator: ImageManipulatorModule;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy: linked only after a native rebuild
    manipulator = require('expo-image-manipulator') as ImageManipulatorModule;
  } catch {
    return image;
  }
  const { ImageManipulator, SaveFormat } = manipulator;
  let context: ImageManipulatorContext | null = null;
  let rendered: ImageRef | null = null;
  try {
    context = ImageManipulator.manipulate(image.uri).resize({
      width: plan.width,
      height: plan.height,
    });
    rendered = await context.renderAsync();
    const saved = await rendered.saveAsync(
      plan.format === 'png'
        ? { format: SaveFormat.PNG }
        : { format: SaveFormat.JPEG, compress: RESIZED_JPEG_QUALITY },
    );
    return { uri: saved.uri, filename: plan.filename, mimeType: plan.mimeType };
  } catch {
    return image;
  } finally {
    // Native bitmaps are freed now rather than whenever the JS GC runs.
    rendered?.release();
    context?.release();
  }
}

/** Describes one picked asset, shrinking it first when it is a large photo. */
async function prepare(asset: ImagePickerAsset, index: number, now: number): Promise<PickedImage> {
  const image = describeAsset(asset, index, now);
  const plan = planImageResize({
    width: asset.width,
    height: asset.height,
    mimeType: image.mimeType,
    filename: image.filename,
  });
  return withByteSize(plan ? await downscale(image, plan) : image);
}

async function finish(result: ImagePickerResult): Promise<PickedImage[]> {
  if (result.canceled) {
    return [];
  }
  const now = Date.now();
  return Promise.all(result.assets.map((asset, index) => prepare(asset, index, now)));
}

/**
 * Library allows several images; camera captures exactly one. Resolves `[]`
 * when the user cancels; rejects with `MediaPickerError` on denial or when
 * the native module is missing. Files go through `pickDocuments` instead.
 */
export async function pickImages(
  source: Exclude<AttachSource, 'files' | 'paste'>,
): Promise<PickedImage[]> {
  try {
    const ImagePicker = loadImagePicker();
    if (source === 'camera') {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        throw new MediaPickerError('denied');
      }
      return await finish(await ImagePicker.launchCameraAsync({ ...PICKER_OPTIONS }));
    }
    // The system photo picker needs no library permission to read picks.
    return await finish(
      await ImagePicker.launchImageLibraryAsync({
        ...PICKER_OPTIONS,
        allowsMultipleSelection: true,
      }),
    );
  } catch (cause) {
    if (cause instanceof MediaPickerError) {
      throw cause;
    }
    throw new MediaPickerError('unavailable');
  }
}

/**
 * Picks one square-cropped avatar photo and copies it into app storage, so
 * the choice survives cache purges (picker URIs live in cache). Resolves
 * null on cancel; rejects with `MediaPickerError` like `pickImages`. When
 * the copy is unavailable the picker URI is returned as a best effort.
 */
export async function pickAvatarImage(): Promise<string | null> {
  try {
    const ImagePicker = loadImagePicker();
    const result = await ImagePicker.launchImageLibraryAsync({
      ...PICKER_OPTIONS,
      allowsEditing: true,
      aspect: [1, 1],
    });
    if (result.canceled || result.assets.length === 0) {
      return null;
    }
    const asset = result.assets[0];
    try {
      const fs =
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- optional legacy module, loaded only when it exists
        require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
      if (fs.documentDirectory) {
        const ext = extensionOf(asset.fileName ?? '') ?? extensionOf(asset.uri) ?? 'jpg';
        // Unique name each pick: the avatar Image caches by URI.
        const target = `${fs.documentDirectory}main-chat-avatar-${Date.now()}.${ext}`;
        await fs.copyAsync({ from: asset.uri, to: target });
        return target;
      }
    } catch {
      // Fall through to the picker URI below.
    }
    return asset.uri;
  } catch (cause) {
    if (cause instanceof MediaPickerError) {
      throw cause;
    }
    throw new MediaPickerError('unavailable');
  }
}
