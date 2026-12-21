import { useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import {
  Activity,
  BadgeCheck,
  ChevronRight,
  ExternalLink,
  KeyRound,
  SlidersHorizontal,
} from '@/platform/icons';

import { PressableHighlight } from '@/components/PressableHighlight';
import { PressableScale } from '@/components/PressableScale';
import { SettingsRow, SettingsSection, SettingsSwitchRow } from '@/components/Settings';
import { SnapSlider } from '@/components/SnapSlider';
import { testRealtimeKey } from '@/core/voice-call/engine';
import {
  cleanKey,
  cleanModel,
  cleanRealtimeUrl,
  DEFAULT_REALTIME_MODEL,
  DEFAULT_REALTIME_URL,
  QWEN_KEY_CONSOLE_URL,
  type CallErrorCode,
} from '@/core/voice-call/realtime';
import { DEFAULT_CALL_ENDPOINT, isDefaultEndpoint } from '@/core/voice-call/settings';
import { findVoice } from '@/core/voice-call/voices';
import { VoiceAvatar } from '@/features/voice-call-avatar';
import { useVoiceCallSettings } from '@/features/voice-call-settings-context';
import { useI18n } from '@/i18n/I18nProvider';
import type { Dict } from '@/i18n/strings';
import { haptics } from '@/platform/haptics';
import { KeyboardAwareScrollView } from '@/platform/keyboard';
import { openAppPage } from '@/platform/linking';
import { MenuPickerRow } from '@/platform/menu-picker-row';
import { connectRealtimeSocket } from '@/platform/realtime-socket';
import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { layout, radius, typeScale, useReadableGutters, useTokens } from '@/theme';

type KeyTest = { ok: true } | { ok: false; code: CallErrorCode };

/** Why a key test failed, as the user should read it: whose problem it is. */
function keyProblem(code: CallErrorCode, strings: Dict): string {
  switch (code) {
    case 'VOICE_CALL_KEY_INVALID':
      return strings.call.key.invalid;
    case 'VOICE_CALL_KEY_NO_BALANCE':
      return strings.call.key.noBalance;
    case 'VOICE_CALL_KEY_REQUIRED':
      return strings.call.key.requiredTitle;
    default:
      return strings.call.key.testFailed;
  }
}

/**
 * 设置 → 语音通话: the default voice, the greeting, the default output, the
 * user's own Qwen API key and (advanced) the realtime endpoint. Everything
 * stays on this device; the key goes only to the realtime service.
 */
export function VoiceCallSettingsScreen() {
  const t = useTokens();
  const { t: strings, locale } = useI18n();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const gutters = useReadableGutters();
  const settings = useVoiceCallSettings();
  const { prefs, keyHint, endpoint } = settings;

  const [key, setKey] = useState('');
  const [keyError, setKeyError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | 'remove' | null>(null);
  const [test, setTest] = useState<KeyTest | null>(null);
  const [url, setUrl] = useState(endpoint.url === DEFAULT_REALTIME_URL ? '' : endpoint.url);
  const [model, setModel] = useState(
    endpoint.model === DEFAULT_REALTIME_MODEL ? '' : endpoint.model,
  );
  const [endpointError, setEndpointError] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [advanced, setAdvanced] = useState(false);

  const voice = findVoice(prefs.voice);

  const saveKey = async () => {
    const cleaned = cleanKey(key);
    if (!cleaned) {
      setKeyError(strings.call.key.malformed);
      haptics.notify('error');
      return;
    }
    setBusy('save');
    try {
      await settings.saveKey(cleaned);
      setKey('');
      setKeyError(null);
      setTest(null);
      setReplacing(false);
      haptics.notify('success');
    } catch {
      setKeyError(strings.call.key.saveFailed);
      haptics.notify('error');
    } finally {
      setBusy(null);
    }
  };

  const runTest = async () => {
    const current = await settings.readEndpoint();
    if (!current) {
      return;
    }
    setTest(null);
    setBusy('test');
    const code = await testRealtimeKey(current, connectRealtimeSocket);
    setBusy(null);
    setTest(code === null ? { ok: true } : { ok: false, code });
    haptics.notify(code === null ? 'success' : 'error');
  };

  const removeKey = () => {
    haptics.notify('warning');
    Alert.alert(strings.call.key.removeConfirm, undefined, [
      { text: strings.common.cancel, style: 'cancel' },
      {
        text: strings.call.key.remove,
        style: 'destructive',
        onPress: () => {
          setBusy('remove');
          void settings
            .removeKey()
            .then(() => {
              setTest(null);
              setReplacing(false);
            })
            .finally(() => setBusy(null));
        },
      },
    ]);
  };

  const cleanedUrl = cleanRealtimeUrl(url);
  const cleanedModel = cleanModel(model);
  const endpointChanged =
    cleanedUrl !== endpoint.url || cleanedModel !== endpoint.model || cleanedUrl === null;

  const saveEndpoint = async () => {
    if (!cleanedUrl || !cleanedModel) {
      setEndpointError(strings.call.endpointInvalid);
      haptics.notify('error');
      return;
    }
    await settings.saveEndpoint({ url: cleanedUrl, model: cleanedModel });
    setEndpointError(null);
    setTest(null);
    haptics.notify('success');
  };

  const resetEndpoint = async () => {
    setUrl('');
    setModel('');
    await settings.saveEndpoint(DEFAULT_CALL_ENDPOINT);
    setEndpointError(null);
    setTest(null);
    haptics.selection();
  };

  const testLine = test
    ? test.ok
      ? strings.call.key.testOK
      : keyProblem(test.code, strings)
    : null;
  const typed = key.trim().length > 0;
  const customEndpoint = !isDefaultEndpoint(endpoint);

  return (
    <View style={[styles.screen, { backgroundColor: t.groupedBg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader title={strings.call.settingsTitle} onBack={() => router.back()} />
        <KeyboardAwareScrollView
          contentContainerStyle={[styles.content, gutters, { paddingBottom: insets.bottom + 24 }]}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <SettingsSection
            title={strings.call.generalSection}
            footer={`${strings.call.sensitivityFooter}\n${strings.call.costModeFooter}`}
          >
            <PressableHighlight
              accessibilityRole="button"
              accessibilityLabel={`${strings.call.voice}, ${voice?.name[locale] ?? ''}`}
              highlightInset="inset"
              highlightRadius={radius.field}
              onPress={() => router.push('/voice-call/voice')}
              testID="call-settings-voice"
              style={styles.voiceRow}
            >
              <VoiceAvatar voiceId={prefs.voice} size={40} />
              <View style={[styles.voiceBody, { borderBottomColor: t.separator }]}>
                <Text style={[styles.rowTitle, { color: t.textBody }]}>{strings.call.voice}</Text>
                <Text style={[styles.rowValue, { color: t.textSecondary }]} numberOfLines={1}>
                  {voice?.name[locale] ?? ''}
                </Text>
                <ChevronRight size={18} color={t.textPlaceholder} />
              </View>
            </PressableHighlight>
            <View style={styles.stackedRow} testID="call-settings-sensitivity">
              <View
                style={[
                  styles.stackedBody,
                  styles.sensitivityBody,
                  { borderBottomColor: t.separator },
                ]}
              >
                <Text style={[styles.rowTitle, styles.sensitivityTitle, { color: t.textBody }]}>
                  {strings.call.sensitivity}
                </Text>
                <SnapSlider
                  accessibilityLabel={strings.call.sensitivity}
                  options={[
                    { id: 'low', label: strings.call.sensitivityLow },
                    { id: 'medium', label: strings.call.sensitivityMedium },
                    { id: 'high', label: strings.call.sensitivityHigh },
                  ]}
                  value={prefs.sensitivity}
                  onChange={next => {
                    if (next !== prefs.sensitivity) {
                      settings.update({ sensitivity: next });
                    }
                  }}
                />
              </View>
            </View>
            <MenuPickerRow
              title={strings.call.costMode}
              value={prefs.costMode}
              options={[
                { id: 'quality', label: strings.call.costModeQuality, symbol: 'waveform' },
                { id: 'saver', label: strings.call.costModeSaver, symbol: 'banknote' },
              ]}
              onChange={next => {
                const costMode = next === 'saver' ? 'saver' : 'quality';
                if (costMode !== prefs.costMode) {
                  haptics.selection();
                  settings.update({ costMode });
                }
              }}
              cancelLabel={strings.common.cancel}
              dismissLabel={strings.common.close}
              testID="call-settings-cost-mode"
            />
            <MenuPickerRow
              title={strings.call.outputDefault}
              value={prefs.speaker ? 'speaker' : 'earpiece'}
              options={[
                { id: 'speaker', label: strings.call.speaker, symbol: 'speaker.wave.2' },
                { id: 'earpiece', label: strings.call.earpiece, symbol: 'iphone' },
              ]}
              onChange={next => {
                const speaker = next === 'speaker';
                if (speaker !== prefs.speaker) {
                  haptics.selection();
                  settings.update({ speaker });
                }
              }}
              cancelLabel={strings.common.cancel}
              dismissLabel={strings.common.close}
              testID="call-settings-output"
            />
            <SettingsSwitchRow
              title={strings.call.greeting}
              subtitle={strings.call.greetingFooter}
              value={prefs.greeting}
              onValueChange={next => {
                haptics.selection();
                settings.update({ greeting: next });
              }}
              last
              testID="call-settings-greeting"
            />
          </SettingsSection>

          <SettingsSection
            title={strings.call.key.section}
            footer={keyError ?? strings.call.key.footer}
            footerTone={keyError ? 'danger' : 'plain'}
          >
            {keyHint ? (
              <>
                <View style={styles.iconRow}>
                  <BadgeCheck size={20} color={t.success} />
                  <View style={[styles.iconRowBody, { borderBottomColor: t.separator }]}>
                    <View style={styles.statusBody}>
                      <View
                        accessible
                        accessibilityLabel={`${strings.call.key.saved}, ${keyHint}`}
                        style={styles.statusHeader}
                        testID="call-key-hint"
                      >
                        <Text style={[styles.rowTitle, { color: t.textBody }]}>
                          {strings.call.key.saved}
                        </Text>
                        <Text style={[styles.mono, { color: t.textSecondary }]}>{keyHint}</Text>
                      </View>
                      {testLine ? (
                        <Text
                          accessibilityLiveRegion="polite"
                          style={[styles.statusNote, { color: test?.ok ? t.success : t.danger }]}
                          testID="call-key-test-result"
                        >
                          {testLine}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                </View>
                <PressableHighlight
                  accessibilityRole="button"
                  accessibilityLabel={strings.call.key.test}
                  accessibilityState={{ disabled: busy !== null, busy: busy === 'test' }}
                  disabled={busy !== null}
                  highlightInset="inset"
                  highlightRadius={radius.field}
                  onPress={() => void runTest()}
                  style={styles.iconRow}
                  testID="call-key-test"
                >
                  <Activity size={20} color={busy !== null ? t.textTertiary : t.accent} />
                  <View style={[styles.iconRowBody, { borderBottomColor: t.separator }]}>
                    <Text
                      style={[
                        styles.rowTitle,
                        styles.action,
                        { color: busy !== null ? t.textTertiary : t.accent },
                      ]}
                    >
                      {busy === 'test' ? strings.call.key.testing : strings.call.key.test}
                    </Text>
                    {busy === 'test' ? <ActivityIndicator color={t.textSecondary} /> : null}
                  </View>
                </PressableHighlight>
                <PressableHighlight
                  accessibilityRole="button"
                  accessibilityLabel={strings.call.key.replace}
                  accessibilityState={{ expanded: replacing }}
                  highlightInset="inset"
                  highlightRadius={radius.field}
                  onPress={() => {
                    haptics.selection();
                    setReplacing(open => !open);
                    setKeyError(null);
                  }}
                  style={styles.iconRow}
                  testID="call-key-replace-toggle"
                >
                  <KeyRound size={20} color={t.textTertiary} />
                  <View
                    style={[
                      styles.iconRowBody,
                      { borderBottomColor: t.separator },
                      replacing ? null : styles.rowBodyLast,
                    ]}
                  >
                    <Text style={[styles.rowTitle, { color: t.textBody }]}>
                      {strings.call.key.replace}
                    </Text>
                    <ChevronRight
                      size={18}
                      color={t.textPlaceholder}
                      style={{ transform: [{ rotate: replacing ? '90deg' : '0deg' }] }}
                    />
                  </View>
                </PressableHighlight>
                {replacing ? (
                  <>
                    <View style={styles.indentedRow}>
                      <View
                        style={[
                          styles.iconRowBody,
                          styles.fieldBody,
                          styles.indentedBody,
                          { borderBottomColor: t.separator },
                        ]}
                      >
                        {/* No password content type: the keychain must neither offer to
                            save the key nor fill a password in. */}
                        <TextInput
                          value={key}
                          onChangeText={text => {
                            setKey(text);
                            setKeyError(null);
                          }}
                          placeholder={strings.call.key.replacePlaceholder}
                          placeholderTextColor={t.textPlaceholder}
                          secureTextEntry
                          autoCapitalize="none"
                          autoCorrect={false}
                          autoComplete="off"
                          textContentType="none"
                          importantForAutofill="no"
                          accessibilityLabel={strings.call.key.replace}
                          returnKeyType="done"
                          onSubmitEditing={() => void saveKey()}
                          style={[styles.inlineField, { color: t.textBody }]}
                          testID="call-key-field"
                        />
                        {busy === 'save' ? (
                          <ActivityIndicator color={t.textSecondary} />
                        ) : typed ? (
                          <PressableScale
                            accessibilityRole="button"
                            accessibilityLabel={strings.call.key.save}
                            disabled={busy !== null}
                            onPress={() => void saveKey()}
                            hitSlop={8}
                            style={[styles.savePill, { backgroundColor: t.textPrimary }]}
                            testID="call-key-save"
                          >
                            <Text style={[styles.savePillText, { color: t.textInverse }]}>
                              {strings.call.key.save}
                            </Text>
                          </PressableScale>
                        ) : null}
                      </View>
                    </View>
                    <PressableHighlight
                      accessibilityRole="button"
                      accessibilityLabel={strings.call.key.getKey}
                      highlightInset="inset"
                      highlightRadius={radius.field}
                      onPress={() =>
                        openAppPage(QWEN_KEY_CONSOLE_URL, { toolbar: t.bg, controls: t.accent })
                      }
                      style={styles.iconRow}
                      testID="call-key-get"
                    >
                      <ExternalLink size={20} color={t.accent} />
                      <View
                        style={[
                          styles.iconRowBody,
                          styles.rowBodyLast,
                          { borderBottomColor: t.separator },
                        ]}
                      >
                        <Text style={[styles.rowTitle, styles.action, { color: t.accent }]}>
                          {strings.call.key.getKey}
                        </Text>
                      </View>
                    </PressableHighlight>
                  </>
                ) : null}
              </>
            ) : (
              <>
                <View style={styles.iconRow}>
                  <KeyRound size={20} color={t.textTertiary} />
                  <View
                    style={[
                      styles.iconRowBody,
                      styles.fieldBody,
                      { borderBottomColor: t.separator },
                    ]}
                  >
                    {/* No password content type: the keychain must neither offer to
                        save the key nor fill a password in. */}
                    <TextInput
                      value={key}
                      onChangeText={text => {
                        setKey(text);
                        setKeyError(null);
                      }}
                      placeholder={strings.call.key.placeholder}
                      placeholderTextColor={t.textPlaceholder}
                      secureTextEntry
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="off"
                      textContentType="none"
                      importantForAutofill="no"
                      accessibilityLabel={strings.call.key.section}
                      returnKeyType="done"
                      onSubmitEditing={() => void saveKey()}
                      style={[styles.inlineField, { color: t.textBody }]}
                      testID="call-key-field"
                    />
                    {busy === 'save' ? (
                      <ActivityIndicator color={t.textSecondary} />
                    ) : typed ? (
                      <PressableScale
                        accessibilityRole="button"
                        accessibilityLabel={strings.call.key.save}
                        disabled={busy !== null}
                        onPress={() => void saveKey()}
                        hitSlop={8}
                        style={[styles.savePill, { backgroundColor: t.textPrimary }]}
                        testID="call-key-save"
                      >
                        <Text style={[styles.savePillText, { color: t.textInverse }]}>
                          {strings.call.key.save}
                        </Text>
                      </PressableScale>
                    ) : null}
                  </View>
                </View>
                <PressableHighlight
                  accessibilityRole="button"
                  accessibilityLabel={strings.call.key.getKey}
                  highlightInset="inset"
                  highlightRadius={radius.field}
                  onPress={() =>
                    openAppPage(QWEN_KEY_CONSOLE_URL, { toolbar: t.bg, controls: t.accent })
                  }
                  style={styles.iconRow}
                  testID="call-key-get"
                >
                  <ExternalLink size={20} color={t.accent} />
                  <View
                    style={[
                      styles.iconRowBody,
                      styles.rowBodyLast,
                      { borderBottomColor: t.separator },
                    ]}
                  >
                    <Text style={[styles.rowTitle, styles.action, { color: t.accent }]}>
                      {strings.call.key.getKey}
                    </Text>
                  </View>
                </PressableHighlight>
              </>
            )}
          </SettingsSection>

          <SettingsSection
            title={strings.call.endpoint}
            footer={endpointError ?? (advanced ? strings.call.endpointFooter : undefined)}
            footerTone={endpointError ? 'danger' : 'plain'}
          >
            <PressableHighlight
              accessibilityRole="button"
              accessibilityLabel={`${strings.call.endpointTitle}, ${
                customEndpoint ? strings.call.endpointCustom : strings.call.endpointDefault
              }`}
              accessibilityState={{ expanded: advanced }}
              highlightInset="inset"
              highlightRadius={radius.field}
              onPress={() => {
                haptics.selection();
                setAdvanced(open => !open);
              }}
              style={styles.iconRow}
              testID="call-endpoint-toggle"
            >
              <SlidersHorizontal size={20} color={t.textTertiary} />
              <View
                style={[
                  styles.iconRowBody,
                  { borderBottomColor: t.separator },
                  advanced ? null : styles.rowBodyLast,
                ]}
              >
                <Text style={[styles.rowTitle, { color: t.textBody }]}>
                  {strings.call.endpointTitle}
                </Text>
                <Text style={[styles.rowValue, { color: t.textSecondary }]}>
                  {customEndpoint ? strings.call.endpointCustom : strings.call.endpointDefault}
                </Text>
                <ChevronRight
                  size={18}
                  color={t.textPlaceholder}
                  style={{ transform: [{ rotate: advanced ? '90deg' : '0deg' }] }}
                />
              </View>
            </PressableHighlight>
            {advanced ? (
              <>
                <StackedField
                  label={strings.call.endpointUrl}
                  value={url}
                  placeholder={DEFAULT_REALTIME_URL}
                  keyboardType="url"
                  onChangeText={text => {
                    setUrl(text);
                    setEndpointError(null);
                  }}
                  testID="call-endpoint-url"
                />
                <StackedField
                  label={strings.call.endpointModel}
                  value={model}
                  placeholder={DEFAULT_REALTIME_MODEL}
                  onChangeText={text => {
                    setModel(text);
                    setEndpointError(null);
                  }}
                  last={!endpointChanged && !customEndpoint}
                  testID="call-endpoint-model"
                />
                {endpointChanged ? (
                  <SettingsRow
                    title={strings.call.endpointSave}
                    action
                    last={!customEndpoint}
                    testID="call-endpoint-save"
                    onPress={() => void saveEndpoint()}
                  />
                ) : null}
                {customEndpoint ? (
                  <SettingsRow
                    title={strings.call.endpointReset}
                    destructive
                    last
                    testID="call-endpoint-reset"
                    onPress={() => void resetEndpoint()}
                  />
                ) : null}
              </>
            ) : null}
          </SettingsSection>

          {keyHint ? (
            <SettingsSection>
              <SettingsRow
                title={strings.call.key.remove}
                destructive
                last
                disabled={busy !== null}
                testID="call-key-remove"
                onPress={removeKey}
              />
            </SettingsSection>
          ) : null}
        </KeyboardAwareScrollView>
      </SafeAreaView>
    </View>
  );
}

/** A label over a borderless field, inside a grouped card (no box in a box). */
function StackedField({
  label,
  value,
  placeholder,
  keyboardType,
  onChangeText,
  last = false,
  testID,
}: {
  label: string;
  value: string;
  placeholder: string;
  keyboardType?: 'url';
  onChangeText: (text: string) => void;
  last?: boolean;
  testID: string;
}) {
  const t = useTokens();
  return (
    <View style={styles.stackedRow}>
      <View
        style={[
          styles.stackedBody,
          { borderBottomColor: t.separator },
          last ? styles.rowBodyLast : null,
        ]}
      >
        <Text
          style={[styles.fieldLabel, { color: t.textSecondary }]}
          importantForAccessibility="no"
        >
          {label}
        </Text>
        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={t.textPlaceholder}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType={keyboardType}
          clearButtonMode="while-editing"
          accessibilityLabel={label}
          style={[styles.stackedField, { color: t.textBody }]}
          testID={testID}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safe: { flex: 1 },
  content: {
    paddingHorizontal: layout.screenMargin,
    paddingTop: 8,
    gap: 24,
  },
  voiceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 12,
    minHeight: 60,
  },
  voiceBody: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'stretch',
    marginLeft: 12,
    paddingRight: layout.screenMargin,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  iconRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: layout.screenMargin,
  },
  iconRowBody: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'stretch',
    minHeight: layout.rowMinHeight,
    marginLeft: 12,
    paddingRight: layout.screenMargin,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  fieldBody: {
    paddingVertical: 0,
    paddingRight: 10,
  },
  indentedRow: {
    paddingLeft: layout.screenMargin + 20 + 12,
  },
  indentedBody: {
    marginLeft: 0,
  },
  statusBody: {
    flex: 1,
    gap: 2,
  },
  statusHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  statusNote: {
    ...typeScale.footnote,
  },
  rowBodyLast: {
    borderBottomWidth: 0,
  },
  rowTitle: {
    ...typeScale.body,
    flex: 1,
  },
  action: {
    fontWeight: '600',
  },
  rowValue: {
    ...typeScale.body,
    flexShrink: 1,
  },
  mono: {
    ...typeScale.body,
    fontVariant: ['tabular-nums'],
    letterSpacing: 0.5,
  },
  inlineField: {
    ...typeScale.body,
    // A set lineHeight clips the caret in single-line iOS fields.
    lineHeight: undefined,
    flex: 1,
    minHeight: layout.rowMinHeight,
    paddingVertical: 10,
  },
  savePill: {
    minHeight: 30,
    paddingHorizontal: 14,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  savePillText: {
    ...typeScale.subheadline,
    fontWeight: '600',
  },
  stackedRow: {
    paddingLeft: layout.screenMargin,
  },
  stackedBody: {
    paddingTop: 10,
    paddingRight: layout.screenMargin,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sensitivityBody: {
    gap: 2,
    paddingBottom: 10,
  },
  sensitivityTitle: {
    flexGrow: 0,
  },
  fieldLabel: {
    ...typeScale.footnote,
  },
  stackedField: {
    ...typeScale.body,
    lineHeight: undefined,
    minHeight: 40,
    paddingVertical: 8,
  },
});
