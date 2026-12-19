import { Image } from 'expo-image';

import { OCTOPUS_ANIMATION_WEBP_BASE64 } from './avatar-animations';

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
 */
export function AvatarAnimation({
  state,
  size,
}: {
  /** Avatar state whose generated animation plays. */
  state: string;
  size: number;
}) {
  const base64 = OCTOPUS_ANIMATION_WEBP_BASE64[state];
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
