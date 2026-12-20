import {
  DECLINE_COOLDOWN_MS,
  DECLINED_SUGGESTION_LIMIT,
  parseDeclinedSuggestions,
  recordDecline,
  serializeDeclinedSuggestions,
  shouldOfferNewExpert,
  suggestionDuplicatesExisting,
  suggestionKey,
  type DeclinedExpertSuggestion,
} from '../expert-suggestion';

const NOW = 1_700_000_000_000;
const TAX = { name: '税务顾问', description: '处理个税申报与发票' };
const MESSAGE = '帮我看看今年个税怎么申报比较好';

function offer(overrides: Partial<Parameters<typeof shouldOfferNewExpert>[0]> = {}): boolean {
  return shouldOfferNewExpert({
    suggested: TAX,
    confidence: 0.9,
    declined: [],
    now: NOW,
    message: MESSAGE,
    ...overrides,
  });
}

describe('suggestionKey', () => {
  it('normalises role suffix, spacing, punctuation and keyword order', () => {
    expect(suggestionKey(TAX)).toBe('税务|个税 发票 申报 税申');
    expect(suggestionKey({ name: ' 税务 专家 ', description: '发票、个税申报' })).toBe(
      suggestionKey(TAX),
    );
    expect(suggestionKey({ name: '专业税务顾问', description: TAX.description })).toBe(
      suggestionKey(TAX),
    );
  });

  it('normalises latin names and drops english stopwords', () => {
    const key = suggestionKey({
      name: 'Tax Expert',
      description: 'Help with VAT returns and invoices',
    });
    expect(key).toBe('tax|invoices returns vat');
    expect(suggestionKey({ name: 'tax advisor', description: 'Invoices, VAT returns!' })).toBe(key);
  });

  it('keeps a core for role-only and short professional names', () => {
    expect(suggestionKey({ name: 'AI 助手', description: '' })).toBe('ai|');
    expect(suggestionKey({ name: '专家', description: '' })).toBe('专家|');
    // 律师 must not collapse to 律 by stripping the 师 suffix.
    expect(suggestionKey({ name: '律师', description: '' })).toBe('律师|');
    expect(suggestionKey({ name: '营养师', description: '' })).toBe(
      suggestionKey({ name: '营养专家', description: '' }),
    );
  });

  it('distinguishes the same generic name with different remits', () => {
    const cooking = suggestionKey({ name: '生活顾问', description: '烹饪菜谱与食材搭配' });
    const travel = suggestionKey({ name: '生活顾问', description: '旅行行程与酒店预订' });
    expect(cooking).not.toBe(travel);
  });
});

describe('shouldOfferNewExpert thresholds', () => {
  it('offers a well-formed proposal', () => {
    expect(offer()).toBe(true);
    expect(offer({ confidence: undefined })).toBe(true);
    expect(offer({ confidence: null })).toBe(true);
    expect(offer({ confidence: 0.6 })).toBe(true);
  });

  it('needs a proposal with non-blank name and description', () => {
    expect(offer({ suggested: null })).toBe(false);
    expect(offer({ suggested: undefined })).toBe(false);
    expect(offer({ suggested: { name: '  ', description: '个税申报' } })).toBe(false);
    expect(offer({ suggested: { name: '税务顾问', description: ' ' } })).toBe(false);
  });

  it('rejects low or invalid confidence when reported', () => {
    expect(offer({ confidence: 0.59 })).toBe(false);
    expect(offer({ confidence: 0 })).toBe(false);
    expect(offer({ confidence: Number.NaN })).toBe(false);
  });

  it('does not spawn an expert for a short one-off message', () => {
    expect(offer({ message: '个税怎么申报呀' })).toBe(false); // 7 chars
    expect(offer({ message: '个税怎么申报呀好' })).toBe(true); // 8 chars
    expect(offer({ message: '  个税怎么申报呀  ' })).toBe(false); // padding does not count
    expect(offer({ message: '😀'.repeat(7) })).toBe(false);
    expect(offer({ message: '😀'.repeat(8) })).toBe(true);
  });

  it('rejects an unusable clock instead of guessing about cooldown', () => {
    expect(offer({ now: Number.NaN })).toBe(false);
  });
});

