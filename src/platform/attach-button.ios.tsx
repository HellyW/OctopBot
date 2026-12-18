import { Button, Host, Image, Menu, Section, Text } from '@expo/ui/swift-ui';
import { accessibilityLabel, disabled, padding } from '@expo/ui/swift-ui/modifiers';
import type { SFSymbol } from 'sf-symbols-typescript';

import { useI18n } from '@/i18n/I18nProvider';
import type { AttachButtonProps } from '@/platform/attach-button.types';
import { useTheme } from '@/theme';

/**
 * iOS "+" control: a system menu, not a sheet of our own.
 *
 * A menu is what the HIG asks for when the choices belong to one control —
 * it opens anchored to "+", leaves the conversation visible, and carries the
 * system's own animation, blur, haptics, Dynamic Type and dismissal. The
 * attach sources come first; the conversation settings (mode, model,
 * knowledge) follow in their own section, each with its current value as the
 * item's subtitle.
 */
export function AttachButton({ onPick, settings, disabled: isDisabled }: AttachButtonProps) {
  const { tokens: t, resolvedMode } = useTheme();
  const { t: strings } = useI18n();

  return (
    // ignoreSafeArea: RN already rides the composer above the keyboard
    // (KeyboardInsetView); without this the SwiftUI host applies its own
    // keyboard inset on top and the "+" floats up out of the composer.
    <Host matchContents ignoreSafeArea="keyboard" colorScheme={resolvedMode}>
      <Menu
        testID="composer-attach"
        label={
          <Image
            systemName="plus"
            size={22}
            color={t.textSecondary}
            // 22pt glyph + 11pt of padding on each side = the 44pt target.
            modifiers={[padding({ all: 11 })]}
          />
        }
        modifiers={[accessibilityLabel(strings.a11y.attach), disabled(Boolean(isDisabled))]}
      >
        {onPick ? (
          <Section>
            <Button
              label={strings.attachments.library}
              systemImage="photo.on.rectangle"
              onPress={() => onPick('library')}
            />
            <Button
              label={strings.attachments.camera}
              systemImage="camera"
              onPress={() => onPick('camera')}
            />
            <Button
              label={strings.attachments.files}
              systemImage="folder"
              onPress={() => onPick('files')}
            />
            <Button
              label={strings.attachments.paste}
              systemImage="doc.on.clipboard"
              onPress={() => onPick('paste')}
            />
          </Section>
        ) : null}
        {settings && settings.length > 0 ? (
          <Section>
            {settings.map(item => (
              <Button
                key={item.id}
                onPress={item.onPress}
                modifiers={[accessibilityLabel(item.accessibilityLabel)]}
              >
                <Image systemName={item.symbol as SFSymbol} />
                <Text>{item.label}</Text>
                <Text>{item.value}</Text>
              </Button>
            ))}
          </Section>
        ) : null}
      </Menu>
    </Host>
  );
}
