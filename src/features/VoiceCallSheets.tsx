import { StyleSheet, Text, View } from 'react-native';
import { KeyRound, Mic, MicOff, type LucideIcon } from '@/platform/icons';

import { BottomSheet } from '@/components/BottomSheet';
import { PressableScale } from '@/components/PressableScale';
import { useI18n } from '@/i18n/I18nProvider';
import { openAppSettings } from '@/platform/linking';
import { layout, typeScale, useTokens } from '@/theme';

export type VoiceCallSheetKind = 'explainMicrophone' | 'microphoneDenied' | 'keyRequired';

/**
 * The sheets before a call: the microphone explainer (shown before the
 * system asks), "the microphone is off" (only Settings can fix it) and
 * "no Qwen API key yet" (open the voice-call settings).
 */
export function VoiceCallSheet({
  kind,
  expertName,
  onClose,
  onContinue,
  onOpenCallSettings,
}: {
  kind: VoiceCallSheetKind | null;
  expertName: string;
  onClose: () => void;
  /** The explainer's Continue: ask for the microphone, then dial. */
  onContinue: () => void;
  onOpenCallSettings: () => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const content: {
    icon: LucideIcon;
    tint: string;
    tintSoft: string;
    title: string;
    body: string;
    primary: string;
    onPrimary: () => void;
  } | null =
    kind === 'explainMicrophone'
      ? {
          icon: Mic,
          tint: t.success,
          tintSoft: t.successSoft,
          title: strings.call.mic.title,
          body: strings.call.mic.body(expertName),
          primary: strings.call.mic.continue,
          onPrimary: onContinue,
        }
      : kind === 'microphoneDenied'
        ? {
            icon: MicOff,
            tint: t.danger,
            tintSoft: t.dangerSoft,
            title: strings.call.mic.deniedTitle,
            body: strings.call.mic.deniedBody,
            primary: strings.call.mic.openSettings,
            onPrimary: openAppSettings,
          }
        : kind === 'keyRequired'
          ? {
              icon: KeyRound,
              tint: t.accent,
              tintSoft: t.accentSoft,
              title: strings.call.key.requiredTitle,
              body: strings.call.key.requiredBody,
              primary: strings.call.key.openSettings,
              onPrimary: onOpenCallSettings,
            }
          : null;

  return (
    <BottomSheet
      visible={kind !== null}
      onClose={onClose}
      dismissLabel={strings.common.close}
      testID="call-sheet"
    >
      {content ? (
        <View style={styles.body}>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.icon, { backgroundColor: content.tintSoft }]}
          >
            <content.icon size={30} color={content.tint} />
          </View>
          <Text accessibilityRole="header" style={[styles.title, { color: t.textPrimary }]}>
            {content.title}
          </Text>
          <Text style={[styles.message, { color: t.textSecondary }]}>{content.body}</Text>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={content.primary}
            onPress={() => {
              onClose();
              content.onPrimary();
            }}
            style={[styles.primary, { backgroundColor: t.textPrimary }]}
            testID="call-sheet-primary"
          >
            <Text style={[styles.primaryLabel, { color: t.bg }]}>{content.primary}</Text>
          </PressableScale>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={strings.common.cancel}
            onPress={onClose}
            style={styles.secondary}
            testID="call-sheet-cancel"
          >
            <Text style={[styles.secondaryLabel, { color: t.textSecondary }]}>
              {strings.common.cancel}
            </Text>
          </PressableScale>
        </View>
      ) : null}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 24,
    paddingTop: 12,
    paddingBottom: 8,
  },
  icon: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    ...typeScale.title3,
    textAlign: 'center',
  },
  message: {
    ...typeScale.subheadline,
    textAlign: 'center',
  },
  primary: {
    alignSelf: 'stretch',
    minHeight: layout.hitTarget + 6,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
  },
  primaryLabel: {
    ...typeScale.headline,
  },
  secondary: {
    minHeight: layout.hitTarget,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryLabel: {
    ...typeScale.body,
  },
});
