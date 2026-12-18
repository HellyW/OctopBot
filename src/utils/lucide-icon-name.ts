const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isLucideComponent(value: unknown): value is object {
  return typeof value === 'object' && value !== null && '$$typeof' in value;
}

/**
 * Lucide export name for a server `icon_name`.
 * The server sends kebab-case (`file-text`, `bar-chart-3`, and older aliases
 * such as `home`). Lucide's package exports the PascalCase form of that
 * string, including those aliases. Anything else is rejected so a crafted
 * name cannot be used as a property lookup.
 */
export function lucideExportName(iconName: string): string | null {
  if (!KEBAB.test(iconName)) {
    return null;
  }
  let pascal = '';
  let upperNext = true;
  for (const ch of iconName) {
    if (ch === '-') {
      upperNext = true;
      continue;
    }
    pascal += upperNext ? ch.toUpperCase() : ch;
    upperNext = false;
  }
  return pascal.length > 0 ? pascal : null;
}

/**
 * Map a server `icon_name` onto a lucide component export.
 * `Icon` is lucide's generic renderer, not a glyph, so it never matches.
 * The map is null-prototype: a name such as "constructor" cannot reach
 * Object.prototype. Unknown names are undefined.
 */
export function lucideIconsByServerName<T extends object>(
  exports: Record<string, unknown>,
): Partial<Record<string, T>> {
  return new Proxy(Object.create(null) as Partial<Record<string, T>>, {
    get(_target, prop) {
      if (typeof prop !== 'string') {
        return undefined;
      }
      const exportName = lucideExportName(prop);
      if (!exportName || exportName === 'Icon' || !Object.hasOwn(exports, exportName)) {
        return undefined;
      }
      const icon = exports[exportName];
      return isLucideComponent(icon) ? (icon as T) : undefined;
    },
  });
}
