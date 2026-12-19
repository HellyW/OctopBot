import { Image, StyleSheet, View } from 'react-native';
import { AudioLines } from '@/platform/icons';

import { voiceAvatar } from '@/features/voice-call-assets';
import { useTokens } from '@/theme';

/**
 * A call voice's round portrait (bundled with the app). Decoration: the
 * voice's name is always spelled out next to it, so it is hidden from
 * screen readers.
 */
export function VoiceAvatar({
  voiceId,
  size,
  selected = false,
}: {
  voiceId: string | null;
  size: number;
  /** Draws the selection ring around the portrait. */
  selected?: boolean;
}) {
  const t = useTokens();
  const source = voiceAvatar(voiceId);
  const disc = { width: size, height: size, borderRadius: size / 2 };
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.ring,
        {
          width: size + 8,
          height: size + 8,
          borderRadius: (size + 8) / 2,
          borderColor: selected ? t.success : 'transparent',
        },
      ]}
    >
      {source !== undefined ? (
        <Image source={source} style={disc} accessibilityIgnoresInvertColors />
      ) : (
        <View style={[styles.fallback, disc, { backgroundColor: t.fill }]}>
          <AudioLines size={size * 0.45} color={t.textSecondary} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  ring: {
    borderWidth: 2.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
