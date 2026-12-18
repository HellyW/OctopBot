import { StyleSheet, Text } from 'react-native';
import { ClipboardPaste } from 'lucide-react-native';

import { PressableScale } from '@/components/PressableScale';
import { haptics } from '@/platform/haptics';
import type { PasteAttachmentButtonProps } from '@/platform/paste-button.types';
import { continuousCorners, radius, typeScale, useTokens } from '@/theme';

/**
 * The composer's paste affordance when the clipboard holds an image: one
 * tap attaches it through the ordinary upload flow. On iOS the system
 * paste control takes this place (see `paste-button.ios.tsx`) — it is the
 * HIG control for the job and reads the pasteboard without a prompt.
 */
export function PasteAttachmentButton({ label, onPaste }: PasteAttachmentButtonProps) {
  const t = useTokens();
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

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    // 36pt frame + the row's padding reaches the 44pt target.
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    ...continuousCorners,
  },
  label: {
    ...typeScale.subheadline,
    fontWeight: '600',
  },
});
