import type { ColorValue, StyleProp, ViewProps, ViewStyle } from 'react-native';

export type GlassStyle = 'regular' | 'clear' | 'none';

export interface GlassSurfaceProps extends ViewProps {
  /** Glass material style on iOS 26+. Defaults to `'regular'`. */
  glassStyle?: GlassStyle;
  /** Enables native touch-response glass morphing/shimmer on iOS 26+. */
  interactive?: boolean;
  /** Optional tint color passed to the native glass material. */
  tintColor?: ColorValue;
  /**
   * Applied only when Liquid Glass is unavailable (non-iOS targets or iOS < 26).
   * Keep opaque background/border/shadow tokens here so they do not cover the
   * native glass surface on iOS 26+.
   */
  fallbackStyle?: StyleProp<ViewStyle>;
}

export interface GlassGroupProps extends ViewProps {
  /** Distance (pt) at which sibling glass surfaces begin merging on iOS 26+. */
  spacing?: number;
}
