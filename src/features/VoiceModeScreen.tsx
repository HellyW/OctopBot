import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  type ScrollView as ScrollViewType,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import Animated, { useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AudioLines, Ellipsis, Mic, Volume2, X } from 'lucide-react-native';

import { PressableScale } from '@/components/PressableScale';
import { voicePhase, voiceReply, voiceTranscript, type VoicePhase } from '@/core/chat/voice-turn';
import type { ChatTurn } from '@/core/chat/turn-reducer';
import { speakableText } from '@/core/speech/speakable-text';
import { stopReadAloud, useReadAloud } from '@/features/read-aloud';
import { useVoiceInput } from '@/features/useVoiceInput';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { continuousCorners, layout, typeScale, useTheme } from '@/theme';

export interface VoiceModeScreenProps {
  /** The thread's title, shown at the top. */
  title: string;
  /** The thread's turns; the transcript starts from where they stood on open. */
  turns: readonly ChatTurn[];
  /** The thread is mid-turn (streaming, stopping, or paused on a question). */
  busy: boolean;
  /** The turn is paused on an approval or question card in the thread. */
  waitingOnUser: boolean;
  /** False while the thread's connection cannot take a new turn. */
  canSend: boolean;
  /** Sends the transcript as an ordinary user turn of the thread. */
  onSend: (text: string) => void;
  /** Stops the turn that is generating. */
  onStopReply: () => void;
  onClose: () => void;
}

/**
 * Hands-free voice conversation over the open thread, full screen: tap to
 * talk, tap again to send; the reply is read aloud, then the next tap
 * listens again. Turns go through the thread itself, so the conversation
 * is the same transcript the chat shows after closing.
 */
