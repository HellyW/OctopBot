import { useEffect, useRef, type ComponentType } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import WebView from 'react-native-webview';

import { parseSpaceBridgeMessage } from '@/core/spaces';

/**
 * Sandboxed space renderer: expert HTML runs with JavaScript but no
 * network (CSP in the document + navigation locked to about:blank), no
 * file access, and a bridge that only carries state, readiness and
 * script errors. No token or server URL is ever passed in.
 */
const SpaceHost = WebView as unknown as ComponentType<{
  source: { html: string };
  style?: StyleProp<ViewStyle>;
  originWhitelist?: string[];
  javaScriptEnabled?: boolean;
  allowFileAccess?: boolean;
  allowFileAccessFromFileURLs?: boolean;
  domStorageEnabled?: boolean;
  onMessage?: (event: { nativeEvent: { data: string } }) => void;
  onShouldStartLoadWithRequest?: (request: { url: string }) => boolean;
  onLoadEnd?: () => void;
  onError?: (event: { nativeEvent: { description?: string } }) => void;
  showsVerticalScrollIndicator?: boolean;
  showsHorizontalScrollIndicator?: boolean;
  bounces?: boolean;
  nestedScrollEnabled?: boolean;
  overScrollMode?: 'never' | 'always' | 'content';
  keyboardDisplayRequiresUserAction?: boolean;
  hideKeyboardAccessoryView?: boolean;
  allowsBackForwardNavigationGestures?: boolean;
  decelerationRate?: 'normal' | 'fast';
  ref?: (instance: { injectJavaScript: (script: string) => void } | null) => void;
}>;

interface SpaceWebViewProps {
  /** Already wrapped by buildSpaceHtml (CSP + theme + bridge). */
  html: string;
  onStateChange: (state: unknown) => void;
  /** Page script error or load failure, for the retry banner. */
  onSpaceError?: (message: string) => void;
  /** DOM ready handshake from the bridge. */
  onReady?: () => void;
  onLoadEnd?: () => void;
  /** Connected-app read request from the page (approval handled by caller). */
  onDeviceRequest?: (request: { id: string; tool: string; input: unknown }) => void;
  /** Result to deliver back into the page; nonce distinguishes repeats. */
  deviceResult?: {
    id: string;
    ok: boolean;
    output?: unknown;
    error?: string;
    nonce: number;
  } | null;
}

export function SpaceWebView({
  html,
  onStateChange,
  onSpaceError,
  onReady,
  onLoadEnd,
  onDeviceRequest,
  deviceResult,
}: SpaceWebViewProps) {
  const hostRef = useRef<{ injectJavaScript: (script: string) => void } | null>(null);
  useEffect(() => {
    if (!deviceResult) return;
    const detail = JSON.stringify(deviceResult).replace(/</g, '\\u003c');
    hostRef.current?.injectJavaScript(
      `document.dispatchEvent(new CustomEvent('octop-device-result',{detail:${detail}}));true;`,
    );
  }, [deviceResult]);
  return (
    <SpaceHost
      ref={instance => {
        hostRef.current = instance;
      }}
      source={{ html }}
      style={styles.web}
      originWhitelist={['about:blank']}
      javaScriptEnabled
      allowFileAccess={false}
      allowFileAccessFromFileURLs={false}
      domStorageEnabled={false}
      onShouldStartLoadWithRequest={request => request.url === 'about:blank'}
      onLoadEnd={onLoadEnd}
      onError={event =>
        onSpaceError?.(event.nativeEvent.description ?? 'Load failed')
      }
      onMessage={event => {
        const message = parseSpaceBridgeMessage(event.nativeEvent.data);
        if (message?.type === 'state.set') {
          onStateChange(message.state);
        } else if (message?.type === 'error') {
          onSpaceError?.(message.message);
        } else if (message?.type === 'ready') {
          onReady?.();
        } else if (message?.type === 'device.request') {
          onDeviceRequest?.(message);
        }
      }}
      showsVerticalScrollIndicator={false}
      showsHorizontalScrollIndicator={false}
      bounces
      nestedScrollEnabled
      overScrollMode="never"
      keyboardDisplayRequiresUserAction={false}
      hideKeyboardAccessoryView
      allowsBackForwardNavigationGestures={false}
      decelerationRate="normal"
    />
  );
}

const styles = StyleSheet.create({
  web: { flex: 1 },
});
