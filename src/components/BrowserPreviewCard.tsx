import { useEffect, useRef, useState } from 'react';
import { AppState, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronRight, Globe } from '@/platform/icons';

import { browserStreamUrl } from '@/core/api/browser';
import { previewInfo, shouldPaintPreviewFrame } from '@/core/browser/browser-preview';
import {
  parseBrowserStreamMessage,
  reconnectDelayMs,
  type BrowserSessionInfo,
  type BrowserTab,
} from '@/core/browser/browser-session';
import { useAuth } from '@/features/auth';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { continuousCorners, radius, typeScale, useTokens } from '@/theme';

/** Last preview frame, so a finished turn keeps showing where it landed. */
let lastPreviewFrame: string | null = null;

/**
 * In-chat browser preview, Muse-style: while a browser tool runs, the
 * transcript carries a live thumbnail of the page the expert is driving
 * (same server screencast as the full browser screen), with the page
 * title/host and who owns control. Tapping opens the full browser for
 * takeover. Painting is throttled to 2 fps and the socket closes when the
 * tool settles or the app backgrounds — a history full of these cards
 * must not hold a stream each. The requested viewport stays the server
 * default so the preview never resizes the expert's page.
 */
export function BrowserPreviewCard({
  live,
  onOpen,
}: {
  /** A browser tool is running in this turn. */
  live: boolean;
  onOpen: () => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const { baseUrl, token } = useAuth();
  const [frame, setFrame] = useState<string | null>(lastPreviewFrame);
  const [tabs, setTabs] = useState<BrowserTab[]>([]);
  const [session, setSession] = useState<BrowserSessionInfo | null>(null);
  const [connected, setConnected] = useState(false);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const paintedAtRef = useRef(0);

  useEffect(() => {
    const sub = AppState.addEventListener('change', state =>
      setForeground(state === 'active'),
    );
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!live || !foreground || !baseUrl || !token) {
      return;
    }
    let cancelled = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    const connect = () => {
      socket = new WebSocket(browserStreamUrl(baseUrl, token, { width: 1280, height: 800 }));
      socket.onopen = () => {
        attempts = 0;
        socket?.send(
          JSON.stringify({
            type: 'start',
            url: '',
            width: 1280,
            height: 800,
            reuse_session: true,
          }),
        );
      };
      socket.onmessage = event => {
        if (cancelled || typeof event.data !== 'string') {
          return;
        }
        const message = parseBrowserStreamMessage(event.data);
        if (!message) {
          return;
        }
        if (message.kind === 'frame') {
          setConnected(true);
          const now = Date.now();
          if (shouldPaintPreviewFrame(paintedAtRef.current, now)) {
            paintedAtRef.current = now;
            lastPreviewFrame = message.data;
            setFrame(message.data);
          }
        } else if (message.kind === 'tabs') {
          setTabs(message.tabs);
        } else if (message.kind === 'session') {
          setSession(message.session);
        }
      };
      socket.onclose = () => {
        setConnected(false);
        if (cancelled || attempts >= 4) {
          return;
        }
        attempts += 1;
        reconnectTimer = setTimeout(connect, reconnectDelayMs(attempts - 1));
      };
      socket.onerror = () => socket?.close();
    };
    connect();
    return () => {
      cancelled = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
      }
      socket?.close();
      setConnected(false);
    };
  }, [live, foreground, baseUrl, token]);

  const info = previewInfo(tabs, session);
  const status = !live
    ? strings.browser.previewDone
    : connected
      ? info.controlOwner === 'user'
        ? strings.browser.youDriving
        : strings.browser.agentDriving
      : strings.browser.connecting;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${strings.browser.title}, ${info.title || status}`}
      accessibilityHint={strings.browser.previewOpenHint}
      testID="browser-preview-card"
      onPress={() => {
        haptics.selection();
        onOpen();
      }}
      style={[
        styles.card,
        { backgroundColor: t.surface, borderColor: t.borderSubtle },
      ]}
    >
      <View style={[styles.frameBox, { backgroundColor: t.overlaySubtle }]}>
        {frame ? (
          <Image
            source={{ uri: `data:image/jpeg;base64,${frame}` }}
            style={styles.frame}
            resizeMode="cover"
          />
        ) : (
          <View style={styles.frameEmpty}>
            <Globe size={28} color={t.textTertiary} />
            <Text style={[styles.frameEmptyText, { color: t.textTertiary }]}>
              {strings.browser.waitingFrame}
            </Text>
          </View>
        )}
        <View
          style={[
            styles.badge,
            { backgroundColor: live && connected ? t.successSoft : t.overlaySubtle },
          ]}
        >
          <View
            style={[
              styles.dot,
              { backgroundColor: live && connected ? t.success : t.textTertiary },
            ]}
          />
          <Text
            style={[
              styles.badgeText,
              { color: live && connected ? t.success : t.textSecondary },
            ]}
          >
            {status}
          </Text>
        </View>
      </View>
      <View style={styles.footer}>
        <View style={styles.footerText}>
          <Text numberOfLines={1} style={[styles.title, { color: t.textBody }]}>
            {info.title || strings.browser.title}
          </Text>
          {info.host ? (
            <Text
              numberOfLines={1}
              ellipsizeMode="middle"
              style={[styles.host, { color: t.textTertiary }]}
            >
              {info.url}
            </Text>
          ) : null}
        </View>
        <Text style={[styles.open, { color: t.accent }]}>{strings.browser.previewOpen}</Text>
        <ChevronRight size={16} color={t.textTertiary} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card,
    ...continuousCorners,
    overflow: 'hidden',
    marginVertical: 6,
  },
  frameBox: {
    aspectRatio: 16 / 10,
    width: '100%',
  },
  frame: {
    width: '100%',
    height: '100%',
  },
  frameEmpty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  frameEmptyText: {
    ...typeScale.footnote,
  },
  badge: {
    position: 'absolute',
    top: 10,
    start: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    ...continuousCorners,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: radius.pill,
  },
  badgeText: {
    ...typeScale.caption1,
    fontWeight: '600',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    minHeight: 52,
  },
  footerText: {
    flex: 1,
    gap: 2,
  },
  title: {
    ...typeScale.subheadline,
    fontWeight: '600',
  },
  host: {
    ...typeScale.caption1,
  },
  open: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
});
