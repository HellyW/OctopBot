import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useEffect, useState } from 'react';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { ArrowRight, ChevronRight, FileText, Globe, Terminal } from '@/platform/icons';

import { PressableHighlight } from '@/components/PressableHighlight';
import { PressableScale } from '@/components/PressableScale';
import { ToolCallSheet, toolStatusLine } from '@/components/ToolCallSheet';
import { ServerIcon, hasServerIcon } from '@/platform/server-icon';
import { useI18n } from '@/i18n/I18nProvider';
import type { FileSource } from '@/platform/file-opener';
import { haptics } from '@/platform/haptics';
import { dismissKeyboard } from '@/platform/keyboard';
import { PRESSABLE_PLATFORM_PROPS } from '@/platform/pressable-props';
import { RemoteImage } from '@/platform/remote-image';
import { CODE_FONT } from '@/theme/code-font';
import {
  EASE_OUT,
  continuousCorners,
  layout,
  motion,
  radius,
  scaleType,
  typeScale,
  useTokens,
} from '@/theme';
import type { KnowledgeCitation } from '@/core/chat/knowledge-citations';
import { isBrowserToolName } from '@/core/browser/browser-session';
import {
  reasoningText,
  stepIsVisible,
  type ProcessStep,
  type ToolStep,
} from '@/core/chat/process-steps';

/** One thumbnail rendered inside a user bubble (local URI or auth-gated URL). */
export interface BubbleImage {
  uri: string;
  headers?: Record<string, string>;
  label: string;
  /** Server copy the full-screen viewer can share; absent for local picks. */
  source?: FileSource;
}

/** Suggestion pill per design: white surface, radius 8, trailing arrow — 44pt tall.
 * An optional leading glyph carries the server's per-prompt lucide icon. */
export function SuggestionPill({
  label,
  iconName,
  onPress,
}: {
  label: string;
  iconName?: string;
  onPress?: () => void;
}) {
  const t = useTokens();
  const hasIcon = hasServerIcon(iconName);
  return (
    <PressableScale
      accessibilityRole="button"
      style={[styles.pill, { backgroundColor: t.surface, shadowColor: t.shadowSoft }]}
      onPress={onPress}
    >
      {hasIcon ? <ServerIcon name={iconName} size={16} color={t.textSecondary} /> : null}
      <Text style={[styles.label, { color: t.textBody }]} numberOfLines={2}>
        {label}
      </Text>
      <ArrowRight size={16} color={t.textBody} />
    </PressableScale>
  );
}

/**
 * Tells a screen reader who speaks next. Draws nothing and takes no touches;
 * it sits at the top-leading corner of its turn so it is read first.
 */
export function SpeakerLabel({ label, header = false }: { label: string; header?: boolean }) {
  return (
    <View
      accessible
      accessibilityLabel={label}
      accessibilityRole={header ? 'header' : undefined}
      pointerEvents="none"
      style={styles.speaker}
    />
  );
}

/** User bubble (alpha.51 classification): accent-filled, right-aligned,
 * tailed corner — unmistakably the user's own message next to the expert's
 * neutral left bubble and the centered weak system strips. */
