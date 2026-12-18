import { lucideExportName, lucideIconsByServerName } from '../lucide-icon-name';

const glyph = { $$typeof: Symbol.for('react.forward_ref') };

describe('lucideExportName', () => {
  it('matches lucide PascalCase exports, including aliases and trailing digits', () => {
    expect(lucideExportName('file-text')).toBe('FileText');
    expect(lucideExportName('mail')).toBe('Mail');
    expect(lucideExportName('cpu')).toBe('Cpu');
    expect(lucideExportName('list-todo')).toBe('ListTodo');
    expect(lucideExportName('globe')).toBe('Globe');
    expect(lucideExportName('sparkles')).toBe('Sparkles');
    expect(lucideExportName('home')).toBe('Home');
    expect(lucideExportName('bar-chart-3')).toBe('BarChart3');
    expect(lucideExportName('candlestick-chart')).toBe('CandlestickChart');
    expect(lucideExportName('a-arrow-down')).toBe('AArrowDown');
  });

  it('rejects names that are not a lucide kebab-case token', () => {
    expect(lucideExportName('')).toBeNull();
    expect(lucideExportName('FileText')).toBeNull();
    expect(lucideExportName('file_text')).toBeNull();
    expect(lucideExportName('file--text')).toBeNull();
    expect(lucideExportName('-file')).toBeNull();
    expect(lucideExportName('file-')).toBeNull();
    expect(lucideExportName('__proto__')).toBeNull();
    expect(lucideExportName('constructor.prototype')).toBeNull();
  });
});

describe('lucideIconsByServerName', () => {
  const icons = lucideIconsByServerName({
    FileText: glyph,
    Mail: glyph,
    Cpu: glyph,
    ListTodo: glyph,
    Globe: glyph,
    Sparkles: glyph,
    Home: glyph,
    BarChart3: glyph,
    CalendarClock: glyph,
    Icon: glyph,
    CreateLucideIcon: () => undefined,
  });

  it('resolves the lucide name the server sends, including older aliases', () => {
    expect(icons['file-text']).toBe(glyph);
    expect(icons.mail).toBe(glyph);
    expect(icons.cpu).toBe(glyph);
    expect(icons['list-todo']).toBe(glyph);
    expect(icons.globe).toBe(glyph);
    expect(icons.sparkles).toBe(glyph);
    expect(icons.home).toBe(glyph);
    expect(icons['bar-chart-3']).toBe(glyph);
    expect(icons['calendar-clock']).toBe(glyph);
  });

  it('yields undefined for an unknown name, the generic Icon, a function, and prototype keys', () => {
    expect(icons['not-a-real-icon']).toBeUndefined();
    expect(icons.icon).toBeUndefined();
    expect(icons['create-lucide-icon']).toBeUndefined();
    expect(icons['constructor']).toBeUndefined();
    expect(icons['__proto__']).toBeUndefined();
  });
});