export function VoiceModeScreen({
  title,
  turns,
  busy,
  waitingOnUser,
  canSend,
  onSend,
  onStopReply,
  onClose,
}: VoiceModeScreenProps) {
  const { tokens } = useTheme();
  const { t: strings } = useI18n();
  const reduceMotion = useReducedMotion();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollViewType>(null);
  const [startIndex] = useState(() => turns.length);
  /** The last transcript sent; `seq` tells two identical sentences apart. */
  const [sent, setSent] = useState<{ text: string; seq: number } | null>(null);
  const seqRef = useRef(0);
  const spokenSeqRef = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);

  // The answer to the last transcript, read from the thread's own turns.
  const reply = sent === null ? null : voiceReply(turns, sent.text, busy);
  const awaiting = reply?.status === 'waiting';

  const readAloud = useReadAloud({ onError: setNotice });
  const voice = useVoiceInput({
    onStart: () => {
      setNotice(null);
    },
    onText: spoken => {
      const text = spoken.trim();
      if (!text || awaiting) {
        return;
      }
      if (!canSend) {
        setNotice(strings.chat.disconnected);
        return;
      }
      seqRef.current += 1;
      setSent({ text, seq: seqRef.current });
      onSend(text);
    },
    onError: setNotice,
  });

  // Speak the answer once the turn that carried the transcript completes —
  // once per transcript, even if the thread re-renders the same reply.
  const replyId = reply?.status === 'reply' ? reply.id : null;
  useEffect(() => {
    if (reply?.status !== 'reply' || sent === null || spokenSeqRef.current === sent.seq) {
      return;
    }
    spokenSeqRef.current = sent.seq;
    readAloud.speak(reply.id, reply.text);
    // Keyed on the answer: `reply` is rebuilt on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replyId]);

  const outcome =
    reply?.status === 'failed'
      ? reply.text
      : reply?.status === 'empty'
        ? strings.voiceMode.noReply
        : null;

  // Closing the screen ends the reading; the voice hook drops its recorder.
  useEffect(() => () => stopReadAloud(), []);

  const phase = voicePhase({
    listening: voice.recording,
    transcribing: voice.transcribing,
    thinking: awaiting || busy || readAloud.phase === 'loading',
    speaking: readAloud.phase === 'playing',
  });

  const status = {
    idle: strings.voiceMode.tapToTalk,
    listening: strings.voiceMode.listening,
    transcribing: strings.voiceMode.transcribing,
    thinking: waitingOnUser ? strings.voiceMode.needsAnswer : strings.voiceMode.thinking,
    speaking: strings.voiceMode.speaking,
  }[phase];
  const orbLabel = {
    idle: strings.voiceMode.startTalking,
    listening: strings.voiceMode.sendSpeech,
    transcribing: strings.voiceMode.transcribing,
    thinking:
      readAloud.activeId !== null ? strings.voiceMode.stopSpeaking : strings.voiceMode.stopReply,
    speaking: strings.voiceMode.stopSpeaking,
  }[phase];

  // VoiceOver / TalkBack hear each state change; the screen has no other cue.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(status);
  }, [status]);

  const onOrb = () => {
    switch (phase) {
      case 'idle':
        haptics.impact('light');
        setNotice(null);
        setSent(null);
        if (!voice.supported) {
          setNotice(strings.voice.micNotAvailable);
          return;
        }
        void voice.start();
        return;
      case 'listening':
        haptics.impact('light');
        void voice.stop();
        return;
      case 'transcribing':
        return;
      case 'thinking':
        haptics.impact('medium');
        if (readAloud.activeId !== null) {
          stopReadAloud();
        } else {
          // A stopped turn is neither read out half-way nor reported.
          setSent(null);
          onStopReply();
        }
        return;
      case 'speaking':
        haptics.selection();
        stopReadAloud();
        return;
    }
  };

  const lines = voiceTranscript(turns, startIndex);

  return (
    <Modal
      visible
      animationType={reduceMotion ? 'fade' : 'slide'}
      presentationStyle="fullScreen"
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.screen,
          {
            backgroundColor: tokens.bg,
            paddingTop: insets.top,
            paddingBottom: Math.max(insets.bottom, 16),
            paddingLeft: insets.left,
            paddingRight: insets.right,
          },
        ]}
        testID="voice-mode"
      >
        <Text
          accessibilityRole="header"
          style={[styles.title, { color: tokens.textPrimary }]}
          numberOfLines={1}
        >
          {title}
        </Text>
        <ScrollView
          ref={scrollRef}
          style={styles.transcript}
          contentContainerStyle={styles.transcriptContent}
          onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: !reduceMotion })}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
        >
          {lines.length === 0 ? (
            <Text style={[styles.hint, { color: tokens.textTertiary }]}>
              {strings.voiceMode.hint}
            </Text>
          ) : (
            lines.map(line => (
              <View key={line.id} style={styles.line}>
                <Text style={[styles.speaker, { color: tokens.textTertiary }]}>
                  {line.speaker === 'user' ? strings.voiceMode.you : strings.voiceMode.assistant}
                </Text>
                <Text
                  style={[
                    styles.lineText,
                    { color: line.speaker === 'user' ? tokens.textSecondary : tokens.textBody },
                  ]}
                >
                  {line.speaker === 'user' ? line.text : speakableText(line.text)}
                </Text>
              </View>
            ))
          )}
        </ScrollView>

        <View style={styles.stage}>
          <VoiceOrb
            phase={phase}
            label={orbLabel}
            disabled={phase === 'transcribing'}
            onPress={onOrb}
          />
          <Text style={[styles.status, { color: tokens.textSecondary }]} testID="voice-mode-status">
            {status}
          </Text>
          {(notice ?? outcome) ? (
            <Text style={[styles.notice, { color: tokens.danger }]} testID="voice-mode-notice">
              {notice ?? outcome}
            </Text>
          ) : null}
        </View>

        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={strings.voiceMode.end}
          testID="voice-mode-end"
          onPress={() => {
            haptics.selection();
            onClose();
          }}
          style={styles.end}
        >
          <View style={[styles.endDisc, { backgroundColor: tokens.fill }]}>
            <X size={24} color={tokens.textPrimary} />
          </View>
          <Text style={[styles.endLabel, { color: tokens.textSecondary }]}>
            {strings.voiceMode.end}
          </Text>
        </PressableScale>
      </View>
    </Modal>
  );
}

// Rings ripple out of the orb while it listens or speaks (UI-thread CSS
// animation); speaking ripples faster than listening.
const ripple = {
  animationName: {
    from: { transform: [{ scale: 1 }], opacity: 0.35 },
    to: { transform: [{ scale: 1.55 }], opacity: 0 },
  },
  animationIterationCount: 'infinite',
  animationTimingFunction: 'ease-out',
} as const;

