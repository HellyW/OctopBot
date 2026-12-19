import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { CornerDownLeft, Pencil, X } from '@/platform/icons';

import { IconButton } from '@/components/IconButton';
import type { QueuedMessage } from '@/core/chat/message-queue';
import { continuousCorners, layout, radius, typeScale, useTheme } from '@/theme';

/**
 * Drafts waiting above the composer, matching the web console: steer the
 * draft into the running reply, edit it back into the field, or drop it.
 */
export function QueuedDrafts({
  items,
  title,
  steerLabel,
  editLabel,
  cancelLabel,
  onSteer,
  onEdit,
  onCancel,
  noteFor,
  showSteer = true,
}: {
  items: QueuedMessage[];
  title: string;
  /** Per-item status line (queue position / where it will go). */
  noteFor?: (item: QueuedMessage, index: number) => string | undefined;
  steerLabel: string;
  editLabel: string;
  cancelLabel: string;
  onSteer: (id: string) => void;
  /** Hide the steer/promote button where it cannot do anything. */
  showSteer?: boolean;
  onEdit: (id: string) => void;
  onCancel: (id: string) => void;
}) {
  const { tokens: t } = useTheme();
  if (items.length === 0) {
    return null;
  }
  return (
    <View style={styles.wrap}>
      <Text style={[styles.title, { color: t.textTertiary }]}>{title}</Text>
      <ScrollView
        style={styles.list}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
      >
        {items.map((item, index) => {
          const testID = `chat-queued-${index}`;
          const names = (item.attachments ?? [])
            .map(attachment => attachment.filename ?? attachment.workspace_path)
            .filter(name => name.length > 0);
          const label = [item.text, ...names].filter(part => part.length > 0).join('\n');
          return (
            <View key={item.id} testID={testID} style={[styles.row, { backgroundColor: t.fill }]}>
              <View style={styles.bodyWrap}>
                <Text style={[styles.body, { color: t.textSecondary }]} numberOfLines={2}>
                  {label}
                </Text>
                {noteFor?.(item, index) ? (
                  <Text style={[styles.note, { color: t.textTertiary }]} numberOfLines={1}>
                    {noteFor(item, index)}
                  </Text>
                ) : null}
              </View>
              {showSteer ? (
                <IconButton
                  label={steerLabel}
                  testID={`${testID}-steer`}
                  size={layout.hitTarget}
                  onPress={() => onSteer(item.id)}
                >
                  <CornerDownLeft size={18} color={t.accent} />
                </IconButton>
              ) : null}
              <IconButton
                label={editLabel}
                testID={`${testID}-edit`}
                size={layout.hitTarget}
                onPress={() => onEdit(item.id)}
              >
                <Pencil size={18} color={t.textSecondary} />
              </IconButton>
              <IconButton
                label={cancelLabel}
                testID={`${testID}-cancel`}
                size={layout.hitTarget}
                onPress={() => onCancel(item.id)}
              >
                <X size={18} color={t.textTertiary} />
              </IconButton>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    paddingHorizontal: 12,
    paddingTop: 8,
    gap: 4,
  },
  title: {
    ...typeScale.caption1,
    paddingHorizontal: 4,
  },
  list: {
    maxHeight: 168,
    flexGrow: 0,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: layout.hitTarget,
    borderRadius: radius.card,
    ...continuousCorners,
    marginBottom: 6,
    paddingLeft: 12,
  },
  bodyWrap: {
    flex: 1,
  },
  note: {
    ...typeScale.caption1,
    marginTop: 2,
  },
  body: {
    ...typeScale.footnote,
    flex: 1,
  },
});
