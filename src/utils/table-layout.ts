/**
 * Pure geometry/text helpers for markdown tables: column sizing for the
 * full-screen viewer (no measure pass, so no flicker), TSV export for
 * copy, and the font-size steps the viewer cycles through.
 */

/** Narrowest readable column; short values (numbers, yes/no) stay compact. */
export const TABLE_MIN_COL_WIDTH = 72;
/** Widest column before text wraps instead of pushing the grid sideways. */
export const TABLE_MAX_COL_WIDTH = 320;
/** Horizontal cell padding, both sides combined. */
const CELL_PADDING = 20;

/**
 * Display width of one line in em units: CJK glyphs take a full em, other
 * characters roughly half. Good enough to size a column before layout.
 */
export function textDisplayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const wide =
      (code >= 0x1100 && code <= 0x115f) || // Hangul Jamo
      (code >= 0x2e80 && code <= 0xa4cf) || // CJK radicals, ideographs
      (code >= 0xac00 && code <= 0xd7a3) || // Hangul syllables
      (code >= 0xf900 && code <= 0xfaff) || // CJK compatibility
      (code >= 0xfe30 && code <= 0xfe6f) || // CJK compat forms
      (code >= 0xff00 && code <= 0xff60) || // Fullwidth forms
      (code >= 0x20000 && code <= 0x2fffd);
    width += wide ? 1 : 0.52;
  }
  return width;
}

/**
 * One width per column from the cell text: the longest line in the column
 * at `fontSize`, clamped so a single long cell wraps instead of forcing
 * every other column off-screen. Columns beyond the widest row are padded
 * with the minimum so ragged rows still line up.
 */
export function estimateColumnWidths(rows: string[][], fontSize: number): number[] {
  const cols = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const widths: number[] = [];
  for (let col = 0; col < cols; col += 1) {
    let longest = 0;
    for (const row of rows) {
      const cell = row[col] ?? '';
      for (const line of cell.split('\n')) {
        longest = Math.max(longest, textDisplayWidth(line));
      }
    }
    const natural = Math.ceil(longest * fontSize) + CELL_PADDING;
    widths.push(Math.min(TABLE_MAX_COL_WIDTH, Math.max(TABLE_MIN_COL_WIDTH, natural)));
  }
  return widths;
}

/** Shared column widths from measured cell widths (inline grid). */
export function columnWidthsFromMeasured(measured: number[][]): number[] {
  const cols: number[] = [];
  for (const row of measured) {
    row.forEach((value, index) => {
      cols[index] = Math.max(cols[index] ?? 0, value);
    });
  }
  return cols;
}

/** Whether the grid overflows its viewport (1pt epsilon avoids flicker). */
export function tableNeedsScroll(contentWidth: number, viewportWidth: number): boolean {
  return viewportWidth > 0 && contentWidth > viewportWidth + 1;
}

/**
 * Whole-table copy as TSV: pastes into spreadsheets as a grid. Tabs and
 * newlines inside a cell are flattened so one cell cannot break the grid.
 */
export function tableToTsv(rows: string[][]): string {
  return rows
    .map(row => row.map(cell => cell.replace(/[\t\r\n]+/g, ' ').trim()).join('\t'))
    .join('\n');
}

/** Viewer font steps, smallest to largest; index 1 is the reading size. */
export const TABLE_FONT_STEPS = [0.85, 1, 1.15, 1.3] as const;

/** Move one font step, clamped at both ends. */
export function stepTableFont(current: number, delta: 1 | -1): number {
  const index = TABLE_FONT_STEPS.indexOf(current as (typeof TABLE_FONT_STEPS)[number]);
  const from = index === -1 ? 1 : index;
  const next = Math.min(TABLE_FONT_STEPS.length - 1, Math.max(0, from + delta));
  return TABLE_FONT_STEPS[next] ?? 1;
}
