import { useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { Pin } from 'lucide-react-native';

import { ActionSheet } from '@/platform/action-sheet';
import type { DrawerThread } from '@/components/AppDrawer';
import { PressableHighlight } from '@/components/PressableHighlight';
import { TypingDots } from '@/components/TypingDots';
import { UnreadBadge } from '@/components/UnreadBadge';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { continuousCorners, layout, radius, typeScale, useTokens } from '@/theme';

interface DrawerThreadRowProps {
  thread: DrawerThread;
  title: string;
  /** The conversation on screen behind the drawer. */
  active?: boolean;
  onOpen: () => void;
  onPin: () => void;
  /**
   * Asks for the rename prompt. The drawer owns it, so a list that refilters
   * underneath cannot take it away mid-edit.
   */
  onRename: () => void;
  onDelete: () => void;
  /** The long-press menu is about to open (the drawer drops the search keyboard). */
  onActionsOpen: () => void;
}

/**
 * Drawer task-tree child. Actions live behind a long-press menu — no swipe
 * buttons: a row this narrow cannot carry two 88pt action panels without the
 * title disappearing behind them, and a menu is one consistent gesture on every
 * platform.
 */
export function DrawerThreadRow({
  thread,
  title,
  active = false,
  onOpen,
  onPin,
  onRename,
  onDelete,
  onActionsOpen,
}: DrawerThreadRowProps) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const [actionsOpen, setActionsOpen] = useState(false);
  // The row is one accessibility element, so it says the live state itself.
  const activityLabel =
    thread.activity === 'idle' ? null : strings.drawer.activity[thread.activity];

  const confirmDelete = () => {
    haptics.notify('warning');
    Alert.alert(strings.drawer.deleteThreadTitle, strings.drawer.deleteThreadMessage, [
      { text: strings.common.cancel, style: 'cancel' },
      {
        text: strings.drawer.deleteThread,
        style: 'destructive',
        onPress: () => {
          haptics.impact('medium');
          onDelete();
        },
      },
    ]);
  };

  return (
    <>
      <PressableHighlight
        accessibilityRole="button"
        accessibilityLabel={activityLabel ? `${title}, ${activityLabel}` : title}
        accessibilityHint={strings.a11y.threadActions}
        accessibilityState={{ selected: active }}
        testID={`drawer-thread-${thread.threadId}`}
        highlightInset="flush"
        highlightRadius={radius.card}
        style={[styles.childRow, active ? { backgroundColor: t.overlaySubtle } : null]}
        onPress={onOpen}
        onLongPress={() => {
          haptics.selection();
          onActionsOpen();
          setActionsOpen(true);
        }}
        delayLongPress={350}
      >
        {thread.pinned ? <Pin size={14} color={t.textTertiary} /> : null}
        <Text
          style={[styles.childName, { color: t.textBody }]}
          numberOfLines={1}
          ellipsizeMode="tail"
        >
          {title}
        </Text>
        {thread.activity === 'replying' ? (
          <View testID={`drawer-thread-replying-${thread.threadId}`} style={styles.activity}>
            <TypingDots compact color={t.accent} />
          </View>
        ) : null}
        {thread.activity === 'needsAnswer' ? (
          <View
            testID={`drawer-thread-needs-answer-${thread.threadId}`}
            style={[styles.activity, styles.needsAnswer, { backgroundColor: t.accentSoft }]}
          >
            <Text
              style={[styles.needsAnswerLabel, { color: t.accent }]}
              numberOfLines={1}
              maxFontSizeMultiplier={1.3}
            >
              {strings.drawer.activity.needsAnswer}
            </Text>
          </View>
        ) : null}
        {thread.unreadCount > 0 ? <UnreadBadge count={thread.unreadCount} /> : null}
      </PressableHighlight>

      <ActionSheet
        visible={actionsOpen}
        title={title}
        items={[
          {
            label: thread.pinned ? strings.drawer.unpin : strings.drawer.pin,
            onPress: () => {
              haptics.selection();
              onPin();
            },
          },
          {
            label: strings.drawer.rename,
            // Deferred like delete: the prompt must not race the sheet out.
            onPress: () => {
              setTimeout(onRename, 0);
            },
          },
          {
            label: strings.drawer.deleteThread,
            destructive: true,
            // Defer past the sheet dismissal so the confirmation is not dropped.
            onPress: () => {
              setTimeout(confirmDelete, 0);
            },
          },
        ]}
        cancelLabel={strings.common.cancel}
        dismissLabel={strings.a11y.closeSheet}
        onClose={() => setActionsOpen(false)}
        testID="thread-actions"
      />
    </>
  );
}

const styles = StyleSheet.create({
  childRow: {
    // Align with AppDrawer group label (12 pad + 20 avatar + 8 gap = 40).
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: layout.hitTarget,
    paddingLeft: 40,
    paddingRight: 12,
    justifyContent: 'flex-start',
    // The long press highlights the whole row; rounded like the group rows
    // above it, otherwise the fill reads as a hard-cut band.
    borderRadius: radius.card,
    ...continuousCorners,
  },
  childName: {
    ...typeScale.subheadline,
    flexShrink: 1,
  },
  // Status markers keep their size; the title gives way first.
  activity: {
    flexShrink: 0,
    paddingHorizontal: 2,
  },
  // Soft capsule, so it never reads as the solid unread count beside it.
  needsAnswer: {
    minHeight: 18,
    borderRadius: 9,
    ...continuousCorners,
    justifyContent: 'center',
    paddingHorizontal: 7,
  },
  needsAnswerLabel: {
    ...typeScale.caption2,
    fontWeight: '600',
  },
});
