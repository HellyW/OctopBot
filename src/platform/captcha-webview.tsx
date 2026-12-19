import {
  forwardRef,
  useImperativeHandle,
  useRef,
  type ComponentType,
  type RefAttributes,
} from 'react';
import { Modal, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import WebView, { type WebViewMessageEvent } from 'react-native-webview';
import { X } from '@/platform/icons';

import { IconButton } from '@/components/IconButton';
import { typeScale, useTheme } from '@/theme';

/**
 * Hosts a vendor captcha page.
 *
 * The native view is `react-native-webview`. HarmonyOS would swap in
 * `@react-native-ohos/react-native-webview` behind this same module when that
 * target is wired; until then a missing native view fails the challenge
 * instead of the screen reaching into a platform API itself.
 *
 * `baseUrl` is the Octop server. Vendor site keys are registered for that
 * host, and the page's base URL is what they check.
 */
export interface CaptchaWebViewHandle {
  /** Run an invisible or popup challenge that the page exposed as `octopExecute`. */
  execute: () => void;
}

/**
 * The package intersects iOS, Android and Windows prop types, and that
 * intersection collapses under TypeScript 6. The host below is the same
 * component with the props this screen actually sets.
 */
const CaptchaHost = WebView as unknown as ComponentType<
  {
    source: { html: string; baseUrl?: string };
    onMessage: (event: WebViewMessageEvent) => void;
    style?: StyleProp<ViewStyle>;
    originWhitelist?: string[];
    javaScriptEnabled?: boolean;
    domStorageEnabled?: boolean;
    thirdPartyCookiesEnabled?: boolean;
    sharedCookiesEnabled?: boolean;
    setSupportMultipleWindows?: boolean;
    scrollEnabled?: boolean;
    showsVerticalScrollIndicator?: boolean;
    showsHorizontalScrollIndicator?: boolean;
  } & RefAttributes<WebView>
>;

interface CaptchaWebViewProps {
  html: string;
  baseUrl: string;
  onMessage: (data: string) => void;
  /** Inline under the password. A sheet fills the page. Hidden pages stay mounted so submit can run them. */
  presentation: 'inline' | 'sheet' | 'hidden';
}

export const CaptchaWebView = forwardRef<CaptchaWebViewHandle, CaptchaWebViewProps>(
  function CaptchaWebView({ html, baseUrl, onMessage, presentation }, ref) {
    const webRef = useRef<WebView>(null);
    useImperativeHandle(ref, () => ({
      execute: () => {
        webRef.current?.injectJavaScript('window.octopExecute&&window.octopExecute();true;');
      },
    }));
    return (
      <CaptchaHost
        ref={webRef}
        source={{ html, baseUrl }}
        onMessage={(event: WebViewMessageEvent) => onMessage(event.nativeEvent.data)}
        style={
          presentation === 'hidden'
            ? styles.hidden
            : presentation === 'sheet'
              ? styles.sheetWeb
              : styles.inline
        }
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        thirdPartyCookiesEnabled
        sharedCookiesEnabled
        setSupportMultipleWindows={false}
        scrollEnabled={presentation !== 'hidden'}
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
      />
    );
  },
);

interface CaptchaSheetProps {
  visible: boolean;
  title: string;
  closeLabel: string;
  html: string;
  baseUrl: string;
  onMessage: (data: string) => void;
  onClose: () => void;
}

/** Page sheet for popup vendors (Tencent, GeeTest), which need a real viewport. */
export function CaptchaSheet({
  visible,
  title,
  closeLabel,
  html,
  baseUrl,
  onMessage,
  onClose,
}: CaptchaSheetProps) {
  const { tokens } = useTheme();
  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <SafeAreaView style={[styles.sheet, { backgroundColor: tokens.bg }]}>
        <View style={styles.sheetHeader}>
          <IconButton label={closeLabel} onPress={onClose} testID="captcha-sheet-close">
            <X size={22} color={tokens.textBody} />
          </IconButton>
          <Text style={[styles.sheetTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
            {title}
          </Text>
          <View style={styles.sheetSpacer} />
        </View>
        <CaptchaWebView html={html} baseUrl={baseUrl} onMessage={onMessage} presentation="sheet" />
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  inline: {
    height: 120,
  },
  sheetWeb: {
    flex: 1,
  },
  hidden: {
    height: 1,
    opacity: 0,
  },
  sheet: {
    flex: 1,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    minHeight: 44,
  },
  sheetTitle: {
    ...typeScale.headline,
    flex: 1,
    textAlign: 'center',
  },
  sheetSpacer: {
    width: 44,
  },
});
