import { StyleSheet, Text, View } from 'react-native';
import { Host, Label, Picker } from '@expo/ui/swift-ui';
import {
  accessibilityLabel,
  labelsHidden,
  pickerStyle,
  tag,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import type { SFSymbol } from 'sf-symbols-typescript';

import type { MenuPickerRowProps } from '@/platform/menu-picker-row.types';
import { layout, typeScale, useTheme } from '@/theme';

/**
 * A settings row whose value is a pull-down menu (iOS Settings' pop-up
 * button): the title on the left, the current choice and ⌃⌄ on the right.
 * The system menu brings its own anchoring, haptics and Dynamic Type.
 */
export function MenuPickerRow<T extends string>({
  title,
  value,
  options,
  onChange,
  last = false,
  testID,
}: MenuPickerRowProps<T>) {
  const { tokens: t, resolvedMode } = useTheme();
  return (
    <View style={styles.row}>
      <View
        style={[styles.body, { borderBottomColor: t.separator }, last ? styles.bodyLast : null]}
      >
        <Text style={[styles.title, { color: t.textBody }]} importantForAccessibility="no">
          {title}
        </Text>
        {/* ignoreSafeArea: keyboard avoidance is RN's job (see attach-button). */}
        <Host matchContents ignoreSafeArea="keyboard" colorScheme={resolvedMode}>
          <Picker
            testID={testID}
            selection={value}
            onSelectionChange={onChange}
            modifiers={[
              pickerStyle('menu'),
              labelsHidden(),
              tint(t.textSecondary),
              accessibilityLabel(title),
            ]}
          >
            {options.map(option => (
              <Label
                key={option.id}
                title={option.label}
                systemImage={option.symbol as SFSymbol | undefined}
                modifiers={[tag(option.id)]}
              />
            ))}
          </Picker>
        </Host>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    paddingLeft: layout.screenMargin,
  },
  body: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: layout.rowMinHeight,
    // The menu button carries its own trailing inset.
    paddingRight: layout.screenMargin - 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  bodyLast: {
    borderBottomWidth: 0,
  },
  title: {
    ...typeScale.body,
    flex: 1,
  },
});
