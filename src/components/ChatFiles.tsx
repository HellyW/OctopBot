import { useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';

import type { BubbleImage } from '@/components/ChatPieces';
import { RemoteImage } from '@/platform/remote-image';
import { PressableScale } from '@/components/PressableScale';
import {
  cacheFileName,
  cacheKeyFor,
  fileTypeLabel,
  formatFileSize,
  middleTruncate,
  serverUrl,
  type ChatFile,
  type FileKind,
} from '@/core/chat/chat-files';
import { useI18n } from '@/i18n/I18nProvider';
import type { Dict } from '@/i18n/strings';
import { previewKindFor } from '@/core/chat/file-preview';
import { parseZipEntries } from '@/core/chat/archive-list';
import { decodeTextBytes } from '@/core/chat/text-decode';
import {
  FileOpenError,
  cachedFileSize,
  fetchToCache,
  openFile,
  readCachedFileBytes,
  shareFile,
  type FileSource,
} from '@/platform/file-opener';
import { VideoPoster } from '@/platform/video-player';
import { FilePreview, type FilePreviewTarget } from '@/platform/file-preview';
import { haptics } from '@/platform/haptics';
import { stackDragPosition, stackSnapIndex, stackTransform } from '@/utils/file-stack';
import { continuousCorners, layout, radius, typeScale, useTokens, type ThemeTokens } from '@/theme';

/** How this session reaches its server's files. */
export interface FileAccess {
  baseUrl: string;
  headers?: Record<string, string>;
  /** Server + account identity; keeps one account's cache apart from another's. */
  scope: string;
}

/** A picture the full-screen viewer can show (and share, when it has a source). */
export type ViewerImage = BubbleImage;

/** Where the file's bytes come from and where its cached copy lives. */
export function fileSourceFor(file: ChatFile, access: FileAccess): FileSource {
  return {
    ...(file.url ? { url: serverUrl(access.baseUrl, file.url), headers: access.headers } : {}),
    ...(file.data ? { data: file.data } : {}),
    cacheKey: cacheKeyFor(access.scope, file),
    fileName: cacheFileName(file),
    ...(file.mime ? { mimeType: file.mime } : {}),
  };
}

/** The picture a bot image shows inline: the server URL, or the inline bytes. */
export function viewerImageFor(file: ChatFile, access: FileAccess, label: string): ViewerImage {
  if (file.url) {
    return {
      uri: serverUrl(access.baseUrl, file.url),
      headers: access.headers,
      label,
      source: fileSourceFor(file, access),
    };
  }
  return {
    uri: `data:${file.mime ?? 'image/png'};base64,${file.data ?? ''}`,
    label,
    source: fileSourceFor(file, access),
  };
}

/** Why a file could not be opened or shared, in the user's words. */
export function fileErrorMessage(cause: unknown, strings: Dict): string {
  const reason = cause instanceof FileOpenError ? cause.reason : 'download';
  if (reason === 'unavailable') {
    return strings.chat.fileUnavailable;
  }
  return reason === 'no-app' ? strings.chat.fileNoApp : strings.chat.fileDownloadFailed;
}

/** Files under an assistant reply: one small card, or a fan-fold stack. */
export function AssistantFiles({
  files,
  access,
  onOpenImage,
}: {
  files: ChatFile[];
  access: FileAccess;
  onOpenImage: (image: ViewerImage) => void;
}) {
  const { preview, closePreview, sharePreview, openExternalPreview } = useFilePreview();
  if (files.length === 0) {
    return null;
  }
  return (
    <View style={styles.files} testID="chat-assistant-files">
      {files.length === 1 ? (
        <SingleFileCard
          file={files[0]}
          access={access}
          onOpenImage={onOpenImage}
          onPreview={preview.show}
        />
      ) : (
        <FileFanStack
          files={files}
          access={access}
          onOpenImage={onOpenImage}
          onPreview={preview.show}
        />
      )}
      {preview.target ? (
        <FilePreview
          target={preview.target}
          closeLabel={preview.closeLabel}
          shareLabel={preview.shareLabel}
          openExternalLabel={preview.openExternalLabel}
          unsupportedLabel={preview.unsupportedLabel}
          onShare={sharePreview}
          onOpenExternal={openExternalPreview}
          onClose={closePreview}
        />
      ) : null}
    </View>
  );
}

interface PreviewState {
  target: FilePreviewTarget;
  source: FileSource;
}

/** Tap-to-preview state: the preview sheet first, sharing inside it. */
export function useFilePreview() {
  const { t: strings } = useI18n();
  const [state, setState] = useState<PreviewState | null>(null);
  const show = (target: FilePreviewTarget, source: FileSource) => setState({ target, source });
  const sharePreview = () => {
    if (!state) {
      return;
    }
    haptics.selection();
    void shareFile(state.source).catch((cause: unknown) => {
      Alert.alert(strings.chat.fileOpenFailed, fileErrorMessage(cause, strings));
    });
  };
  const openExternalPreview = () => {
    if (!state) {
      return;
    }
    haptics.selection();
    // iOS has no ACTION_VIEW; the share sheet is its open-with menu.
    void openFile(state.source).catch(() => sharePreview());
  };
  return {
    preview: {
      target: state?.target ?? null,
      show,
      closeLabel: strings.common.close,
      shareLabel: strings.chat.fileShare,
      openExternalLabel: strings.chat.fileOpenExternal,
      unsupportedLabel: strings.chat.filePreviewUnsupported,
    },
    closePreview: () => setState(null),
    sharePreview,
    openExternalPreview,
  };
}

/** The preview sheet for a useFilePreview state, or null when closed. */
export function FilePreviewSheet({
  previewState,
}: {
  previewState: ReturnType<typeof useFilePreview>;
}) {
  const { preview, closePreview, sharePreview, openExternalPreview } = previewState;
  if (!preview.target) {
    return null;
  }
  return (
    <FilePreview
      target={preview.target}
      closeLabel={preview.closeLabel}
      shareLabel={preview.shareLabel}
      openExternalLabel={preview.openExternalLabel}
      unsupportedLabel={preview.unsupportedLabel}
      onShare={sharePreview}
      onOpenExternal={openExternalPreview}
      onClose={closePreview}
    />
  );
}

const MAX_ARCHIVE_LIST_BYTES = 64 * 1024 * 1024;
const MAX_TEXT_PREVIEW_BYTES = 4 * 1024 * 1024;

/**
 * Download (once) and build the preview target: kind routing, meta line,
 * and the entry listing for zip-family archives.
 */
export async function previewTargetFor(
  file: ChatFile,
  access: FileAccess,
  fallbackName: string,
): Promise<{ target: FilePreviewTarget; source: FileSource; size: number }> {
  const source = fileSourceFor(file, access);
  const cached = await fetchToCache(source);
  const kind = previewKindFor(source.fileName, source.mimeType);
  const typeLabel = fileTypeLabel(file.name);
  const meta = [typeLabel, formatFileSize(cached.size)].filter(Boolean).join(' · ');
  let entries: FilePreviewTarget['entries'];
  let text: string | undefined;
  // Text kinds render natively from decoded bytes: the web view guesses
  // an encoding for charset-less .md/.txt files and mangles CJK.
  if (
    (kind === 'markdown' || kind === 'text' || kind === 'code') &&
    cached.size <= MAX_TEXT_PREVIEW_BYTES
  ) {
    try {
      text = decodeTextBytes(await readCachedFileBytes(source));
    } catch {
      text = undefined;
    }
  }
  if (kind === 'archive' && cached.size <= MAX_ARCHIVE_LIST_BYTES) {
    try {
      const listed = parseZipEntries(await readCachedFileBytes(source));
      entries = listed?.map(entry => ({
        name: entry.name,
        detail: entry.directory ? '' : formatFileSize(entry.size),
      }));
    } catch {
      entries = undefined;
    }
  }
  return {
    target: {
      uri: cached.uri,
      name: file.name || fallbackName,
      kind,
      meta,
      ...(entries ? { entries } : {}),
      ...(text !== undefined ? { text } : {}),
    },
    source,
    size: cached.size,
  };
}

/** Preview one file: pictures full-screen, the rest in the preview sheet. */
export function useOpenFile(
  access: FileAccess,
  onOpenImage: (image: ViewerImage) => void,
  onPreview: (target: FilePreviewTarget, source: FileSource) => void,
) {
  const { t: strings } = useI18n();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const open = (file: ChatFile) => {
    if (busyKey) {
      return;
    }
    haptics.selection();
    if (file.kind === 'image') {
      onOpenImage(viewerImageFor(file, access, file.name || strings.chat.image));
      return;
    }
    setBusyKey(file.key);
    void previewTargetFor(file, access, strings.chat.fileGeneric)
      .then(({ target, source }) => {
        onPreview(target, source);
      })
      .catch((cause: unknown) => {
        haptics.notify('error');
        Alert.alert(strings.chat.fileOpenFailed, fileErrorMessage(cause, strings));
      })
      .finally(() => setBusyKey(null));
  };
  const share = (file: ChatFile) => {
    haptics.selection();
    void shareFile(fileSourceFor(file, access)).catch((cause: unknown) => {
      Alert.alert(strings.chat.fileOpenFailed, fileErrorMessage(cause, strings));
    });
  };
  return { open, share, busyKey };
}

/** The face of one file card: picture itself, or glyph + name + detail. */
function FileCardFace({
  file,
  access,
  busy,
}: {
  file: ChatFile;
  access: FileAccess;
  busy?: boolean;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const name = file.name || strings.chat.fileGeneric;
  const typeLabel = fileTypeLabel(file.name);
  const detail = busy
    ? strings.chat.fileOpening
    : file.mentioned
      ? `${typeLabel ?? strings.chat.fileGeneric} · ${strings.chat.fileMentioned}`
      : (typeLabel ?? strings.chat.fileGeneric);
  if (file.kind === 'video') {
    const videoSource = file.url
      ? { uri: serverUrl(access.baseUrl, file.url), headers: access.headers }
      : null;
    return (
      <View style={styles.face}>
        <View style={[styles.thumb, styles.videoThumb, { backgroundColor: t.overlaySubtle }]}>
          {videoSource ? <VideoPoster source={videoSource} style={styles.posterFill} /> : null}
          <Text style={[styles.playMark, { color: t.textInverse }]}>▶</Text>
        </View>
        <View style={[styles.faceBar, { backgroundColor: t.surface }]}>
          <Text numberOfLines={1} style={[styles.cardName, { color: t.textPrimary }]}>
            {middleTruncate(name)}
          </Text>
          <Text numberOfLines={1} style={[styles.cardDetail, { color: t.textSecondary }]}>
            {detail}
          </Text>
        </View>
      </View>
    );
  }
  if (file.kind === 'image') {
    const image = viewerImageFor(file, access, name);
    return (
      <View style={styles.face}>
        <RemoteImage
          uri={image.uri}
          headers={image.headers}
          style={styles.thumb}
          contentFit="cover"
        />
        <View style={[styles.faceBar, { backgroundColor: t.surface }]}>
          <Text numberOfLines={1} style={[styles.cardName, { color: t.textPrimary }]}>
            {middleTruncate(name)}
          </Text>
          <Text numberOfLines={1} style={[styles.cardDetail, { color: t.textSecondary }]}>
            {detail}
          </Text>
        </View>
      </View>
    );
  }
  return (
    <View style={[styles.face, styles.faceDoc, { backgroundColor: t.surface }]}>
      <FileGlyph kind={file.kind} label={typeLabel ?? ''} />
      <View style={styles.cardText}>
        <Text numberOfLines={2} style={[styles.cardName, { color: t.textPrimary }]}>
          {middleTruncate(name)}
        </Text>
        <Text numberOfLines={1} style={[styles.cardDetail, { color: t.textSecondary }]}>
          {detail}
        </Text>
      </View>
      {busy ? <ActivityIndicator size="small" color={t.textSecondary} /> : null}
    </View>
  );
}

/** One file as a small window card; tap previews, long-press shares. */
function SingleFileCard({
  file,
  access,
  onOpenImage,
  onPreview,
}: {
  file: ChatFile;
  access: FileAccess;
  onOpenImage: (image: ViewerImage) => void;
  onPreview: (target: FilePreviewTarget, source: FileSource) => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const { open, share, busyKey } = useOpenFile(access, onOpenImage, onPreview);
  const name = file.name || strings.chat.fileGeneric;
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={name}
      accessibilityHint={strings.chat.fileStackHint}
      testID="chat-file-card"
      onPress={() => open(file)}
      onLongPress={() => share(file)}
      style={[styles.single, continuousCorners, { borderColor: t.borderSubtle }]}
    >
      <FileCardFace file={file} access={access} busy={busyKey === file.key} />
    </PressableScale>
  );
}

/**
 * Several files as a fan-fold stack: neighbours peek out rotated behind
 * the front card, a horizontal swipe switches (follow-finger, spring
 * snap), tap views the front file, and the count chip expands to a list.
 * The pan only activates on clear horizontal intent, so the thread's
 * drawer/expert swipes and vertical scrolling keep their territory —
 * starting on the stack, the stack wins the horizontal axis.
 */
function FileFanStack({
  files,
  access,
  onOpenImage,
  onPreview,
}: {
  files: ChatFile[];
  access: FileAccess;
  onOpenImage: (image: ViewerImage) => void;
  onPreview: (target: FilePreviewTarget, source: FileSource) => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const reduceMotion = useReducedMotion();
  const { open, share, busyKey } = useOpenFile(access, onOpenImage, onPreview);
  const [index, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const position = useSharedValue(0);
  const front = files[Math.min(index, files.length - 1)];

  const settle = (next: number) => {
    setIndex(next);
    haptics.selection();
  };

  const pan = Gesture.Pan()
    .activeOffsetX([-14, 14])
    .failOffsetY([-16, 16])
    .onUpdate(event => {
      position.value = stackDragPosition(index, files.length, event.translationX);
    })
    .onEnd(event => {
      const next = stackSnapIndex(index, files.length, event.translationX, event.velocityX);
      position.value = reduceMotion
        ? next
        : withSpring(next, { damping: 30, stiffness: 320, velocity: -event.velocityX / 160 });
      if (next !== index) {
        runOnJS(settle)(next);
      }
    })
    .onFinalize((_event, success) => {
      if (!success) {
        position.value = reduceMotion ? index : withSpring(index, { damping: 30, stiffness: 320 });
      }
    });

  if (expanded) {
    return (
      <View style={styles.expanded} testID="chat-file-stack-expanded">
        {files.map(file => (
          <SingleFileCard
            key={file.key}
            file={file}
            access={access}
            onOpenImage={onOpenImage}
            onPreview={onPreview}
          />
        ))}
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={strings.chat.fileShowLess}
          onPress={() => setExpanded(false)}
          style={styles.expandChip}
        >
          <Text style={[styles.expandText, { color: t.accent }]}>{strings.chat.fileShowLess}</Text>
        </PressableScale>
      </View>
    );
  }

  return (
    <View testID="chat-file-stack">
      <GestureDetector gesture={pan}>
        <Animated.View style={styles.stack}>
          {files.map((file, i) => (
            <FanCard
              key={file.key}
              file={file}
              access={access}
              offsetIndex={i}
              position={position}
              busy={busyKey === file.key}
              isFront={i === index}
              onPress={() => open(front)}
              onLongPress={() => share(front)}
              label={`${front.name || strings.chat.fileGeneric}, ${strings.chat.filePosition(index + 1, files.length)}`}
              hint={strings.chat.fileStackHint}
            />
          ))}
          <View style={[styles.countBadge, { backgroundColor: t.accent }]}>
            <Text style={[styles.countText, { color: t.fileBandInk }]}>
              {index + 1}/{files.length}
            </Text>
          </View>
        </Animated.View>
      </GestureDetector>
      <View style={styles.stackMeta}>
        <Text numberOfLines={1} style={[styles.cardDetail, { color: t.textSecondary }]}>
          {strings.chat.fileCount(files.length)}
        </Text>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={strings.chat.fileShowAll}
          onPress={() => setExpanded(true)}
          hitSlop={12}
        >
          <Text style={[styles.expandText, { color: t.accent }]}>{strings.chat.fileShowAll}</Text>
        </PressableScale>
      </View>
    </View>
  );
}

function FanCard({
  file,
  access,
  offsetIndex,
  position,
  busy,
  isFront,
  onPress,
  onLongPress,
  label,
  hint,
}: {
  file: ChatFile;
  access: FileAccess;
  offsetIndex: number;
  position: { value: number };
  busy: boolean;
  isFront: boolean;
  onPress: () => void;
  onLongPress: () => void;
  label: string;
  hint: string;
}) {
  const t = useTokens();
  const animated = useAnimatedStyle(() => {
    const transform = stackTransform(offsetIndex - position.value);
    return {
      opacity: transform.opacity,
      zIndex: transform.zIndex,
      transform: [
        { translateX: transform.translateX },
        { rotate: `${transform.rotate}deg` },
        { scale: transform.scale },
      ],
    };
  });
  return (
    <Animated.View style={[styles.fanCard, animated]} pointerEvents={isFront ? 'auto' : 'none'}>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={hint}
        accessibilityElementsHidden={!isFront}
        importantForAccessibility={isFront ? 'auto' : 'no-hide-descendants'}
        testID={isFront ? 'chat-file-stack-front' : undefined}
        onPress={onPress}
        onLongPress={onLongPress}
        style={[styles.single, styles.fanFace, continuousCorners, { borderColor: t.borderSubtle }]}
      >
        <FileCardFace file={file} access={access} busy={busy} />
      </PressableScale>
    </Animated.View>
  );
}

/** A file card: type glyph, name with its extension kept, type and size. */
export function FileCard({
  file,
  access,
  align = 'start',
}: {
  file: ChatFile;
  access: FileAccess;
  /** User files sit on the trailing edge; assistant files lead the reply. */
  align?: 'start' | 'end';
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const source = fileSourceFor(file, access);
  // A copy opened before is already on disk; its size costs no request.
  const [size, setSize] = useState(() => cachedFileSize(source));
  const [busy, setBusy] = useState(false);
  const previewState = useFilePreview();
  const { preview } = previewState;
  const name = file.name || strings.chat.fileGeneric;
  const typeLabel = fileTypeLabel(file.name);
  const detail = [typeLabel ?? strings.chat.fileGeneric, size ? formatFileSize(size) : null]
    .filter(Boolean)
    .join(' · ');

  const open = () => {
    if (busy) {
      return;
    }
    haptics.selection();
    setBusy(true);
    void previewTargetFor(file, access, strings.chat.fileGeneric)
      .then(({ target, source: previewSource, size: cachedSize }) => {
        setSize(cachedSize);
        preview.show(target, previewSource);
      })
      .catch((cause: unknown) => {
        haptics.notify('error');
        Alert.alert(strings.chat.fileOpenFailed, fileErrorMessage(cause, strings));
      })
      .finally(() => setBusy(false));
  };

  return (
    <>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`${name}, ${busy ? strings.chat.fileOpening : detail}`}
        accessibilityHint={strings.chat.fileOpenHint}
        accessibilityState={{ busy }}
        testID="chat-file-card"
        onPress={open}
        style={[
          styles.card,
          align === 'end' ? styles.cardEnd : null,
          continuousCorners,
          { backgroundColor: t.surface, borderColor: t.borderSubtle },
        ]}
      >
        <FileGlyph kind={file.kind} label={typeLabel ?? ''} />
        <View style={styles.cardText}>
          <Text numberOfLines={1} style={[styles.cardName, { color: t.textPrimary }]}>
            {middleTruncate(name)}
          </Text>
          <Text numberOfLines={1} style={[styles.cardDetail, { color: t.textSecondary }]}>
            {busy ? strings.chat.fileOpening : detail}
          </Text>
        </View>
        {busy ? <ActivityIndicator size="small" color={t.textSecondary} /> : null}
      </PressableScale>
      <FilePreviewSheet previewState={previewState} />
    </>
  );
}

const GLYPH_W = 34;
const GLYPH_H = 42;
const FOLD = 10;
const BAND = 15;
const CORNER = 4;

function bandColor(kind: FileKind, t: ThemeTokens): string {
  switch (kind) {
    case 'pdf':
      return t.fileBandPdf;
    case 'word':
      return t.fileBandWord;
    case 'spreadsheet':
      return t.fileBandSheet;
    case 'presentation':
      return t.fileBandSlides;
    case 'archive':
      return t.fileBandArchive;
    default:
      return t.fileBandOther;
  }
}

const DOC_PATH = [
  `M${CORNER},0`,
  `L${GLYPH_W - FOLD},0`,
  `L${GLYPH_W},${FOLD}`,
  `L${GLYPH_W},${GLYPH_H - CORNER}`,
  `Q${GLYPH_W},${GLYPH_H} ${GLYPH_W - CORNER},${GLYPH_H}`,
  `L${CORNER},${GLYPH_H}`,
  `Q0,${GLYPH_H} 0,${GLYPH_H - CORNER}`,
  `L0,${CORNER}`,
  `Q0,0 ${CORNER},0`,
  'Z',
].join(' ');

const BAND_PATH = [
  `M0,${GLYPH_H - BAND}`,
  `L${GLYPH_W},${GLYPH_H - BAND}`,
  `L${GLYPH_W},${GLYPH_H - CORNER}`,
  `Q${GLYPH_W},${GLYPH_H} ${GLYPH_W - CORNER},${GLYPH_H}`,
  `L${CORNER},${GLYPH_H}`,
  `Q0,${GLYPH_H} 0,${GLYPH_H - CORNER}`,
  'Z',
].join(' ');

const FOLD_PATH = [
  `M${GLYPH_W - FOLD},0`,
  `L${GLYPH_W - FOLD},${FOLD - 2}`,
  `Q${GLYPH_W - FOLD},${FOLD} ${GLYPH_W - FOLD + 2},${FOLD}`,
  `L${GLYPH_W},${FOLD}`,
  'Z',
].join(' ');

/** A sheet of paper with a folded corner; its bottom band carries the type. */
export function FileGlyph({ kind, label }: { kind: FileKind; label: string }) {
  const t = useTokens();
  return (
    <View
      style={styles.glyph}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Svg width={GLYPH_W} height={GLYPH_H} viewBox={`0 0 ${GLYPH_W} ${GLYPH_H}`}>
        <Path d={DOC_PATH} fill={t.filePaper} stroke={t.borderStrong} strokeWidth={1} />
        <Path d={BAND_PATH} fill={bandColor(kind, t)} />
        <Path d={FOLD_PATH} fill={t.fileFold} />
      </Svg>
      {label ? (
        // Decoration: the type is also in the card's text, which scales.
        <Text allowFontScaling={false} style={[styles.glyphLabel, { color: t.fileBandInk }]}>
          {label}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  files: {
    gap: 8,
    marginTop: 4,
  },
  single: {
    alignSelf: 'flex-start',
    width: 248,
    borderRadius: radius.actionCard,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  face: {
    width: '100%',
  },
  thumb: {
    width: '100%',
    height: 138,
  },
  videoThumb: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  posterFill: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  faceBar: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 2,
  },
  faceDoc: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 84,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  playMark: {
    ...typeScale.headline,
  },
  stack: {
    width: 248,
    height: 196,
    alignSelf: 'flex-start',
  },
  fanCard: {
    position: 'absolute',
    top: 8,
    left: 0,
  },
  fanFace: {
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.14,
    shadowRadius: 10,
    elevation: 3,
  },
  countBadge: {
    position: 'absolute',
    top: 0,
    right: -6,
    zIndex: 200,
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  countText: {
    ...typeScale.caption1,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  stackMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    marginTop: 6,
    minHeight: layout.hitTarget,
  },
  expanded: {
    gap: 8,
  },
  expandChip: {
    alignSelf: 'flex-start',
    minHeight: layout.hitTarget,
    justifyContent: 'center',
  },
  expandText: {
    ...typeScale.subheadline,
    fontWeight: '600',
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    alignSelf: 'flex-start',
    width: '100%',
    maxWidth: 320,
    minHeight: layout.hitTarget + 16,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radius.actionCard,
    borderWidth: StyleSheet.hairlineWidth,
  },
  cardEnd: {
    alignSelf: 'flex-end',
  },
  cardText: {
    flex: 1,
    gap: 2,
  },
  cardName: {
    ...typeScale.subheadline,
    fontWeight: '600',
  },
  cardDetail: {
    ...typeScale.caption1,
    fontVariant: ['tabular-nums'],
  },
  glyph: {
    width: GLYPH_W,
    height: GLYPH_H,
  },
  glyphLabel: {
    ...typeScale.caption2,
    fontWeight: '700',
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 1,
    textAlign: 'center',
  },
});
