import { decideContentScroll } from '../chat-scroll-position';

describe('decideContentScroll', () => {
  it('anchors instantly while settling, never animated', () => {
    expect(decideContentScroll({ settling: true, instant: false, nearBottom: true })).toBe(
      'instant-bottom',
    );
  });

  it('anchors instantly on a one-shot instant request', () => {
    expect(decideContentScroll({ settling: false, instant: true, nearBottom: true })).toBe(
      'instant-bottom',
    );
  });

  it('follows streamed growth animated once settled and pinned', () => {
    expect(decideContentScroll({ settling: false, instant: false, nearBottom: true })).toBe(
      'animated-bottom',
    );
  });

  it('never pulls a reader who scrolled up, even while settling', () => {
    expect(decideContentScroll({ settling: true, instant: true, nearBottom: false })).toBe('none');
    expect(decideContentScroll({ settling: false, instant: false, nearBottom: false })).toBe(
      'none',
    );
  });
});
