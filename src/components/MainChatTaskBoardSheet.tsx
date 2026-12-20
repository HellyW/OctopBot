import { Pressable, StyleSheet, Text, View } from 'react-native';

import { BottomSheet } from '@/components/BottomSheet';
import type { TaskBoardRow } from '@/core/main-chat-parallel';
import { useI18n } from '@/i18n/I18nProvider';
import { layout, typeScale, useTokens } from '@/theme';

/**
 * All main-chat tasks behind the avatar (Wilson, alpha.49): the
 * status capsule stays minimal with no task counts; tapping the
 * avatar opens this list — in-flight tasks first, then finished.
 * In-flight rows keep cancel / supplement; any routed row can jump
 * to its expert conversation.
 */
export function MainChatTaskBoardSheet({
  visible,
  rows,
  onClose,
  onOpenTask,
  onCancelTask,
  onSupplementTask,
}: {
  visible: boolean;
  rows: TaskBoardRow[];
  onClose: () => void;
  onOpenTask: (row: TaskBoardRow) => void;
  onCancelTask: (entryId: string) => void;
  onSupplementTask: (entryId: string) => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const statusLabel = (row: TaskBoardRow) =>
    row.status === 'routing'
      ? strings.mainChat.taskRoutingShort
      : row.status === 'waiting'
        ? strings.mainChat.taskWaitingThread
        : row.status === 'running'
          ? strings.mainChat.taskRunningShort
          : row.status === 'done'
            ? strings.mainChat.taskDone
            : strings.mainChat.taskFailed;
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      dismissLabel={strings.common.close}
      title={strings.mainChat.taskListTitle}
      scroll
      testID="main-chat-task-board"
    >
      <View style={styles.body}>
        {rows.length === 0 ? (
          <Text style={[styles.empty, { color: t.textSecondary }]}>
            {strings.mainChat.taskListEmpty}
          </Text>
        ) : (
          rows.map(row => {
            const inFlight =
              row.status === 'routing' || row.status === 'waiting' || row.status === 'running';
            return (
              <View
                key={row.entryId}
                testID={`main-chat-task-row-${row.entryId}`}
                style={[styles.row, { borderBottomColor: t.separator }]}
              >
                <Text style={[styles.meta, { color: t.textSecondary }]} numberOfLines={1}>
                  {`${row.agentName || strings.mainChat.taskRoutingShort} · ${statusLabel(row)}${
                    row.threadTitle ? ` · ${row.threadTitle}` : ''
                  }`}
                </Text>
                <Text style={[styles.text, { color: t.textPrimary }]} numberOfLines={2}>
                  {row.userText}
                </Text>
                <View style={styles.actions}>
                  {row.agentId && row.threadId ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={strings.mainChat.taskOpenThread}
                      hitSlop={8}
                      onPress={() => onOpenTask(row)}
                    >
                      <Text style={[styles.action, { color: t.accent }]}>
                        {strings.mainChat.taskOpenThread}
                      </Text>
                    </Pressable>
                  ) : null}
                  {inFlight && row.agentName ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={strings.mainChat.taskSupplement}
                      hitSlop={8}
                      onPress={() => onSupplementTask(row.entryId)}
                    >
                      <Text style={[styles.action, { color: t.accent }]}>
                        {strings.mainChat.taskSupplement}
                      </Text>
                    </Pressable>
                  ) : null}
                  {inFlight ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={strings.mainChat.taskCancel}
                      hitSlop={8}
                      onPress={() => onCancelTask(row.entryId)}
                    >
                      <Text style={[styles.action, { color: t.danger }]}>
                        {strings.mainChat.taskCancel}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            );
          })
        )}
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: layout.screenMargin,
    paddingBottom: 12,
  },
  empty: {
    ...typeScale.footnote,
    paddingVertical: 16,
    textAlign: 'center',
  },
  row: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 3,
  },
  meta: {
    ...typeScale.caption1,
    fontWeight: '600',
  },
  text: {
    ...typeScale.subheadline,
  },
  actions: {
    flexDirection: 'row',
    gap: 18,
    paddingTop: 2,
  },
  action: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
});
