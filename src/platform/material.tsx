import { View } from 'react-native';

import type { MaterialSurfaceProps } from './material.types';

/** Opaque grouped surface where system materials are unavailable. */
export function MaterialSurface({ fallbackStyle, style, children, ...rest }: MaterialSurfaceProps) {
  return (
    <View style={[style, fallbackStyle]} {...rest}>
      {children}
    </View>
  );
}
