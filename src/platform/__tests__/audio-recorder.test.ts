import type { PermissionResponse } from 'expo-audio';

type RecorderModule = typeof import('../audio-recorder');

const mockPermission = jest.fn<Promise<PermissionResponse>, []>();
const mockAudioMode = jest.fn((_mode: unknown) => Promise.resolve());
const mockAudioStream = jest.fn();
const mockAudioRecorder = jest.fn();
const mockFileCreate = jest.fn();
const mockFileWrite = jest.fn();

jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:/data/cache' },
  File: jest.fn((dir: string, name: string) => ({
    uri: `${dir}/${name}`,
    create: mockFileCreate,
    write: mockFileWrite,
  })),
}));

jest.mock('expo-audio', () => ({
  requestRecordingPermissionsAsync: () => mockPermission(),
  setAudioModeAsync: (mode: unknown) => mockAudioMode(mode),
  IOSOutputFormat: { LINEARPCM: 'lpcm', MPEG4AAC: 'aac ' },
  RecordingPresets: {
    HIGH_QUALITY: {
      extension: '.m4a',
      sampleRate: 44100,
      numberOfChannels: 2,
      bitRate: 128000,
      android: { outputFormat: 'mpeg4', audioEncoder: 'aac' },
      ios: { outputFormat: 'aac ', audioQuality: 127 },
      web: {},
    },
  },
}));
jest.mock('expo-audio/build/AudioModule', () => ({
  __esModule: true,
  default: {
    AudioStream: function (...args: unknown[]) {
      return mockAudioStream(...args) as unknown;
    },
    AudioRecorder: function (...args: unknown[]) {
      return mockAudioRecorder(...args) as unknown;
    },
  },
}));

/** Loads the recorder as it initialises on one platform (the backend is picked at load). */
function loadFor(os: 'ios' | 'android'): RecorderModule {
  let loaded: RecorderModule | undefined;
  jest.isolateModules(() => {
    jest.doMock('react-native', () => ({ Platform: { OS: os } }));
    loaded = jest.requireActual<RecorderModule>('../audio-recorder');
  });
  if (!loaded) {
    throw new Error('recorder module did not load');
  }
  return loaded;
}

function granted(value: boolean) {
  mockPermission.mockResolvedValue({ granted: value } as PermissionResponse);
}

async function codeOf(recorder: RecorderModule, promise: Promise<unknown>) {
  try {
    await promise;
    return undefined;
  } catch (cause) {
    return cause instanceof recorder.AudioRecorderError ? cause.code : 'other';
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAudioMode.mockResolvedValue(undefined);
});

describe('normalizeFileUri', () => {
  const { normalizeFileUri } = loadFor('android');

  it('expands Android single-slash file URLs', () => {
    expect(normalizeFileUri('file:/data/user/0/app/cache/a.wav')).toBe(
      'file:///data/user/0/app/cache/a.wav',
    );
  });

  it('leaves well-formed URIs alone', () => {
    expect(normalizeFileUri('file:///var/mobile/a.wav')).toBe('file:///var/mobile/a.wav');
  });
});

