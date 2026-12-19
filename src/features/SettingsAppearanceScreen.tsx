import { StyleSheet, View } from 'react-native';

import { Check } from '@/platform/icons';
import { PressableScale } from '@/components/PressableScale';
import { SegmentedControl } from '@/components/SegmentedControl';
import { SettingsSection } from '@/components/Settings';
import { SettingsPage } from '@/features/settings-shared';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { layout, palettes, useTheme, useTokens } from '@/theme';
import { isLightColor } from '@/utils/color';
import type { UserThemeMode } from '@/theme/ThemeProvider';

const SWATCH = 28;
const SWATCH_RING = 40;

/** 设置 → 外观: light/dark mode and the accent palette. */
export function SettingsAppearanceScreen() {
  const tokens = useTokens();
  const { mode, setMode, resolvedMode, paletteId, setPaletteId } = useTheme();
  const { t: strings } = useI18n();

  const themeModes: { id: UserThemeMode; label: string }[] = [
    { id: 'system', label: strings.settings.modeSystem },
    { id: 'light', label: strings.settings.modeLight },
    { id: 'dark', label: strings.settings.modeDark },
  ];

  return (
    <SettingsPage title={strings.settings.appearance}>
      <SettingsSection title={strings.settings.appearance}>
        <View style={styles.controlRow}>
          <SegmentedControl
            options={themeModes}
            value={mode}
            onChange={setMode}
            accessibilityLabel={strings.settings.appearance}
          />
        </View>
      </SettingsSection>

      <SettingsSection
        title={strings.settings.palette}
        footer={strings.settings.paletteCurrent(
          strings.settings.paletteNames[paletteId] ?? paletteId,
        )}
      >
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={strings.settings.palette}
          style={styles.swatchRow}
        >
          {palettes.map(p => {
            const active = paletteId === p.id;
            return (
              <PressableScale
                key={p.id}
                accessibilityRole="radio"
                accessibilityState={{ selected: active }}
                accessibilityLabel={strings.settings.paletteNames[p.id] ?? p.name}
                testID={`palette-${p.id}`}
                hitSlop={(layout.hitTarget - SWATCH_RING) / 2}
                scaleTo={0.92}
                dimTo={0.75}
                style={styles.swatchRing}
                onPress={() => {
                  if (!active) {
                    haptics.selection();
                    setPaletteId(p.id);
                  }
                }}
              >
                <View
                  style={[
                    styles.swatch,
                    {
                      backgroundColor: p.accent[resolvedMode],
                      borderColor: tokens.borderStrong,
                    },
                  ]}
                >
                  {/* A check, not a ring: on the ink palette a ring and the
                      fill are the same near-black and read as one blob.
                      The glyph flips to stay readable on light palettes. */}
                  {active ? (
                    <Check
                      size={16}
                      strokeWidth={3}
                      color={
                        isLightColor(p.accent[resolvedMode])
                          ? tokens.textPrimary
                          : tokens.textInverse
                      }
                    />
                  ) : null}
                </View>
              </PressableScale>
            );
          })}
        </View>
      </SettingsSection>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  controlRow: {
    padding: 12,
  },
  swatchRow: {
    flexDirection: 'row',
    // Seven fixed rings do not fit a narrow phone in one row — wrap instead
    // of overflowing the card (layout.md › Best practices).
    flexWrap: 'wrap',
    justifyContent: 'flex-start',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  swatchRing: {
    width: SWATCH_RING,
    height: SWATCH_RING,
    borderRadius: SWATCH_RING / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatch: {
    width: SWATCH,
    height: SWATCH,
    borderRadius: SWATCH / 2,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