// Thinking: the orb breathes.
const breathe = {
  animationName: {
    '0%': { opacity: 1 },
    '50%': { opacity: 0.55 },
    '100%': { opacity: 1 },
  },
  animationDuration: 1800,
  animationIterationCount: 'infinite',
  animationTimingFunction: 'ease-in-out',
} as const;

/**
 * The state, drawn large: a soft disc at rest, a filled one with ripples
 * while listening or speaking, a breathing one while thinking. Under Reduce
 * Motion the ripples become one still ring and nothing breathes; the glyph
 * and the status line carry the state on their own.
 */
function VoiceOrb({
  phase,
  label,
  disabled,
  onPress,
}: {
  phase: VoicePhase;
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const { tokens } = useTheme();
  const reduceMotion = useReducedMotion();
  const { width, height } = useWindowDimensions();
  // Large on any phone, never crowding a short landscape window.
  const size = Math.round(Math.max(120, Math.min(200, width * 0.44, height * 0.26)));
  const live = phase === 'listening' || phase === 'speaking';
  const fill = live ? tokens.accent : tokens.accentSoft;
  const glyph = live ? tokens.textInverse : tokens.accent;
  const disc = { width: size, height: size, borderRadius: size / 2 };
  const period = phase === 'speaking' ? 1100 : 1700;

  return (
    <View style={[styles.orbWrap, { width: size * 1.6, height: size * 1.6 }]}>
      {live && !reduceMotion
        ? [0, period / 2].map(delay => (
            <Animated.View
              key={`${phase}-${delay}`}
              pointerEvents="none"
              style={[
                styles.ring,
                disc,
                { backgroundColor: tokens.accent },
                ripple,
                { animationDuration: period, animationDelay: delay },
              ]}
            />
          ))
        : null}
      {live && reduceMotion ? (
        <View
          pointerEvents="none"
          style={[
            styles.ring,
            disc,
            styles.stillRing,
            { borderColor: tokens.accentSoft, transform: [{ scale: 1.2 }] },
          ]}
        />
      ) : null}
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled, busy: phase === 'transcribing' || phase === 'thinking' }}
        testID="voice-mode-orb"
        disabled={disabled}
        onPress={onPress}
        scaleTo={0.96}
        style={[disc, continuousCorners]}
      >
        <Animated.View
          key={phase === 'thinking' && !reduceMotion ? 'breathing' : 'still'}
          style={[
            styles.orb,
            disc,
            { backgroundColor: fill },
            phase === 'thinking' && !reduceMotion ? breathe : null,
          ]}
        >
          {phase === 'idle' ? <Mic size={size * 0.3} color={glyph} /> : null}
          {phase === 'listening' ? <AudioLines size={size * 0.3} color={glyph} /> : null}
          {phase === 'transcribing' ? <ActivityIndicator size="large" color={glyph} /> : null}
          {phase === 'thinking' ? <Ellipsis size={size * 0.3} color={glyph} /> : null}
          {phase === 'speaking' ? <Volume2 size={size * 0.3} color={glyph} /> : null}
        </Animated.View>
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  title: {
    ...typeScale.headline,
    textAlign: 'center',
    paddingHorizontal: layout.screenMargin,
    paddingVertical: 12,
  },
  transcript: { flex: 1 },
  transcriptContent: {
    flexGrow: 1,
    justifyContent: 'flex-end',
    gap: 16,
    paddingHorizontal: layout.screenMargin + 8,
    paddingVertical: 16,
  },
  hint: { ...typeScale.callout, textAlign: 'center' },
  line: { gap: 4 },
  speaker: { ...typeScale.caption1 },
  lineText: { ...typeScale.body },
  stage: {
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: layout.screenMargin,
  },
  orbWrap: { alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute' },
  stillRing: { borderWidth: 6 },
  orb: { alignItems: 'center', justifyContent: 'center' },
  status: { ...typeScale.headline, textAlign: 'center' },
  notice: { ...typeScale.footnote, textAlign: 'center' },
  end: {
    alignSelf: 'center',
    alignItems: 'center',
    gap: 6,
    marginTop: 16,
    minWidth: layout.hitTarget,
    minHeight: layout.hitTarget,
  },
  endDisc: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  endLabel: { ...typeScale.footnote },
});
