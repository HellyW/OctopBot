import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type ScrollView as ScrollViewType,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, {
  Circle,
  Defs,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';
import {
  Airplay,
  Bluetooth,
  Captions,
  Car,
  ChevronUp,
  CircleCheck,
  CirclePause,
  CircleStop,
  Clock,
  Hand,
  Headphones,
  Mic,
  MicOff,
  Phone,
  RefreshCw,
  Smartphone,
  Speech,
  TriangleAlert,
  Volume2,
} from 'lucide-react-native';

import { AgentAvatar } from '@/components/AgentAvatar';
import { BottomSheet } from '@/components/BottomSheet';
import { PressableHighlight } from '@/components/PressableHighlight';
import { PressableScale } from '@/components/PressableScale';
import type { CallTaskView } from '@/core/voice-call/engine';
import {
  callClock,
  callStatus,
  isKeyProblem,
  type CallRoute,
  type CallStatus,
} from '@/core/voice-call/policy';
import { CALL_VOICES, findVoice } from '@/core/voice-call/voices';
import { voiceLine } from '@/features/CallVoicePickerScreen';
import {
  useVoiceCall,
  type CallEnding,
  type VoiceCall,
  type VoiceCallThread,
} from '@/features/useVoiceCall';
import { VoiceAvatar } from '@/features/voice-call-avatar';
import { useVoiceCallSettings } from '@/features/voice-call-settings-context';
import { useI18n } from '@/i18n/I18nProvider';
import type { Dict } from '@/i18n/strings';
import { openAppSettings } from '@/platform/linking';
import { callAudio } from '@/platform/voice-call-audio';
import { continuousCorners, layout, radius, typeScale, useTheme, useTokens } from '@/theme';

export interface VoiceCallExpert {
  agentId: string;
  name: string;
  iconName?: string | null;
  iconUrl?: string | null;
  color?: string | null;
}

export interface VoiceCallScreenProps {
  expert: VoiceCallExpert;
  thread: VoiceCallThread;
  /** The call is over and its screen should go. */
  onClose: () => void;
  /** A key problem: close the call and open the voice-call settings. */
  onOpenSettings: () => void;
}

/** A normal end shows "Call ended · mm:ss" this long, then closes. */
const END_LINGER_MS = 1_600;

function statusText(status: CallStatus, strings: Dict): string {
  switch (status) {
    case 'connecting':
      return strings.call.connecting;
    case 'ended':
      return strings.call.ended;
    case 'reconnecting':
      return strings.call.reconnecting;
    case 'paused':
      return strings.call.state.paused;
    case 'muted':
      return strings.call.state.muted;
    case 'listening':
      return strings.call.state.listening;
    case 'hearing':
      return strings.call.state.hearing;
    case 'thinking':
      return strings.call.state.thinking;
    case 'speaking':
      return strings.call.state.speaking;
  }
}

function routeTitle(route: CallRoute, strings: Dict): string {
  if (route.name && route.external) {
    return route.name;
  }
  return strings.call.route[route.kind];
}

/** The localized reason for a call error. */
function reasonText(code: string, strings: Dict): string {
  const codes = strings.call.codes as Record<string, string>;
  return codes[code] ?? strings.call.codes.VOICE_CALL_UNAVAILABLE;
}

/** Seconds since the call connected, ticking once a second while it is live. */
function useElapsed(call: VoiceCall): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (call.startedAt === null || call.ending) {
      return undefined;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [call.startedAt, call.ending]);
  if (call.ending) {
    return call.ending.seconds;
  }
  return call.startedAt === null ? 0 : Math.max(0, (now - call.startedAt) / 1000);
}

/**
 * Full-screen voice call. Top: the expert, its voice and the timer. Middle:
 * the voice's portrait (the expert's own avatar as a badge) inside a ring
 * that shows who is talking; tap it to interrupt. Then captions, and the
 * controls within thumb reach: mute, a large hang-up in the middle, the
 * audio output. A normal end closes on its own; errors wait for the user.
 */
