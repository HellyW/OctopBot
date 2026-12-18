import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  CornerDownLeft,
  Delete,
  Hand,
  Plus,
  ExternalLink,
  RotateCw,
  Undo2,
  X,
} from 'lucide-react-native';

import { BrowserApi, browserStreamUrl } from '@/core/api/browser';
import {
  frameTouchToViewport,
  normalizeBrowserUrl,
  parseBrowserStreamMessage,
  type BrowserInputEvent,
  type BrowserSessionInfo,
  type BrowserTab,
} from '@/core/browser/browser-session';
import { useAuth } from '@/features/auth';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { openAppPage } from '@/platform/linking';
import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { useTabBarFootprint } from '@/platform/tab-bar';
import { layout, radius, typeScale, useTokens } from '@/theme';

/** Remote Chromium viewport; the frame letterboxes into whatever box we get. */
const VIEWPORT = { width: 1280, height: 800 };

type Phase = 'checking' | 'unavailable' | 'connecting' | 'live' | 'failed';

/**
 * Watch — and take over — the browser the agent is driving.
 *
 * The server runs one Chromium profile per user and streams it as JPEG
 * frames over `/api/browser-stream/ws`; the same socket carries input back
 * (click, drag, scroll, typing, tabs, navigation). The screen starts in
 * watch mode: touches do nothing until the user takes over, which hands
 * control from the agent to the user (`/browser/sessions/{id}/handoff`)
 * so the two never fight over the page. Handing back resumes the agent.
 * Leaving the screen only drops the socket — the browser and its logins
 * stay alive on the server for the next visit or the agent's next step.
 */
