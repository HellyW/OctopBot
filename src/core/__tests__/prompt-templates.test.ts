import {
  createTemplateStore,
  filterTemplates,
  parseTemplates,
  serializeTemplates,
  slashQuery,
} from '../prompt-templates';

describe('slashQuery', () => {
  it('recognizes a leading slash word', () => {
    expect(slashQuery('/')).toBe('');
    expect(slashQuery('/sum')).toBe('sum');
  });
  it('ignores ordinary text', () => {
    expect(slashQuery('hello /sum')).toBeNull();
    expect(slashQuery('/sum please')).toBeNull();
    expect(slashQuery('/a\nb')).toBeNull();
    expect(slashQuery('')).toBeNull();
  });
});

describe('template store', () => {
  it('creates, updates, removes and persists', async () => {
    let saved = '';
    let tick = 0;
    const store = createTemplateStore(
      () => (tick += 1),
      () => `id-${tick}`,
    );
    await store.attach({
      load: () => Promise.resolve(null),
      save: raw => {
        saved = raw;
        return Promise.resolve();
      },
    });
    const created = store.upsert({ title: ' Summarize ', body: 'Summarize this:' });
    expect(created?.title).toBe('Summarize');
    const updated = store.upsert({ id: created?.id, title: 'TL;DR', body: 'TL;DR:' });
    expect(updated?.id).toBe(created?.id);
    expect(store.list()).toHaveLength(1);
    expect(parseTemplates(saved)[0].title).toBe('TL;DR');
    store.remove(created?.id ?? '');
    expect(store.list()).toHaveLength(0);
  });

  it('rejects empty title or body', () => {
    const store = createTemplateStore();
    expect(store.upsert({ title: ' ', body: 'x' })).toBeNull();
    expect(store.upsert({ title: 'x', body: '  ' })).toBeNull();
  });

  it('loads stored templates; pre-hydration edits win', async () => {
    const stored = serializeTemplates([{ id: 'a', title: 'A', body: 'a', updatedAt: 1 }]);
    const store = createTemplateStore(
      () => 2,
      () => 'b',
    );
    store.upsert({ title: 'B', body: 'b' });
    await store.attach({ load: () => Promise.resolve(stored), save: () => Promise.resolve() });
    expect(store.list().map(t => t.title)).toEqual(['B']);

    const fresh = createTemplateStore();
    await fresh.attach({ load: () => Promise.resolve(stored), save: () => Promise.resolve() });
    expect(fresh.list().map(t => t.title)).toEqual(['A']);
  });

  it('filters by title and body, case-insensitive', () => {
    const list = parseTemplates(
      serializeTemplates([
        { id: '1', title: 'Summarize', body: 'short', updatedAt: 2 },
        { id: '2', title: 'Translate', body: 'into English', updatedAt: 1 },
      ]),
    );
    expect(filterTemplates(list, 'eng').map(t => t.id)).toEqual(['2']);
    expect(filterTemplates(list, '').length).toBe(2);
    expect(parseTemplates('not json')).toEqual([]);
    expect(parseTemplates('[{"id":1}]')).toEqual([]);
  });
});
