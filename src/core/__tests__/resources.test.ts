import { filterResources, makeResourceItem, mergeResources, parseHiddenResources, resourceCategory } from '../resources';

const item = (name: string, mime: string, at: number, agentId = 'main') =>
  makeResourceItem({
    file: { key: `path:${name}`, name, kind: 'other', mime, url: '/api/x' },
    agentId, agentName: 'Main', threadId: 'thr_1', threadTitle: 'Chat', at,
  });

describe('resources', () => {
  it('categorizes by mime then extension', () => {
    expect(resourceCategory({ kind: 'other', mime: 'video/mp4', name: 'a' })).toBe('video');
    expect(resourceCategory({ kind: 'other', name: 'a.mp3' })).toBe('audio');
    expect(resourceCategory({ kind: 'image', name: 'a' })).toBe('image');
    expect(resourceCategory({ kind: 'pdf', mime: 'application/pdf', name: 'a.pdf' })).toBe('file');
  });
  it('dedupes newest first and filters', () => {
    const items = mergeResources([item('a.png', 'image/png', 1), item('a.png', 'image/png', 5), item('b.mp4', 'video/mp4', 3)]);
    expect(items.map(i => i.file.name)).toEqual(['a.png', 'b.mp4']);
    expect(filterResources(items, { category: 'video', query: '', agentId: null, hidden: new Set() })).toHaveLength(1);
    expect(filterResources(items, { category: 'all', query: 'chat', agentId: null, hidden: new Set([items[0].id]) })).toHaveLength(1);
  });
  it('filters by expert, with null meaning every expert', () => {
    const items = mergeResources([item('a.png', 'image/png', 1, 'main'), item('b.png', 'image/png', 2, 'writer'), item('c.mp4', 'video/mp4', 3, 'writer')]);
    expect(filterResources(items, { category: 'all', query: '', agentId: 'writer', hidden: new Set() }).map(i => i.file.name)).toEqual(['c.mp4', 'b.png']);
    expect(filterResources(items, { category: 'all', query: '', agentId: null, hidden: new Set() })).toHaveLength(3);
  });
  it('parses hidden set safely', () => {
    expect(parseHiddenResources('["a",1]')).toEqual(new Set(['a']));
    expect(parseHiddenResources('nope')).toEqual(new Set());
  });
});