export function UserBubble({
  text,
  images,
  attachmentNames,
  onPressImage,
  textScale = 1,
  speakerLabel,
  onLongPress,
  longPressHint,
}: {
  text: string;
  /** Inline image thumbnails (preferred over filename-only chips). */
  images?: BubbleImage[];
  /** Non-image filenames (or image fallback when no resolvable URI). */
  attachmentNames?: string[];
  /** Opens a thumbnail full screen; thumbnails are plain images without it. */
  onPressImage?: (image: BubbleImage) => void;
  /** The reader's chat text size, as a multiplier of the reading style. */
  textScale?: number;
  /** Who sent it ("You"), read before the message by screen readers. */
  speakerLabel?: string;
  /** Opens the message menu. The menu then owns the long press, so the text
   * is not selectable in place; the menu's Select Text opens it in a sheet
   * where any part can be selected, as in Messages. */
  onLongPress?: () => void;
  /** Screen-reader hint naming what the long press offers. */
  longPressHint?: string;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const hasImages = images !== undefined && images.length > 0;
  // Read the bubble as one line ("You, …") unless it holds tappable
  // thumbnails; grouping would hide those, so the name is read on its own.
  const grouped = speakerLabel !== undefined && !(hasImages && onPressImage);
  const groupLabel = grouped
    ? [speakerLabel, ...(images ?? []).map(image => image.label), ...(attachmentNames ?? []), text]
        .filter(part => part.length > 0)
        .join(', ')
    : undefined;
  return (
    <Pressable
      {...PRESSABLE_PLATFORM_PROPS}
      // Without a menu the bubble stays a plain container, so each image and
      // file name keeps its own screen-reader stop.
      accessible={grouped || onLongPress !== undefined || undefined}
      accessibilityLabel={groupLabel}
      accessibilityHint={onLongPress ? longPressHint : undefined}
      // The menu as a named action too: TalkBack's actions list and the
      // VoiceOver rotor reach it without the press-and-hold gesture.
      accessibilityActions={
        onLongPress ? [{ name: 'longpress', label: strings.a11y.messageMenu }] : undefined
      }
      onAccessibilityAction={event => {
        if (event.nativeEvent.actionName === 'longpress') {
          onLongPress?.();
        }
      }}
      // Claiming the touch for the long press keeps the transcript from
      // putting the keyboard away on a tap, so the bubble does it.
      onPress={onLongPress ? dismissKeyboard : undefined}
      onLongPress={onLongPress}
      delayLongPress={350}
      testID="chat-user-bubble"
      style={[styles.bubble, { backgroundColor: t.accent }]}
    >
      {speakerLabel !== undefined && !grouped ? <SpeakerLabel label={speakerLabel} /> : null}
      {hasImages ? (
        <View style={styles.bubbleImages} testID="chat-bubble-images">
          {images.map((image, index) => {
            const thumb = (
              <RemoteImage
                uri={image.uri}
                headers={image.headers}
                accessibilityLabel={onPressImage ? undefined : image.label}
                testID={`chat-bubble-image-${index}`}
                style={styles.bubbleThumb}
                contentFit="cover"
              />
            );
            return onPressImage ? (
              <PressableScale
                key={`${image.uri}-${index}`}
                accessibilityRole="imagebutton"
                accessibilityLabel={image.label}
                accessibilityHint={strings.chat.imageOpenHint}
                onPress={() => onPressImage(image)}
              >
                {thumb}
              </PressableScale>
            ) : (
              <View key={`${image.uri}-${index}`}>{thumb}</View>
            );
          })}
        </View>
      ) : null}
      {attachmentNames?.map((name, index) => (
        <Text
          key={`${name}-${index}`}
          numberOfLines={1}
          ellipsizeMode="middle"
          style={[styles.bubbleAttachment, { color: t.textInverse, opacity: 0.85 }]}
        >
          {name}
        </Text>
      ))}
      {text ? (
        <Text
          selectable={!onLongPress}
          style={[
            styles.bubbleText,
            scaleType(typeScale.reading, textScale),
            { color: t.textInverse },
          ]}
        >
          {text}
        </Text>
      ) : null}
    </Pressable>
  );
}

/**
 * Process summary card per design: 6% hairline borders — summary text at
 * 60% with a small chevron, one full touch target tall.
 */
export function ProcessCard({
  tools,
  thinking,
  steps,
  defaultExpanded = false,
  onToggle,
  onViewBrowser,
  labelTool,
}: {
  tools: number;
  thinking: number;
  /** Reasoning and tool calls of the current turn; the card expands to them. */
  steps?: ProcessStep[];
  /** Start open (the reader's "expand thinking" preference); a tap still folds it. */
  defaultExpanded?: boolean;
  /** Localized display name for a tool step; the raw name shows without it. */
  labelTool?: (name: string) => string;
  /** Reports the new state so the transcript can keep its reading position. */
  onToggle?: (expanded: boolean) => void;
  /** Opens the live agent-browser screen; shown when a browser tool ran. */
  onViewBrowser?: () => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const reduceMotion = useReducedMotion();
  const [open, setOpen] = useState(defaultExpanded);
  // The call whose details are in the sheet, by position in the trace so a
  // live call keeps updating there; cleared once the sheet has slid away.
  const [detailIndex, setDetailIndex] = useState<number | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const trace = steps ?? [];
  const detailStep = detailIndex === null ? undefined : trace[detailIndex];
  // No trace (history without reasoning, or a turn that only produced text):
  // the row stays a plain summary and shows no affordance it cannot honour.
  // A burst that is only whitespace has nothing to draw; the row should not
  // offer an expansion that would show nothing.
  // Counts without a trace (restored/history turns) still expand: a
  // summary row that looks tappable but is disabled reads as broken.
  // The body then shows the counts detail instead of steps.
  const expandable = trace.some(stepIsVisible) || tools + thinking > 0;
  const expanded = expandable && open;

  // The body stays mounted after the first open so collapsing can animate, and
  // its height is driven from what the content measured — that also keeps a
  // trace that grows while streaming from jumping.
  const [mounted, setMounted] = useState(defaultExpanded);
  const contentHeight = useSharedValue(0);
  // Already open on mount (expand-by-default with a trace): no opening
  // animation for every card a history load brings in.
  const progress = useSharedValue(expanded ? 1 : 0);

  useEffect(() => {
    const target = expanded ? 1 : 0;
    progress.set(
      reduceMotion
        ? target
        : withTiming(target, {
            duration: motion.sheet,
            easing: EASE_OUT,
          }),
    );
  }, [expanded, progress, reduceMotion]);

  const bodyStyle = useAnimatedStyle(() => {
    const measured = contentHeight.get();
    const openProgress = progress.get();
    return {
      // If measurement never landed (layout inside a 0-height clip can
      // be skipped on some devices), fall back to natural height when
      // open instead of expanding to an invisible 0-height box.
      height: measured > 0 ? measured * openProgress : openProgress > 0.5 ? undefined : 0,
      // Fades with the growth so lines do not shear against the clipping edge.
      opacity: openProgress,
    };
  });
  const chevronStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${progress.get() * 90}deg` }],
  }));

  const summary = strings.chat.processSummary(tools, thinking);
  if (!summary) {
    return null;
  }

  return (
    <View style={styles.processBlock}>
      <PressableHighlight
        accessibilityRole="button"
        accessibilityLabel={summary}
        accessibilityState={{ expanded, disabled: !expandable }}
        testID="process-toggle"
        disabled={!expandable}
        highlightInset="flush"
        highlightRadius={radius.field}
        highlightColor={t.overlaySubtle}
        style={styles.processCard}
        hitSlop={8}
        onPress={() => {
          haptics.selection();
          const next = !open;
          setOpen(next);
          if (next) {
            // Mount on the same frame as the open so the measured height is
            // ready before the expansion starts moving.
            setMounted(true);
          }
          onToggle?.(next);
        }}
      >
        <Text style={[styles.processText, { color: t.textSecondary }]}>{summary}</Text>
        {expandable ? (
          <Animated.View style={chevronStyle}>
            <ChevronRight size={16} color={t.textSecondary} />
          </Animated.View>
        ) : null}
      </PressableHighlight>

      {onViewBrowser && trace.some(step => step.kind === 'tool' && isBrowserToolName(step.tool)) ? (
        <PressableHighlight
          accessibilityRole="button"
          accessibilityLabel={strings.chat.viewBrowser}
          testID="process-view-browser"
          highlightInset="flush"
          highlightRadius={radius.field}
          highlightColor={t.overlaySubtle}
          style={styles.processCard}
          onPress={() => {
            haptics.selection();
            onViewBrowser();
          }}
        >
          <Globe size={16} color={t.controlTint} />
          <Text style={[styles.processText, { color: t.accent }]}>{strings.chat.viewBrowser}</Text>
        </PressableHighlight>
      ) : null}

      {mounted ? (
        <Animated.View
          style={[styles.processClip, bodyStyle]}
          testID="process-detail"
          // The card stays mounted to animate shut; while closed nothing in it
          // is on screen, so keep it out of the touch and a11y trees.
          pointerEvents={expanded ? 'auto' : 'none'}
          accessibilityElementsHidden={!expanded}
          importantForAccessibility={expanded ? 'auto' : 'no-hide-descendants'}
        >
          <View
            style={styles.processBody}
            onLayout={event => {
              contentHeight.set(event.nativeEvent.layout.height);
            }}
          >
            {trace.some(stepIsVisible) ? null : (
              <Text style={[styles.thinkingText, { color: t.textSecondary }]}>{summary}</Text>
            )}
            {trace.map((step, index) => {
              if (step.kind === 'tool') {
                return (
                  <ToolRow
                    key={`c-${index}`}
                    step={step}
                    labelTool={labelTool}
                    testID={`process-tool-${index}`}
                    onPress={() => {
                      haptics.selection();
                      setDetailIndex(index);
                      setDetailOpen(true);
                    }}
                  />
                );
              }
              const text = reasoningText(step.text);
              // A burst that is only whitespace has nothing to say; drawing it
              // would leave an empty quote block and an extra gap.
              if (!text) {
                return null;
              }
              return (
                <View
                  key={`t-${index}`}
                  style={[styles.thinkingBlock, { borderLeftColor: t.borderStrong }]}
                >
                  <Text selectable style={[styles.thinkingText, { color: t.textSecondary }]}>
                    {text}
                  </Text>
                </View>
              );
            })}
          </View>
        </Animated.View>
      ) : null}
      <ToolCallSheet
        step={detailStep?.kind === 'tool' ? detailStep : null}
        visible={detailOpen && detailStep?.kind === 'tool'}
        onClose={() => setDetailOpen(false)}
        onDismissed={() => setDetailIndex(null)}
      />
    </View>
  );
}

/**
 * One tool call in the expanded card: name, then where it stands (running,
 * failed, or how long it took). Opens the call's input and output.
 */
function ToolRow({
  step,
  testID,
  onPress,
  labelTool,
}: {
  step: ToolStep;
  testID: string;
  onPress: () => void;
  labelTool?: (name: string) => string;
}) {
  const displayName = labelTool?.(step.tool ?? step.name) ?? step.name;
  const t = useTokens();
  const { t: strings } = useI18n();
  const statusLine = toolStatusLine(step, strings.chat);
  // A finished call shows only its time; the word "Done" adds nothing.
  let trailing = statusLine;
  if (step.status === 'done') {
    trailing = step.durationMs !== undefined ? strings.chat.toolDuration(step.durationMs) : '';
  }
  return (
    <PressableHighlight
      accessibilityRole="button"
      accessibilityLabel={statusLine ? `${displayName}, ${statusLine}` : displayName}
      accessibilityHint={strings.chat.toolDetailsHint}
      testID={testID}
      highlightInset="flush"
      highlightRadius={radius.field}
      highlightColor={t.overlaySubtle}
      style={styles.toolRow}
      onPress={onPress}
    >
      <Terminal size={14} color={t.textTertiary} strokeWidth={2.2} />
      <Text style={[styles.toolName, { color: t.textBody }]} numberOfLines={2}>
        {displayName}
      </Text>
      {trailing ? (
        <Text
          numberOfLines={1}
          style={[
            styles.toolStatus,
            { color: step.status === 'error' ? t.danger : t.textTertiary },
          ]}
        >
          {trailing}
        </Text>
      ) : null}
      <ChevronRight size={14} color={t.textTertiary} />
    </PressableHighlight>
  );
}

/**
 * Knowledge documents a reply drew on, as chips under it. A chip opens the
 * document preview; one without a knowledge base id cannot be opened and
 * stays inert.
 */
export function CitationChips({
  citations,
  onOpen,
}: {
  citations: KnowledgeCitation[];
  onOpen: (citation: KnowledgeCitation) => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  if (citations.length === 0) {
    return null;
  }
  return (
    <View style={styles.citations} testID="chat-citations">
      <Text style={[styles.citationsLabel, { color: t.textTertiary }]}>
        {strings.chat.citations}
      </Text>
      <View style={styles.citationList}>
        {citations.map((citation, index) => (
          <PressableScale
            key={`${citation.docId}-${index}`}
            accessibilityRole="button"
            accessibilityLabel={
              citation.kbName ? `${citation.filename}, ${citation.kbName}` : citation.filename
            }
            accessibilityHint={citation.kbId ? strings.chat.citationHint : undefined}
            disabled={!citation.kbId}
            testID={`chat-citation-${index}`}
            // 36pt chip + 4pt slop on each side = the 44pt target; the row
            // gap is 8pt, so neighbouring targets never overlap.
            hitSlop={4}
            onPress={() => {
              onOpen(citation);
            }}
            style={[styles.citationChip, { backgroundColor: t.overlaySubtle }]}
          >
            <FileText size={14} color={t.textSecondary} strokeWidth={2.2} />
            <Text
              numberOfLines={1}
              ellipsizeMode="middle"
              style={[styles.citationName, { color: t.textBody }]}
            >
              {citation.filename}
            </Text>
            {citation.kbName ? (
              <Text numberOfLines={1} style={[styles.citationKb, { color: t.textTertiary }]}>
                {citation.kbName}
              </Text>
            ) : null}
          </PressableScale>
        ))}
      </View>
    </View>
  );
}

/** Inline code chip per design: readable fill, radius 4, monospace footnote. */
export function CodeChip({ text }: { text: string }) {
  const t = useTokens();
  return (
    <View style={[styles.codeChip, { backgroundColor: t.overlayPressed }]}>
      <Text style={[styles.codeText, { color: t.textSecondary, fontFamily: CODE_FONT }]}>
        {text}
      </Text>
    </View>
  );
}

/** Accent link row per design: globe 16 + headline-weight accent text. */
export function LinkRow({ label, onPress }: { label: string; onPress?: () => void }) {
  const t = useTokens();
  return (
    <PressableScale
      accessibilityRole="link"
      dimTo={0.6}
      scaleTo={1}
      style={styles.linkRow}
      onPress={onPress}
    >
      <Globe size={16} color={t.controlTint} />
      <Text style={[styles.linkText, { color: t.accent }]}>{label}</Text>
    </PressableScale>
  );
}

/** Artifact image per design: 240×138, radius 8, in a gap-8 row. */
export function ArtifactImage({ uri, headers }: { uri: string; headers?: Record<string, string> }) {
  return <RemoteImage uri={uri} headers={headers} style={styles.artifact} contentFit="cover" />;
}

const styles = StyleSheet.create({
  speaker: {
    position: 'absolute',
    top: 0,
    start: 0,
    width: 1,
    height: 1,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    maxWidth: '100%',
    gap: 8,
    minHeight: layout.hitTarget,
    borderRadius: radius.pill,
    ...continuousCorners,
    paddingHorizontal: 14,
    paddingVertical: 10,
    // Design: drop shadow y 4, radius 20, black 3%.
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 1,
    shadowRadius: 20,
    elevation: 1,
  },
  label: {
    ...typeScale.subheadline,
    flexShrink: 1,
  },
  bubble: {
    alignSelf: 'flex-end',
    maxWidth: '82%',
    borderTopLeftRadius: radius.bubble,
    borderTopRightRadius: radius.bubble,
    borderBottomRightRadius: radius.bubbleTail,
    borderBottomLeftRadius: radius.bubble,
    ...continuousCorners,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  bubbleText: {
    ...typeScale.reading,
  },
  bubbleImages: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 6,
  },
  bubbleThumb: {
    width: 120,
    height: 120,
    borderRadius: radius.pill,
    ...continuousCorners,
  },
  bubbleAttachment: {
    ...typeScale.footnote,
    marginBottom: 2,
  },
  processBlock: {
    alignSelf: 'stretch',
  },
  processCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 10,
    marginHorizontal: -10,
    borderRadius: radius.field,
    ...continuousCorners,
    minHeight: layout.hitTarget,
  },
  processClip: {
    width: '100%',
    overflow: 'hidden',
  },
  processBody: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    gap: 10,
    paddingBottom: 12,
  },
  thinkingBlock: {
    borderLeftWidth: 2,
    paddingLeft: 10,
  },
  thinkingText: {
    ...typeScale.subheadline,
  },
  toolRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: layout.hitTarget,
    paddingLeft: 4,
    paddingRight: 2,
    // The row's 44pt target eats into the card's 10pt rhythm; pull the
    // neighbours back so the trace keeps its density.
    marginVertical: -5,
    borderRadius: radius.field,
    ...continuousCorners,
  },
  toolName: {
    ...typeScale.subheadline,
    flex: 1,
  },
  toolStatus: {
    ...typeScale.footnote,
    flexShrink: 0,
  },
  processText: {
    ...typeScale.subheadline,
  },
  citations: {
    gap: 6,
    marginTop: 4,
  },
  citationsLabel: {
    ...typeScale.footnote,
  },
  citationList: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  citationChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: '100%',
    minHeight: 36,
    paddingHorizontal: 10,
    borderRadius: radius.field,
    ...continuousCorners,
  },
  citationName: {
    ...typeScale.footnote,
    flexShrink: 1,
  },
  citationKb: {
    ...typeScale.footnote,
    flexShrink: 2,
  },
  codeChip: {
    borderRadius: radius.chip,
    paddingHorizontal: 8,
    paddingVertical: 2,
    alignSelf: 'flex-start',
  },
  codeText: {
    ...typeScale.footnote,
  },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: layout.hitTarget,
    alignSelf: 'flex-start',
  },
  linkText: {
    ...typeScale.headline,
  },
  artifact: {
    width: 240,
    height: 138,
    borderRadius: radius.pill,
  },
});
