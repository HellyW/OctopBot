import { StyleSheet, View } from 'react-native';
import { BlurView } from 'expo-blur';

import { useTheme } from '@/theme';

import type { GlassGroupProps, GlassSurfaceProps } from './glass.types';

export type { GlassGroupProps, GlassStyle, GlassSurfaceProps } from './glass.types';

/** Non-iOS targets do not have Apple's Liquid Glass material. */
export const LIQUID_GLASS_AVAILABLE = false;

/**
 * Fallback surface for Android, HarmonyOS, and web: frosted blur with
 * `style` and `fallbackStyle` applied (opaque fills are cleared).
 */
export function GlassSurface({
  glassStyle: _glassStyle,
  interactive: _interactive,
  tintColor: _tintColor,
  fallbackStyle,
  style,
  children,
  ...rest
}: GlassSurfaceProps) {
  const { resolvedMode } = useTheme();
  // Frosted material where Liquid Glass is unavailable: translucent
  // blur over the content behind, never an opaque block.
  return (
    <BlurView
      tint={resolvedMode === 'dark' ? 'dark' : 'light'}
      intensity={70}
      style={[style, fallbackStyle, styles.frostedReset]}
      {...rest}
    >
      {children}
    </BlurView>
  );
}

const styles = StyleSheet.create({
  frostedReset: {
    backgroundColor: 'transparent',
    overflow: 'hidden',
  },
});

/** Fallback container for non-iOS targets. */
export function GlassGroup({ spacing: _spacing, children, ...rest }: GlassGroupProps) {
  return <View {...rest}>{children}</View>;
}
