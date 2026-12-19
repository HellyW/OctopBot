import { StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, useReducedMotion } from 'react-native-reanimated';
import { Ellipsis, Menu, Phone } from '@/platform/icons';

import {
  MainChatAvatar,
  type AvatarExpert,
  type MainChatAvatarState,
} from '@/components/MainChatAvatar';
import { PressableScale } from '@/components/PressableScale';
import type { MainChatAvatar as MainChatAvatarChoice } from '@/core/chat-preferences';
import { useI18n } from '@/i18n/I18nProvider';
import { GlassSurface } from '@/platform/glass';
import { haptics } from '@/platform/haptics';
import { continuousCorners, layout, typeScale, useTokens } from '@/theme';

/**
 * The main chat's own chrome, Muse-style: no navigation bar, one floating
 * glass row — drawer button, the lively avatar with the name and what it is
 * doing right now, then call and more. The identity block is the status
 * indicator; tapping it opens the avatar settings.
 */
export function MainChatHeader({
  title,
  status,
  state,
  choice,
  executor,
  pinnedExpert,
  onMenu,
  onCall,
  callLabel,
  onMore,
  onIdentity,
  identityLabel,
}: {
  title: string;
  /** One line: idle / routing / who is executing / waiting, plus queue. */
  status: string;
  state: MainChatAvatarState;
  choice: MainChatAvatarChoice;
  executor: AvatarExpert | null;
  pinnedExpert: AvatarExpert | null;
  onMenu: () => void;
  onCall?: () => void;
  callLabel?: string;
  onMore: () => void;
  onIdentity: () => void;
  identityLabel: string;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const reduceMotion = useReducedMotion();
  const dotColor =
    state === 'waiting' || state === 'error'
      ? t.danger
      : state === 'idle' || state === 'done'
        ? t.success
        : t.accent;

  const circle = (content: React.ReactNode, label: string, testID: string, onPress: () => void) => (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={testID}
      scaleTo={0.9}
      hitSlop={2}
      onPress={() => {
        haptics.selection();
        onPress();
      }}
    >
      <GlassSurface
        glassStyle="regular"
        interactive
        style={styles.circle}
        fallbackStyle={{
          backgroundColor: t.surface,
          borderColor: t.borderSubtle,
          shadowColor: t.shadow,
        }}
      >
        {content}
      </GlassSurface>
    </PressableScale>
  );

  return (
    <View testID="main-chat-header" style={styles.row}>
      {circle(<Menu size={20} color={t.textBody} />, strings.a11y.menu, 'header-menu', onMenu)}
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${status}. ${identityLabel}`}
        testID="main-chat-identity"
        scaleTo={0.97}
        onPress={() => {
          haptics.selection();
          onIdentity();
        }}
        style={styles.identityWrap}
      >
        <GlassSurface
          glassStyle="regular"
          interactive
          style={styles.identity}
          fallbackStyle={{
            backgroundColor: t.surface,
            borderColor: t.borderSubtle,
            shadowColor: t.shadow,
          }}
        >
          <MainChatAvatar
            choice={choice}
            title={title}
            executor={executor}
            pinnedExpert={pinnedExpert}
            state={state}
            size={34}
            fallbackTextSecondary={t.textSecondary}
          />
          <View style={styles.identityText}>
            <Text style={[styles.title, { color: t.textPrimary }]} numberOfLines={1}>
              {title}
            </Text>
            <View style={styles.statusRow}>
              <View style={[styles.dot, { backgroundColor: dotColor }]} />
              <Animated.Text
                key={status}
                entering={reduceMotion ? undefined : FadeIn.duration(220)}
                exiting={reduceMotion ? undefined : FadeOut.duration(120)}
                style={[styles.status, { color: t.textSecondary }]}
                numberOfLines={1}
              >
                {status}
              </Animated.Text>
            </View>
          </View>
        </GlassSurface>
      </PressableScale>
      {onCall
        ? circle(
            <Phone size={19} color={t.textBody} />,
            callLabel ?? strings.call.start,
            'header-call',
            onCall,
          )
        : null}
      {circle(<Ellipsis size={20} color={t.textBody} />, strings.a11y.more, 'header-more', onMore)}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: layout.screenMargin,
    paddingTop: 6,
    paddingBottom: 8,
  },
  circle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 8,
    elevation: 2,
  },
  identityWrap: {
    flex: 1,
    minWidth: 0,
  },
  identity: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 52,
    borderRadius: 26,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 6,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 10,
    elevation: 2,
  },
  identityText: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  title: {
    ...typeScale.headline,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  status: {
    ...typeScale.caption1,
    flexShrink: 1,
  },
});
