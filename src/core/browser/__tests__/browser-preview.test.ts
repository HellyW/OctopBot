import { previewInfo, shouldPaintPreviewFrame } from '../browser-preview';

describe('browser preview', () => {
  it('throttles painting to twice a second', () => {
    expect(shouldPaintPreviewFrame(1000, 1200)).toBe(false);
    expect(shouldPaintPreviewFrame(1000, 1500)).toBe(true);
  });

  it('prefers the active tab for title and url', () => {
    const info = previewInfo(
      [
        { id: '1', url: 'https://a.example/', title: 'A', active: false },
        { id: '2', url: 'https://b.example/page', title: 'B page', active: true },
      ],
      null,
    );
    expect(info).toEqual({
      title: 'B page',
      url: 'https://b.example/page',
      host: 'b.example',
      controlOwner: 'agent',
    });
  });

  it('falls back to the session url and survives a malformed url', () => {
    const info = previewInfo([], {
      sessionId: 's',
      state: 'running',
      controlOwner: 'user',
      currentUrl: 'not a url',
      conversationId: 'c',
    });
    expect(info.host).toBe('');
    expect(info.controlOwner).toBe('user');
  });
});