export function VoiceCallScreen({ expert, thread, onClose, onOpenSettings }: VoiceCallScreenProps) {
  const t = useTokens();
  const { t: strings, locale } = useI18n();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const settings = useVoiceCallSettings();
  const call = useVoiceCall({ agentId: expert.agentId, name: expert.name, thread });
  const [choosingVoice, setChoosingVoice] = useState(false);
  const closed = useRef(false);

  const accent = expert.color && /^#[0-9a-f]{3,6}$/i.test(expert.color) ? expert.color : t.accent;
  const voice = findVoice(call.voice);
  const elapsed = useElapsed(call);
  const status = callStatus({
    phase: call.phase,
    state: call.state,
    muted: call.muted,
    upstreamReconnecting: call.upstreamReconnecting,
    audioInterrupted: call.audioInterrupted,
  });
  const expanded = settings.prefs.captionsExpanded;
  const landscape = width > height;

  const close = () => {
    if (closed.current) {
      return;
    }
    closed.current = true;
    onClose();
  };

  // A normal end lingers on "Call ended · mm:ss", then closes; errors wait.
  const ending = call.ending;
  useEffect(() => {
    if (!ending || (ending.error !== null && ending.reason !== 'hangup')) {
      return undefined;
    }
    const timer = setTimeout(close, END_LINGER_MS);
    return () => clearTimeout(timer);
    // `close` only reads a ref and the stable onClose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ending]);

  const orbSize = Math.round(
    Math.max(
      112,
      Math.min(
        landscape ? 128 : expanded && !ending && call.captions.length > 0 ? 150 : 196,
        width * 0.5,
        height * 0.26,
      ),
    ),
  );

  const header = (
    <View style={styles.header}>
      <View style={styles.headerSide} />
      <View
        accessible
        accessibilityLabel={[
          expert.name,
          voice ? `${voice.name[locale]} · ${voice.style[locale]}` : '',
          `${strings.call.duration} ${callClock(elapsed)}`,
        ]
          .filter(Boolean)
          .join(', ')}
        style={styles.headerCenter}
      >
        <Text
          accessibilityRole="header"
          style={[styles.name, { color: t.textPrimary }]}
          numberOfLines={1}
        >
          {expert.name}
        </Text>
        {voice ? (
          <Text style={[styles.voiceName, { color: t.textSecondary }]} numberOfLines={1}>
            {`${voice.name[locale]} · ${voice.style[locale]}`}
          </Text>
        ) : null}
        <Text style={[styles.timer, { color: t.textSecondary }]} testID="call-timer">
          {callClock(elapsed)}
        </Text>
      </View>
      <View style={styles.headerSide}>
        {!ending ? (
          <RoundIconButton
            label={strings.call.voiceChange}
            disabled={call.phase !== 'live'}
            onPress={() => setChoosingVoice(true)}
            testID="call-voice-button"
          >
            <Speech size={22} color={t.textPrimary} />
          </RoundIconButton>
        ) : null}
      </View>
    </View>
  );

  const banners = !ending ? (
    <View style={styles.banners}>
      {call.upstreamReconnecting ? (
        <CallBanner tone="warning" icon={RefreshCw} text={strings.call.reconnecting} />
      ) : null}
      {call.audioInterrupted ? (
        <CallBanner tone="alert" icon={CirclePause} text={strings.call.audioInterrupted} />
      ) : null}
      {call.timeLimit !== null ? (
        <CallBanner
          tone="alert"
          icon={Clock}
          text={strings.call.timeLimit(Math.max(1, Math.round(call.timeLimit / 60)))}
        />
      ) : null}
      {call.showHeadphoneTip ? (
        <CallBanner tone="info" icon={Headphones} text={strings.call.headphoneTip} />
      ) : null}
    </View>
  ) : null;

  const orb = (
    <CallOrb
      call={call}
      expert={expert}
      accent={accent}
      size={orbSize}
      label={[expert.name, voice?.name[locale]].filter(Boolean).join(', ')}
      value={statusText(status, strings)}
      hint={
        call.phase === 'live' && call.state === 'bot_speaking'
          ? strings.call.tapToInterrupt
          : undefined
      }
      interruptLabel={strings.call.tapToInterrupt}
      interruptedLabel={strings.call.interrupted}
    />
  );

  const statusLine = (
    <Text
      importantForAccessibility="no"
      accessibilityElementsHidden
      style={[styles.status, { color: t.textSecondary }]}
      testID="call-status"
    >
      {statusText(status, strings)}
    </Text>
  );

  const lower = ending ? (
    <EndPanel
      ending={ending}
      strings={strings}
      onOpenSettings={() => {
        close();
        onOpenSettings();
      }}
    />
  ) : (
    <View style={styles.lower}>
      {call.task ? (
        <TaskChip
          task={call.task}
          answered={call.taskAnswered}
          strings={strings}
          onCancel={call.cancelTask}
          onConfirm={call.confirmTask}
        />
      ) : null}
      <CaptionsPanel
        call={call}
        name={expert.name}
        accent={accent}
        expanded={expanded}
        compact={landscape}
        onToggle={() => settings.update({ captionsExpanded: !expanded })}
      />
    </View>
  );

  const controls = (
    <View style={[styles.controls, { paddingBottom: Math.max(insets.bottom, 12) }]}>
      {!ending ? (
        <>
          <CallControl
            label={call.muted ? strings.call.unmute : strings.call.mute}
            a11yLabel={strings.call.mute}
            a11yValue={call.muted ? strings.call.on : strings.call.off}
            on={call.muted}
            disabled={call.phase !== 'live'}
            onPress={() => call.setMuted(!call.muted)}
            testID="call-mute"
          >
            {call.muted ? (
              <MicOff size={26} color={t.bg} />
            ) : (
              <Mic size={26} color={t.textPrimary} />
            )}
          </CallControl>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={strings.call.hangUp}
            onPress={call.hangUp}
            scaleTo={0.92}
            style={styles.controlColumn}
            testID="call-hang-up"
          >
            <View
              style={[styles.hangUp, { backgroundColor: t.callHangUp, shadowColor: t.callHangUp }]}
            >
              <Phone size={32} color={t.callHangUpGlyph} style={styles.hangUpGlyph} />
            </View>
            <Text style={[styles.controlLabel, { color: t.textSecondary }]} numberOfLines={1}>
              {strings.call.hangUp}
            </Text>
          </PressableScale>
          <OutputControl call={call} strings={strings} />
        </>
      ) : (
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={strings.common.close}
          onPress={close}
          style={[styles.closeButton, { backgroundColor: t.textPrimary }]}
          testID="call-close"
        >
          <Text style={[styles.closeLabel, { color: t.bg }]}>{strings.common.close}</Text>
        </PressableScale>
      )}
    </View>
  );

  return (
    <Modal
      visible
      animationType="fade"
      presentationStyle="fullScreen"
      onRequestClose={() => (ending ? close() : call.hangUp())}
      supportedOrientations={['portrait', 'landscape']}
    >
      <View
        style={[
          styles.screen,
          {
            backgroundColor: t.bg,
            paddingTop: insets.top,
            paddingLeft: insets.left,
            paddingRight: insets.right,
          },
        ]}
        testID="voice-call"
      >
        <Backdrop accent={accent} live={call.phase === 'live'} />
        {landscape ? (
          <View style={styles.landscape}>
            <View style={styles.landscapeSide}>
              {header}
              <View style={styles.stage}>
                {orb}
                {statusLine}
              </View>
            </View>
            <View style={styles.landscapeSide}>
              {banners}
              <View style={styles.flexSpacer} />
              {lower}
              {controls}
            </View>
          </View>
        ) : (
          <>
            {header}
            {banners}
            <View style={styles.stage}>
              {orb}
              {statusLine}
            </View>
            {lower}
            {controls}
          </>
        )}
      </View>
      <BottomSheet
        visible={choosingVoice}
        onClose={() => setChoosingVoice(false)}
        dismissLabel={strings.common.close}
        title={strings.call.voice}
        scroll
        testID="call-voice-sheet"
      >
        {CALL_VOICES.map((item, index) => {
          const selected = item.id === call.voice;
          return (
            <PressableHighlight
              key={item.id}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={`${item.name[locale]}, ${voiceLine(item, locale, strings)}`}
              highlightInset="inset"
              highlightRadius={radius.field}
              onPress={() => {
                call.changeVoice(item.id);
                setChoosingVoice(false);
              }}
              style={[
                styles.voiceRow,
                index < CALL_VOICES.length - 1 && {
                  borderBottomColor: t.separator,
                  borderBottomWidth: StyleSheet.hairlineWidth,
                },
              ]}
              testID={`call-sheet-voice-${item.id}`}
            >
              <VoiceAvatar voiceId={item.id} size={48} />
              <View style={styles.voiceText}>
                <Text style={[styles.voiceRowTitle, { color: t.textBody }]}>
                  {item.name[locale]}
                </Text>
                <Text style={[styles.voiceRowDetail, { color: t.textSecondary }]}>
                  {voiceLine(item, locale, strings)}
                </Text>
              </View>
              {selected ? <CircleCheck size={22} color={t.success} /> : null}
            </PressableHighlight>
          );
        })}
      </BottomSheet>
    </Modal>
  );
}

// -- Pieces -------------------------------------------------------------------------------

/**
 * A soft wash of the expert's colour that brightens once the call connects:
 * a glow behind the portrait fading to nothing, and a faint floor under the
 * controls. No hard edges, so it reads as light rather than as shapes.
 */
function Backdrop({ accent, live }: { accent: string; live: boolean }) {
  const { resolvedMode } = useTheme();
  const dark = resolvedMode === 'dark';
  const opacity = useSharedValue(live ? 1 : 0.6);
  const reduceMotion = useReducedMotion();
  useEffect(() => {
    opacity.set(withTiming(live ? 1 : 0.6, { duration: reduceMotion ? 0 : 600 }));
  }, [live, opacity, reduceMotion]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  // Sized in points from layout, not "100%": on Android the full-screen modal
  // first lays out above the system bars and then grows edge-to-edge, and a
  // percentage-sized Svg kept the first size, leaving a bare strip at the
  // bottom of the call screen.
  const [size, setSize] = useState({ width: 0, height: 0 });
  return (
    <Animated.View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, style]}
      onLayout={event => {
        const { width, height } = event.nativeEvent.layout;
        setSize(prev =>
          prev.width === width && prev.height === height ? prev : { width, height },
        );
      }}
    >
      <Svg width={size.width} height={size.height}>
        <Defs>
          <RadialGradient id="call-glow" cx="50%" cy="40%" rx="80%" ry="50%">
            <Stop offset="0" stopColor={accent} stopOpacity={dark ? 0.3 : 0.14} />
            <Stop offset="0.55" stopColor={accent} stopOpacity={dark ? 0.1 : 0.05} />
            <Stop offset="1" stopColor={accent} stopOpacity={0} />
          </RadialGradient>
          <LinearGradient id="call-floor" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0.5" stopColor={accent} stopOpacity={0} />
            <Stop offset="1" stopColor={accent} stopOpacity={dark ? 0.1 : 0.05} />
          </LinearGradient>
        </Defs>
        <Rect width={size.width} height={size.height} fill="url(#call-glow)" />
        <Rect width={size.width} height={size.height} fill="url(#call-floor)" />
      </Svg>
    </Animated.View>
  );
}

// Rings leaving the portrait (dialing, and the expert's voice).
const ripple = {
  animationName: {
    from: { transform: [{ scale: 1.02 }], opacity: 0.6 },
    to: { transform: [{ scale: 1.6 }], opacity: 0 },
  },
  animationIterationCount: 'infinite',
  animationTimingFunction: 'ease-out',
} as const;

// Listening: the halo breathes.
const breathe = {
  animationName: {
    '0%': { transform: [{ scale: 1 }] },
    '50%': { transform: [{ scale: 1.03 }] },
    '100%': { transform: [{ scale: 1 }] },
  },
  animationDuration: 2800,
  animationIterationCount: 'infinite',
  animationTimingFunction: 'ease-in-out',
} as const;

// Thinking: two arcs turning around the portrait.
const spin = {
  animationName: {
    from: { transform: [{ rotate: '0deg' }] },
    to: { transform: [{ rotate: '360deg' }] },
  },
  animationDuration: 1960,
  animationIterationCount: 'infinite',
  animationTimingFunction: 'linear',
} as const;

// The burst when the call connects.
const burst = {
  animationName: {
    from: { transform: [{ scale: 1 }], opacity: 0.8 },
    to: { transform: [{ scale: 1.7 }], opacity: 0 },
  },
  animationDuration: 800,
  animationTimingFunction: 'ease-out',
  animationFillMode: 'forwards',
} as const;

/**
 * The portrait and its ring: pulses while dialing, breathes while listening,
 * swells with the user's voice, turns while thinking and ripples while the
 * expert speaks. Under Reduce Motion the ring is still and only its size
 * and the status line carry the state.
 */
function CallOrb({
  call,
  expert,
  accent,
  size,
  label,
  value,
  hint,
  interruptLabel,
  interruptedLabel,
}: {
  call: VoiceCall;
  expert: VoiceCallExpert;
  accent: string;
  size: number;
  label: string;
  value: string;
  hint?: string;
  interruptLabel: string;
  interruptedLabel: string;
}) {
  const t = useTokens();
  const reduceMotion = useReducedMotion();
  const level = reduceMotion ? 0 : call.level;
  const live = call.phase === 'live';
  const quiet =
    live &&
    (call.audioInterrupted ||
      (call.muted && call.state !== 'bot_speaking' && call.state !== 'thinking'));
  const box = Math.round(size * 1.9);

  const interrupted = call.interrupted;

  const halo =
    !live || quiet
      ? 0
      : call.state === 'user_speaking'
        ? 1.08 + 0.32 * level
        : call.state === 'bot_speaking'
          ? 1.06 + 0.16 * level
          : call.state === 'listening'
            ? 1.07 + 0.12 * level
            : 1.04;
  const haloOpacity =
    call.state === 'user_speaking'
      ? 0.16 + 0.18 * level
      : call.state === 'bot_speaking'
        ? 0.18 + 0.22 * level
        : call.state === 'listening'
          ? 0.12
          : 0.08;
  const portraitScale = !live
    ? call.phase === 'ended'
      ? 0.96
      : 0.92
    : interrupted
      ? 0.94
      : call.state === 'bot_speaking'
        ? 1 + level * 0.05
        : call.state === 'user_speaking'
          ? 1 + level * 0.02
          : 1;

  const haloScale = useSharedValue(halo);
  const portrait = useSharedValue(portraitScale);
  useEffect(() => {
    haloScale.set(withTiming(halo, { duration: reduceMotion ? 0 : 120 }));
  }, [halo, haloScale, reduceMotion]);
  useEffect(() => {
    portrait.set(withTiming(portraitScale, { duration: reduceMotion ? 0 : 200 }));
  }, [portraitScale, portrait, reduceMotion]);
  const haloStyle = useAnimatedStyle(() => ({ transform: [{ scale: haloScale.get() }] }));
  const portraitStyle = useAnimatedStyle(() => ({ transform: [{ scale: portrait.get() }] }));

  const disc = { width: size, height: size, borderRadius: size / 2 };
  const dialing = call.phase === 'connecting' || call.phase === 'reconnecting';
  const rippling =
    !reduceMotion &&
    ((dialing && !call.ending) || (live && !quiet && call.state === 'bot_speaking'));
  const period = dialing ? 1800 : 1200;
  const badge = Math.round(size * 0.3);
  const arc = size * 1.12;

  return (
    <PressableScale
      accessibilityRole={live ? 'button' : undefined}
      accessibilityLabel={label}
      accessibilityValue={{ text: value }}
      accessibilityHint={hint}
      accessibilityActions={live ? [{ name: 'activate', label: interruptLabel }] : undefined}
      onAccessibilityAction={() => call.interrupt()}
      onPress={call.interrupt}
      disabled={!live}
      scaleTo={0.98}
      style={[styles.orb, { width: box, height: box }]}
      testID="call-character"
    >
      {rippling
        ? [0, period / 3, (period * 2) / 3].map(delay => (
            <Animated.View
              key={`${dialing ? 'dial' : 'talk'}-${delay}`}
              pointerEvents="none"
              style={[
                styles.layer,
                disc,
                { borderWidth: 2, borderColor: accent },
                ripple,
                { animationDuration: period, animationDelay: delay },
              ]}
            />
          ))
        : null}
      {dialing && reduceMotion ? (
        <View
          pointerEvents="none"
          style={[
            styles.layer,
            disc,
            { borderWidth: 2, borderColor: accent, opacity: 0.4, transform: [{ scale: 1.12 }] },
          ]}
        />
      ) : null}
      {halo > 0 ? (
        <Animated.View pointerEvents="none" style={[styles.layer, disc, haloStyle]}>
          <Animated.View
            key={call.state === 'listening' && !reduceMotion ? 'breathing' : 'still'}
            style={[
              styles.fill,
              {
                borderRadius: size / 2,
                backgroundColor: accent,
                opacity: haloOpacity,
                borderWidth:
                  call.state === 'thinking'
                    ? 0
                    : 2 + 3 * (call.state === 'user_speaking' ? level : 0),
                borderColor: accent,
              },
              call.state === 'listening' && !reduceMotion ? breathe : null,
            ]}
          />
        </Animated.View>
      ) : null}
      {live && !quiet && call.state === 'thinking' ? (
        <Animated.View
          pointerEvents="none"
          style={[styles.layer, { width: arc, height: arc }, reduceMotion ? null : spin]}
        >
          <Svg width={arc} height={arc} viewBox="0 0 100 100">
            <Path
              d="M 50 2 A 48 48 0 0 1 98 50"
              stroke={accent}
              strokeWidth={4}
              strokeLinecap="round"
              fill="none"
            />
            <Path
              d="M 50 98 A 48 48 0 0 1 2 50"
              stroke={accent}
              strokeOpacity={0.4}
              strokeWidth={4}
              strokeLinecap="round"
              fill="none"
            />
          </Svg>
        </Animated.View>
      ) : null}
      {quiet || call.phase === 'ended' ? (
        <View
          pointerEvents="none"
          style={[styles.layer, { width: size * 1.08, height: size * 1.08 }]}
        >
          <Svg width={size * 1.08} height={size * 1.08} viewBox="0 0 100 100">
            <Circle
              cx={50}
              cy={50}
              r={48}
              stroke={quiet ? t.textTertiary : accent}
              strokeOpacity={quiet ? 0.6 : 0.3}
              strokeWidth={2}
              strokeDasharray={quiet ? '4 6' : undefined}
              fill="none"
            />
          </Svg>
        </View>
      ) : null}
      {call.connectedCount > 0 && !reduceMotion ? (
        <Animated.View
          key={`burst-${call.connectedCount}`}
          pointerEvents="none"
          style={[styles.layer, disc, { borderWidth: 4, borderColor: accent, opacity: 0 }, burst]}
        />
      ) : null}
      <Animated.View style={[disc, portraitStyle, { opacity: live ? 1 : 0.8 }]}>
        <VoiceAvatar voiceId={call.voice} size={size - 8} />
        {/* The voice is who you hear; the badge says which expert it is. */}
        <View
          style={[
            styles.badge,
            {
              width: badge,
              height: badge,
              borderRadius: badge / 2,
              backgroundColor: t.surfaceRaised,
              borderColor: t.bg,
            },
          ]}
        >
          <AgentAvatar
            name={expert.name}
            iconName={expert.iconName}
            iconUrl={expert.iconUrl}
            color={expert.color}
            size={badge - 8}
            fallbackTextSecondary={t.textSecondary}
          />
        </View>
      </Animated.View>
      {interrupted ? (
        <View
          style={[
            styles.interrupted,
            { backgroundColor: t.surfaceRaised, top: box / 2 - size * 0.78 },
          ]}
          testID="call-interrupted"
        >
          <Hand size={14} color={t.textPrimary} />
          <Text style={[styles.interruptedText, { color: t.textPrimary }]}>{interruptedLabel}</Text>
        </View>
      ) : null}
    </PressableScale>
  );
}

function CallBanner({
  tone,
  icon: Icon,
  text,
}: {
  tone: 'info' | 'warning' | 'alert';
  icon: typeof RefreshCw;
  text: string;
}) {
  const t = useTokens();
  const background = tone === 'info' ? t.fill : tone === 'warning' ? t.callWarning : t.callAlert;
  const ink = tone === 'info' ? t.textPrimary : t.callBannerInk;
  return (
    <View
      accessible
      accessibilityLiveRegion="polite"
      accessibilityLabel={text}
      style={[styles.banner, { backgroundColor: background }]}
    >
      <Icon size={15} color={ink} />
      <Text style={[styles.bannerText, { color: ink }]}>{text}</Text>
    </View>
  );
}

/** A round control with its label under it (mute, output). */
function CallControl({
  label,
  a11yLabel,
  a11yValue,
  a11yHint,
  on,
  disabled,
  onPress,
  children,
  testID,
}: {
  label: string;
  a11yLabel: string;
  a11yValue: string;
  a11yHint?: string;
  on: boolean;
  disabled?: boolean;
  onPress: () => void;
  children: ReactNode;
  testID?: string;
}) {
  const t = useTokens();
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={a11yLabel}
      accessibilityValue={{ text: a11yValue }}
      accessibilityHint={a11yHint}
      accessibilityState={{ selected: on, disabled }}
      disabled={disabled}
      onPress={onPress}
      scaleTo={0.92}
      style={[styles.controlColumn, disabled ? styles.disabled : null]}
      testID={testID}
    >
      <View style={[styles.control, { backgroundColor: on ? t.textPrimary : t.fill }]}>
        {children}
      </View>
      <Text style={[styles.controlLabel, { color: t.textSecondary }]} numberOfLines={1}>
        {label}
      </Text>
    </PressableScale>
  );
}

