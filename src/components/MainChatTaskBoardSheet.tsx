import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { BottomSheet } from '@/components/BottomSheet';
import { ListGroup } from '@/components/List';
import { PressableHighlight } from '@/components/PressableHighlight';
import type { TaskBoardRow } from '@/core/main-chat-parallel';
import { useI18n } from '@/i18n/I18nProvider';
import { Check, ChevronRight, CirclePause, ListChecks, X } from '@/platform/icons';
import { continuousCorners, layout, typeScale, useTokens, type ThemeTokens } from '@/theme';

/**
 * All main-chat tasks behind the avatar (Wilson, alpha.49): the
 * status capsule stays minimal with no task counts; tapping the
 * avatar opens this list.
 *
 * Visual language (alpha.59 redesign, Wilson: the old flat text rows
 * clashed with the rest of the app): the same inset-grouped cards as
 * Settings/Spaces, grouped in-flight first then finished; the status
 * mark is the capsule's step mark grown up (accent spinner while
 * routing/running, green check disc when done); the expert rides as
 * the same small secondary label the message stream uses; actions
 * are capsule pills like the header capsule. A routed row jumps to
 * its expert conversation on tap — no separate link row.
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
  const inFlight = rows.filter(isInFlight);
  const finished = rows.filter(row => !isInFlight(row));

  const renderGroup = (header: string, group: TaskBoardRow[]) =>
    group.length === 0 ? null : (
      <ListGroup header={header}>
        {group.map((row, index) => (
          <TaskRow
            key={row.entryId}
            row={row}
            last={index === group.length - 1}
            onOpenTask={onOpenTask}
            onCancelTask={onCancelTask}
            onSupplementTask={onSupplementTask}
          />
        ))}
      </ListGroup>
    );

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      dismissLabel={strings.common.close}
      title={strings.mainChat.taskListTitle}
      scroll
      swipeRightToDismiss
      testID="main-chat-task-board"
    >
      <View style={styles.body}>
        {rows.length === 0 ? (
          <View style={styles.empty}>
            <View style={[styles.emptyMark, { backgroundColor: t.fill }]}>
              <ListChecks size={22} color={t.textSecondary} />
            </View>
            <Text style={[styles.emptyText, { color: t.textSecondary }]}>
              {strings.mainChat.taskListEmpty}
            </Text>
          </View>
        ) : (
          <>
            {renderGroup(strings.mainChat.taskGroupInFlight, inFlight)}
            {renderGroup(strings.mainChat.taskGroupFinished, finished)}
          </>
        )}
      </View>
    </BottomSheet>
  );
}

function isInFlight(row: TaskBoardRow): boolean {
  return row.status === 'routing' || row.status === 'waiting' || row.status === 'running';
}

function TaskRow({
  row,
  last,
  onOpenTask,
  onCancelTask,
  onSupplementTask,
}: {
  row: TaskBoardRow;
  last: boolean;
  onOpenTask: (row: TaskBoardRow) => void;
  onCancelTask: (entryId: string) => void;
  onSupplementTask: (entryId: string) => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const inFlight = isInFlight(row);
  const canOpen = Boolean(row.agentId && row.threadId);
  const statusLabel =
    row.status === 'routing'
      ? strings.mainChat.taskRoutingShort
      : row.status === 'waiting'
        ? row.queuePosition !== null
          ? strings.mainChat.taskWaitingPosition(row.queuePosition)
          : strings.mainChat.taskWaitingThread
        : row.status === 'running'
          ? strings.mainChat.taskRunningShort
          : row.status === 'done'
            ? strings.mainChat.taskDone
            : strings.mainChat.taskFailed;
  // The expert label the message stream uses, plus its conversation
  // when that adds anything. Routing rows have no expert yet; the
  // status pill already says so, so the label line stays empty.
  const meta = [
    row.correction ? strings.mainChat.taskSupplementTag : '',
    row.agentName,
    row.threadTitle,
  ]
    .filter(Boolean)
    .join(' · ');
  const pill = statusPillColors(row.status, t);

  const main = (
    <View style={styles.rowMain}>
      <StatusMark status={row.status} />
      <View style={styles.texts}>
        <Text style={[styles.text, { color: t.textPrimary }]} numberOfLines={2}>
          {row.userText}
        </Text>
        {meta ? (
          <Text style={[styles.meta, { color: t.textSecondary }]} numberOfLines={1}>
            {meta}
          </Text>
        ) : null}
      </View>
      <View style={styles.trailing}>
        <View style={[styles.pill, { backgroundColor: pill.bg }]}>
          <Text style={[styles.pillText, { color: pill.fg }]} numberOfLines={1}>
            {statusLabel}
          </Text>
        </View>
        {canOpen ? <ChevronRight size={14} strokeWidth={2.5} color={t.textTertiary} /> : null}
      </View>
    </View>
  );

  return (
    <View testID={`main-chat-task-row-${row.entryId}`}>
      {canOpen ? (
        <PressableHighlight
          accessibilityRole="button"
          accessibilityLabel={[row.userText, meta, statusLabel].filter(Boolean).join(', ')}
          accessibilityHint={strings.mainChat.taskOpenThread}
          highlightInset="inset"
          onPress={() => onOpenTask(row)}
        >
          {main}
        </PressableHighlight>
      ) : (
        main
      )}
      {inFlight ? (
        <View style={styles.actions}>
          {row.agentName ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${strings.mainChat.taskSupplement}, ${row.userText}`}
              hitSlop={{ top: 6, bottom: 6 }}
              onPress={() => onSupplementTask(row.entryId)}
              style={({ pressed }) => [
                styles.actionPill,
                { backgroundColor: t.accentSoft, opacity: pressed ? 0.6 : 1 },
              ]}
            >
              <Text style={[styles.actionText, { color: t.accent }]}>
                {strings.mainChat.taskSupplement}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${strings.mainChat.taskCancel}, ${row.userText}`}
            hitSlop={{ top: 6, bottom: 6 }}
            onPress={() => onCancelTask(row.entryId)}
            style={({ pressed }) => [
              styles.actionPill,
              { backgroundColor: t.dangerSoft, opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <Text style={[styles.actionText, { color: t.danger }]}>
              {strings.mainChat.taskCancel}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {last ? null : <View style={[styles.separator, { backgroundColor: t.separator }]} />}
    </View>
  );
}

/** The header capsule's step mark at list size, one glyph per status. */
function StatusMark({ status }: { status: TaskBoardRow['status'] }) {
  const t = useTokens();
  const bg =
    status === 'done'
      ? t.success
      : status === 'failed'
        ? t.dangerSoft
        : status === 'waiting'
          ? t.fill
          : t.accentSoft;
  return (
    <View style={[styles.mark, { backgroundColor: bg }]}>
      {status === 'done' ? (
        <Check size={15} strokeWidth={2.5} color={t.textInverse} />
      ) : status === 'failed' ? (
        <X size={15} strokeWidth={2.5} color={t.danger} />
      ) : status === 'waiting' ? (
        <CirclePause size={16} color={t.textSecondary} />
      ) : (
        <ActivityIndicator size="small" color={t.accent} style={styles.spinner} />
      )}
    </View>
  );
}

