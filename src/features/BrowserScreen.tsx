import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Animated,
  Easing,
  Image,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import {
  ArrowLeft,
  ArrowRight,
  CornerDownLeft,
  Delete,
  Hand,
  Lock,
  Maximize2,
  Minimize2,
  Plus,
  ExternalLink,
  RotateCw,
  Undo2,
  X,
} from 'lucide-react-native';

import { BrowserApi, browserStreamUrl } from '@/core/api/browser';
import {
  clampZoom,
  IDENTITY_ZOOM,
  normalizeBrowserUrl,
  parseBrowserStreamMessage,
  reconnectDelayMs,
  tapInputEvents,
  typingDiff,
  viewportForBox,
  zoomedTouchToViewport,
  type BrowserInputEvent,
  type BrowserSessionInfo,
  type BrowserTab,
  type FrameZoom,
} from '@/core/browser/browser-session';
import { useAuth } from '@/features/auth';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import { openAppPage } from '@/platform/linking';
import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { useTabBarFootprint } from '@/platform/tab-bar';
import { layout, radius, typeScale, useTokens } from '@/theme';

type GestureMode = 'idle' | 'pending' | 'scroll' | 'drag' | 'pinch' | 'pan';

type Phase = 'checking' | 'unavailable' | 'connecting' | 'live' | 'failed';

/**
 * Last frame seen, kept across visits so reopening the browser paints the
 * page instantly (with a connecting badge) instead of a blank spinner —
 * the same stale-while-revalidate feel as the rest of the app.
 */
let lastFrameCache: string | null = null;

interface FrameHandle {
  push: (data: string) => void;
}

/**
 * Double-buffered frame: the new JPEG fades in over the previous one, so
 * the ~12fps screencast reads as motion instead of flicker. Owns its state
 * so frame arrivals never re-render the chrome around it.
 */
const FrameView = forwardRef<FrameHandle, { label: string; zoom: FrameZoom }>(function FrameView(
  { label, zoom },
  ref,
) {
  const [layers, setLayers] = useState<{ back: string | null; front: string | null }>({
    back: null,
    front: lastFrameCache,
  });
  const [fade] = useState(() => new Animated.Value(1));
  useImperativeHandle(ref, () => ({
    push: (data: string) => {
      lastFrameCache = data;
      setLayers(current => ({ back: current.front, front: data }));
      fade.setValue(0.35);
      Animated.timing(fade, {
        toValue: 1,
        duration: 90,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }).start();
    },
  }));
  const transform = [{ translateX: zoom.tx }, { translateY: zoom.ty }, { scale: zoom.scale }];
  return (
    <View style={styles.frameLayers} pointerEvents="none">
      {layers.back ? (
        <Image
          source={{ uri: `data:image/jpeg;base64,${layers.back}` }}
          style={[styles.frame, { transform }]}
          resizeMode="contain"
        />
      ) : null}
      {layers.front ? (
        <Animated.Image
          source={{ uri: `data:image/jpeg;base64,${layers.front}` }}
          style={[styles.frame, { transform, opacity: fade }]}
          resizeMode="contain"
          accessibilityLabel={label}
        />
      ) : null}
    </View>
  );
});

/**
 * Watch — and take over — the browser the agent is driving.
 *
 * The server runs one Chromium profile per user and streams it as JPEG
 * frames over `/api/browser-stream/ws`; the same socket carries input back.
 * The remote viewport is fitted to the phone's frame box (portrait pages on
 * a portrait phone, no letterbox), touches behave like a native browser —
 * tap clicks, swipe scrolls, long-press drags, pinch zooms, double-tap
 * toggles zoom — and typing streams to the page keystroke by keystroke.
 * Watch mode is read-only until takeover hands control from the agent to
 * the user (`/browser/sessions/{id}/handoff`); handing back resumes it.
 * Leaving only drops the socket: the browser and its logins stay alive.
 */
