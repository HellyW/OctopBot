import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, useRouter } from 'expo-router';

import type { AppIcon } from '@/platform/icons';
import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { ttsRouteFor, VoiceApi } from '@/core/api/voice';
import type { ActiveVoice, AgentSummary, VoiceProvider } from '@/core/api/types';
import { fetchAgents, useAuth } from '@/features/auth';
import {
  useGatedLoad,
  useTransitionGate,
  type TransitionAwareNavigation,
} from '@/features/use-transition-gate';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { isAudioPlayerAvailable } from '@/platform/audio-player';
import { continuousCorners, layout, useReadableGutters, useTokens } from '@/theme';

/**
 * Shared pieces of the Settings hierarchy: the root list and its pushed
 * subpages (外观 / 语言 / 对话 / 主聊专家 / 主聊头像 / 语音输入) all sit on
 * the same inset-grouped page shell, and the two server-backed lists
 * (experts, voice providers) load the same way wherever they appear.
 */

export const BROWSER_STT = 'browser';

/**
 * One Settings page: grouped background, compact title with the system
 * back button, inset-grouped sections in a readable column. The root and
 * every subpage render through this so the hierarchy feels like one list
 * drilled into, iOS Settings style.
 */
export function SettingsPage({ title, children }: { title: string; children: ReactNode }) {
  const tokens = useTokens();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const gutters = useReadableGutters();
  // A deep link can land on a subpage with nothing beneath it; fall back
  // to the Settings root instead of a dead back button (Licenses idiom).
  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/settings');
    }
  };
  return (
    <View style={[styles.screen, { backgroundColor: tokens.groupedBg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader title={title} onBack={goBack} />
        <ScrollView
          contentContainerStyle={[styles.content, gutters, { paddingBottom: insets.bottom + 24 }]}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
        >
          {children}
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

/**
 * The iOS Settings leading tile: a 29pt rounded square in a system color
 * with a white glyph (SF Symbol on iOS, Lucide elsewhere, via the shared
 * icon names). Colors arrive from theme tokens / palette accents at the
 * call site — never hardcoded here.
 */
export function SettingsIconTile({ icon: Icon, color }: { icon: AppIcon; color: string }) {
  const tokens = useTokens();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.tile, continuousCorners, { backgroundColor: color }]}
    >
      <Icon size={17} strokeWidth={2} color={tokens.onControl} />
    </View>
  );
}

/** The expert roster, for the main-chat expert / avatar pickers and their
 *  value summaries on the root list. Empty until loaded (or on failure —
 *  the pickers then offer only their non-expert choices, as before). */
export function useAgents(): AgentSummary[] {
  const { user, httpClient } = useAuth();
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  useEffect(() => {
    if (!user) {
      return;
    }
    let cancelled = false;
    void fetchAgents(httpClient, user)
      .then(rows => {
        if (!cancelled) {
          setAgents(rows);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [httpClient, user]);
  return agents;
}

function supportsStt(provider: VoiceProvider): boolean {
  return provider.enabled && (provider.capability === 'stt' || provider.capability === 'both');
}

/**
 * Server voice state: cloud STT providers, the active selection, and
 * whether read-aloud can speak at all. Loaded after the push transition
 * settles so a fast LAN reply never lands mid-animation.
 */
export function useVoiceState() {
  const { user, httpClient } = useAuth();
  const { t: strings } = useI18n();
  const navigation = useNavigation<TransitionAwareNavigation>();
  const { waitSettled } = useTransitionGate(navigation);
  const [voiceProviders, setVoiceProviders] = useState<VoiceProvider[]>([]);
  const [activeVoice, setActiveVoice] = useState<ActiveVoice>({
    stt: BROWSER_STT,
    tts: BROWSER_STT,
  });
  // Read-aloud settings only mean something where the server can speak.
  const [canSpeak, setCanSpeak] = useState(false);
  const canEditVoice = Boolean(user?.permissions?.includes('voice'));

  const refreshVoice = useCallback(
    async (isCancelled?: () => boolean) => {
      const api = new VoiceApi(httpClient);
      try {
        const [providers, active] = await Promise.all([api.listProviders(), api.getActive()]);
        if (isCancelled?.()) {
          return;
        }
        setVoiceProviders(providers);
        setActiveVoice(active);
        setCanSpeak(ttsRouteFor(active) !== null && isAudioPlayerAvailable());
      } catch {
        if (isCancelled?.()) {
          return;
        }
        setVoiceProviders([]);
        setCanSpeak(false);
      }
    },
    [httpClient],
  );

  useGatedLoad(waitSettled, !!user, refreshVoice);

  const cloudStt = useMemo(
    () =>
      voiceProviders.filter(
        p => supportsStt(p) && p.kind !== BROWSER_STT && p.name !== BROWSER_STT,
      ),
    [voiceProviders],
  );

  const setActiveStt = useCallback(
    async (name: string) => {
      if (!canEditVoice || name === (activeVoice.stt || BROWSER_STT)) {
        return;
      }
      haptics.selection();
      try {
        const next = await new VoiceApi(httpClient).setActive({ stt: name });
        setActiveVoice(next);
      } catch {
        Alert.alert(strings.voice.errorTitle, strings.voice.activeUpdateFailed);
      }
    },
    [activeVoice.stt, canEditVoice, httpClient, strings],
  );

  return { cloudStt, activeVoice, canSpeak, canEditVoice, setActiveStt };
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safe: { flex: 1 },
  content: {
    paddingHorizontal: layout.screenMargin,
    paddingTop: 8,
    gap: 24,
  },
  tile: {
    width: 29,
    height: 29,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