/** Speaker ⇄ earpiece; with a headset or Bluetooth connected, the device that took over. */
function OutputControl({ call, strings }: { call: VoiceCall; strings: Dict }) {
  const t = useTokens();
  const external = call.route?.external === true || callAudio.hasExternalOutput();
  const route: CallRoute =
    external && call.route
      ? call.route
      : { kind: call.speakerOn ? 'speaker' : 'receiver', name: '', external: false };
  const title = routeTitle(route, strings);
  const on = route.kind === 'speaker';
  const color = on ? t.bg : t.textPrimary;
  const Icon =
    route.kind === 'speaker'
      ? Volume2
      : route.kind === 'receiver'
        ? Smartphone
        : route.kind === 'bluetooth'
          ? Bluetooth
          : route.kind === 'car'
            ? Car
            : route.kind === 'airplay'
              ? Airplay
              : Headphones;
  return (
    <CallControl
      label={title}
      a11yLabel={strings.call.route.output}
      a11yValue={title}
      a11yHint={external ? strings.call.route.externalHint : strings.call.route.toggleHint}
      on={on}
      disabled={call.phase !== 'live' || external}
      onPress={() => call.setSpeaker(!call.speakerOn)}
      testID="call-speaker"
    >
      <Icon size={26} color={color} />
    </CallControl>
  );
}

