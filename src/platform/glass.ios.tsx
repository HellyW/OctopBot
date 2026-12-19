import { StyleSheet, View } from 'react-native';
import { GlassContainer, GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { BlurView } from 'expo-blur';

import { useTheme } from '@/theme';

import type { GlassGroupProps, GlassSurfaceProps } from './glass.types';

export type { GlassGroupProps, GlassStyle, GlassSurfaceProps } from './glass.types';

/** True on iOS 26+ where Apple's native Liquid Glass API is available. */
export const LIQUID_GLASS_AVAILABLE = isLiquidGlassAvailable();

/**
 * Native Liquid Glass surface on iOS 26+, backed by `expo-glass-effect`.
 *
 * Passes the app's resolved color scheme so in-app theme overrides stay in sync
 * with the glass material. On iOS < 26 (where `isLiquidGlassAvailable()` is
 * false), falls back to a standard `View` with `fallbackStyle`.
 */
export function GlassSurface({
  glassStyle = 'regular',
  interactive = false,
  tintColor,
  fallbackStyle,
  style,
  children,
  ...rest
}: GlassSurfaceProps) {
  const { resolvedMode } = useTheme();

  if (!LIQUID_GLASS_AVAILABLE) {
    // No Liquid Glass (iOS < 26): frosted system material instead of an
    // opaque fill, so content behind the control stays visible.
    return (
      <BlurView
        tint={resolvedMode === 'dark' ? 'systemChromeMaterialDark' : 'systemChromeMaterialLight'}
        intensity={90}
        style={[style, fallbackStyle, styles.frostedReset]}
        {...rest}
      >
        {children}
      </BlurView>
    );
  }

  return (
    <GlassView
      glassEffectStyle={glassStyle}
      isInteractive={interactive}
      tintColor={tintColor}
      colorScheme={resolvedMode}
      // Native Liquid Glass supplies its own specular rim and elevation;
      // zeroing RN border/shadow prevents default-black outlines/shadows.
      style={[style, styles.glassReset]}
      {...rest}
    >
      {children}
    </GlassView>
  );
}

/**
 * Native `GlassContainer` on iOS 26+ so adjacent `GlassSurface` controls merge
 * and morph together as a single glass group.
 */
export function GlassGroup({ spacing, children, ...rest }: GlassGroupProps) {
  if (!LIQUID_GLASS_AVAILABLE) {
    return <View {...rest}>{children}</View>;
  }

  return (
    <GlassContainer spacing={spacing} {...rest}>
      {children}
    </GlassContainer>
  );
}

const styles = StyleSheet.create({
  frostedReset: {
    // The material provides the translucency; an opaque caller fill
    // would hide the blur (and the content behind it) entirely.
    backgroundColor: 'transparent',
    overflow: 'hidden',
  },
  glassReset: {
    borderWidth: 0,
    borderTopWidth: 0,
    borderBottomWidth: 0,
    borderLeftWidth: 0,
    borderRightWidth: 0,
    shadowOpacity: 0,
    shadowRadius: 0,
    elevation: 0,
  },
});
