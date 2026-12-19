import * as Clipboard from 'expo-clipboard';

import {
  materializePastedImage,
  onClipboardChange,
  probeClipboardAttachment,
  readClipboardAttachment,
} from '../clipboard-attachment';

const written: { uri: string; bytes: Uint8Array }[] = [];

jest.mock('expo-clipboard', () => ({
  ContentType: { IMAGE: 'image', PLAIN_TEXT: 'plain-text', URL: 'url', HTML: 'html' },
  hasImageAsync: jest.fn(),
  getImageAsync: jest.fn(),
  getUrlAsync: jest.fn(),
  getStringAsync: jest.fn(),
  addClipboardListener: jest.fn(),
}));
jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache' },
  File: class {
    uri: string;
    constructor(_dir: string, name: string) {
      this.uri = `file:///cache/${name}`;
    }
    create() {
      return undefined;
    }
    write(bytes: Uint8Array) {
      written.push({ uri: this.uri, bytes });
    }
  },
}));

const clipboard = jest.mocked(Clipboard);

describe('probeClipboardAttachment', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    written.length = 0;
  });

  it('offers paste only when an image is on the clipboard', async () => {
    (clipboard.hasImageAsync as jest.Mock).mockResolvedValue(true);
    await expect(probeClipboardAttachment()).resolves.toBe('image');
    (clipboard.hasImageAsync as jest.Mock).mockResolvedValue(false);
    await expect(probeClipboardAttachment()).resolves.toBeNull();
  });

  it('never reads content while probing (no iOS paste prompt)', async () => {
    (clipboard.hasImageAsync as jest.Mock).mockResolvedValue(false);
    await probeClipboardAttachment();
    expect(clipboard.getImageAsync).not.toHaveBeenCalled();
    expect(clipboard.getUrlAsync).not.toHaveBeenCalled();
    expect(clipboard.getStringAsync).not.toHaveBeenCalled();
  });

  it('degrades a probe failure to no offer', async () => {
    (clipboard.hasImageAsync as jest.Mock).mockRejectedValue(new Error('no pasteboard'));
    await expect(probeClipboardAttachment()).resolves.toBeNull();
  });
});

describe('readClipboardAttachment', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    written.length = 0;
  });

  it('materializes a copied screenshot as an uploadable png', async () => {
    (clipboard.getImageAsync as jest.Mock).mockResolvedValue({
      data: 'data:image/png;base64,aGVsbG8=',
      size: { width: 10, height: 10 },
    });
    const file = await readClipboardAttachment();
    expect(file).toMatchObject({ mimeType: 'image/png', byteSize: 5 });
    expect(file?.filename).toMatch(/^pasted-\d+-\d+\.png$/);
    expect(written).toHaveLength(1);
    expect([...written[0].bytes]).toEqual([...new TextEncoder().encode('hello')]);
  });

  it('falls back to a copied file reference', async () => {
    (clipboard.getImageAsync as jest.Mock).mockResolvedValue(null);
    (clipboard.getUrlAsync as jest.Mock).mockResolvedValue('file:///tmp/notes.pdf');
    await expect(readClipboardAttachment()).resolves.toEqual({
      uri: 'file:///tmp/notes.pdf',
      filename: 'notes.pdf',
      mimeType: 'application/pdf',
    });
  });

  it('reads an Android content URI copied as text', async () => {
    (clipboard.getImageAsync as jest.Mock).mockResolvedValue(null);
    (clipboard.getUrlAsync as jest.Mock).mockResolvedValue(null);
    (clipboard.getStringAsync as jest.Mock).mockResolvedValue('content://media/doc/report.docx');
    const file = await readClipboardAttachment();
    expect(file?.filename).toBe('report.docx');
  });

  it('returns null for plain text and web links', async () => {
    (clipboard.getImageAsync as jest.Mock).mockResolvedValue(null);
    (clipboard.getUrlAsync as jest.Mock).mockResolvedValue('https://example.com/a.pdf');
    (clipboard.getStringAsync as jest.Mock).mockResolvedValue('https://example.com/a.pdf');
    await expect(readClipboardAttachment()).resolves.toBeNull();
  });
});

describe('materializePastedImage', () => {
  it('rejects malformed image data', () => {
    expect(materializePastedImage('data:text/plain;base64,aGk=')).toBeNull();
    expect(materializePastedImage('')).toBeNull();
  });
});

describe('onClipboardChange', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('reports image vs non-image from the event without probing', () => {
    let listener: ((event: { contentTypes: string[] }) => void) | null = null;
    const remove = jest.fn();
    (clipboard.addClipboardListener as jest.Mock).mockImplementation((next: typeof listener) => {
      listener = next;
      return { remove };
    });
    const seen: (string | null)[] = [];
    const unsubscribe = onClipboardChange(kind => seen.push(kind));
    (listener as ((event: { contentTypes: string[] }) => void) | null)?.({
      contentTypes: ['image', 'plain-text'],
    });
    (listener as ((event: { contentTypes: string[] }) => void) | null)?.({
      contentTypes: ['plain-text'],
    });
    expect(seen).toEqual(['image', null]);
    expect(clipboard.hasImageAsync).not.toHaveBeenCalled();
    unsubscribe();
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