function RoundIconButton({
  label,
  disabled,
  onPress,
  children,
  testID,
}: {
  label: string;
  disabled?: boolean;
  onPress: () => void;
  children: ReactNode;
  testID?: string;
}) {
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      scaleTo={0.9}
      style={[styles.iconButton, disabled ? styles.disabled : null]}
      testID={testID}
    >
      {children}
    </PressableScale>
  );
}

/** Live captions: the last two lines, or every line so far (scrolling) when expanded. */
function CaptionsPanel({
  call,
  name,
  accent,
  expanded,
  compact,
  onToggle,
}: {
  call: VoiceCall;
  name: string;
  accent: string;
  expanded: boolean;
  compact: boolean;
  onToggle: () => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const scrollRef = useRef<ScrollViewType>(null);
  const reduceMotion = useReducedMotion();
  const lines = expanded ? call.captions : call.captions.slice(-2);

  return (
    <View
      style={[styles.captions, { backgroundColor: t.surface, borderColor: t.borderSubtle }]}
      testID="call-captions"
    >
      <PressableHighlight
        accessibilityRole="button"
        accessibilityLabel={expanded ? strings.call.captionsCollapse : strings.call.captionsExpand}
        accessibilityState={{ expanded }}
        highlightInset="inset"
        highlightRadius={radius.field}
        onPress={onToggle}
        style={styles.captionsHeader}
        testID="call-captions-toggle"
      >
        <Captions size={16} color={t.textSecondary} />
        <Text style={[styles.captionsTitle, { color: t.textSecondary }]}>
          {strings.call.captions}
        </Text>
        <Text style={[styles.captionsToggle, { color: t.textSecondary }]}>
          {expanded ? strings.call.captionsCollapse : strings.call.captionsExpand}
        </Text>
        <ChevronUp
          size={16}
          color={t.textSecondary}
          style={{ transform: [{ rotate: expanded ? '180deg' : '0deg' }] }}
        />
      </PressableHighlight>
      {call.captions.length === 0 ? (
        <Text style={[styles.captionsEmpty, { color: t.textTertiary }]}>
          {call.phase === 'live' ? strings.call.captionsEmpty : strings.call.captionsWaiting}
        </Text>
      ) : (
        <ScrollView
          ref={scrollRef}
          scrollEnabled={expanded}
          style={
            expanded ? { maxHeight: compact ? 140 : 260 } : { minHeight: compact ? undefined : 96 }
          }
          contentContainerStyle={styles.captionLines}
          onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: !reduceMotion })}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
        >
          {lines.map(line => (
            <View key={line.id} accessible style={styles.captionLine}>
              <Text
                style={[
                  styles.captionSpeaker,
                  { color: line.speaker === 'user' ? t.textSecondary : accent },
                ]}
              >
                {line.speaker === 'user' ? strings.call.captionYou : name}
              </Text>
              <Text
                numberOfLines={expanded ? undefined : 2}
                style={[
                  line.speaker === 'user' ? styles.captionUser : styles.captionBot,
                  {
                    color: line.speaker === 'user' ? t.textSecondary : t.textBody,
                    opacity: line.final ? 1 : 0.75,
                  },
                ]}
              >
                {line.text}
              </Text>
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

/** The task the call handed to the expert: what it is doing, its approval request, or how it ended. */
function TaskChip({
  task,
  answered,
  strings,
  onCancel,
  onConfirm,
}: {
  task: CallTaskView;
  answered: boolean;
  strings: Dict;
  onCancel: () => void;
  onConfirm: (approve: boolean) => void;
}) {
  const t = useTokens();
  const detail =
    task.status === 'running'
      ? task.step || strings.call.task.working
      : task.status === 'confirm'
        ? strings.call.task.needsApproval(task.summary)
        : task.status === 'done'
          ? task.summary || strings.call.task.done
          : task.status === 'failed'
            ? task.summary
              ? `${strings.call.task.failed} · ${task.summary}`
              : strings.call.task.failed
            : strings.call.task.cancelled;
  const icon =
    task.status === 'running' ? (
      <ActivityIndicator size="small" color={t.textSecondary} />
    ) : task.status === 'confirm' ? (
      <Hand size={18} color={t.callAlert} />
    ) : task.status === 'done' ? (
      <CircleCheck size={18} color={t.success} />
    ) : task.status === 'failed' ? (
      <TriangleAlert size={18} color={t.callAlert} />
    ) : (
      <CircleStop size={18} color={t.textSecondary} />
    );
  return (
    <View
      style={[styles.task, { backgroundColor: t.surface }, answered ? styles.disabled : null]}
      testID="call-task"
    >
      <View style={styles.taskRow}>
        <View style={styles.taskIcon}>{icon}</View>
        <View accessible accessibilityLiveRegion="polite" style={styles.taskText}>
          <Text style={[styles.taskTitle, { color: t.textPrimary }]} numberOfLines={1}>
            {task.title}
          </Text>
          <Text style={[styles.taskDetail, { color: t.textSecondary }]} numberOfLines={2}>
            {detail}
          </Text>
        </View>
        {task.status === 'running' ? (
          <PillButton
            label={strings.call.task.cancel}
            onPress={onCancel}
            testID="call-task-cancel"
          />
        ) : null}
      </View>
      {task.status === 'confirm' ? (
        <View style={styles.taskActions}>
          <PillButton
            label={strings.call.task.refuse}
            disabled={answered}
            onPress={() => onConfirm(false)}
            testID="call-task-refuse"
          />
          <PillButton
            label={strings.call.task.approve}
            filled
            disabled={answered}
            onPress={() => onConfirm(true)}
            testID="call-task-approve"
          />
        </View>
      ) : null}
    </View>
  );
}

function PillButton({
  label,
  filled = false,
  disabled,
  onPress,
  testID,
}: {
  label: string;
  filled?: boolean;
  disabled?: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const t = useTokens();
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.pill,
        filled ? { backgroundColor: t.textPrimary } : { backgroundColor: t.fill },
      ]}
      testID={testID}
    >
      <Text style={[styles.pillText, { color: filled ? t.bg : t.textPrimary }]}>{label}</Text>
    </PressableScale>
  );
}

/** What the end of the call says: the duration, or why it failed and what fixes it. */
function EndPanel({
  ending,
  strings,
  onOpenSettings,
}: {
  ending: CallEnding;
  strings: Dict;
  onOpenSettings: () => void;
}) {
  const t = useTokens();
  if (ending.error !== null && ending.reason !== 'hangup') {
    const code = ending.error;
    return (
      <View style={[styles.endCard, { backgroundColor: t.surface }]} testID="call-end-error">
        <View style={styles.endRow}>
          <TriangleAlert size={18} color={t.callAlert} />
          <Text style={[styles.endText, { color: t.textPrimary }]}>
            {reasonText(code, strings)}
          </Text>
        </View>
        {isKeyProblem(code) ? (
          <>
            <Text style={[styles.endHint, { color: t.textSecondary }]}>
              {strings.call.key.problemHint}
            </Text>
            <PillButton
              label={strings.call.key.openSettings}
              filled
              onPress={onOpenSettings}
              testID="call-open-key-settings"
            />
          </>
        ) : code === 'MIC_DENIED' ? (
          <PillButton
            label={strings.call.mic.openSettings}
            filled
            onPress={openAppSettings}
            testID="call-open-mic-settings"
          />
        ) : null}
      </View>
    );
  }
  return (
    <Text
      accessibilityLiveRegion="polite"
      style={[styles.endedAfter, { color: t.textPrimary }]}
      testID="call-ended"
    >
      {strings.call.endedAfter(callClock(ending.seconds))}
    </Text>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  landscape: { flex: 1, flexDirection: 'row' },
  landscapeSide: { flex: 1 },
  flexSpacer: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: 12,
    paddingTop: 6,
    gap: 8,
  },
  headerSide: {
    width: layout.hitTarget,
    alignItems: 'flex-end',
  },
  headerCenter: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  name: {
    ...typeScale.title3,
    textAlign: 'center',
  },
  voiceName: {
    ...typeScale.footnote,
    textAlign: 'center',
  },
  timer: {
    ...typeScale.subheadline,
    fontVariant: ['tabular-nums'],
  },
  iconButton: {
    width: layout.hitTarget,
    height: layout.hitTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  banners: {
    alignItems: 'center',
    gap: 8,
    paddingTop: 8,
    paddingHorizontal: 20,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    maxWidth: '100%',
  },
  bannerText: {
    ...typeScale.footnote,
    fontWeight: '500',
    flexShrink: 1,
  },
  stage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 160,
  },
  orb: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  layer: {
    position: 'absolute',
  },
  fill: {
    flex: 1,
  },
  badge: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  interrupted: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  interruptedText: {
    ...typeScale.caption1,
    fontWeight: '600',
  },
  status: {
    ...typeScale.headline,
    textAlign: 'center',
    paddingHorizontal: 20,
    marginTop: 8,
  },
  lower: {
    paddingHorizontal: 16,
    gap: 10,
  },
  captions: {
    borderRadius: 20,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  captionsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: layout.hitTarget,
    paddingHorizontal: 14,
  },
  captionsTitle: {
    ...typeScale.footnote,
    fontWeight: '600',
    flex: 1,
  },
  captionsToggle: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  captionsEmpty: {
    ...typeScale.callout,
    paddingHorizontal: 14,
    paddingBottom: 12,
  },
  captionLines: {
    paddingHorizontal: 14,
    paddingBottom: 12,
    gap: 8,
  },
  captionLine: {
    gap: 2,
  },
  captionSpeaker: {
    ...typeScale.caption1,
    fontWeight: '600',
  },
  captionUser: {
    ...typeScale.callout,
  },
  captionBot: {
    ...typeScale.body,
  },
  task: {
    borderRadius: 18,
    ...continuousCorners,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  taskRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  taskIcon: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  taskText: {
    flex: 1,
    gap: 2,
  },
  taskTitle: {
    ...typeScale.subheadline,
    fontWeight: '600',
  },
  taskDetail: {
    ...typeScale.footnote,
  },
  taskActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
  },
  pill: {
    minHeight: layout.hitTarget,
    minWidth: 72,
    paddingHorizontal: 16,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillText: {
    ...typeScale.subheadline,
    fontWeight: '600',
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'center',
    paddingHorizontal: 20,
    paddingTop: 20,
  },
  controlColumn: {
    flex: 1,
    alignItems: 'center',
    gap: 8,
  },
  control: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hangUp: {
    width: 78,
    height: 78,
    borderRadius: 39,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOpacity: 0.35,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  // The handset turned down, the usual end-call glyph, without the slash.
  hangUpGlyph: {
    transform: [{ rotate: '135deg' }],
  },
  controlLabel: {
    ...typeScale.caption1,
  },
  disabled: {
    opacity: 0.4,
  },
  closeButton: {
    minHeight: layout.hitTarget,
    minWidth: 160,
    paddingHorizontal: 24,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeLabel: {
    ...typeScale.headline,
  },
  endCard: {
    marginHorizontal: 20,
    padding: 14,
    borderRadius: 18,
    ...continuousCorners,
    gap: 10,
    alignItems: 'flex-start',
  },
  endRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  endText: {
    ...typeScale.subheadline,
    flex: 1,
  },
  endHint: {
    ...typeScale.footnote,
  },
  endedAfter: {
    ...typeScale.headline,
    textAlign: 'center',
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  voiceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 6,
    minHeight: 64,
  },
  voiceText: {
    flex: 1,
    gap: 2,
  },
  voiceRowTitle: {
    ...typeScale.body,
  },
  voiceRowDetail: {
    ...typeScale.footnote,
  },
});
