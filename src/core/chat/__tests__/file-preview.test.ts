import { isPreviewableFile } from '@/core/chat/file-preview';

describe('isPreviewableFile', () => {
  it('previews documents and media the embedded viewer can render', () => {
    expect(isPreviewableFile('report.pdf')).toBe(true);
    expect(isPreviewableFile('notes.MD')).toBe(true);
    expect(isPreviewableFile('clip.mp4')).toBe(true);
    expect(isPreviewableFile('photo', 'image/png')).toBe(true);
    expect(isPreviewableFile('data', 'application/json')).toBe(true);
  });

  it('does not claim office or archive files render inline', () => {
    expect(isPreviewableFile('deck.pptx')).toBe(false);
    expect(isPreviewableFile('sheet.xlsx')).toBe(false);
    expect(isPreviewableFile('bundle.zip')).toBe(false);
    expect(isPreviewableFile('no-extension')).toBe(false);
  });
});
