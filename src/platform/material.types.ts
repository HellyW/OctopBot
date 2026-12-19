import type { StyleProp, ViewProps, ViewStyle } from 'react-native';

export interface MaterialSurfaceProps extends ViewProps {
  fallbackStyle?: StyleProp<ViewStyle>;
}
