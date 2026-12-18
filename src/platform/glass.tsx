import { View } from 'react-native';

import type { GlassGroupProps, GlassSurfaceProps } from './glass.types';

export type { GlassGroupProps, GlassStyle, GlassSurfaceProps } from './glass.types';

/** Non-iOS targets do not have Apple's Liquid Glass material. */
export const LIQUID_GLASS_AVAILABLE = false;

/**
 * Fallback surface for Android, HarmonyOS, and web: renders a standard `View`
 * with both `style` and `fallbackStyle` applied.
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
  return (
    <View style={[style, fallbackStyle]} {...rest}>
      {children}
    </View>
  );
}

/** Fallback container for non-iOS targets. */
export function GlassGroup({ spacing: _spacing, children, ...rest }: GlassGroupProps) {
  return <View {...rest}>{children}</View>;
}