export function BrowserScreen() {
  const tokens = useTokens();
  const { t: strings } = useI18n();
  const router = useRouter();
  const tabBarFootprint = useTabBarFootprint();
  const { baseUrl, token, httpClient } = useAuth();
  const api = useMemo(() => new BrowserApi(httpClient), [httpClient]);

  const [phase, setPhase] = useState<Phase>(baseUrl && token ? 'checking' : 'failed');
  const [frame, setFrame] = useState<string | null>(null);
  const [tabs, setTabs] = useState<BrowserTab[]>([]);
  const [session, setSession] = useState<BrowserSessionInfo | null>(null);
  const [addressEdit, setAddressEdit] = useState<string | null>(null);
  const [addressFocused, setAddressFocused] = useState(false);
  const [typed, setTyped] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [reconnecting, setReconnecting] = useState(false);
  const [box, setBox] = useState({ width: 0, height: 0 });

  const socketRef = useRef<WebSocket | null>(null);
  const reconnectsRef = useRef(0);
  const driving = session?.controlOwner === 'user';
  const drivingRef = useRef(false);
  const boxRef = useRef(box);
  useEffect(() => {
    drivingRef.current = driving;
    boxRef.current = box;
  }, [driving, box]);

  const send = useCallback((event: BrowserInputEvent) => {
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(event));
    }
  }, []);

  useEffect(() => {
    if (!baseUrl || !token) {
      return;
    }
    let cancelled = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    void (async () => {
      try {
        const env = await api.envStatus();
        if (cancelled) {
          return;
        }
        if (!env.browsers_ok && !env.harness_browser) {
          setPhase('unavailable');
          return;
        }
      } catch {
        // An older server without the endpoint still gets a socket attempt;
        // its error frame (or a refused upgrade) decides the phase.
      }
      if (cancelled) {
        return;
      }
      setPhase('connecting');
      const socket = new WebSocket(browserStreamUrl(baseUrl, token, VIEWPORT));
      socketRef.current = socket;
      socket.onopen = () => {
        socket.send(
          JSON.stringify({
            type: 'start',
            url: '',
            width: VIEWPORT.width,
            height: VIEWPORT.height,
            reuse_session: true,
          }),
        );
      };
      socket.onmessage = event => {
        if (typeof event.data !== 'string') {
          return;
        }
        const message = parseBrowserStreamMessage(event.data);
        if (!message) {
          return;
        }
        if (message.kind === 'frame') {
          setFrame(message.data);
          setReconnecting(false);
          reconnectsRef.current = 0;
          setPhase(current => (current === 'live' ? current : 'live'));
        } else if (message.kind === 'tabs') {
          setTabs(message.tabs);
        } else if (message.kind === 'session') {
          setSession(message.session);
        } else if (message.kind === 'error') {
          setPhase('failed');
        }
      };
      socket.onerror = () => {
        if (!cancelled) {
          setPhase(current => (current === 'live' ? current : 'failed'));
        }
      };
      socket.onclose = () => {
        if (cancelled) {
          return;
        }
        // A dropped socket (radio switch, server restart) retries quietly a
        // few times before the screen admits failure; the frame on screen
        // stays up meanwhile so the page never blanks.
        reconnectsRef.current += 1;
        if (reconnectsRef.current > 5) {
          setReconnecting(false);
          setPhase('failed');
          return;
        }
        setReconnecting(true);
        reconnectTimer = setTimeout(() => {
          if (!cancelled) {
            setAttempt(value => value + 1);
          }
        }, 2000);
      };
    })();
    return () => {
      cancelled = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
      }
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [api, attempt, baseUrl, token]);

  const activeUrl = tabs.find(tab => tab.active)?.url ?? session?.currentUrl ?? '';
  const address = addressFocused && addressEdit !== null ? addressEdit : activeUrl;

  const toggleControl = async () => {
    if (!session?.sessionId) {
      return;
    }
    haptics.impact('light');
    try {
      const result = await api.handoff(session.sessionId, driving ? 'agent' : 'user');
      setSession(current =>
        current ? { ...current, controlOwner: result.session.control_owner } : current,
      );
    } catch {
      // The next session_update (1s cadence) reconciles the owner either way.
    }
  };

  const goAddress = () => {
    const url = normalizeBrowserUrl(address);
    if (url) {
      send({ type: 'navigate', url });
    }
  };

  const sendTyped = () => {
    if (typed) {
      send({ type: 'type', text: typed });
      setTyped('');
    }
  };

  // Touch → remote mouse. A tap is a click; a drag presses, moves (throttled
  // to the frame cadence) and releases, which covers text selection and
  // slider drags. Scrolling gets its own buttons — a one-finger drag on a
  // remote page must stay a drag, not a guess.
  const gesture = useRef({ startX: 0, startY: 0, lastSent: 0, dragging: false });
  const touchPoint = (locationX: number, locationY: number) =>
    frameTouchToViewport({ x: locationX, y: locationY }, boxRef.current, VIEWPORT);
  const onTouchStart = (event: { nativeEvent: { locationX: number; locationY: number } }) => {
    if (!drivingRef.current) {
      return;
    }
    gesture.current = {
      startX: event.nativeEvent.locationX,
      startY: event.nativeEvent.locationY,
      lastSent: 0,
      dragging: false,
    };
    const point = touchPoint(event.nativeEvent.locationX, event.nativeEvent.locationY);
    if (point) {
      send({ type: 'mousedown', ...point, button: 'left', buttons: 1 });
    }
  };
  const onTouchMove = (event: {
    nativeEvent: { locationX: number; locationY: number; timestamp: number };
  }) => {
    if (!drivingRef.current) {
      return;
    }
    const dx = event.nativeEvent.locationX - gesture.current.startX;
    const dy = event.nativeEvent.locationY - gesture.current.startY;
    if (Math.hypot(dx, dy) > 8) {
      gesture.current.dragging = true;
    }
    const now = event.nativeEvent.timestamp;
    if (!gesture.current.dragging || now - gesture.current.lastSent < 50) {
      return;
    }
    gesture.current.lastSent = now;
    const point = touchPoint(event.nativeEvent.locationX, event.nativeEvent.locationY);
    if (point) {
      send({ type: 'mousemove', ...point, button: 'left', buttons: 1 });
    }
  };
  const onTouchEnd = (event: { nativeEvent: { locationX: number; locationY: number } }) => {
    if (!drivingRef.current) {
      return;
    }
    const point = touchPoint(event.nativeEvent.locationX, event.nativeEvent.locationY);
    if (point) {
      send({ type: 'mouseup', ...point, button: 'left', buttons: 0 });
    }
  };

  const onFrameLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setBox({ width, height });
  };

  return (
    <View style={[styles.screen, { backgroundColor: tokens.bg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader
          title={strings.browser.title}
          subtitle={
            reconnecting
              ? strings.browser.reconnecting
              : phase === 'live'
                ? driving
                  ? strings.browser.youDriving
                  : strings.browser.agentDriving
                : undefined
          }
          onBack={() => router.back()}
        />
        {phase === 'unavailable' || phase === 'failed' ? (
          <View style={styles.center}>
            <Text style={[styles.centerTitle, { color: tokens.textPrimary }]}>
              {phase === 'unavailable' ? strings.browser.unavailable : strings.browser.failed}
            </Text>
            {phase === 'unavailable' ? (
              <Text style={[styles.centerHint, { color: tokens.textSecondary }]}>
                {strings.browser.unavailableHint}
              </Text>
            ) : null}
            <Pressable
              accessibilityRole="button"
              testID="browser-retry"
              onPress={() => setAttempt(value => value + 1)}
              style={[styles.primaryButton, { backgroundColor: tokens.accent }]}
            >
              <Text style={[styles.primaryLabel, { color: tokens.textInverse }]}>
                {strings.browser.retry}
              </Text>
            </Pressable>
          </View>
        ) : (
          <>
            <View style={styles.toolbar}>
              <BrowserIconButton
                label={strings.browser.back}
                disabled={!driving}
                testID="browser-back"
                onPress={() => send({ type: 'goback' })}
              >
                <ArrowLeft size={20} color={tokens.textPrimary} strokeWidth={2} />
              </BrowserIconButton>
              <BrowserIconButton
                label={strings.browser.forward}
                disabled={!driving}
                testID="browser-forward"
                onPress={() => send({ type: 'goforward' })}
              >
                <ArrowRight size={20} color={tokens.textPrimary} strokeWidth={2} />
              </BrowserIconButton>
              <BrowserIconButton
                label={strings.browser.reload}
                disabled={!driving}
                testID="browser-reload"
                onPress={() => send({ type: 'reload' })}
              >
                <RotateCw size={20} color={tokens.textPrimary} strokeWidth={2} />
              </BrowserIconButton>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={strings.browser.openExternal}
                disabled={!activeUrl}
                testID="browser-external"
                onPress={() => openAppPage(activeUrl)}
                style={[styles.iconButton, { opacity: activeUrl ? 1 : 0.35 }]}
              >
                <ExternalLink size={20} color={tokens.textPrimary} strokeWidth={2} />
              </Pressable>
              <TextInput
                value={address}
                editable={driving}
                onChangeText={setAddressEdit}
                onFocus={() => {
                  setAddressEdit(activeUrl);
                  setAddressFocused(true);
                }}
                onBlur={() => setAddressFocused(false)}
                onSubmitEditing={goAddress}
                placeholder={strings.browser.addressPlaceholder}
                placeholderTextColor={tokens.textTertiary}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                returnKeyType="go"
                testID="browser-address"
                style={[
                  styles.address,
                  { backgroundColor: tokens.surface, color: tokens.textPrimary },
                ]}
              />
              <Pressable
                accessibilityRole="button"
                testID="browser-takeover"
                onPress={() => void toggleControl()}
                style={[
                  styles.primaryButton,
                  { backgroundColor: driving ? tokens.surface : tokens.accent },
                ]}
              >
                {driving ? (
                  <Undo2 size={16} color={tokens.textPrimary} strokeWidth={2} />
                ) : (
                  <Hand size={16} color={tokens.textInverse} strokeWidth={2} />
                )}
                <Text
                  style={[
                    styles.primaryLabel,
                    { color: driving ? tokens.textPrimary : tokens.textInverse },
                  ]}
                >
                  {driving ? strings.browser.handBack : strings.browser.takeOver}
                </Text>
              </Pressable>
            </View>
            {tabs.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.tabStrip}
                contentContainerStyle={styles.tabStripContent}
              >
                {tabs.map(tab => (
                  <Pressable
                    key={tab.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: tab.active }}
                    disabled={!driving}
                    onPress={() => send({ type: 'tab_switch', tab_id: tab.id })}
                    style={[
                      styles.tab,
                      {
                        backgroundColor: tab.active ? tokens.accentSoft : tokens.surface,
                      },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[styles.tabLabel, { color: tokens.textPrimary }]}
                    >
                      {tab.title || tab.url || strings.browser.title}
                    </Text>
                    {driving ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={strings.browser.closeTab}
                        hitSlop={8}
                        onPress={() => send({ type: 'tab_close', tab_id: tab.id })}
                      >
                        <X size={14} color={tokens.textSecondary} strokeWidth={2} />
                      </Pressable>
                    ) : null}
                  </Pressable>
                ))}
                {driving ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={strings.browser.newTab}
                    testID="browser-new-tab"
                    onPress={() => send({ type: 'tab_new' })}
                    style={[styles.tab, { backgroundColor: tokens.surface }]}
                  >
                    <Plus size={16} color={tokens.textPrimary} strokeWidth={2} />
                  </Pressable>
                ) : null}
              </ScrollView>
            ) : null}
            <View
              style={[styles.frameBox, { backgroundColor: tokens.surface }]}
              onLayout={onFrameLayout}
              onTouchStart={onTouchStart}
              onTouchMove={onTouchMove}
              onTouchEnd={onTouchEnd}
              onTouchCancel={onTouchEnd}
            >
              {frame ? (
                <Image
                  source={{ uri: `data:image/jpeg;base64,${frame}` }}
                  style={styles.frame}
                  resizeMode="contain"
                  accessibilityLabel={activeUrl || strings.browser.title}
                />
              ) : (
                <View style={styles.center}>
                  <ActivityIndicator color={tokens.accent} />
                  <Text style={[styles.centerHint, { color: tokens.textSecondary }]}>
                    {phase === 'checking'
                      ? strings.browser.connecting
                      : strings.browser.waitingFrame}
                  </Text>
                </View>
              )}
              {driving && frame ? (
                <View style={styles.scrollButtons}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={strings.browser.back}
                    testID="browser-scroll-up"
                    onPress={() =>
                      send({
                        type: 'scroll',
                        x: VIEWPORT.width / 2,
                        y: VIEWPORT.height / 2,
                        deltaX: 0,
                        deltaY: -600,
                      })
                    }
                    style={[styles.scrollButton, { backgroundColor: tokens.surface }]}
                  >
                    <ChevronUp size={20} color={tokens.textPrimary} strokeWidth={2} />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={strings.browser.forward}
                    testID="browser-scroll-down"
                    onPress={() =>
                      send({
                        type: 'scroll',
                        x: VIEWPORT.width / 2,
                        y: VIEWPORT.height / 2,
                        deltaX: 0,
                        deltaY: 600,
                      })
                    }
                    style={[styles.scrollButton, { backgroundColor: tokens.surface }]}
                  >
                    <ChevronDown size={20} color={tokens.textPrimary} strokeWidth={2} />
                  </Pressable>
                </View>
              ) : null}
            </View>
            {driving ? (
              <View style={[styles.typeRow, { paddingBottom: tabBarFootprint }]}>
                <TextInput
                  value={typed}
                  onChangeText={setTyped}
                  onSubmitEditing={sendTyped}
                  placeholder={strings.browser.typePlaceholder}
                  placeholderTextColor={tokens.textTertiary}
                  autoCapitalize="none"
                  autoCorrect={false}
                  returnKeyType="send"
                  testID="browser-type"
                  style={[
                    styles.address,
                    { backgroundColor: tokens.surface, color: tokens.textPrimary },
                  ]}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={strings.browser.backspace}
                  testID="browser-backspace"
                  onPress={() => send({ type: 'keydown', key: 'Backspace' })}
                  style={styles.iconButton}
                >
                  <Delete size={20} color={tokens.textPrimary} strokeWidth={2} />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={strings.browser.enter}
                  testID="browser-enter"
                  onPress={() => {
                    sendTyped();
                    send({ type: 'keydown', key: 'Enter' });
                  }}
                  style={styles.iconButton}
                >
                  <CornerDownLeft size={20} color={tokens.textPrimary} strokeWidth={2} />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  testID="browser-send-text"
                  onPress={sendTyped}
                  style={[styles.primaryButton, { backgroundColor: tokens.accent }]}
                >
                  <Text style={[styles.primaryLabel, { color: tokens.textInverse }]}>
                    {strings.browser.sendText}
                  </Text>
                </Pressable>
              </View>
            ) : (
              <Text
                style={[
                  styles.viewOnlyHint,
                  { color: tokens.textSecondary, paddingBottom: tabBarFootprint },
                ]}
              >
                {strings.browser.viewOnlyHint}
              </Text>
            )}
          </>
        )}
      </SafeAreaView>
    </View>
  );
}

