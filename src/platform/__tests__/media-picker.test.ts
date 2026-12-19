import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator } from 'expo-image-manipulator';
import { copyAsync, getInfoAsync } from 'expo-file-system/legacy';

import { MediaPickerError, describeAsset, pickAvatarImage, pickImages } from '../media-picker';

jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
}));
jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: jest.fn(),
  copyAsync: jest.fn(() => Promise.resolve()),
  documentDirectory: 'file:///docs/',
}));
jest.mock('expo-image-manipulator', () => ({
  ImageManipulator: { manipulate: jest.fn() },
  SaveFormat: { JPEG: 'jpeg', PNG: 'png', WEBP: 'webp' },
}));

const picker = jest.mocked(ImagePicker);
const info = jest.mocked(getInfoAsync);
const copy = jest.mocked(copyAsync);
const manipulate = jest.mocked(ImageManipulator.manipulate);

/** A manipulator context whose render saves to `savedUri`. */
function fakeContext(savedUri: string) {
  const rendered = {
    saveAsync: jest.fn(() => Promise.resolve({ uri: savedUri, width: 2048, height: 1536 })),
    release: jest.fn(),
  };
  const context = {
    resize: jest.fn(),
    renderAsync: jest.fn(() => Promise.resolve(rendered)),
    release: jest.fn(),
  };
  context.resize.mockReturnValue(context);
  return { context, rendered };
}

describe('describeAsset', () => {
  it('keeps picker-provided metadata', () => {
    expect(
      describeAsset(
        { uri: 'file:///a.png', fileName: 'a.png', mimeType: 'image/png', fileSize: 5 },
        0,
      ),
    ).toEqual({ uri: 'file:///a.png', filename: 'a.png', mimeType: 'image/png', byteSize: 5 });
  });

  it('derives filename and MIME type when missing', () => {
    expect(describeAsset({ uri: 'file:///cache/shot.heic' }, 2, 100)).toEqual({
      uri: 'file:///cache/shot.heic',
      filename: 'image-100-2.heic',
      mimeType: 'image/heic',
      byteSize: undefined,
    });
  });
});

describe('pickImages', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('returns several library images and stats missing sizes', async () => {
    picker.launchImageLibraryAsync.mockResolvedValue({
      canceled: false,
      assets: [
        { uri: 'file:///1.jpg', fileName: '1.jpg', mimeType: 'image/jpeg', fileSize: 10 },
        { uri: 'file:///2.jpg', fileName: '2.jpg', mimeType: 'image/jpeg' },
      ],
    } as ImagePicker.ImagePickerResult);
    info.mockResolvedValue({
      exists: true,
      size: 99,
      uri: 'file:///2.jpg',
      isDirectory: false,
      modificationTime: 0,
    });
    const out = await pickImages('library');
    expect(picker.launchImageLibraryAsync).toHaveBeenCalledWith(
      expect.objectContaining({ allowsMultipleSelection: true }),
    );
    expect(out.map(i => i.byteSize)).toEqual([10, 99]);
  });

  it('resolves [] on cancel', async () => {
    picker.launchImageLibraryAsync.mockResolvedValue({
      canceled: true,
      assets: null,
    });
    await expect(pickImages('library')).resolves.toEqual([]);
  });

  it('rejects with denied when camera permission is refused', async () => {
    picker.requestCameraPermissionsAsync.mockResolvedValue({
      granted: false,
    } as ImagePicker.PermissionResponse);
    await expect(pickImages('camera')).rejects.toMatchObject({ code: 'denied' });
    expect(picker.launchCameraAsync).not.toHaveBeenCalled();
  });

  it('maps a missing native module to unavailable', async () => {
    picker.launchImageLibraryAsync.mockRejectedValue(new Error('no native module'));
    await expect(pickImages('library')).rejects.toBeInstanceOf(MediaPickerError);
    await expect(pickImages('library')).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('shrinks a large photo before upload and reports the new size', async () => {
    const { context, rendered } = fakeContext('file:///cache/small.jpg');
    manipulate.mockReturnValue(context as unknown as ReturnType<typeof manipulate>);
    picker.launchCameraAsync.mockResolvedValue({
      canceled: false,
      assets: [
        {
          uri: 'file:///big.heic',
          fileName: 'big.heic',
          mimeType: 'image/heic',
          fileSize: 5_000_000,
          width: 4032,
          height: 3024,
        },
      ],
    });
    picker.requestCameraPermissionsAsync.mockResolvedValue({
      granted: true,
    } as ImagePicker.PermissionResponse);
    info.mockResolvedValue({
      exists: true,
      size: 400_000,
      uri: 'file:///cache/small.jpg',
      isDirectory: false,
      modificationTime: 0,
    });
    const [image] = await pickImages('camera');
    expect(manipulate).toHaveBeenCalledWith('file:///big.heic');
    expect(context.resize).toHaveBeenCalledWith({ width: 2048, height: 1536 });
    expect(rendered.saveAsync).toHaveBeenCalledWith({ format: 'jpeg', compress: 0.85 });
    expect(image).toEqual({
      uri: 'file:///cache/small.jpg',
      filename: 'big.jpg',
      mimeType: 'image/jpeg',
      byteSize: 400_000,
    });
    expect(rendered.release).toHaveBeenCalled();
    expect(context.release).toHaveBeenCalled();
  });

  it('keeps small photos untouched', async () => {
    picker.launchImageLibraryAsync.mockResolvedValue({
      canceled: false,
      assets: [
        {
          uri: 'file:///s.png',
          fileName: 's.png',
          mimeType: 'image/png',
          fileSize: 3,
          width: 640,
          height: 480,
        },
      ],
    });
    const [image] = await pickImages('library');
    expect(manipulate).not.toHaveBeenCalled();
    expect(image.uri).toBe('file:///s.png');
  });

  it('uploads the original when downscaling fails', async () => {
    manipulate.mockImplementation(() => {
      throw new Error('decode failed');
    });
    picker.launchImageLibraryAsync.mockResolvedValue({
      canceled: false,
      assets: [
        {
          uri: 'file:///big.jpg',
          fileName: 'big.jpg',
          mimeType: 'image/jpeg',
          fileSize: 9,
          width: 4000,
          height: 3000,
        },
      ],
    });
    const [image] = await pickImages('library');
    expect(image).toEqual({
      uri: 'file:///big.jpg',
      filename: 'big.jpg',
      mimeType: 'image/jpeg',
      byteSize: 9,
    });
  });
});

describe('pickAvatarImage', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    copy.mockResolvedValue(undefined);
  });

  it('square-crops one photo and copies it into app storage', async () => {
    picker.launchImageLibraryAsync.mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///cache/pick.jpg', fileName: 'pick.jpg' }],
    } as ImagePicker.ImagePickerResult);
    const uri = await pickAvatarImage();
    expect(picker.launchImageLibraryAsync).toHaveBeenCalledWith(
      expect.objectContaining({ allowsEditing: true, aspect: [1, 1] }),
    );
    expect(copy).toHaveBeenCalledWith({
      from: 'file:///cache/pick.jpg',
      to: expect.stringMatching(/^file:\/\/\/docs\/main-chat-avatar-\d+\.jpg$/),
    });
    expect(uri).toMatch(/^file:\/\/\/docs\/main-chat-avatar-\d+\.jpg$/);
  });

  it('resolves null on cancel', async () => {
    picker.launchImageLibraryAsync.mockResolvedValue({ canceled: true, assets: null });
    await expect(pickAvatarImage()).resolves.toBeNull();
    expect(copy).not.toHaveBeenCalled();
  });
});
