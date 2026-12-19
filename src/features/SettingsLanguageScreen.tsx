import { SettingsRow, SettingsSection } from '@/components/Settings';
import { SettingsPage } from '@/features/settings-shared';
import { useI18n, localeNames, type Locale, type UserLocaleMode } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';

const LOCALES = Object.keys(localeNames) as Locale[];

/** 设置 → 语言: follow the system or pin a language, iOS General style. */
export function SettingsLanguageScreen() {
  const { locale, localeMode, setLocaleMode, t: strings } = useI18n();

  const languageModes: { id: UserLocaleMode; label: string; value?: string }[] = [
    {
      id: 'system',
      label: strings.settings.languageSystem,
      value: localeMode === 'system' ? localeNames[locale] : undefined,
    },
    ...LOCALES.map(id => ({ id, label: localeNames[id] })),
  ];

  return (
    <SettingsPage title={strings.settings.language}>
      <SettingsSection>
        {languageModes.map((option, index) => (
          <SettingsRow
            key={option.id}
            title={option.label}
            value={option.value}
            selected={localeMode === option.id}
            last={index === languageModes.length - 1}
            testID={`locale-${option.id}`}
            onPress={() => {
              if (localeMode !== option.id) {
                haptics.selection();
                setLocaleMode(option.id);
              }
            }}
          />
        ))}
      </SettingsSection>
    </SettingsPage>
  );
}
