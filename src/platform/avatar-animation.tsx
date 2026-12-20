import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

/**
 * Looping avatar animation playback.
 *
 * The default octopus states are generated as short videos, then
 * transcoded to animated WebP (256px, loop, no audio) and embedded
 * base64: playback rides expo-image, which is already
 * in the binary on every target, so no video player native module is
 * added for a 44pt avatar. Where animated WebP is unsupported the
 * first frame still renders as a static avatar. Reduce Motion is the
 * caller's call — it renders the still mascot instead of this.
 *
 * Fork extension (alpha.31, performance): the animation table is
 * ~931KB of base64 string literals. Statically importing it put its
 * parse on the cold-start path of every screen that can show the
 * avatar; it now loads after first mount (module-cached afterwards),
 * so first frame never waits on it. The placeholder keeps layout
 * identical while it loads.
 */
let animationsCache: Record<string, string> | null = null;

function loadAnimations(): Record<string, string> {
  if (!animationsCache) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy: keep 931KB of base64 off the cold-start parse path
    animationsCache = (require('./avatar-animations') as typeof import('./avatar-animations'))
      .OCTOPUS_ANIMATION_WEBP_BASE64;
  }
  return animationsCache;
}

export function AvatarAnimation({
  state,
  size,
}: {
  /** Avatar state whose generated animation plays. */
  state: string;
  size: number;
}) {
  const [animations, setAnimations] = useState<Record<string, string> | null>(animationsCache);
  useEffect(() => {
    if (animations) return;
    // After first frame: parsing the table must not block it.
    const timer = setTimeout(() => setAnimations(loadAnimations()), 0);
    return () => clearTimeout(timer);
  }, [animations]);
  const base64 = animations?.[state];
  if (!base64) {
    return (
      <View
        style={{ width: size, height: size, borderRadius: size / 2 }}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
    );
  }
  return (
    <Image
      source={{ uri: `data:image/webp;base64,${base64}` }}
      style={{ width: size, height: size, borderRadius: size / 2 }}
      contentFit="cover"
      autoplay
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}
