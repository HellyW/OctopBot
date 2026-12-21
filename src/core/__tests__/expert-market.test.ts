import {
  appendMarketInstallRecord,
  findExpertMarketMatch,
  marketMatchScore,
  parseExpertMarketItems,
  parseMarketInstallRecords,
} from '../expert-market';

const tax = { name: '税务专家', description: '个税申报与发票处理' };

describe('parseExpertMarketItems', () => {
  it('parses hub items with slug and localized names', () => {
    const items = parseExpertMarketItems(
      { items: [{ slug: 'tax-pro', name: { zh: '税务顾问' }, description: '个税申报', tags: ['发票'] }] },
      'hub',
    );
    expect(items).toEqual([
      { installId: 'tax-pro', name: '税务顾问', description: '个税申报 发票', source: 'hub' },
    ]);
  });

  it('parses bundled library rows and drops unusable ones', () => {
    const items = parseExpertMarketItems(
      [{ expert_id: 'poet', label: '诗词专家', summary: '格律诗词' }, { name: '无id' }, null],
      'bundled',
    );
    expect(items).toHaveLength(1);
    expect(items[0].installId).toBe('poet');
  });

  it('tolerates garbage payloads', () => {
    expect(parseExpertMarketItems(null, 'hub')).toEqual([]);
    expect(parseExpertMarketItems({ items: 'x' }, 'hub')).toEqual([]);
  });
});

describe('findExpertMarketMatch', () => {
  it('matches same name core at score 1', () => {
    const match = findExpertMarketMatch(tax, [
      { installId: 'a', name: '税务顾问', description: '', source: 'hub' },
    ]);
    expect(match?.score).toBe(1);
  });

  it('matches substantial remit overlap under a different name', () => {
    const match = findExpertMarketMatch(tax, [
      { installId: 'a', name: '财税助手', description: '个税申报 发票', source: 'bundled' },
    ]);
    expect(match?.item.installId).toBe('a');
  });

  it('rejects weak overlap so nothing installs silently', () => {
    expect(
      findExpertMarketMatch(tax, [
        { installId: 'a', name: '旅行助手', description: '行程规划 酒店', source: 'hub' },
      ]),
    ).toBeNull();
    expect(
      marketMatchScore(tax, { installId: 'b', name: '财务', description: '个税', source: 'hub' }),
    ).toBe(0);
  });

  it('prefers hub over bundled on ties', () => {
    const match = findExpertMarketMatch(tax, [
      { installId: 'lib', name: '税务专家', description: '', source: 'bundled' },
      { installId: 'hub1', name: '税务专家', description: '', source: 'hub' },
    ]);
    expect(match?.item.installId).toBe('hub1');
  });
});

describe('market install records', () => {
  it('round-trips and caps', () => {
    const record = {
      installId: 'tax-pro',
      name: '税务顾问',
      source: 'hub' as const,
      suggestedName: '税务专家',
      at: 1,
    };
    const records = appendMarketInstallRecord([], record);
    expect(parseMarketInstallRecords(JSON.stringify(records))).toEqual(records);
    expect(parseMarketInstallRecords('junk')).toEqual([]);
  });
});
