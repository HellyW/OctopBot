import { isPreviewableFile, previewKindFor } from '@/core/chat/file-preview';
import { parseZipEntries } from '@/core/chat/archive-list';

describe('previewKindFor', () => {
  it('routes the office three-piece and friends to office preview', () => {
    expect(previewKindFor('report.docx')).toBe('office');
    expect(previewKindFor('sheet.XLSX')).toBe('office');
    expect(previewKindFor('deck.pptx')).toBe('office');
    expect(previewKindFor('old.doc')).toBe('office');
    expect(previewKindFor('book.numbers')).toBe('office');
    expect(previewKindFor('notes.odt')).toBe('office');
    expect(
      previewKindFor(
        'no-extension',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ),
    ).toBe('office');
    expect(isPreviewableFile('deck.pptx')).toBe(true);
  });

  it('routes documents, text, code and media', () => {
    expect(previewKindFor('report.pdf')).toBe('pdf');
    expect(previewKindFor('notes.MD')).toBe('markdown');
    expect(previewKindFor('data.csv')).toBe('text');
    expect(previewKindFor('main.ts')).toBe('code');
    expect(previewKindFor('clip.mp4')).toBe('video');
    expect(previewKindFor('photo', 'image/png')).toBe('image');
    expect(previewKindFor('data', 'application/json')).toBe('code');
  });

  it('archives list instead of painting; unknown types stay other', () => {
    expect(previewKindFor('bundle.zip')).toBe('archive');
    expect(isPreviewableFile('bundle.zip')).toBe(false);
    expect(previewKindFor('no-extension')).toBe('other');
    expect(isPreviewableFile('firmware.bin')).toBe(false);
  });
});

/** Minimal stored ZIP with the given entries (central directory only matters). */
function zipBytes(entries: { name: string; size: number }[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: number[] = [];
  const push16 = (value: number) => chunks.push(value & 0xff, (value >> 8) & 0xff);
  const push32 = (value: number) =>
    chunks.push(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >> 24) & 0xff);
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    push32(0x02014b50);
    for (let i = 0; i < 6; i += 1) push16(0); // versions, flags, method, time, date
    push32(0); // crc
    push32(entry.size); // compressed
    push32(entry.size); // uncompressed
    push16(name.length);
    push16(0); // extra
    push16(0); // comment
    push16(0); // disk
    push16(0); // internal attrs
    push32(0); // external attrs
    push32(0); // local header offset
    chunks.push(...name);
  }
  const centralSize = chunks.length;
  push32(0x06054b50);
  push16(0);
  push16(0);
  push16(entries.length);
  push16(entries.length);
  push32(centralSize);
  push32(0);
  push16(0);
  return new Uint8Array(chunks);
}

describe('parseZipEntries', () => {
  it('lists names, sizes and directories from the central directory', () => {
    const entries = parseZipEntries(
      zipBytes([
        { name: 'docs/', size: 0 },
        { name: 'docs/报告.docx', size: 2048 },
        { name: 'photo.jpg', size: 512 },
      ]),
    );
    expect(entries).toEqual([
      { name: 'docs/', size: 0, directory: true },
      { name: 'docs/报告.docx', size: 2048, directory: false },
      { name: 'photo.jpg', size: 512, directory: false },
    ]);
  });

  it('returns null for non-zip bytes', () => {
    expect(parseZipEntries(new TextEncoder().encode('not a zip at all, really'))).toBeNull();
    expect(parseZipEntries(new Uint8Array(4))).toBeNull();
  });
});
