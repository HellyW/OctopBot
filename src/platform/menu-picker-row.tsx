import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ChevronsUpDown } from '@/platform/icons';

import { PressableHighlight } from '@/components/PressableHighlight';
import { ActionSheet } from '@/platform/action-sheet';
import { haptics } from '@/platform/haptics';
import type { MenuPickerRowProps } from '@/platform/menu-picker-row.types';
import { layout, radius, typeScale, useTokens } from '@/theme';

/**
 * A settings row whose value opens a short list of choices: the title on the
 * left, the current choice and ⌃⌄ on the right. Android draws the app's own
 * action sheet; iOS uses a system pull-down menu (`menu-picker-row.ios.tsx`).
 */
export function MenuPickerRow<T extends string>({
  title,
  value,
  options,
  onChange,
  last = false,
  cancelLabel,
  dismissLabel,
  testID,
}: MenuPickerRowProps<T>) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  const current = options.find(option => option.id === value)?.label ?? '';
  return (
    <>
      <PressableHighlight
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${current}`}
        highlightInset="inset"
        highlightRadius={radius.field}
        onPress={() => {
          haptics.selection();
          setOpen(true);
        }}
        style={styles.row}
        testID={testID}
      >
        <View
          style={[styles.body, { borderBottomColor: t.separator }, last ? styles.bodyLast : null]}
        >
          <Text style={[styles.title, { color: t.textBody }]}>{title}</Text>
          <Text style={[styles.value, { color: t.textSecondary }]} numberOfLines={1}>
            {current}
          </Text>
          <ChevronsUpDown size={16} color={t.textTertiary} />
        </View>
      </PressableHighlight>
      <ActionSheet
        visible={open}
        title={title}
        items={options.map(option => ({
          label: option.label,
          onPress: () => onChange(option.id),
        }))}
        cancelLabel={cancelLabel}
        dismissLabel={dismissLabel}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  row: {
    paddingLeft: layout.screenMargin,
  },
  body: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: layout.rowMinHeight,
    paddingRight: layout.screenMargin,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  bodyLast: {
    borderBottomWidth: 0,
  },
  title: {
    ...typeScale.body,
    flex: 1,
  },
  value: {
    ...typeScale.body,
    flexShrink: 1,
  },
});
