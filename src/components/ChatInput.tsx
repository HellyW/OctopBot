import {
  ActivityIndicator,
  AppState,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';
import { Svg, Path, Rect } from 'react-native-svg';
import { AudioLines, File, RotateCw, X } from 'lucide-react-native';

import { IconButton } from '@/components/IconButton';
import { IconMic } from '@/components/icons';
import { PressableScale } from '@/components/PressableScale';
import { AttachButton } from '@/platform/attach-button';
import { onClipboardChange, probeClipboardAttachment } from '@/platform/clipboard-attachment';
import { PasteAttachmentButton } from '@/platform/paste-button';
import type { ComposerMenuItem } from '@/platform/attach-button.types';
import type { AttachSource, PendingAttachment } from '@/core/api/attachments';
import type { TurnAttachment } from '@/core/api/types';
import { useVoiceInput } from '@/features/useVoiceInput';
import { resolveDraftSwitch } from '@/core/drafts';
import { slashQuery } from '@/core/prompt-templates';
import { PromptTemplatePanel } from '@/components/PromptTemplates';
import { composerDrafts } from '@/features/composer-drafts';
import { useI18n } from '@/i18n/I18nProvider';
import { INPUT_TEXT_METRICS } from '@/platform/font-metrics';
import { GlassSurface } from '@/platform/glass';
import { haptics } from '@/platform/haptics';
import { RemoteImage } from '@/platform/remote-image';
import { EASE_OUT, continuousCorners, layout, motion, radius, typeScale, useTokens } from '@/theme';
import { SYSTEM_CHROME } from '@/platform/system-chrome';
import { composerMaxHeight } from '@/utils/composer-metrics';

export interface ChatInputHandle {
  draft: () => string;
  fill: (next: string) => void;
}

interface ChatInputProps {
  /**
   * Composing state swaps the stop/send button (per design). Attachments
   * are the already-uploaded chips; omitted for a text-only send.
   */
  onSend?: (text: string, attachments?: TurnAttachment[]) => void;
  /** Leading + opens a source chooser, then calls this. Omit to hide the button. */
  onPickImages?: (source: AttachSource) => void;
  /**
   * The system paste control handed over image data (iOS). Omit and the
   * paste affordance reads the clipboard through `onPickImages('paste')`.
   */
  onPasteImage?: (dataUri: string) => void;
  /** Chips above the field; the screen owns upload state. */
  pendingAttachments?: PendingAttachment[];
  onRemovePending?: (id: string) => void;
  /** Tapping a failed chip uploads it again. Omit and failed chips only show the hint. */
  onRetryPending?: (id: string) => void;
  /** Shown while a turn is streaming — cancels the active turn. */
  onStop?: () => void;
  /** A stop is in flight: stop shows a busy spinner and ignores further taps. */
  stopping?: boolean;
  /**
   * A reply is running. The field stays editable and send still sends (the
   * screen queues the draft). Stop takes the trailing slot while the field
   * is empty and sits beside send once something is typed.
   */
  streaming?: boolean;
  /** When false the send glyph is dimmed; the field still accepts text. */
  canSend?: boolean;
  /** Seeds the field as an editable draft (suggestion-pill templates) and
   * focuses it so the user can complete the prompt before sending. */
  initialText?: string;
  /** Persists the unsent draft per conversation across reloads. */
  draftKey?: string;
  /**
   * Puts text back into the field. `token` changes on every restore so the
   * same words can return twice.
   */
  restoreToken?: number;
  restoreText?: string;
  ref?: Ref<ChatInputHandle>;
  /** Opens hands-free voice conversation over the current thread. */
  onVoiceMode?: () => void;
  /** Conversation settings listed in the "+" menu under the attach sources. */
  menuItems?: readonly ComposerMenuItem[];
  /** The settings' sheets (modals; nothing is drawn inline). */
  options?: ReactNode;
  /** Lets the screen focus the field (e.g. to keep refining a plan). */
  inputRef?: RefObject<ComponentRef<typeof TextInput> | null>;
}

// Module scope: layout-animation builders are not rebuilt per render. Only
// an entrance — an exiting glyph would hold its slot and shove the field.
const SWAP_IN = FadeIn.duration(motion.press).easing(EASE_OUT);

/** Visual frame of the trailing glyph button; hitSlop makes it 44pt. */
const GLYPH_FRAME = 28;

/** Body line height from the type scale — the field's only growth unit. */
const LINE_HEIGHT = typeScale.body.lineHeight ?? 22;
/** Vertical breathing room inside the text box, above and below the line. */
const INPUT_PAD_V = 3;

// Android's EditText font padding is opted out behind the platform wrapper
// (src/platform/font-metrics.ts) — inside the fixed-height pill it is what
// clips the placeholder.

/**
 * Chat composer: field + mic / send / stop. Voice uses hybrid STT
 * (system dictation by default; cloud upload when `active.stt` is set).
 * Attach opens the platform chooser (system menu on iOS, action sheet elsewhere).
 */
export function ChatInput({
  onSend,
  onStop,
  stopping = false,
  streaming = false,
  canSend = true,
  onPickImages,
  onPasteImage,
  pendingAttachments,
  onRemovePending,
  onRetryPending,
  initialText,
  draftKey,
  restoreToken = 0,
  restoreText = '',
  ref,
  onVoiceMode,
  menuItems,
  options,
  inputRef,
}: ChatInputProps) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const reduceMotion = useReducedMotion();
  // Dynamic Type scales the lines inside the field, so its cap scales too.
  const { fontScale, height: windowHeight } = useWindowDimensions();
  const inputMaxHeight = composerMaxHeight({
    lineHeight: LINE_HEIGHT,
    fontScale,
    windowHeight,
    padding: INPUT_PAD_V,
  });
  const [text, setText] = useState(
    () => initialText ?? (draftKey ? composerDrafts.get(draftKey) : ''),
  );
  // Set once the user (or a seed) has put text in the field, so a draft that
  // finishes loading late never overwrites it.
  const [edited, setEdited] = useState(initialText !== undefined);
  const [appliedRestore, setAppliedRestore] = useState(0);
  const [appliedDraftKey, setAppliedDraftKey] = useState(draftKey);

  /** Every path that puts unsent text in the field also persists it. */
  const applyText = (next: string) => {
    setEdited(true);
    setText(next);
    if (draftKey) {
      composerDrafts.set(draftKey, next);
    }
  };

  const updateText = applyText;

  // The composer can outlive a conversation switch (the thread screen is
  // reused, a thread id arrives after mount): swap the field to the new
  // conversation's draft instead of carrying the old one's text across.
  // Adjusting state during render, like the restore token below.
  if (draftKey !== appliedDraftKey) {
    const previousKey = appliedDraftKey;
    setAppliedDraftKey(draftKey);
    const decision = resolveDraftSwitch(
      previousKey,
      draftKey,
      text,
      draftKey ? composerDrafts.get(draftKey) : '',
    );
    if (decision.kind === 'keep-and-file' && draftKey) {
      // A seed arrived before the thread had an id: it belongs to this
      // conversation now, so keep it and file it under the new key.
      composerDrafts.set(draftKey, decision.text);
    } else if (decision.kind === 'swap') {
      setEdited(false);
      setText(decision.text);
    }
  }

  // A seed (handoff text) is unsent text like any other: persist it so
  // leaving the thread before sending does not lose it.
  const seedPersisted = useRef(false);
  useEffect(() => {
    if (!seedPersisted.current && initialText !== undefined && draftKey) {
      seedPersisted.current = true;
      composerDrafts.set(draftKey, initialText);
    }
  }, [draftKey, initialText]);

  useEffect(() => {
    if (!draftKey || composerDrafts.hydrated()) {
      return;
    }
    let cancelled = false;
    void composerDrafts.whenHydrated().then(() => {
      if (!cancelled && !edited) {
        setText(composerDrafts.get(draftKey));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [draftKey, edited]);
  const baseBeforeVoice = useRef('');
  // A withdrawn or edited draft comes back through a new token. Adjusting
  // state during render is how a prop change resets the field without an effect.
  if (restoreToken !== appliedRestore) {
    setAppliedRestore(restoreToken);
    if (restoreToken !== 0) {
      // A withdrawn queued message is unsent text again — persist it.
      setEdited(true);
      setText(restoreText);
      if (draftKey) {
        composerDrafts.set(draftKey, restoreText);
      }
    }
  }
  useEffect(() => {
    if (restoreToken === 0) {
      return;
    }
    baseBeforeVoice.current = restoreText;
  }, [restoreToken, restoreText]);
  const internalInputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const fieldRef = inputRef ?? internalInputRef;

  useImperativeHandle(
    ref,
    () => ({
      draft: () => text,
      fill: next => {
        applyText(next);
        baseBeforeVoice.current = next;
        fieldRef.current?.focus();
      },
    }),
    // applyText reads the current draftKey; text identity drives the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fieldRef, text, draftKey],
  );
  const pending = pendingAttachments ?? [];
  const hasPending = pending.length > 0;
  const uploading = pending.some(item => item.status === 'uploading');
  const failed = pending.some(item => item.status === 'failed');
  // Chips make the message sendable without text; a text-only send is only
  // allowed when there are no chips, and nothing sends while one is in flight.
  const composing = text.trim().length > 0 || hasPending;
  const attachmentsReady = !uploading && !failed;

  const mergeVoice = (spoken: string, interim: boolean) => {
    const base = baseBeforeVoice.current;
    const joined = base ? `${base}${base.endsWith(' ') || !spoken ? '' : ' '}${spoken}` : spoken;
    // Dictated text is a draft too — interim included, so a restart
    // mid-dictation keeps what was already heard.
    applyText(joined);
    if (!interim) {
      baseBeforeVoice.current = joined;
    }
  };

  const voice = useVoiceInput({
    onStart: () => {
      baseBeforeVoice.current = text;
    },
    onInterim: spoken => {
      mergeVoice(spoken, true);
    },
    onText: spoken => {
      mergeVoice(spoken, false);
    },
  });

  // A copied screenshot has no native paste target in a text field, so the
  // composer offers it explicitly: probe (never reads content, so no iOS
  // paste prompt) when the field gains focus, the app returns to the
  // foreground, or the pasteboard changes. Dismissing or pasting silences
  // the offer until the clipboard changes again.
  const [pasteOffered, setPasteOffered] = useState(false);
  const pasteDismissed = useRef(false);
  const probePaste = () => {
    if (!onPickImages || pasteDismissed.current) {
      return;
    }
    void probeClipboardAttachment().then(kind => {
      setPasteOffered(kind === 'image' && !pasteDismissed.current);
    });
  };
  const probePasteRef = useRef(probePaste);
  useEffect(() => {
    probePasteRef.current = probePaste;
  });
  useEffect(() => {
    if (!onPickImages) {
      return undefined;
    }
    const appState = AppState.addEventListener('change', state => {
      if (state === 'active') {
        probePasteRef.current();
      }
    });
    const unsubscribe = onClipboardChange(() => {
      pasteDismissed.current = false;
      probePasteRef.current();
    });
    return () => {
      appState.remove();
      unsubscribe();
    };
  }, [onPickImages]);
  const showPasteOffer = pasteOffered && !!onPickImages && !streaming && !voice.busy;
  const dismissPasteOffer = () => {
    pasteDismissed.current = true;
    setPasteOffered(false);
  };

  const submit = () => {
    if (!composing || !canSend || !attachmentsReady || streaming || voice.busy) {
      return;
    }
    haptics.impact('light');
    const ready = pending.flatMap(item => (item.attachment ? [item.attachment] : []));
    onSend?.(text.trim(), ready.length > 0 ? ready : undefined);
    setText('');
    if (draftKey) {
      composerDrafts.clear(draftKey);
    }
    baseBeforeVoice.current = '';
  };

  const stop = () => {
    // A repeated tap while the stop is in flight does nothing, so it gets no haptic.
    if (stopping) {
      return;
    }
    haptics.impact('medium');
    onStop?.();
  };

  const onMic = () => {
    // The tap is ignored while a recording is being transcribed.
    if (voice.transcribing && !voice.recording) {
      return;
    }
    haptics.impact('light');
    voice.toggle();
  };

  const swapEntering = reduceMotion ? undefined : SWAP_IN;

  const trailing = (() => {
    if (streaming) {
      return (
        <Animated.View key="stop" entering={swapEntering}>
          <IconButton
            label={stopping ? strings.a11y.stopping : strings.a11y.stop}
            testID="composer-stop"
            size={GLYPH_FRAME}
            disabled={stopping}
            busy={stopping}
            onPress={stop}
          >
            <View style={[styles.sendDisc, { backgroundColor: t.textPrimary }]}>
              {stopping ? (
                <ActivityIndicator size="small" color={t.textInverse} />
              ) : (
                <StopGlyph color={t.textInverse} />
              )}
            </View>
          </IconButton>
        </Animated.View>
      );
    }
    if (voice.busy) {
      return (
        <Animated.View key="mic-active" entering={swapEntering}>
          <IconButton
            label={voice.recording ? strings.a11y.stopVoice : strings.a11y.voice}
            testID="composer-voice"
            size={GLYPH_FRAME}
            busy={voice.transcribing}
            onPress={onMic}
          >
            <View style={[styles.sendDisc, { backgroundColor: t.danger }]}>
              <IconMic width={16} height={16} color={t.textInverse} />
            </View>
          </IconButton>
        </Animated.View>
      );
    }
    if (composing) {
      return (
        <Animated.View key="send" entering={swapEntering} style={styles.trailingPair}>
          {streaming ? (
            <IconButton
              label={stopping ? strings.a11y.stopping : strings.a11y.stop}
              testID="composer-stop"
              size={GLYPH_FRAME}
              disabled={stopping}
              busy={stopping}
              onPress={stop}
            >
              <View style={[styles.sendDisc, { backgroundColor: t.fill }]}>
                {stopping ? (
                  <ActivityIndicator size="small" color={t.textPrimary} />
                ) : (
                  <StopGlyph color={t.textPrimary} />
                )}
              </View>
            </IconButton>
          ) : null}
          <IconButton
            label={strings.a11y.send}
            testID="composer-send"
            size={GLYPH_FRAME}
            disabled={!canSend || !attachmentsReady}
            onPress={submit}
          >
            <View
              style={[
                styles.sendDisc,
                { backgroundColor: t.accent, opacity: canSend && attachmentsReady ? 1 : 0.4 },
              ]}
            >
              <SendGlyph color={t.textInverse} />
            </View>
          </IconButton>
        </Animated.View>
      );
    }
    if (!voice.supported) {
      return null;
    }
    return (
      <Animated.View key="mic" entering={swapEntering} style={styles.trailingPair}>
        <IconButton
          label={strings.a11y.voice}
          testID="composer-voice"
          size={GLYPH_FRAME}
          onPress={onMic}
        >
          <IconMic width={22} height={22} color={t.textSecondary} />
        </IconButton>
        {/* Voice mode is the one filled disc, after the mic. */}
        {onVoiceMode ? (
          <IconButton
            label={strings.voiceMode.open}
            testID="composer-voice-mode"
            size={GLYPH_FRAME}
            onPress={() => {
              haptics.impact('light');
              onVoiceMode();
            }}
          >
            <View style={[styles.sendDisc, { backgroundColor: t.textPrimary }]}>
              <AudioLines size={16} strokeWidth={2.5} color={t.textInverse} />
            </View>
          </IconButton>
        ) : null}
      </Animated.View>
    );
  })();

  return (
    <GlassSurface
      glassStyle="regular"
      interactive
      style={[styles.card, SYSTEM_CHROME ? styles.cardSystem : null]}
      fallbackStyle={
        SYSTEM_CHROME
          ? {
              backgroundColor: t.surface,
              borderColor: t.borderSubtle,
              shadowColor: t.shadowSoft,
            }
          : { backgroundColor: t.surface, shadowColor: t.shadow, shadowOpacity: 1 }
      }
    >
      {options}
      {hasPending ? (
        <ScrollView
          horizontal
          style={styles.chips}
          contentContainerStyle={styles.chipsContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
        >
          {pending.map(item => (
            <PendingChip
              key={item.id}
              item={item}
              removeLabel={strings.attachments.remove}
              statusLabel={
                item.status === 'uploading'
                  ? strings.attachments.uploading
                  : item.status === 'failed'
                    ? strings.attachments.failed
                    : undefined
              }
              onRemove={onRemovePending}
              onRetry={onRetryPending}
              retryLabel={strings.attachments.retryUpload(item.filename)}
            />
          ))}
        </ScrollView>
      ) : null}
      {failed ? (
        // Says why send is dimmed while a failed chip is still in the tray.
        <Text
          testID="composer-failed-hint"
          accessibilityLiveRegion="polite"
          style={[styles.failedHint, { color: t.textSecondary }]}
        >
          {strings.attachments.failedHint}
        </Text>
      ) : null}
      {showPasteOffer ? (
        <View style={styles.pasteRow}>
          <PasteAttachmentButton
            label={strings.attachments.pasteImage}
            onPasteImage={dataUri => {
              dismissPasteOffer();
              if (onPasteImage) {
                onPasteImage(dataUri);
              } else {
                onPickImages?.('paste');
              }
            }}
            onPaste={() => {
              dismissPasteOffer();
              onPickImages?.('paste');
            }}
          />
          <IconButton
            label={strings.attachments.dismissPaste}
            testID="composer-paste-dismiss"
            size={28}
            onPress={dismissPasteOffer}
          >
            <X size={16} color={t.textTertiary} />
          </IconButton>
        </View>
      ) : null}
      {slashQuery(text) !== null && !voice.busy ? (
        <PromptTemplatePanel
          query={slashQuery(text) ?? ''}
          onPick={template => applyText(template.body)}
        />
      ) : null}
      <View style={styles.bar}>
        {onPickImages || (menuItems && menuItems.length > 0) ? (
          <AttachButton
            onPick={onPickImages}
            settings={menuItems}
            disabled={streaming || voice.busy}
          />
        ) : null}
        <View style={[styles.inputWrap, SYSTEM_CHROME ? styles.inputWrapSystem : null]}>
          <TextInput
            ref={fieldRef}
            style={[styles.input, { color: t.textBody, maxHeight: inputMaxHeight }]}
            // Android reserves extra font padding above and below the line, so
            // the box measured for one line is taller than the line itself and
            // the placeholder gets clipped. The prop is native-only and missing
            // from RN's TS types.
            {...INPUT_TEXT_METRICS}
            placeholder={
              voice.recording
                ? strings.voice.listening
                : voice.transcribing
                  ? strings.voice.transcribing
                  : strings.chatHome.inputPlaceholder
            }
            placeholderTextColor={t.textPlaceholder}
            selectionColor={t.accent}
            value={text}
            onChangeText={updateText}
            onFocus={probePaste}
            // Return adds a line, as in Messages; the send button sends.
            multiline
            submitBehavior="newline"
            autoFocus={!!initialText}
            editable={!voice.busy}
            testID="composer-input"
          />
        </View>
        {trailing ? <View style={styles.trailingSlot}>{trailing}</View> : null}
      </View>
    </GlassSurface>
  );
}
/** Thumbnail chip with upload state overlay and a remove control. */
function PendingChip({
  item,
  removeLabel,
  statusLabel,
  onRemove,
  onRetry,
  retryLabel,
}: {
  item: PendingAttachment;
  removeLabel: string;
  statusLabel?: string;
  onRemove?: (id: string) => void;
  onRetry?: (id: string) => void;
  retryLabel: string;
}) {
  const t = useTokens();
  return (
    <View
      testID={`composer-pending-${item.status}-${item.id}`}
      style={[
        styles.chip,
        {
          backgroundColor: t.overlaySubtle,
          borderColor: item.status === 'failed' ? t.danger : t.borderSubtle,
        },
      ]}
    >
      {item.kind === 'image' ? (
        <RemoteImage
          uri={item.uri}
          style={styles.thumb}
          contentFit="cover"
          testID={`composer-pending-image-${item.id}`}
          accessibilityLabel={statusLabel ? `${item.filename}, ${statusLabel}` : item.filename}
        />
      ) : (
        <View
          style={[styles.fileThumb, { backgroundColor: t.overlaySubtle }]}
          accessibilityLabel={statusLabel ? `${item.filename}, ${statusLabel}` : item.filename}
        >
          <File size={22} color={t.textSecondary} />
          <Text style={[styles.fileName, { color: t.textTertiary }]} numberOfLines={1}>
            {item.filename}
          </Text>
        </View>
      )}
      {item.status === 'uploading' ? (
        <View style={[styles.thumbOverlay, { backgroundColor: t.scrim }]}>
          <ActivityIndicator color={t.textInverse} />
        </View>
      ) : null}
      {item.status === 'failed' && onRetry ? (
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={retryLabel}
          testID={`composer-pending-retry-${item.id}`}
          onPress={() => {
            haptics.selection();
            onRetry(item.id);
          }}
          style={[styles.thumbOverlay, { backgroundColor: t.dangerSoft }]}
        >
          <RotateCw size={20} color={t.danger} />
        </PressableScale>
      ) : item.status === 'failed' ? (
        <View style={[styles.thumbOverlay, { backgroundColor: t.dangerSoft }]}>
          <Text style={[styles.failedMark, { color: t.danger }]}>!</Text>
        </View>
      ) : null}
      <View style={styles.chipRemove}>
        <IconButton
          label={removeLabel}
          testID={`composer-pending-remove-${item.id}`}
          size={20}
          onPress={() => onRemove?.(item.id)}
        >
          <View style={[styles.removeDisc, { backgroundColor: t.textPrimary }]}>
            <X size={12} color={t.textInverse} />
          </View>
        </IconButton>
      </View>
    </View>
  );
}

/** Paper-plane glyph matching the design's send icon. */
function SendGlyph({ color }: { color: string }) {
  return (
    <Svg width={15} height={15} viewBox="0 0 16 16">
      <Path
        fill={color}
        d="M14.2 1.8 1.9 6.6c-.6.24-.57 1.1.05 1.3l4.9 1.63 1.64 4.9c.2.62 1.06.65 1.3.05l4.8-12.3a.7.7 0 0 0-.9-.9Z"
      />
    </Svg>
  );
}

/** Stop square inside the trailing disc while a turn streams. */
function StopGlyph({ color }: { color: string }) {
  return (
    <Svg width={12} height={12} viewBox="0 0 12 12">
      <Rect x={2} y={2} width={8} height={8} rx={1.5} fill={color} />
    </Svg>
  );
}

/** Square thumbnail edge. */
const THUMB = 56;

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.input,
    ...continuousCorners,
    // Design: soft 32-radius ambient shadow.
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 1,
    shadowRadius: 32,
    elevation: 2,
  },
  cardSystem: {
    // One capsule holds "+", the field and the voice controls, the way the
    // system's own message composers read: no field-in-a-strip.
    borderRadius: 26,
    borderWidth: StyleSheet.hairlineWidth,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 1,
    shadowRadius: 16,
    elevation: 0,
  },
  inputWrap: {
    flex: 1,
    justifyContent: 'center',
    borderRadius: 18,
    ...continuousCorners,
    paddingHorizontal: SYSTEM_CHROME ? 2 : 0,
  },
  inputWrapSystem: {
    // The pill keeps its 44pt frame whatever the field's line count; the text
    // box inside stays exactly as tall as its content and is centred in it.
    alignSelf: 'stretch',
    minHeight: 44,
  },
  bar: {
    flexDirection: 'row',
    // Buttons stay on the last line while the field grows upward.
    alignItems: 'flex-end',
    gap: SYSTEM_CHROME ? 4 : 8,
    minHeight: 48,
    paddingHorizontal: SYSTEM_CHROME ? 6 : 10,
    paddingVertical: SYSTEM_CHROME ? 4 : 10,
  },
  trailingSlot: {
    // On the system composer the field is a filled 44pt pill with a 28pt glyph
    // in front of it; aligned to the row's bottom edge the glyph sits 8pt below
    // the pill's centre. The inset is half that difference, and it keeps the
    // glyph on the last line as the field grows.
    alignSelf: 'stretch',
    justifyContent: 'flex-end',
    paddingBottom: SYSTEM_CHROME ? 8 : 0,
    paddingRight: SYSTEM_CHROME ? 6 : 0,
  },
  trailingPair: {
    flexDirection: 'row',
    // Two 28pt glyphs, each padded to 44pt: the gap keeps the targets apart.
    gap: layout.hitTarget - GLYPH_FRAME,
  },
  chips: {
    flexGrow: 0,
  },
  chipsContent: {
    gap: 8,
    paddingHorizontal: 10,
    paddingTop: 10,
    // Room for the remove control that overhangs the thumbnail corner.
    paddingRight: 18,
  },
  chip: {
    width: THUMB,
    height: THUMB,
    borderRadius: radius.pill,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
    // Visible so the remove control can overhang; the image clips itself.
    overflow: 'visible',
  },
  thumb: {
    width: '100%',
    height: '100%',
    borderRadius: radius.pill,
  },
  fileThumb: {
    flex: 1,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
    gap: 2,
  },
  fileName: {
    ...typeScale.caption2,
    textAlign: 'center',
  },
  thumbOverlay: {
    ...StyleSheet.absoluteFill,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  failedMark: {
    ...typeScale.headline,
  },
  failedHint: {
    ...typeScale.footnote,
    paddingHorizontal: 12,
    paddingTop: 6,
  },
  pasteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingTop: 8,
    // 36pt control + 8pt of row padding = the 44pt target.
    minHeight: 44,
  },
  chipRemove: {
    position: 'absolute',
    top: -6,
    right: -6,
  },
  removeDisc: {
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    // Height follows the text exactly: a field taller than its lines leaves
    // the platform a scroll range, and dragging the placeholder moves it.
    flexGrow: 0,
    flexShrink: 0,
    ...typeScale.body,
    // maxHeight is set per render from the font scale (composerMaxHeight).
    minHeight: GLYPH_FRAME,
    paddingTop: INPUT_PAD_V,
    paddingBottom: INPUT_PAD_V,
    paddingHorizontal: 0,
    textAlignVertical: 'center',
  },
  sendDisc: {
    width: GLYPH_FRAME,
    height: GLYPH_FRAME,
    borderRadius: GLYPH_FRAME / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
