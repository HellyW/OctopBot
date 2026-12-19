import { BlurView } from 'expo-blur';

import { useTheme } from '@/theme';

import type { MaterialSurfaceProps } from './material.types';

/**
 * iOS system material for sidebars and panels. Liquid Glass is reserved for
 * floating controls; large navigation surfaces use the standard material.
 */
export function MaterialSurface({
  fallbackStyle: _fallbackStyle,
  style,
  children,
  ...rest
}: MaterialSurfaceProps) {
  const { resolvedMode } = useTheme();
  return (
    <BlurView
      tint={resolvedMode === 'dark' ? 'systemChromeMaterialDark' : 'systemChromeMaterialLight'}
      intensity={100}
      style={style}
      {...rest}
    >
      {children}
    </BlurView>
  );
}