function BrowserIconButton({
  label,
  disabled,
  testID,
  onPress,
  children,
}: {
  label: string;
  disabled: boolean;
  testID: string;
  onPress: () => void;
  children: React.ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      testID={testID}
      onPress={onPress}
      style={[styles.iconButton, { opacity: disabled ? 0.35 : 1 }]}
    >
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safe: { flex: 1 },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingHorizontal: layout.screenMargin,
  },
  centerTitle: { ...typeScale.title3, textAlign: 'center' },
  centerHint: { ...typeScale.subheadline, textAlign: 'center' },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: layout.screenMargin,
    paddingVertical: 6,
  },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  address: {
    flex: 1,
    height: 44,
    borderRadius: radius.field,
    paddingHorizontal: 12,
    ...typeScale.subheadline,
  },
  primaryButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: radius.field,
    paddingHorizontal: 14,
  },
  primaryLabel: { ...typeScale.subheadline, fontWeight: '600' },
  tabStrip: { flexGrow: 0 },
  tabStripContent: {
    gap: 8,
    paddingHorizontal: layout.screenMargin,
    paddingVertical: 4,
  },
  tab: {
    minHeight: 36,
    maxWidth: 220,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: radius.field,
    paddingHorizontal: 12,
  },
  tabLabel: { ...typeScale.footnote, flexShrink: 1 },
  frameBox: {
    flex: 1,
    marginHorizontal: layout.screenMargin,
    borderRadius: radius.card,
    overflow: 'hidden',
  },
  frame: { flex: 1 },
  scrollButtons: {
    position: 'absolute',
    right: 10,
    bottom: 10,
    gap: 8,
  },
  scrollButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  typeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: layout.screenMargin,
    paddingTop: 8,
  },
  viewOnlyHint: {
    ...typeScale.footnote,
    textAlign: 'center',
    paddingHorizontal: layout.screenMargin,
    paddingTop: 8,
  },
});
