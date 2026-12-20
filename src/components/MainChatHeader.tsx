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
 * The main chat's own chrome, Muse-style: no navigation bar. Floating
 * glass buttons flank a centred vertical identity column — the lively
 * circular avatar on top, the name under it, then what it is doing right
 * now. The identity column is the status indicator; tapping it opens the
 * avatar settings.
 */
export function MainChatHeader({
  title,
  statusChips,
  hideStatus = false,
  state,
  choice,
  pinnedExpert,
  onMenu,
  onCall,
  callLabel,
  onMore,
  onIdentity,
  identityLabel,
}: {
  title: string;
  /**
   * Status as separate chips (state, queue, notice): one joined line
   * truncated the queue/notice away behind a long expert name.
   */
  statusChips: string[];
  /**
   * The task capsule owns the status slot while work runs (alpha.36):
   * the idle chip row steps aside instead of duplicating the capsule.
   */
  hideStatus?: boolean;
  state: MainChatAvatarState;
  choice: MainChatAvatarChoice;
  pinnedExpert: AvatarExpert | null;
  onMenu: () => void;
  onCall?: () => void;
  callLabel?: string;
  onMore: () => void;
  onIdentity: () => void;
  identityLabel: string;
}) {
  const t = useTokens();
  const status = statusChips.join(' · ');
  const { t: strings } = useI18n();
  const reduceMotion = useReducedMotion();
  const dotColor =
    state === 'waiting' || state === 'error'
      ? t.danger
      : state === 'idle' || state === 'done'
        ? t.success
        : t.accent;

  // Both side slots reserve the wider (call + more) width when a call
  // button is present, so the identity column stays centred on screen
  // instead of drifting toward the drawer button. The slots never shrink:
  // a long status truncates in the middle, the buttons keep their 44pt.
  const sideSlotWidth = onCall ? 96 : 44;

  const circle = (content: React.ReactNode, label: string, testID: string, onPress: () => void) => (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={testID}
      scaleTo={0.9}
      hitSlop={2}
      style={styles.circleWrap}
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
      <View style={[styles.sideSlot, styles.sideSlotStart, { width: sideSlotWidth }]}>
        {circle(<Menu size={20} color={t.textBody} />, strings.a11y.menu, 'header-menu', onMenu)}
      </View>
      <View style={styles.identityWrap}>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={`${title}, ${status}. ${identityLabel}`}
          testID="main-chat-identity"
          scaleTo={0.97}
          onPress={() => {
            haptics.selection();
            onIdentity();
          }}
          style={styles.identity}
        >
          <View style={styles.avatarStage}>
            <GlassSurface
              glassStyle="regular"
              interactive
              style={styles.avatarGlass}
              fallbackStyle={{
                backgroundColor: t.surface,
                borderColor: t.borderSubtle,
                shadowColor: t.shadow,
              }}
            />
            <MainChatAvatar
              choice={choice}
              title={title}
              pinnedExpert={pinnedExpert}
              state={state}
              size={44}
              fallbackTextSecondary={t.textSecondary}
            />
          </View>
          <Text
            style={[styles.title, { color: t.textPrimary }]}
            numberOfLines={1}
            ellipsizeMode="tail"
          >
            {title}
          </Text>
          {hideStatus ? null : (
            <Animated.View
              entering={reduceMotion ? undefined : FadeIn.duration(180)}
              exiting={reduceMotion ? undefined : FadeOut.duration(120)}
              style={styles.statusRow}
            >
              <View style={[styles.dot, { backgroundColor: dotColor }]} />
              {statusChips.map((chip, index) => (
                <Animated.View
                  key={`${index}:${chip}`}
                  entering={reduceMotion ? undefined : FadeIn.duration(220)}
                  exiting={reduceMotion ? undefined : FadeOut.duration(120)}
                  style={styles.statusChipWrap}
                >
                  <GlassSurface
                    glassStyle="regular"
                    style={[styles.statusChip, { borderColor: t.borderSubtle }]}
                    fallbackStyle={{ borderColor: t.borderSubtle }}
                  >
                    <Text
                      style={[styles.status, { color: t.textSecondary }]}
                      numberOfLines={1}
                      ellipsizeMode="tail"
                    >
                      {chip}
                    </Text>
                  </GlassSurface>
                </Animated.View>
              ))}
            </Animated.View>
          )}
        </PressableScale>
      </View>
      <View style={[styles.sideSlot, styles.sideSlotEnd, { width: sideSlotWidth }]}>
        {onCall
          ? circle(
              <Phone size={19} color={t.textBody} />,
              callLabel ?? strings.call.start,
              'header-call',
              onCall,
            )
          : null}
        {circle(
          <Ellipsis size={20} color={t.textBody} />,
          strings.a11y.more,
          'header-more',
          onMore,
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    // Transparent floating chrome: the conversation scrolls behind the
    // avatar/buttons (liquid glass / frosted material), Muse-style.
    backgroundColor: 'transparent',
    flexDirection: 'row',
    // Buttons sit level with the avatar; the name/status column below it
    // must not pull them down to the column's vertical centre.
    alignItems: 'flex-start',
    gap: 8,
    paddingHorizontal: layout.screenMargin,
    paddingTop: 6,
    paddingBottom: 8,
  },
  sideSlot: {
    flexDirection: 'row',
    flexShrink: 0,
    gap: 8,
    // Centre the 44pt buttons on the 52pt avatar stage.
    paddingTop: 4,
  },
  sideSlotStart: {
    justifyContent: 'flex-start',
  },
  sideSlotEnd: {
    justifyContent: 'flex-end',
  },
  circleWrap: {
    flexShrink: 0,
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
    alignItems: 'center',
  },
  identity: {
    // Vertical identity column: avatar, name, status — each centred.
    // Width is capped so a long status truncates instead of stretching
    // toward the side buttons on wide windows.
    width: '100%',
    maxWidth: 320,
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    gap: 1,
    paddingHorizontal: 4,
  },
  avatarStage: {
    width: 52,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 3,
  },
  avatarGlass: {
    // Liquid-glass / frosted disc behind the avatar (alpha.37: no
    // halo ring animation — glass material only, octopus motion stays).
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: 26,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 1,
    shadowRadius: 10,
    elevation: 2,
  },
  title: {
    ...typeScale.footnote,
    fontWeight: '600',
    maxWidth: '100%',
    textAlign: 'center',
  },
  statusRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    maxWidth: '100%',
  },
  statusChipWrap: {
    flexShrink: 1,
    minWidth: 0,
  },
  statusChip: {
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 7,
    paddingVertical: 2,
    flexShrink: 1,
    minWidth: 0,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    flexShrink: 0,
  },
  status: {
    ...typeScale.caption1,
    flexShrink: 1,
    minWidth: 0,
    textAlign: 'center',
  },
});
