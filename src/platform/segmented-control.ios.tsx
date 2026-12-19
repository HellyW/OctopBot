import { Host, Picker, Text } from '@expo/ui/swift-ui';
import {
  accessibilityLabel as accessibilityLabelModifier,
  labelsHidden,
  pickerStyle,
  tag,
  tint,
} from '@expo/ui/swift-ui/modifiers';

import { useTheme } from '@/theme';

import type { SegmentedControlProps } from './segmented-control.types';

/**
 * Native UISegmentedControl through SwiftUI's segmented Picker. The system
 * owns the track, thumb, press feedback, Dynamic Type and VoiceOver traits.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  accessibilityLabel,
}: SegmentedControlProps<T>) {
  const { tokens, resolvedMode } = useTheme();
  return (
    <Host
      matchContents={{ vertical: true, horizontal: false }}
      ignoreSafeArea="keyboard"
      colorScheme={resolvedMode}
      seedColor={tokens.controlTint}
      style={{ width: '100%' }}
    >
      <Picker
        selection={value}
        onSelectionChange={onChange}
        modifiers={[
          pickerStyle('segmented'),
          labelsHidden(),
          tint(tokens.controlTint),
          ...(accessibilityLabel ? [accessibilityLabelModifier(accessibilityLabel)] : []),
        ]}
      >
        {options.map(option => (
          <Text key={option.id} modifiers={[tag(option.id)]}>
            {option.label}
          </Text>
        ))}
      </Picker>
    </Host>
  );
}
