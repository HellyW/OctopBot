import { isSvgUrl, resolveAvatarUrl } from '../avatar-url';

describe('isSvgUrl', () => {
  it('matches an .svg path in any case', () => {
    expect(isSvgUrl('/api/agents/a1/avatar.svg')).toBe(true);
    expect(isSvgUrl('https://example.com/icons/Expert.SVG')).toBe(true);
  });

  it('ignores the query and the fragment', () => {
    expect(isSvgUrl('/avatars/a1.svg?v=2')).toBe(true);
    expect(isSvgUrl('/avatars/a1.svg#icon')).toBe(true);
    expect(isSvgUrl('/avatars/a1.svg?v=2#icon')).toBe(true);
  });

  it('does not match raster images or an .svg outside the path', () => {
    expect(isSvgUrl('/avatars/a1.png')).toBe(false);
    expect(isSvgUrl('/avatars/a1.png?format=.svg')).toBe(false);
    expect(isSvgUrl('/avatars/a1.png#.svg')).toBe(false);
    expect(isSvgUrl('')).toBe(false);
  });
});

describe('resolveAvatarUrl', () => {
  it('passes absolute and on-device references through', () => {
    expect(resolveAvatarUrl('https://x.test/a.png', 'https://srv')).toBe('https://x.test/a.png');
    expect(resolveAvatarUrl('file:///docs/avatar.jpg', 'https://srv')).toBe(
      'file:///docs/avatar.jpg',
    );
    expect(resolveAvatarUrl('content://media/1', null)).toBe('content://media/1');
  });

  it('resolves server-relative paths against the base URL', () => {
    expect(resolveAvatarUrl('/api/agents/a1/avatar.png', 'https://srv')).toBe(
      'https://srv/api/agents/a1/avatar.png',
    );
    expect(resolveAvatarUrl(null, 'https://srv')).toBeNull();
    expect(resolveAvatarUrl(undefined, null)).toBeNull();
  });
});
