import { normalizeSharedContent } from '../share-intent';

describe('normalizeSharedContent', () => {
  it('joins title, text and link without duplicating', () => {
    expect(
      normalizeSharedContent({
        title: 'Article',
        text: 'Read this https://example.com/a',
        webUrl: 'https://example.com/a',
      })?.text,
    ).toBe('Article\n\nRead this https://example.com/a');
    expect(normalizeSharedContent({ webUrl: 'https://example.com' })?.text).toBe(
      'https://example.com',
    );
  });

  it('classifies files and falls back to the uri name', () => {
    const shared = normalizeSharedContent({
      files: [
        { uri: 'file:///tmp/photo%201.jpg', mimeType: 'image/jpeg', fileSize: 10 },
        { uri: 'content://x/doc.pdf', fileName: 'doc.pdf', mimeType: 'application/pdf' },
        { uri: '  ' },
      ],
    });
    expect(shared?.files).toEqual([
      {
        uri: 'file:///tmp/photo%201.jpg',
        filename: 'photo 1.jpg',
        mimeType: 'image/jpeg',
        byteSize: 10,
        kind: 'image',
      },
      {
        uri: 'content://x/doc.pdf',
        filename: 'doc.pdf',
        mimeType: 'application/pdf',
        byteSize: null,
        kind: 'file',
      },
    ]);
  });

  it('returns null for an empty share', () => {
    expect(normalizeSharedContent({})).toBeNull();
    expect(normalizeSharedContent({ text: ' ', files: [] })).toBeNull();
  });
});