export function BrowserScreen() {
  const tokens = useTokens();
  const { t: strings } = useI18n();
  const router = useRouter();
  const tabBarFootprint = useTabBarFootprint();
  const { baseUrl, token, httpClient } = useAuth();
  const api = useMemo(() => new BrowserApi(httpClient), [httpClient]);

  const [phase, setPhase] = useState<Phase>(baseUrl && token ? 'checking' : 'failed');
  const [hasFrame, setHasFrame] = useState(lastFrameCache !== null);
  const [tabs, setTabs] = useState<BrowserTab[]>([]);
  const [session, setSession] = useState<BrowserSessionInfo | null>(null);
  const [addressEdit, setAddressEdit] = useState<string | null>(null);
  const [addressFocused, setAddressFocused] = useState(false);
  const [typed, setTyped] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [reconnecting, setReconnecting] = useState(false);
  const [loadingPage, setLoadingPage] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [zoom, setZoom] = useState<FrameZoom>(IDENTITY_ZOOM);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [box, setBox] = useState({ width: 0, height: 0 });

  const socketRef = useRef<WebSocket | null>(null);
  const frameRef = useRef<FrameHandle>(null);
  const reconnectsRef = useRef(0);
  const driving = session?.controlOwner === 'user';
  const drivingRef = useRef(false);
  const boxRef = useRef(box);
  const zoomRef = useRef(zoom);
  const viewportRef = useRef(viewportForBox(box));
  const loadingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    drivingRef.current = driving;
    boxRef.current = box;
    zoomRef.current = zoom;
  }, [driving, box, zoom]);

  const send = useCallback((event: BrowserInputEvent) => {
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(event));
    }
  }, []);

  const markLoading = useCallback(() => {
    setLoadingPage(true);
    if (loadingTimerRef.current) {
      clearTimeout(loadingTimerRef.current);
    }
    // Frames keep arriving while a page loads; the bar clears on the first
    // settled frame burst or after a ceiling, whichever comes first.
    loadingTimerRef.current = setTimeout(() => setLoadingPage(false), 6000);
  }, []);

  useEffect(() => {
    const show = Keyboard.addListener('keyboardWillShow', event =>
      setKeyboardHeight(event.endCoordinates.height),
    );
    const hide = Keyboard.addListener('keyboardWillHide', () => setKeyboardHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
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
        // Older server without the endpoint: the socket decides.
      }
      if (cancelled) {
        return;
      }
      setPhase(current => (current === 'live' ? current : 'connecting'));
      const viewport = viewportRef.current;
      const socket = new WebSocket(browserStreamUrl(baseUrl, token, viewport));
      socketRef.current = socket;
      socket.onopen = () => {
        socket.send(
          JSON.stringify({
            type: 'start',
            url: '',
            width: viewport.width,
            height: viewport.height,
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
          frameRef.current?.push(message.data);
          setHasFrame(true);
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
        reconnectsRef.current += 1;
        if (reconnectsRef.current > 8) {
          setReconnecting(false);
          setPhase('failed');
          return;
        }
        setReconnecting(true);
        reconnectTimer = setTimeout(
          () => {
            if (!cancelled) {
              setAttempt(value => value + 1);
            }
          },
          reconnectDelayMs(reconnectsRef.current - 1),
        );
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
  const secure = activeUrl.startsWith('https://');

  // The page is done loading when its URL settles after a navigation.
  const lastUrlRef = useRef('');
  useEffect(() => {
    if (activeUrl && activeUrl !== lastUrlRef.current) {
      lastUrlRef.current = activeUrl;
      const timer = setTimeout(() => setLoadingPage(false), 900);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [activeUrl]);

  const toggleControl = async () => {
    if (!session?.sessionId) {
      return;
    }
    haptics.impact('medium');
    try {
      const result = await api.handoff(session.sessionId, driving ? 'agent' : 'user');
      setSession(current =>
        current ? { ...current, controlOwner: result.session.control_owner } : current,
      );
    } catch {
      // The next session_update reconciles the owner either way.
    }
  };

  const goAddress = () => {
    const url = normalizeBrowserUrl(address);
    if (url) {
      markLoading();
      send({ type: 'navigate', url });
      Keyboard.dismiss();
    }
  };

  /** Live typing: every keystroke (and IME commit) reaches the page. */
  const onTypedChange = (next: string) => {
    const diff = typingDiff(typed, next);
    for (let index = 0; index < diff.backspaces; index += 1) {
      send({ type: 'keydown', key: 'Backspace' });
    }
    if (diff.text) {
      send({ type: 'type', text: diff.text });
    }
    setTyped(next);
  };

  const pressEnter = () => {
    send({ type: 'keydown', key: 'Enter' });
    setTyped('');
  };

  // ---- Touch: native-browser gestures over the remote page ----
  const gesture = useRef<{
    mode: GestureMode;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    startTime: number;
    lastSent: number;
    pinchDistance: number;
    pinchZoom: FrameZoom;
    lastTapTime: number;
    lastTapX: number;
    lastTapY: number;
    longPressTimer: ReturnType<typeof setTimeout> | null;
    pendingDx: number;
    pendingDy: number;
  }>({
    mode: 'idle',
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    startTime: 0,
    lastSent: 0,
    pinchDistance: 0,
    pinchZoom: IDENTITY_ZOOM,
    lastTapTime: 0,
    lastTapX: 0,
    lastTapY: 0,
    longPressTimer: null,
    pendingDx: 0,
    pendingDy: 0,
  });

  const touchPoint = (x: number, y: number) =>
    zoomedTouchToViewport({ x, y }, boxRef.current, viewportRef.current, zoomRef.current);

  const clearLongPress = () => {
    if (gesture.current.longPressTimer) {
      clearTimeout(gesture.current.longPressTimer);
      gesture.current.longPressTimer = null;
    }
  };

  const onTouchStart = (event: GestureResponderEvent) => {
    const touches = event.nativeEvent.touches;
    if (touches.length === 2) {
      clearLongPress();
      const [a, b] = touches;
      gesture.current.mode = 'pinch';
      gesture.current.pinchDistance = Math.hypot(
        a.locationX - b.locationX,
        a.locationY - b.locationY,
      );
      gesture.current.pinchZoom = zoomRef.current;
      gesture.current.lastX = (a.locationX + b.locationX) / 2;
      gesture.current.lastY = (a.locationY + b.locationY) / 2;
      return;
    }
    const { locationX, locationY } = event.nativeEvent;
    const timestamp = Date.now();
    gesture.current.mode = 'pending';
    gesture.current.startX = locationX;
    gesture.current.startY = locationY;
    gesture.current.lastX = locationX;
    gesture.current.lastY = locationY;
    gesture.current.startTime = timestamp;
    clearLongPress();
    if (drivingRef.current && zoomRef.current.scale <= 1) {
      // Hold still → drag (text selection, sliders); move early → scroll.
      gesture.current.longPressTimer = setTimeout(() => {
        if (gesture.current.mode !== 'pending') {
          return;
        }
        gesture.current.mode = 'drag';
        haptics.impact('light');
        const point = touchPoint(gesture.current.startX, gesture.current.startY);
        if (point) {
          send({ type: 'mousedown', ...point, button: 'left', buttons: 1 });
        }
      }, 320);
    }
  };

  const onTouchMove = (event: GestureResponderEvent) => {
    const touches = event.nativeEvent.touches;
    const g = gesture.current;
    if (g.mode === 'pinch' && touches.length === 2) {
      const [a, b] = touches;
      const distance = Math.hypot(a.locationX - b.locationX, a.locationY - b.locationY);
      const centreX = (a.locationX + b.locationX) / 2;
      const centreY = (a.locationY + b.locationY) / 2;
      if (g.pinchDistance > 0) {
        setZoom(
          clampZoom(
            {
              scale: g.pinchZoom.scale * (distance / g.pinchDistance),
              tx: g.pinchZoom.tx + (centreX - g.lastX),
              ty: g.pinchZoom.ty + (centreY - g.lastY),
            },
            boxRef.current,
          ),
        );
      }
      return;
    }
    const { locationX, locationY } = event.nativeEvent;
    const timestamp = Date.now();
    const dx = locationX - g.lastX;
    const dy = locationY - g.lastY;
    if (g.mode === 'pending') {
      if (Math.hypot(locationX - g.startX, locationY - g.startY) < 10) {
        return;
      }
      clearLongPress();
      g.mode = zoomRef.current.scale > 1 ? 'pan' : 'scroll';
    }
    if (g.mode === 'pan') {
      setZoom(current =>
        clampZoom({ ...current, tx: current.tx + dx, ty: current.ty + dy }, boxRef.current),
      );
    } else if (g.mode === 'scroll' && drivingRef.current) {
      g.pendingDx += dx;
      g.pendingDy += dy;
      if (timestamp - g.lastSent >= 40) {
        g.lastSent = timestamp;
        const point = touchPoint(locationX, locationY);
        if (point) {
          const scale = viewportRef.current.width / Math.max(1, boxRef.current.width);
          send({
            type: 'scroll',
            ...point,
            deltaX: Math.round(-g.pendingDx * scale),
            deltaY: Math.round(-g.pendingDy * scale),
          });
          g.pendingDx = 0;
          g.pendingDy = 0;
        }
      }
    } else if (g.mode === 'drag' && drivingRef.current) {
      if (timestamp - g.lastSent >= 40) {
        g.lastSent = timestamp;
        const point = touchPoint(locationX, locationY);
        if (point) {
          send({ type: 'mousemove', ...point, button: 'left', buttons: 1 });
        }
      }
    }
    g.lastX = locationX;
    g.lastY = locationY;
  };

  const onTouchEnd = (event: GestureResponderEvent) => {
    const g = gesture.current;
    clearLongPress();
    const { locationX, locationY } = event.nativeEvent;
    const timestamp = Date.now();
    if (g.mode === 'drag' && drivingRef.current) {
      const point = touchPoint(locationX, locationY);
      if (point) {
        send({ type: 'mouseup', ...point, button: 'left', buttons: 0 });
      }
    } else if (g.mode === 'pending' && timestamp - g.startTime < 350) {
      const isDoubleTap =
        timestamp - g.lastTapTime < 320 &&
        Math.hypot(locationX - g.lastTapX, locationY - g.lastTapY) < 48;
      g.lastTapTime = timestamp;
      g.lastTapX = locationX;
      g.lastTapY = locationY;
      if (isDoubleTap) {
        haptics.impact('light');
        setZoom(current =>
          current.scale > 1
            ? IDENTITY_ZOOM
            : clampZoom(
                {
                  scale: 2.2,
                  tx: (boxRef.current.width / 2 - locationX) * 1.2,
                  ty: (boxRef.current.height / 2 - locationY) * 1.2,
                },
                boxRef.current,
              ),
        );
      } else if (!drivingRef.current) {
        // Watching: a tap summons (or dismisses) the chrome, like a video.
        setFullscreen(current => !current);
      } else {
        const point = touchPoint(locationX, locationY);
        if (point) {
          for (const input of tapInputEvents(point)) {
            send(input);
          }
        }
      }
    }
    if (event.nativeEvent.touches.length === 0) {
      g.mode = 'idle';
    }
  };

  const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onFrameLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (
      Math.abs(width - boxRef.current.width) < 2 &&
      Math.abs(height - boxRef.current.height) < 2
    ) {
      return;
    }
    setBox({ width, height });
    const viewport = viewportForBox({ width, height });
    const previous = viewportRef.current;
    if (
      Math.abs(viewport.width - previous.width) > 24 ||
      Math.abs(viewport.height - previous.height) > 24
    ) {
      viewportRef.current = viewport;
      if (resizeTimerRef.current) {
        clearTimeout(resizeTimerRef.current);
      }
      resizeTimerRef.current = setTimeout(() => send({ type: 'resize', ...viewport }), 250);
    }
  };

  const navButton = (
    label: string,
    testID: string,
    event: BrowserInputEvent,
    icon: React.ReactNode,
  ) => (
    <BrowserIconButton
      label={label}
      disabled={!driving}
      testID={testID}
      onPress={() => {
        markLoading();
        send(event);
      }}
    >
      {icon}
    </BrowserIconButton>
  );

  const statusPill = (
    <View
      style={[
        styles.statusPill,
        { backgroundColor: driving ? tokens.successSoft : tokens.accentSoft },
      ]}
    >
      <View
        style={[styles.statusDot, { backgroundColor: driving ? tokens.success : tokens.accent }]}
      />
      <Text style={[styles.statusLabel, { color: tokens.textPrimary }]}>
        {reconnecting
          ? strings.browser.reconnecting
          : driving
            ? strings.browser.youDriving
            : strings.browser.agentDriving}
      </Text>
    </View>
  );

  const takeoverButton = (
    <Pressable
      accessibilityRole="button"
      testID="browser-takeover"
      onPress={() => void toggleControl()}
      style={[styles.primaryButton, { backgroundColor: driving ? tokens.surface : tokens.accent }]}
    >
      {driving ? (
        <Undo2 size={16} color={tokens.textPrimary} strokeWidth={2} />
      ) : (
        <Hand size={16} color={tokens.textInverse} strokeWidth={2} />
      )}
      <Text
        style={[styles.primaryLabel, { color: driving ? tokens.textPrimary : tokens.textInverse }]}
      >
        {driving ? strings.browser.handBack : strings.browser.takeOver}
      </Text>
    </Pressable>
  );

  return (
    <View style={[styles.screen, { backgroundColor: tokens.bg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        {!fullscreen ? (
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
        ) : null}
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
              onPress={() => {
                reconnectsRef.current = 0;
                setAttempt(value => value + 1);
              }}
              style={[styles.primaryButton, { backgroundColor: tokens.accent }]}
            >
              <Text style={[styles.primaryLabel, { color: tokens.textInverse }]}>
                {strings.browser.retry}
              </Text>
            </Pressable>
          </View>
        ) : (
          <>
            {!fullscreen ? (
              <>
                <View style={styles.toolbar}>
                  {navButton(
                    strings.browser.back,
                    'browser-back',
                    { type: 'goback' },
                    <ArrowLeft size={20} color={tokens.textPrimary} strokeWidth={2} />,
                  )}
                  {navButton(
                    strings.browser.forward,
                    'browser-forward',
                    { type: 'goforward' },
                    <ArrowRight size={20} color={tokens.textPrimary} strokeWidth={2} />,
                  )}
                  {navButton(
                    strings.browser.reload,
                    'browser-reload',
                    { type: 'reload' },
                    <RotateCw size={20} color={tokens.textPrimary} strokeWidth={2} />,
                  )}
                  <View
                    style={[
                      styles.addressWrap,
                      { backgroundColor: tokens.surface },
                      driving && styles.addressWrapDriving,
                      driving ? { borderColor: tokens.success } : null,
                    ]}
                  >
                    {secure && !addressFocused ? (
                      <Lock
                        size={14}
                        color={tokens.textSecondary}
                        strokeWidth={2}
                        accessibilityLabel={strings.browser.secureConnection}
                      />
                    ) : null}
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
                      selectTextOnFocus
                      testID="browser-address"
                      style={[styles.address, { color: tokens.textPrimary }]}
                    />
                    {addressFocused && address ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={strings.browser.clearAddress}
                        hitSlop={8}
                        onPress={() => setAddressEdit('')}
                      >
                        <X size={16} color={tokens.textSecondary} strokeWidth={2} />
                      </Pressable>
                    ) : null}
                  </View>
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
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={strings.browser.fullscreen}
                    testID="browser-fullscreen"
                    onPress={() => setFullscreen(true)}
                    style={styles.iconButton}
                  >
                    <Maximize2 size={20} color={tokens.textPrimary} strokeWidth={2} />
                  </Pressable>
                </View>
                <View style={styles.controlRow}>
                  {statusPill}
                  {takeoverButton}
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
                        onPress={() => {
                          markLoading();
                          send({ type: 'tab_switch', tab_id: tab.id });
                        }}
                        style={[
                          styles.tab,
                          { backgroundColor: tab.active ? tokens.accentSoft : tokens.surface },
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
                        onPress={() => {
                          markLoading();
                          send({ type: 'tab_new' });
                        }}
                        style={[styles.tab, { backgroundColor: tokens.surface }]}
                      >
                        <Plus size={16} color={tokens.textPrimary} strokeWidth={2} />
                      </Pressable>
                    ) : null}
                  </ScrollView>
                ) : null}
              </>
            ) : null}
            <View
              style={[
                styles.frameBox,
                fullscreen && styles.frameBoxFullscreen,
                { backgroundColor: tokens.surface },
                driving && !fullscreen ? { borderColor: tokens.success, borderWidth: 2 } : null,
              ]}
              onLayout={onFrameLayout}
              onStartShouldSetResponder={() => true}
              onMoveShouldSetResponder={() => true}
              onResponderTerminationRequest={() => false}
              onTouchStart={onTouchStart}
              onTouchMove={onTouchMove}
              onTouchEnd={onTouchEnd}
              onTouchCancel={onTouchEnd}
            >
              <FrameView ref={frameRef} label={activeUrl || strings.browser.title} zoom={zoom} />
              {!hasFrame ? (
                <View style={styles.center}>
                  <Text style={[styles.centerHint, { color: tokens.textSecondary }]}>
                    {phase === 'checking'
                      ? strings.browser.connecting
                      : strings.browser.waitingFrame}
                  </Text>
                </View>
              ) : null}
              {loadingPage ? (
                <LoadingBar color={tokens.accent} label={strings.browser.loadingPage} />
              ) : null}
              {reconnecting ? (
                <View style={[styles.reconnectBanner, { backgroundColor: tokens.surface }]}>
                  <Text style={[styles.statusLabel, { color: tokens.textPrimary }]}>
                    {strings.browser.reconnecting}
                  </Text>
                </View>
              ) : null}
              {fullscreen ? (
                <View style={styles.fullscreenBar}>
                  {statusPill}
                  {takeoverButton}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={strings.browser.exitFullscreen}
                    testID="browser-exit-fullscreen"
                    onPress={() => setFullscreen(false)}
                    style={[styles.floatingButton, { backgroundColor: tokens.surface }]}
                  >
                    <Minimize2 size={20} color={tokens.textPrimary} strokeWidth={2} />
                  </Pressable>
                </View>
              ) : null}
            </View>
            {!fullscreen ? (
              driving ? (
                <View
                  style={[
                    styles.typeRow,
                    { paddingBottom: keyboardHeight > 0 ? 8 : tabBarFootprint },
                    keyboardHeight > 0 ? { marginBottom: keyboardHeight } : null,
                  ]}
                >
                  <TextInput
                    value={typed}
                    onChangeText={onTypedChange}
                    onSubmitEditing={pressEnter}
                    placeholder={strings.browser.typePlaceholder}
                    placeholderTextColor={tokens.textTertiary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="send"
                    testID="browser-type"
                    style={[
                      styles.typeInput,
                      { backgroundColor: tokens.surface, color: tokens.textPrimary },
                    ]}
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={strings.browser.backspace}
                    testID="browser-backspace"
                    onPress={() => {
                      send({ type: 'keydown', key: 'Backspace' });
                      setTyped(current => current.slice(0, -1));
                    }}
                    style={styles.iconButton}
                  >
                    <Delete size={20} color={tokens.textPrimary} strokeWidth={2} />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={strings.browser.enter}
                    testID="browser-enter"
                    onPress={pressEnter}
                    style={styles.iconButton}
                  >
                    <CornerDownLeft size={20} color={tokens.textPrimary} strokeWidth={2} />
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
              )
            ) : null}
          </>
        )}
      </SafeAreaView>
    </View>
  );
}

/** Indeterminate page-load bar pinned to the top of the frame. */
function LoadingBar({ color, label }: { color: string; label: string }) {
  const [progress] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const animation = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: 1100,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: true,
      }),
    );
    animation.start();
    return () => animation.stop();
  }, [progress]);
  return (
    <View style={styles.loadingTrack} accessibilityLabel={label}>
      <Animated.View
        style={[
          styles.loadingFill,
          {
            backgroundColor: color,
            transform: [
              {
                translateX: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [-120, 420],
                }),
              },
            ],
          },
        ]}
      />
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
    gap: 2,
    paddingHorizontal: layout.screenMargin,
    paddingVertical: 6,
  },
  controlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: layout.screenMargin,
    paddingBottom: 6,
  },
  statusPill: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 18,
    paddingHorizontal: 12,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusLabel: { ...typeScale.footnote, fontWeight: '600' },
  iconButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addressWrap: {
    flex: 1,
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: radius.field,
    paddingHorizontal: 12,
  },
  addressWrapDriving: { borderWidth: 1.5 },
  address: {
    flex: 1,
    height: 44,
    ...typeScale.subheadline,
  },
  typeInput: {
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
  frameBoxFullscreen: {
    marginHorizontal: 0,
    borderRadius: 0,
  },
  frameLayers: { ...StyleSheet.absoluteFill },
  frame: { ...StyleSheet.absoluteFill },
  loadingTrack: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 3,
    overflow: 'hidden',
  },
  loadingFill: { width: 120, height: 3, borderRadius: 2 },
  reconnectBanner: {
    position: 'absolute',
    top: 12,
    alignSelf: 'center',
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  fullscreenBar: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  floatingButton: {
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
