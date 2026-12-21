import { useState, type ComponentType } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import WebView from 'react-native-webview';
import { Share as ShareIcon, X } from '@/platform/icons';

import { IconButton } from '@/components/IconButton';
import { MarkdownDocument } from '@/components/MarkdownDocument';
import { PressableScale } from '@/components/PressableScale';
import type { PreviewKind } from '@/core/chat/file-preview';
import { VideoPreview, videoPlaybackAvailable } from '@/platform/video-player';
import { continuousCorners, layout, radius, typeScale, useTokens } from '@/theme';

/**
 * In-app preview for a cached chat file: the tap lands here first, and
 * sharing / open-with are actions inside the preview (long-press on the
 * card still shares directly).
 *
 * Rendering routes by kind: video plays through expo-video; markdown
 * renders natively (MarkdownDocument) and text/code as selectable
 * native text from bytes decoded as UTF-8/UTF-16/GB18030 — the web
 * view guesses an encoding for charset-less text files and mangles
 * CJK. Office, PDF and media paint in the web view — WKWebView renders
 * Word/Excel/PowerPoint natively on iOS (Quick Look-class), while
 * Android's WebView cannot paint office/PDF, so those fall back to the
 * unsupported state with open-with there. Archives list their entries.
 */

// Same TS6 intersection workaround as captcha-webview.
const PreviewHost = WebView as unknown as ComponentType<{
  source: { uri: string };
  style?: StyleProp<ViewStyle>;
  originWhitelist?: string[];
  javaScriptEnabled?: boolean;
  allowFileAccess?: boolean;
  allowFileAccessFromFileURLs?: boolean;
  allowingReadAccessToURL?: string;
  showsVerticalScrollIndicator?: boolean;
  showsHorizontalScrollIndicator?: boolean;
  onLoadStart?: () => void;
  onLoadEnd?: () => void;
  onError?: () => void;
}>;

export interface FilePreviewEntry {
  name: string;
  /** Preformatted size, empty for directories. */
  detail: string;
}

export interface FilePreviewTarget {
  /** Local cached copy (`file://…`). */
  uri: string;
  name: string;
  kind: PreviewKind;
  /** Preformatted `DOCX · 1.2 MB` line under the title. */
  meta?: string;
  /** Archive entries when kind is archive and listing succeeded. */
  entries?: FilePreviewEntry[];
  /** Decoded text for markdown/text/code; renders natively, no web view. */
  text?: string;
}

interface FilePreviewProps {
  target: FilePreviewTarget;
  closeLabel: string;
  shareLabel: string;
  openExternalLabel: string;
  unsupportedLabel: string;
  onShare: () => void;
  onOpenExternal: () => void;
  onClose: () => void;
}

/** Whether the web view on this platform can paint this kind. */
function webViewCanPaint(kind: PreviewKind): boolean {
  if (kind === 'archive' || kind === 'other' || kind === 'video') {
    return false;
  }
  // Android WebView has no office/PDF renderer; iOS WKWebView does.
  if (Platform.OS !== 'ios' && (kind === 'office' || kind === 'pdf')) {
    return false;
  }
  return true;
}

