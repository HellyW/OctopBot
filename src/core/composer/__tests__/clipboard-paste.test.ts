import {
  decodeBase64,
  mimeTypeForFilename,
  parsePastedFileRef,
  parsePastedImageData,
} from '../clipboard-paste';

describe('parsePastedFileRef', () => {
  it('accepts a copied file URL and names it', () => {
    expect(parsePastedFileRef('file:///private/tmp/Report%202026.pdf')).toEqual({
      uri: 'file:///private/tmp/Report%202026.pdf',
      filename: 'Report 2026.pdf',
      mimeType: 'application/pdf',
    });
  });

  it('accepts an Android content URI', () => {
    expect(parsePastedFileRef('content://media/external/images/shot.png')?.mimeType).toBe(
      'image/png',
    );
  });

  it('rejects web links and prose — those paste as text', () => {
    expect(parsePastedFileRef('https://example.com/a.pdf')).toBeNull();
    expect(parsePastedFileRef('see file:///tmp/a.pdf please')).toBeNull();
    expect(parsePastedFileRef('')).toBeNull();
    expect(parsePastedFileRef(null)).toBeNull();
    expect(parsePastedFileRef('file:///')).toBeNull();
  });

  it('falls back to octet-stream for unknown extensions', () => {
    expect(parsePastedFileRef('file:///tmp/archive.7z')?.mimeType).toBe('application/octet-stream');
    expect(mimeTypeForFilename('notes.MD')).toBe('text/markdown');
  });
});

describe('parsePastedImageData', () => {
  it('splits a png data URI and sizes it', () => {
    // "hello" in base64.
    const parsed = parsePastedImageData('data:image/png;base64,aGVsbG8=');
    expect(parsed).toEqual({
      base64: 'aGVsbG8=',
      mimeType: 'image/png',
      extension: 'png',
      byteSize: 5,
    });
  });

  it('maps jpeg to a .jpg file', () => {
    expect(parsePastedImageData('data:image/jpeg;base64,/9j/')?.extension).toBe('jpg');
  });

  it('rejects non-image and malformed data', () => {
    expect(parsePastedImageData('data:text/plain;base64,aGk=')).toBeNull();
    expect(parsePastedImageData('not a uri')).toBeNull();
    expect(parsePastedImageData('data:image/png;base64,')).toBeNull();
  });
});

describe('decodeBase64', () => {
  it('round-trips bytes including padding cases', () => {
    expect([...decodeBase64('aGVsbG8=')]).toEqual([...new TextEncoder().encode('hello')]);
    expect([...decodeBase64('aGk=')]).toEqual([...new TextEncoder().encode('hi')]);
    expect([...decodeBase64('aA==')]).toEqual([104]);
    expect(decodeBase64('').length).toBe(0);
  });
});
