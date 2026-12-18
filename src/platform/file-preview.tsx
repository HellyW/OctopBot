import type { ComponentType } from 'react';
import { Modal, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import WebView from 'react-native-webview';
import { Share as ShareIcon, X } from 'lucide-react-native';

import { IconButton } from '@/components/IconButton';
import { typeScale, useTokens } from '@/theme';

/**
 * In-app preview for a cached chat file: the tap lands here first, and
 * sharing is a button inside the preview (long-press on the card still
 * shares directly). The native view is `react-native-webview`, which
 * renders local PDF/text/image/video; HarmonyOS swaps its port behind
 * this same module.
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
}>;

export interface FilePreviewTarget {
  /** Local cached copy (`file://…`). */
  uri: string;
  name: string;
  /** False for types the viewer cannot paint (office, archives). */
  previewable: boolean;
}

interface FilePreviewProps {
  target: FilePreviewTarget;
  closeLabel: string;
  shareLabel: string;
  unsupportedLabel: string;
  onShare: () => void;
  onClose: () => void;
}

export function FilePreview({
  target,
  closeLabel,
  shareLabel,
  unsupportedLabel,
  onShare,
  onClose,
}: FilePreviewProps) {
  const t = useTokens();
  // WKWebView may only read inside the directory it is granted.
  const readAccess = target.uri.slice(0, target.uri.lastIndexOf('/') + 1);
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
          <Text style={[styles.title, { color: t.textPrimary }]} numberOfLines={1}>
            {target.name}
          </Text>
          <IconButton label={shareLabel} onPress={onShare} testID="file-preview-share">
            <ShareIcon size={20} color={t.textPrimary} />
          </IconButton>
        </View>
        {target.previewable ? (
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
          />
        ) : (
          <View style={styles.unsupported}>
            <Text style={[styles.unsupportedText, { color: t.textSecondary }]}>
              {unsupportedLabel}
            </Text>
          </View>
        )}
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
  title: {
    ...typeScale.headline,
    flex: 1,
    textAlign: 'center',
  },
  web: {
    flex: 1,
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
});