export function FilePreview({
  target,
  closeLabel,
  shareLabel,
  openExternalLabel,
  unsupportedLabel,
  onShare,
  onOpenExternal,
  onClose,
}: FilePreviewProps) {
  const t = useTokens();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  // WKWebView may only read inside the directory it is granted.
  const readAccess = target.uri.slice(0, target.uri.lastIndexOf('/') + 1);
  const paintText = target.text !== undefined && !failed;
  const paintInWebView = !paintText && webViewCanPaint(target.kind) && !failed;
  const playVideo = target.kind === 'video' && videoPlaybackAvailable() && !failed;
  const listArchive = target.kind === 'archive' && (target.entries?.length ?? 0) > 0;

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
      testID="file-preview"
    >
      <SafeAreaView style={[styles.sheet, { backgroundColor: t.bg }]}>
        <View style={styles.header}>
          <IconButton label={closeLabel} onPress={onClose} testID="file-preview-close">
            <X size={22} color={t.textPrimary} />
          </IconButton>
          <View style={styles.titleBlock}>
            <Text style={[styles.title, { color: t.textPrimary }]} numberOfLines={1}>
              {target.name}
            </Text>
            {target.meta ? (
              <Text style={[styles.meta, { color: t.textSecondary }]} numberOfLines={1}>
                {target.meta}
              </Text>
            ) : null}
          </View>
          <IconButton label={shareLabel} onPress={onShare} testID="file-preview-share">
            <ShareIcon size={20} color={t.textPrimary} />
          </IconButton>
        </View>
        <View style={styles.body}>
          {paintText ? (
            <ScrollView
              style={styles.web}
              contentContainerStyle={styles.textBody}
              showsVerticalScrollIndicator={false}
              showsHorizontalScrollIndicator={false}
            >
              {target.kind === 'markdown' ? (
                <MarkdownDocument text={target.text ?? ''} format="markdown" />
              ) : (
                <Text selectable style={[styles.plainText, { color: t.textBody }]}>
                  {target.text}
                </Text>
              )}
            </ScrollView>
          ) : playVideo ? (
            <VideoPreview source={{ uri: target.uri }} style={styles.video} />
          ) : paintInWebView ? (
            <PreviewHost
              source={{ uri: target.uri }}
              style={styles.web}
              originWhitelist={['file://*']}
              javaScriptEnabled={false}
              allowFileAccess
              allowFileAccessFromFileURLs
              allowingReadAccessToURL={readAccess}
              showsVerticalScrollIndicator={false}
              showsHorizontalScrollIndicator={false}
              onLoadStart={() => setLoading(true)}
              onLoadEnd={() => setLoading(false)}
              onError={() => {
                setLoading(false);
                setFailed(true);
              }}
            />
          ) : listArchive ? (
            <FlatList
              data={target.entries}
              keyExtractor={(entry, index) => `${index}-${entry.name}`}
              showsVerticalScrollIndicator={false}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.entries}
              renderItem={({ item }) => (
                <View style={[styles.entry, { borderBottomColor: t.borderSubtle }]}>
                  <Text style={[styles.entryName, { color: t.textPrimary }]} numberOfLines={1}>
                    {item.name}
                  </Text>
                  {item.detail ? (
                    <Text style={[styles.entryDetail, { color: t.textSecondary }]}>
                      {item.detail}
                    </Text>
                  ) : null}
                </View>
              )}
            />
          ) : (
            <View style={styles.unsupported}>
              <Text style={[styles.unsupportedText, { color: t.textSecondary }]}>
                {unsupportedLabel}
              </Text>
            </View>
          )}
          {paintInWebView && loading ? (
            <View style={styles.loadingOverlay} pointerEvents="none">
              <ActivityIndicator color={t.accent} />
            </View>
          ) : null}
        </View>
        <View style={styles.actions}>
          <PressableScale
            accessibilityRole="button"
            testID="file-preview-open-external"
            onPress={onOpenExternal}
            style={[
              styles.action,
              continuousCorners,
              { backgroundColor: t.overlaySubtle, borderColor: t.borderSubtle },
            ]}
          >
            <Text style={[styles.actionText, { color: t.textPrimary }]}>{openExternalLabel}</Text>
          </PressableScale>
          <PressableScale
            accessibilityRole="button"
            testID="file-preview-share-action"
            onPress={onShare}
            style={[
              styles.action,
              continuousCorners,
              { backgroundColor: t.accent, borderColor: t.accent },
            ]}
          >
            <Text style={[styles.actionText, { color: t.textInverse }]}>{shareLabel}</Text>
          </PressableScale>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    minHeight: 44,
  },
  titleBlock: {
    flex: 1,
    alignItems: 'center',
    gap: 1,
  },
  title: {
    ...typeScale.headline,
    textAlign: 'center',
  },
  meta: {
    ...typeScale.caption1,
    fontVariant: ['tabular-nums'],
  },
  body: {
    flex: 1,
  },
  web: {
    flex: 1,
  },
  textBody: {
    paddingHorizontal: 20,
    paddingVertical: 16,
  },
  plainText: {
    ...typeScale.codeBody,
  },
  video: {
    flex: 1,
    alignSelf: 'stretch',
  },
  loadingOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  entries: {
    paddingHorizontal: 20,
    paddingVertical: 8,
  },
  entry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: layout.hitTarget,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  entryName: {
    ...typeScale.subheadline,
    flex: 1,
  },
  entryDetail: {
    ...typeScale.footnote,
    fontVariant: ['tabular-nums'],
  },
  unsupported: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  unsupportedText: {
    ...typeScale.body,
    textAlign: 'center',
  },
  actions: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 8,
  },
  action: {
    flex: 1,
    minHeight: layout.hitTarget,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
  },
  actionText: {
    ...typeScale.subheadline,
    fontWeight: '600',
  },
});
