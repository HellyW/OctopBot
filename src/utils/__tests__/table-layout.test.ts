import {
  TABLE_MAX_COL_WIDTH,
  TABLE_MIN_COL_WIDTH,
  columnWidthsFromMeasured,
  estimateColumnWidths,
  stepTableFont,
  tableNeedsScroll,
  tableToTsv,
  textDisplayWidth,
} from '../table-layout';

describe('textDisplayWidth', () => {
  it('counts CJK glyphs as a full em and latin as about half', () => {
    expect(textDisplayWidth('中文')).toBe(2);
    expect(textDisplayWidth('ab')).toBeCloseTo(1.04);
    expect(textDisplayWidth('中a')).toBeCloseTo(1.52);
    expect(textDisplayWidth('')).toBe(0);
  });
});

describe('estimateColumnWidths', () => {
  it('sizes each column from its longest cell', () => {
    const widths = estimateColumnWidths(
      [
        ['名称', '值'],
        ['短', '一个比较长的单元格内容'],
      ],
      15,
    );
    expect(widths).toHaveLength(2);
    expect(widths[1]).toBeGreaterThan(widths[0] ?? 0);
  });

  it('clamps tiny columns to the minimum and huge ones to the maximum', () => {
    const widths = estimateColumnWidths([['1', 'x'.repeat(200)]], 15);
    expect(widths[0]).toBe(TABLE_MIN_COL_WIDTH);
    expect(widths[1]).toBe(TABLE_MAX_COL_WIDTH);
  });

  it('pads ragged rows and handles empty tables', () => {
    expect(estimateColumnWidths([], 15)).toEqual([]);
    const widths = estimateColumnWidths([['a', 'b', 'c'], ['only']], 15);
    expect(widths).toHaveLength(3);
    expect(widths[2]).toBe(TABLE_MIN_COL_WIDTH);
  });

  it('grows with font size', () => {
    const rows = [['一个中等长度的标题']];
    expect(estimateColumnWidths(rows, 20)[0]).toBeGreaterThan(
      estimateColumnWidths(rows, 12)[0] ?? 0,
    );
  });
});

describe('columnWidthsFromMeasured', () => {
  it('takes the widest measured cell per column', () => {
    expect(
      columnWidthsFromMeasured([
        [100, 80],
        [90, 140],
      ]),
    ).toEqual([100, 140]);
    expect(columnWidthsFromMeasured([])).toEqual([]);
  });
});

describe('tableNeedsScroll', () => {
  it('only scrolls when content truly overflows', () => {
    expect(tableNeedsScroll(500, 360)).toBe(true);
    expect(tableNeedsScroll(360, 360)).toBe(false);
    expect(tableNeedsScroll(361, 360)).toBe(false);
    expect(tableNeedsScroll(500, 0)).toBe(false);
  });
});

describe('tableToTsv', () => {
  it('joins cells with tabs and rows with newlines', () => {
    expect(
      tableToTsv([
        ['名称', '值'],
        ['甲', '1'],
      ]),
    ).toBe('名称\t值\n甲\t1');
  });

  it('flattens tabs and newlines inside cells', () => {
    expect(tableToTsv([['a\tb', 'c\nd']])).toBe('a b\tc d');
  });
});

describe('stepTableFont', () => {
  it('steps up and down through the scale', () => {
    expect(stepTableFont(1, 1)).toBe(1.15);
    expect(stepTableFont(1, -1)).toBe(0.85);
  });

  it('clamps at both ends and recovers from unknown values', () => {
    expect(stepTableFont(1.3, 1)).toBe(1.3);
    expect(stepTableFont(0.85, -1)).toBe(0.85);
    expect(stepTableFont(99, 1)).toBe(1.15);
  });
});