function statusPillColors(
  status: TaskBoardRow['status'],
  t: ThemeTokens,
): { bg: string; fg: string } {
  switch (status) {
    case 'done':
      return { bg: t.successSoft, fg: t.success };
    case 'failed':
      return { bg: t.dangerSoft, fg: t.danger };
    case 'waiting':
      return { bg: t.fill, fg: t.textSecondary };
    default:
      return { bg: t.accentSoft, fg: t.accent };
  }
}

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: layout.screenMargin,
    paddingTop: 4,
    paddingBottom: 8,
    gap: 20,
  },
  empty: {
    alignItems: 'center',
    gap: 12,
    paddingVertical: 28,
    paddingHorizontal: layout.screenMargin,
  },
  emptyMark: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyText: {
    ...typeScale.footnote,
    textAlign: 'center',
  },
  rowMain: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: layout.rowMinHeight,
    paddingHorizontal: layout.screenMargin,
    paddingVertical: 12,
  },
  mark: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    flexShrink: 0,
  },
  spinner: {
    transform: [{ scale: 0.7 }],
  },
  texts: {
    flex: 1,
    gap: 2,
  },
  text: {
    ...typeScale.subheadline,
    fontWeight: '500',
  },
  meta: {
    ...typeScale.footnote,
  },
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  pill: {
    borderRadius: 999,
    ...continuousCorners,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  pillText: {
    ...typeScale.caption1,
    fontWeight: '600',
    includeFontPadding: false,
  },
  actions: {
    flexDirection: 'row',
    gap: 8,
    // Align under the text column, past the status mark.
    paddingLeft: layout.screenMargin + 28 + 12,
    paddingRight: layout.screenMargin,
    paddingBottom: 12,
  },
  actionPill: {
    borderRadius: 999,
    ...continuousCorners,
    paddingHorizontal: 14,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionText: {
    ...typeScale.footnote,
    fontWeight: '600',
    includeFontPadding: false,
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    marginLeft: layout.screenMargin + 28 + 12,
  },
});
