import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { CornerDownLeft, Pencil, X } from '@/platform/icons';

import { IconButton } from '@/components/IconButton';
import type { QueuedMessage } from '@/core/chat/message-queue';
import { GlassSurface } from '@/platform/glass';
import { continuousCorners, layout, radius, typeScale, useTheme } from '@/theme';

/**
 * Drafts waiting above the composer, matching the web console: steer the
 * draft into the running reply, edit it back into the field, or drop it.
 * Cards use the system material (Liquid Glass where available, frosted
 * blur elsewhere) like the composer and task status, never an opaque
 * grey fill — the conversation stays visible behind the queue.
 *
 * Button labels carry a preview of their own draft: with several drafts
 * queued, bare "Edit" / "Cancel" labels are indistinguishable to
 * VoiceOver, and acting on the wrong draft loses the message.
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
      <View style={styles.titleRow}>
        <Text style={[styles.title, { color: t.textSecondary }]}>{title}</Text>
        <View style={[styles.countBadge, { backgroundColor: t.fill }]}>
          <Text style={[styles.countText, { color: t.textSecondary }]}>{items.length}</Text>
        </View>
      </View>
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
          const note = noteFor?.(item, index);
          const preview = (item.text.trim().split('\n')[0] || names[0] || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 40);
          const labelFor = (base: string) => (preview ? `${base}, ${preview}` : base);
          return (
            <GlassSurface
              key={item.id}
              testID={testID}
              glassStyle="regular"
              style={[styles.row, { borderColor: t.borderSubtle }]}
              fallbackStyle={{ borderColor: t.borderSubtle }}
            >
              <View style={[styles.positionBadge, { backgroundColor: t.fill }]}>
                <Text style={[styles.positionText, { color: t.textSecondary }]}>{index + 1}</Text>
              </View>
              <View style={styles.bodyWrap}>
                <Text style={[styles.body, { color: t.textBody }]} numberOfLines={2}>
                  {label}
                </Text>
                {note ? (
                  <Text style={[styles.note, { color: t.textTertiary }]} numberOfLines={1}>
                    {note}
                  </Text>
                ) : null}
              </View>
              {showSteer ? (
                <IconButton
                  label={labelFor(steerLabel)}
                  testID={`${testID}-steer`}
                  size={layout.hitTarget}
                  onPress={() => onSteer(item.id)}
                >
                  <CornerDownLeft size={18} color={t.accent} />
                </IconButton>
              ) : null}
              <IconButton
                label={labelFor(editLabel)}
                testID={`${testID}-edit`}
                size={layout.hitTarget}
                onPress={() => onEdit(item.id)}
              >
                <Pencil size={18} color={t.textSecondary} />
              </IconButton>
              <IconButton
                label={labelFor(cancelLabel)}
                testID={`${testID}-cancel`}
                size={layout.hitTarget}
                onPress={() => onCancel(item.id)}
              >
                <X size={18} color={t.textTertiary} />
              </IconButton>
            </GlassSurface>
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
    gap: 6,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 4,
  },
  title: {
    ...typeScale.caption1,
    fontWeight: '600',
  },
  countBadge: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
  countText: {
    ...typeScale.caption2,
    fontWeight: '600',
  },
  list: {
    maxHeight: 168,
    flexGrow: 0,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: layout.hitTarget + 8,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    ...continuousCorners,
    marginBottom: 6,
    paddingLeft: 10,
    paddingVertical: 4,
    overflow: 'hidden',
  },
  positionBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
  },
  positionText: {
    ...typeScale.caption1,
    fontWeight: '600',
  },
  bodyWrap: {
    flex: 1,
    paddingVertical: 4,
  },
  note: {
    ...typeScale.caption1,
    marginTop: 2,
  },
  body: {
    ...typeScale.footnote,
  },
});
