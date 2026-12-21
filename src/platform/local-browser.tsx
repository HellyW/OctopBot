import { forwardRef, useImperativeHandle, useRef, type ComponentType } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import WebView from 'react-native-webview';

/**
 * On-device browser surface: a real WebView running on the phone, so
 * pages load from the phone's network and logins stay in the phone's
 * cookie jar — unlike the server screencast in BrowserScreen. This is
 * what makes local credential fill possible without any secret ever
 * leaving the device.
 *
 * HarmonyOS: react-native-webview has an @react-native-ohos port; the
 * wrapper keeps the surface swappable there.
 */

export interface LocalBrowserHandle {
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  injectJavaScript: (script: string) => void;
}

export interface LocalBrowserNavState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

interface NativeHandle {
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  injectJavaScript: (script: string) => void;
}

const Host = WebView as unknown as ComponentType<{
  source: { uri: string };
  style?: StyleProp<ViewStyle>;
  javaScriptEnabled?: boolean;
  domStorageEnabled?: boolean;
  sharedCookiesEnabled?: boolean;
  thirdPartyCookiesEnabled?: boolean;
  allowsBackForwardNavigationGestures?: boolean;
  startInLoadingState?: boolean;
  onNavigationStateChange?: (state: LocalBrowserNavState) => void;
  onMessage?: (event: { nativeEvent: { data: string } }) => void;
  onError?: (event: { nativeEvent: { description?: string } }) => void;
  ref?: (instance: NativeHandle | null) => void;
}>;

interface LocalBrowserProps {
  /** Initial URL; later navigation is driven by the page / handle. */
  initialUrl: string;
  /** Changing this reloads the WebView at the new URL. */
  navigationKey: number;
  onNavState: (state: LocalBrowserNavState) => void;
  onMessage: (data: string) => void;
  onError?: (description: string) => void;
}

export const LocalBrowser = forwardRef<LocalBrowserHandle, LocalBrowserProps>(function LocalBrowser(
  { initialUrl, navigationKey, onNavState, onMessage, onError },
  ref,
) {
  const hostRef = useRef<NativeHandle | null>(null);
  useImperativeHandle(ref, () => ({
    goBack: () => hostRef.current?.goBack(),
    goForward: () => hostRef.current?.goForward(),
    reload: () => hostRef.current?.reload(),
    injectJavaScript: script => hostRef.current?.injectJavaScript(script),
  }));
  return (
    <Host
      key={navigationKey}
      ref={instance => {
        hostRef.current = instance;
      }}
      source={{ uri: initialUrl }}
      style={styles.web}
      javaScriptEnabled
      domStorageEnabled
      sharedCookiesEnabled
      thirdPartyCookiesEnabled
      allowsBackForwardNavigationGestures
      onNavigationStateChange={onNavState}
      onMessage={event => onMessage(event.nativeEvent.data)}
      onError={event => onError?.(event.nativeEvent.description ?? 'Load failed')}
    />
  );
});

const styles = StyleSheet.create({
  web: { flex: 1 },
});