describe('Android: PCM stream into a WAV file', () => {
  const recorderModule = loadFor('android');
  const { createAudioRecorder, STT_MIME_TYPE, STT_SAMPLE_RATE } = recorderModule;

  function fakeStream(chunks: ArrayBuffer[] = [new Uint8Array(32_000).buffer]) {
    let bufferListener:
      ((buf: { data: ArrayBuffer; sampleRate: number; channels: number }) => void) | null = null;
    const stream = {
      addListener: jest.fn(
        (
          _event: string,
          cb: (buf: { data: ArrayBuffer; sampleRate: number; channels: number }) => void,
        ) => {
          bufferListener = cb;
          return { remove: jest.fn() };
        },
      ),
      start: jest.fn(() => {
        for (const data of chunks) {
          bufferListener?.({ data, sampleRate: STT_SAMPLE_RATE, channels: 1 });
        }
        return Promise.resolve();
      }),
      stop: jest.fn(),
      release: jest.fn(),
    };
    mockAudioStream.mockReturnValue(stream);
    return stream;
  }

  it('records 16 kHz mono 16-bit PCM and hands the session back', async () => {
    granted(true);
    const stream = fakeStream();
    const recorder = createAudioRecorder();
    await recorder.start();

    expect(mockAudioStream).toHaveBeenCalledWith({
      sampleRate: STT_SAMPLE_RATE,
      channels: 1,
      encoding: 'int16',
    });
    expect(stream.addListener).toHaveBeenCalledWith('audioStreamBuffer', expect.any(Function));
    expect(mockAudioRecorder).not.toHaveBeenCalled();

    const result = await recorder.stop();
    expect(result).toEqual({
      uri: expect.stringMatching(/^file:\/\/\/data\/cache\/stt-\d+\.wav$/),
      mimeType: STT_MIME_TYPE,
      filename: 'recording.wav',
    });
    expect(mockFileCreate).toHaveBeenCalledWith({ overwrite: true });
    expect(mockFileWrite).toHaveBeenCalledWith(expect.any(Uint8Array));
    expect(stream.release).toHaveBeenCalled();
    expect(mockAudioMode).toHaveBeenCalledWith({ allowsRecording: false });
  });

  it('returns null for a header-only recording', async () => {
    granted(true);
    fakeStream([]);
    const recorder = createAudioRecorder();
    await recorder.start();
    await expect(recorder.stop()).resolves.toBeNull();
  });

  it('reports a denied permission as mic_denied without opening the mic', async () => {
    granted(false);
    await expect(codeOf(recorderModule, createAudioRecorder().start())).resolves.toBe('mic_denied');
    expect(mockAudioStream).not.toHaveBeenCalled();
  });

  it('reports a microphone that cannot start as start_failed, not a permission problem', async () => {
    granted(true);
    const stream = fakeStream();
    stream.start.mockRejectedValue(new Error('microphone is held by another app'));

    await expect(codeOf(recorderModule, createAudioRecorder().start())).resolves.toBe(
      'start_failed',
    );
    expect(stream.release).toHaveBeenCalled();
  });

  it('does not open the mic when cancelled while the permission prompt is open', async () => {
    let answer: (value: PermissionResponse) => void = () => undefined;
    mockPermission.mockReturnValue(
      new Promise<PermissionResponse>(resolve => {
        answer = resolve;
      }),
    );
    const recorder = createAudioRecorder();
    const starting = codeOf(recorderModule, recorder.start());
    await recorder.cancel();
    answer({ granted: true } as PermissionResponse);

    await expect(starting).resolves.toBe('cancelled');
    expect(mockAudioStream).not.toHaveBeenCalled();
  });

  it('stops a stream that finished starting after cancel()', async () => {
    granted(true);
    const stream = fakeStream();
    let opened: () => void = () => undefined;
    stream.start.mockReturnValue(
      new Promise<void>(resolve => {
        opened = resolve;
      }),
    );

    const recorder = createAudioRecorder();
    const starting = codeOf(recorderModule, recorder.start());
    await Promise.resolve();
    await Promise.resolve();
    await recorder.cancel();
    opened();

    await expect(starting).resolves.toBe('cancelled');
    expect(stream.release).toHaveBeenCalled();
    await expect(recorder.stop()).resolves.toBeNull();
  });
});

describe('iOS: AVAudioRecorder writing linear PCM WAV', () => {
  const recorderModule = loadFor('ios');
  const { createAudioRecorder, STT_MIME_TYPE } = recorderModule;

  function fakeRecorder(uri: string | null = 'file:///tmp/ExpoAudio/recording.wav') {
    const recorder = {
      uri,
      prepareToRecordAsync: jest.fn(() => Promise.resolve()),
      record: jest.fn(),
      stop: jest.fn(() => Promise.resolve()),
      release: jest.fn(),
    };
    mockAudioRecorder.mockReturnValue(recorder);
    return recorder;
  }

  it('records 16 kHz mono 16-bit little-endian PCM into a .wav file', async () => {
    granted(true);
    const native = fakeRecorder();
    const recorder = createAudioRecorder();
    await recorder.start();

    expect(mockAudioStream).not.toHaveBeenCalled();
    expect(mockAudioMode).toHaveBeenCalledWith({ allowsRecording: true, playsInSilentMode: true });
    expect(mockAudioRecorder).toHaveBeenCalledWith(
      expect.objectContaining({
        extension: '.wav',
        sampleRate: 16_000,
        numberOfChannels: 1,
        ios: expect.objectContaining({
          extension: '.wav',
          outputFormat: 'lpcm',
          linearPCMBitDepth: 16,
          linearPCMIsBigEndian: false,
          linearPCMIsFloat: false,
        }) as unknown,
      }),
    );
    expect(native.record).toHaveBeenCalled();

    await expect(recorder.stop()).resolves.toEqual({
      uri: 'file:///tmp/ExpoAudio/recording.wav',
      mimeType: STT_MIME_TYPE,
      filename: 'recording.wav',
    });
    expect(native.release).toHaveBeenCalled();
    expect(mockAudioMode).toHaveBeenLastCalledWith({ allowsRecording: false });
  });

  it('reports a recorder that cannot prepare as start_failed and releases the session', async () => {
    granted(true);
    const native = fakeRecorder();
    native.prepareToRecordAsync.mockRejectedValue(new Error('no input available'));

    await expect(codeOf(recorderModule, createAudioRecorder().start())).resolves.toBe(
      'start_failed',
    );
    expect(native.release).toHaveBeenCalled();
    expect(mockAudioMode).toHaveBeenLastCalledWith({ allowsRecording: false });
  });

  it('returns null when the recorder wrote no file', async () => {
    granted(true);
    fakeRecorder(null);
    const recorder = createAudioRecorder();
    await recorder.start();
    await expect(recorder.stop()).resolves.toBeNull();
  });
});