describe('shouldOfferNewExpert decline cooldown', () => {
  const declinedAt = (at: number): DeclinedExpertSuggestion[] => recordDecline([], TAX, at);

  it('suppresses the same domain inside the 7-day cooldown', () => {
    expect(DECLINE_COOLDOWN_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(offer({ declined: declinedAt(NOW - 1000) })).toBe(false);
    expect(offer({ declined: declinedAt(NOW - DECLINE_COOLDOWN_MS + 1) })).toBe(false);
    // A future-dated decline (clock skew) still suppresses.
    expect(offer({ declined: declinedAt(NOW + 1000) })).toBe(false);
  });

  it('offers again once the cooldown has expired', () => {
    expect(offer({ declined: declinedAt(NOW - DECLINE_COOLDOWN_MS) })).toBe(true);
    expect(offer({ declined: declinedAt(NOW - DECLINE_COOLDOWN_MS - 1) })).toBe(true);
  });

  it('recognises the same domain under reworded name and remit', () => {
    const declined = declinedAt(NOW - 1000);
    expect(
      offer({
        declined,
        suggested: { name: '税务专家', description: '个税与发票问题' },
      }),
    ).toBe(false);
    // Different name, same remit keywords.
    expect(
      offer({
        declined,
        suggested: { name: '财税达人', description: '个税申报、发票' },
      }),
    ).toBe(false);
  });

  it('does not suppress a different domain', () => {
    const declined = declinedAt(NOW - 1000);
    expect(
      offer({
        declined,
        suggested: { name: '健身教练', description: '减脂增肌与饮食计划' },
        message: '帮我制定一个三个月的减脂训练计划',
      }),
    ).toBe(true);
    // One shared keyword under a different name is not the same domain.
    expect(
      offer({
        declined,
        suggested: { name: '发票报销助手', description: '发票报销流程' },
        message: '公司的发票报销流程是怎样的呢',
      }),
    ).toBe(true);
  });

  it('does not suppress a same-named expert with an unrelated remit', () => {
    const declined = recordDecline(
      [],
      { name: '生活顾问', description: '烹饪菜谱与食材搭配' },
      NOW - 1000,
    );
    expect(
      offer({
        declined,
        suggested: { name: '生活专家', description: '旅行行程与酒店预订' },
        message: '帮我规划一次五天的旅行行程安排',
      }),
    ).toBe(true);
  });

  it('ignores malformed decline rows', () => {
    expect(
      offer({
        declined: [
          { key: ' ', name: '税务顾问', at: NOW },
          { key: suggestionKey(TAX), name: '税务顾问', at: Number.NaN },
          { key: suggestionKey(TAX), name: '税务顾问', at: 0 },
        ],
      }),
    ).toBe(true);
  });
});

describe('recordDecline', () => {
  it('records key, display name and time, newest first', () => {
    const older = recordDecline([], { name: '健身教练', description: '减脂增肌' }, NOW - 5000);
    const next = recordDecline(older, TAX, NOW);
    expect(next).toHaveLength(2);
    expect(next[0]).toEqual({ key: suggestionKey(TAX), name: '税务顾问', at: NOW });
    expect(next[1]?.name).toBe('健身教练');
    // Input is not mutated.
    expect(older).toHaveLength(1);
  });

  it('de-duplicates a repeat decline and restarts its cooldown', () => {
    const first = recordDecline([], TAX, NOW - 1000);
    const again = recordDecline(first, TAX, NOW);
    expect(again).toHaveLength(1);
    expect(again[0]?.at).toBe(NOW);
    // A reworded proposal of the same domain replaces, not stacks.
    const reworded = recordDecline(
      again,
      { name: '税务专家', description: '个税与发票' },
      NOW + 1000,
    );
    expect(reworded).toHaveLength(1);
    expect(reworded[0]).toMatchObject({ name: '税务专家', at: NOW + 1000 });
  });

  it('prunes expired declines and keeps fresh ones', () => {
    const stale = recordDecline([], { name: '健身教练', description: '减脂增肌' }, NOW);
    const fresh = recordDecline(stale, { name: '旅行顾问', description: '行程酒店' }, NOW + 1000);
    const later = NOW + DECLINE_COOLDOWN_MS;
    const next = recordDecline(fresh, TAX, later);
    // The fitness decline is exactly one cooldown old at `later`: gone.
    // The travel decline is 1s younger: kept.
    expect(next.map(row => row.name)).toEqual(['税务顾问', '旅行顾问']);
  });

  it('caps the stored set at the limit, dropping the oldest', () => {
    const many: DeclinedExpertSuggestion[] = Array.from({ length: 25 }, (_, i) => ({
      key: `domain${i}|keyword${i}`,
      name: `专家${i}`,
      at: NOW - i * 1000,
    }));
    const next = recordDecline(many, TAX, NOW + 1000);
    expect(next).toHaveLength(DECLINED_SUGGESTION_LIMIT);
    expect(next[0]?.name).toBe('税务顾问');
    expect(next.some(row => row.name === '专家24')).toBe(false);
  });

  it('records a name-only decline that still suppresses by name', () => {
    const declined = recordDecline([], { name: '税务顾问', description: '' }, NOW);
    expect(declined).toEqual([{ key: '税务|', name: '税务顾问', at: NOW }]);
    expect(offer({ declined, now: NOW + 1000 })).toBe(false);
  });

  it('records nothing for a blank name but still prunes expiry', () => {
    const declined = recordDecline([], TAX, NOW);
    expect(recordDecline(declined, { name: ' ', description: '个税' }, NOW + 1000)).toEqual(
      declined,
    );
    expect(
      recordDecline(declined, { name: '', description: '' }, NOW + DECLINE_COOLDOWN_MS),
    ).toEqual([]);
  });

  it('keeps the stored set untouched on an unusable clock', () => {
    const declined = recordDecline([], TAX, NOW);
    expect(recordDecline(declined, { name: '健身教练', description: '减脂' }, Number.NaN)).toEqual(
      declined,
    );
  });
});

describe('serialize/parseDeclinedSuggestions', () => {
  const sample: DeclinedExpertSuggestion[] = [
    { key: suggestionKey(TAX), name: '税务顾问', at: NOW },
    { key: '健身|减脂 增肌', name: '健身教练', at: NOW - 5000 },
  ];

  it('round-trips', () => {
    expect(parseDeclinedSuggestions(serializeDeclinedSuggestions(sample))).toEqual(sample);
  });

  it('serialises canonically: de-duplicated, newest first, capped', () => {
    const messy: DeclinedExpertSuggestion[] = [
      { key: 'a|', name: '旧', at: NOW - 1000 },
      { key: 'a|', name: '新', at: NOW },
      { key: ' ', name: '无效', at: NOW },
      { key: 'b|', name: '无效时间', at: Number.NaN },
    ];
    expect(parseDeclinedSuggestions(serializeDeclinedSuggestions(messy))).toEqual([
      { key: 'a|', name: '新', at: NOW },
    ]);
  });

  it('reads wholly unusable values as no declines', () => {
    for (const raw of ['', '  ', 'not json', '{}', '123', '"text"', null, undefined, 42, {}]) {
      expect(parseDeclinedSuggestions(raw)).toEqual([]);
    }
    expect(parseDeclinedSuggestions([null, 'x', 42, []])).toEqual([]);
  });

  it('accepts an already-parsed array and tolerates row-level damage', () => {
    const parsed = parseDeclinedSuggestions([
      { key: ' 税务|个税 ', at: NOW }, // missing name reads as ''
      { key: '健身|减脂', name: 42, at: NOW - 1000, extra: 'dropped' },
      { key: '', name: '无 key', at: NOW },
      { key: '旅行|行程', name: '旅行顾问', at: 'yesterday' },
      { key: '法律|合同', name: '法律顾问', at: -1 },
      { name: '无 key 字段', at: NOW },
    ]);
    expect(parsed).toEqual([
      { key: '税务|个税', name: '', at: NOW },
      { key: '健身|减脂', name: '', at: NOW - 1000 },
    ]);
  });

  it('de-duplicates, sorts and caps parsed rows without expiring them', () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({
      key: `domain${i}|`,
      name: `专家${i}`,
      // All long past the cooldown: parse has no clock, expiry is
      // recordDecline/shouldOfferNewExpert's job.
      at: NOW - DECLINE_COOLDOWN_MS * 10 - i * 1000,
    }));
    rows.push({ key: 'domain0|', name: '更新的专家0', at: NOW - DECLINE_COOLDOWN_MS * 10 + 1 });
    const parsed = parseDeclinedSuggestions(rows);
    expect(parsed).toHaveLength(DECLINED_SUGGESTION_LIMIT);
    expect(parsed[0]?.name).toBe('更新的专家0');
  });
});

describe('alpha.49 suggestion de-duplication', () => {
  it('suppresses a near-copy of an existing expert', () => {
    expect(suggestionDuplicatesExisting(TAX, [{ name: '税务专家', description: '个税与发票' }])).toBe(true);
    expect(suggestionDuplicatesExisting(
      { name: '个税申报助手', description: '处理个税申报与发票' },
      [{ name: '财务管家', description: '处理个税申报与发票' }],
    )).toBe(true);
  });
  it('keeps a genuinely new domain', () => {
    expect(suggestionDuplicatesExisting(TAX, [{ name: '健身教练', description: '减脂训练计划' }])).toBe(false);
    expect(suggestionDuplicatesExisting(TAX, [])).toBe(false);
  });
});
