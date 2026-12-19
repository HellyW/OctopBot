import { StyleSheet, Text } from 'react-native';
import { ClipboardPasteButton, isPasteButtonAvailable } from 'expo-clipboard';
import { ClipboardPaste } from '@/platform/icons';

import { PressableScale } from '@/components/PressableScale';
import { haptics } from '@/platform/haptics';
import type { PasteAttachmentButtonProps } from '@/platform/paste-button.types';
import { continuousCorners, radius, typeScale, useTokens } from '@/theme';

/**
 * iOS paste affordance: the system `UIPasteControl`. It is the HIG
 * control for pasting, carries its own localized label, and — unlike a
 * programmatic pasteboard read — never raises the paste-permission
 * prompt. Where it is unavailable (older iOS) the drawn button reads the
 * pasteboard through the caller instead.
 */
export function PasteAttachmentButton({
  label,
  onPasteImage,
  onPaste,
}: PasteAttachmentButtonProps) {
  const t = useTokens();
  if (!isPasteButtonAvailable) {
    return (
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={label}
        testID="composer-paste"
        onPress={() => {
          haptics.impact('light');
          onPaste();
        }}
        style={[styles.button, { backgroundColor: t.overlaySubtle }]}
      >
        <ClipboardPaste size={16} color={t.accent} />
        <Text style={[styles.label, { color: t.accent }]}>{label}</Text>
      </PressableScale>
    );
  }
  return (
    <ClipboardPasteButton
      testID="composer-paste"
      accessibilityLabel={label}
      acceptedContentTypes={['image']}
      imageOptions={{ format: 'png' }}
      backgroundColor={t.overlaySubtle}
      foregroundColor={t.accent}
      cornerStyle="capsule"
      displayMode="iconAndLabel"
      style={styles.systemButton}
      onPress={data => {
        haptics.impact('light');
        if (data.type === 'image' && data.data) {
          onPasteImage(data.data);
        } else {
          // Mixed clipboards can hand over text/URL first (or the image
          // load can fail natively and emit nothing usable): fall back to
          // the explicit pasteboard read instead of swallowing the tap.
          onPaste();
        }
      }}
    />
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    ...continuousCorners,
  },
  label: {
    ...typeScale.subheadline,
    fontWeight: '600',
  },
  // UIPasteControl sizes itself from the frame it is given; without one it
  // does not appear at all.
  systemButton: {
    // Wide enough for the system's localized "Paste" label.
    width: 128,
    height: 36,
  },
});
