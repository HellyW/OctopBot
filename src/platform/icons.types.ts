import type { ComponentType } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

/** Shared icon contract: SF Symbols on iOS, Lucide elsewhere. */
export interface AppIconProps {
  size?: number;
  color?: string;
  strokeWidth?: number;
  fill?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export type AppIcon = ComponentType<AppIconProps>;
/** Backwards-compatible name for existing call sites. */
export type LucideIcon = AppIcon;
