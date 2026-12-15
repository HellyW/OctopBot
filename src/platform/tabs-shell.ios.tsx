import { NativeTabs } from 'expo-router/unstable-native-tabs';

import { useI18n } from '@/i18n/I18nProvider';

/**
 * iOS section shell: the system tab controller keeps each section's stack
 * alive, but its bar stays hidden. The sections are reached from the drawer
 * (top left), so the bottom of the screen belongs to the content and the
 * composer.
 *
 * Android takes `tabs-shell.tsx` instead.
 */
export function TabsShell() {
  const { t: strings } = useI18n();
  return (
    <NativeTabs hidden>
      <NativeTabs.Trigger name="chat">
        <NativeTabs.Trigger.Label>{strings.tabs.chat}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="experts">
        <NativeTabs.Trigger.Label>{strings.tabs.experts}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="automation">
        <NativeTabs.Trigger.Label>{strings.tabs.automation}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="me">
        <NativeTabs.Trigger.Label>{strings.tabs.me}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
