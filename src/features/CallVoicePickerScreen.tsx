import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Check, Play, Square, Undo2 } from '@/platform/icons';

import { IconButton } from '@/components/IconButton';
import { PressableHighlight } from '@/components/PressableHighlight';
import { SettingsSection } from '@/components/Settings';
import { hasOwnVoice, voiceFor } from '@/core/voice-call/settings';
import { CALL_VOICES, findVoice, voiceDetail, type CallVoice } from '@/core/voice-call/voices';
import { voicePreview } from '@/features/voice-call-assets';
import { VoiceAvatar } from '@/features/voice-call-avatar';
import { useVoiceCallSettings } from '@/features/voice-call-settings-context';
import { useI18n, type Locale } from '@/i18n/I18nProvider';
import type { Dict } from '@/i18n/strings';
import { haptics } from '@/platform/haptics';
import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { playVoiceSample, type PlayingSample } from '@/platform/voice-call-audio';
import { layout, radius, typeScale, useReadableGutters, useTokens } from '@/theme';

export function voiceLine(voice: CallVoice, locale: Locale, strings: Dict): string {
  return voiceDetail(voice, locale, gender =>
    gender === 'male' ? strings.call.voiceMale : strings.call.voiceFemale,
  );
}

/** Plays one sample at a time; a second tap on the same voice stops it. */
function useSamplePlayer() {
  const [playing, setPlaying] = useState<string | null>(null);
  const current = useRef<{ id: string; sample: PlayingSample | null } | null>(null);

  const stop = useCallback(() => {
    current.current?.sample?.stop();
    current.current = null;
    setPlaying(null);
  }, []);

  const toggle = useCallback(
    (id: string) => {
      const wasPlaying = current.current?.id === id;
      stop();
      const asset = voicePreview(id);
      if (wasPlaying || asset === undefined) {
        return;
      }
      const entry: { id: string; sample: PlayingSample | null } = { id, sample: null };
      current.current = entry;
      setPlaying(id);
      playVoiceSample(asset).then(
        sample => {
          if (current.current !== entry) {
            sample.stop();
            return;
          }
          entry.sample = sample;
          void sample.ended.then(() => {
            if (current.current === entry) {
              current.current = null;
              setPlaying(null);
            }
          });
        },
        () => {
          if (current.current === entry) {
            current.current = null;
            setPlaying(null);
          }
        },
      );
    },
    [stop],
  );

  useEffect(() => stop, [stop]);
  return { playing, toggle, stop };
}

/**
 * 通话音色: the default voice (from the voice-call settings) or one expert's
 * own voice (from the expert's page, `?agent=`). Picking saves at once and
 * applies from the next call; ▶ plays the voice's bundled sample.
 */
export function CallVoicePickerScreen() {
  const t = useTokens();
  const { t: strings, locale } = useI18n();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const gutters = useReadableGutters();
  const params = useLocalSearchParams<{ agent?: string }>();
  const agent = typeof params.agent === 'string' && params.agent ? params.agent : null;
  const settings = useVoiceCallSettings();
  const { prefs } = settings;
  const player = useSamplePlayer();

  // An expert without its own voice follows the default (nothing selected
  // in the list, "Same as my default" checked).
  const selected = agent
    ? hasOwnVoice(prefs, agent)
      ? voiceFor(prefs, agent)
      : null
    : prefs.voice;

  const pick = (voice: string | null) => {
    if (voice === selected || (!agent && voice === null)) {
      return;
    }
    haptics.selection();
    if (agent) {
      settings.setAgentVoice(agent, voice);
    } else if (voice) {
      settings.update({ voice });
    }
  };

  const fallback = findVoice(prefs.voice);

  const row = (item: CallVoice | null, last: boolean) => {
    const portrait = item ?? fallback ?? null;
    const isSelected = item ? selected === item.id : selected === null;
    const title = item ? item.name[locale] : strings.call.voiceFollowDefault;
    const detail = item
      ? voiceLine(item, locale, strings)
      : fallback
        ? `${fallback.name[locale]} · ${voiceLine(fallback, locale, strings)}`
        : '';
    const playing = item !== null && player.playing === item.id;
    return (
      <View
        key={item?.id ?? 'default'}
        style={[
          styles.row,
          !last && { borderBottomColor: t.separator },
          !last && styles.rowSeparated,
        ]}
      >
        <PressableHighlight
          accessibilityRole="radio"
          accessibilityState={{ selected: isSelected }}
          accessibilityLabel={detail ? `${title}, ${detail}` : title}
          accessibilityHint={strings.call.voicePickHint}
          highlightInset="inset"
          highlightRadius={radius.field}
          onPress={() => pick(item?.id ?? null)}
          testID={`call-voice-${item?.id ?? 'default'}`}
          style={styles.pick}
        >
          <View>
            <VoiceAvatar voiceId={portrait?.id ?? null} size={52} selected={isSelected} />
            {item === null ? (
              <View style={[styles.followBadge, { backgroundColor: t.surface }]}>
                <Undo2 size={14} color={t.textSecondary} />
              </View>
            ) : null}
          </View>
          <View style={styles.text}>
            <Text style={[styles.title, { color: t.textBody }]}>{title}</Text>
            {detail ? (
              <Text style={[styles.detail, { color: t.textSecondary }]}>{detail}</Text>
            ) : null}
          </View>
          {isSelected ? <Check size={20} strokeWidth={2.5} color={t.success} /> : null}
        </PressableHighlight>
        {item ? (
          <IconButton
            label={playing ? strings.call.voiceStop : strings.call.voicePlay}
            selected={playing}
            onPress={() => {
              haptics.selection();
              player.toggle(item.id);
            }}
            testID={`call-voice-preview-${item.id}`}
          >
            <View style={[styles.playDisc, { backgroundColor: playing ? t.success : t.fill }]}>
              {playing ? (
                <Square size={14} color={t.textInverse} fill={t.textInverse} />
              ) : (
                <Play size={16} color={t.success} fill={t.success} />
              )}
            </View>
          </IconButton>
        ) : null}
      </View>
    );
  };

  return (
    <View style={[styles.screen, { backgroundColor: t.groupedBg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader title={strings.call.voice} onBack={() => router.back()} />
        {settings.ready ? (
          <ScrollView
            contentContainerStyle={[styles.content, gutters, { paddingBottom: insets.bottom + 24 }]}
            showsVerticalScrollIndicator={false}
            showsHorizontalScrollIndicator={false}
          >
            {agent ? (
              <SettingsSection footer={strings.call.voiceExpertFooter}>
                {row(null, true)}
              </SettingsSection>
            ) : null}
            <SettingsSection footer={strings.call.voiceFooter}>
              {CALL_VOICES.map((item, index) => row(item, index === CALL_VOICES.length - 1))}
            </SettingsSection>
          </ScrollView>
        ) : (
          <ActivityIndicator style={styles.loading} color={t.textSecondary} />
        )}
      </SafeAreaView>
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
  loading: { marginTop: 48 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: 8,
  },
  rowSeparated: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  pick: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingLeft: 10,
    paddingRight: 4,
    paddingVertical: 6,
    minHeight: 68,
  },
  text: {
    flex: 1,
    gap: 2,
  },
  title: {
    ...typeScale.body,
  },
  detail: {
    ...typeScale.footnote,
  },
  followBadge: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playDisc: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
