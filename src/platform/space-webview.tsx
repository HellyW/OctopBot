import type { ComponentType } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import WebView from 'react-native-webview';

import { parseSpaceBridgeMessage } from '@/core/spaces';

/**
 * Sandboxed space renderer: expert HTML runs with JavaScript but no
 * network (CSP in the document + navigation locked to about:blank), no
 * file access, and a bridge that only carries state. No token or server
 * URL is ever passed in.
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
  showsVerticalScrollIndicator?: boolean;
  showsHorizontalScrollIndicator?: boolean;
}>;

interface SpaceWebViewProps {
  /** Already wrapped by buildSpaceHtml (CSP + theme + bridge). */
  html: string;
  onStateChange: (state: unknown) => void;
}

export function SpaceWebView({ html, onStateChange }: SpaceWebViewProps) {
  return (
    <SpaceHost
      source={{ html }}
      style={styles.web}
      originWhitelist={['about:blank']}
      javaScriptEnabled
      allowFileAccess={false}
      allowFileAccessFromFileURLs={false}
      domStorageEnabled={false}
      onShouldStartLoadWithRequest={request => request.url === 'about:blank'}
      onMessage={event => {
        const message = parseSpaceBridgeMessage(event.nativeEvent.data);
        if (message?.type === 'state.set') {
          onStateChange(message.state);
        }
      }}
      showsVerticalScrollIndicator={false}
      showsHorizontalScrollIndicator={false}
    />
  );
}

const styles = StyleSheet.create({
  web: { flex: 1 },
});
