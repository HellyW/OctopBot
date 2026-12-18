import { TOKEN_FLUSH_MS, createTokenBuffer } from '../token-buffer';

describe('createTokenBuffer', () => {
  it('paints the first delta of a turn immediately', () => {
    const buffer = createTokenBuffer();
    expect(buffer.push('Hel')).toBe('Hel');
    expect(buffer.pending()).toBe(false);
  });

  it('coalesces later deltas into one paint per flush', () => {
    const buffer = createTokenBuffer();
    buffer.push('Hel');
    expect(buffer.push('lo')).toBeNull();
    expect(buffer.push(' world')).toBeNull();
    expect(buffer.pending()).toBe(true);
    expect(buffer.flush()).toBe('lo world');
    expect(buffer.flush()).toBe('');
    expect(buffer.pending()).toBe(false);
  });

  it('flush before a structural frame returns the complete remainder', () => {
    const buffer = createTokenBuffer();
    const painted = [buffer.push('a'), buffer.push('b'), buffer.push('c'), buffer.flush()]
      .filter(Boolean)
      .join('');
    expect(painted).toBe('abc');
  });

  it('reset drops pending text and re-arms the immediate paint', () => {
    const buffer = createTokenBuffer();
    buffer.push('old');
    buffer.push(' pending');
    buffer.reset();
    expect(buffer.flush()).toBe('');
    expect(buffer.push('new turn')).toBe('new turn');
  });

  it('ignores empty deltas without consuming the first paint', () => {
    const buffer = createTokenBuffer();
    expect(buffer.push('')).toBeNull();
    expect(buffer.push('x')).toBe('x');
  });

  it('keeps the cadence inside the smooth-rendering window', () => {
    expect(TOKEN_FLUSH_MS).toBeGreaterThanOrEqual(80);
    expect(TOKEN_FLUSH_MS).toBeLessThanOrEqual(120);
  });
});
