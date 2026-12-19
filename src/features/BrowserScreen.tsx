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
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import {
  ChevronLeft,
  ChevronRight,
  CornerDownLeft,
  Delete,
  Hand,
  Lock,
  Maximize2,
  Minimize2,
  Plus,
  Share,
  RotateCw,
  Undo2,
  X,
} from '@/platform/icons';

import { BrowserApi, browserStreamUrl } from '@/core/api/browser';
import {
  clampZoom,
  IDENTITY_ZOOM,
  normalizeBrowserUrl,
  parseBrowserStreamMessage,
  pinchZoomAt,
  scrollInputEvent,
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
  const insets = useSafeAreaInsets();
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
  const [socketOpen, setSocketOpen] = useState(false);
  const [sessionFresh, setSessionFresh] = useState(false);
  const [handoffPending, setHandoffPending] = useState(false);

  const socketRef = useRef<WebSocket | null>(null);
  const frameRef = useRef<FrameHandle>(null);
  const reconnectsRef = useRef(0);
  const driving = session?.controlOwner === 'user';
  // Input is only safe on a live socket whose session state is current:
  // after a reconnect the owner may have changed while we were away.
  const drivingEffective = driving && socketOpen && sessionFresh && !reconnecting;
  const drivingRef = useRef(false);
  const drivingEffectiveRef = useRef(false);
  const boxRef = useRef(box);
  const zoomRef = useRef(zoom);
  const viewportRef = useRef(viewportForBox(box));
  const loadingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    drivingRef.current = driving;
    drivingEffectiveRef.current = drivingEffective;
    boxRef.current = box;
    zoomRef.current = zoom;
  }, [driving, drivingEffective, box, zoom]);

  const mouseDownRef = useRef<{ x: number; y: number } | null>(null);
  const send = useCallback((event: BrowserInputEvent): boolean => {
    const socket = socketRef.current;
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(event));
      if (event.type === 'mousedown') {
        mouseDownRef.current = { x: event.x, y: event.y };
      } else if (event.type === 'mouseup') {
        mouseDownRef.current = null;
      }
      return true;
    }
    return false;
  }, []);
  /** Whoever pressed the remote button releases it, on every exit path. */
  const releaseMouse = useCallback(() => {
    const point = mouseDownRef.current;
    if (point) {
      send({ type: 'mouseup', ...point, button: 'left', buttons: 0 });
      mouseDownRef.current = null;
    }
  }, [send]);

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
    const onShow = (event: { endCoordinates: { height: number } }) =>
      setKeyboardHeight(event.endCoordinates.height);
    const onHide = () => setKeyboardHeight(0);
    const subs = [
      Keyboard.addListener('keyboardWillShow', onShow),
      Keyboard.addListener('keyboardDidShow', onShow),
      Keyboard.addListener('keyboardWillHide', onHide),
      Keyboard.addListener('keyboardDidHide', onHide),
    ];
    return () => subs.forEach(sub => sub.remove());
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
      setSessionFresh(false);
      const viewport = viewportRef.current;
      const socket = new WebSocket(browserStreamUrl(baseUrl, token, viewport));
      socketRef.current = socket;
      socket.onopen = () => {
        if (cancelled || socketRef.current !== socket) {
          return;
        }
        setSocketOpen(true);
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
        if (cancelled || socketRef.current !== socket || typeof event.data !== 'string') {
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
          setPhase(current => (current === 'live' ? current : 'live'));
        } else if (message.kind === 'tabs') {
          setTabs(message.tabs);
        } else if (message.kind === 'session') {
          if (message.session.sessionId) {
            setSession(message.session);
            setSessionFresh(true);
            reconnectsRef.current = 0;
          }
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
        if (cancelled || socketRef.current !== socket) {
          return;
        }
        setSocketOpen(false);
        setSessionFresh(false);
        releaseMouse();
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
      releaseMouse();
      socketRef.current?.close();
      socketRef.current = null;
      setSocketOpen(false);
    };
  }, [api, attempt, baseUrl, token, releaseMouse]);

  useEffect(() => {
    if (!driving) {
      releaseMouse();
    }
  }, [driving, releaseMouse]);

  const activeUrl = tabs.find(tab => tab.active)?.url ?? session?.currentUrl ?? '';
  const address =
    driving && !fullscreen && addressFocused && addressEdit !== null ? addressEdit : activeUrl;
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

  const handoffSeqRef = useRef(0);
  const toggleControl = async () => {
    if (!session?.sessionId || handoffPending) {
      return;
    }
    const sessionId = session.sessionId;
    const seq = ++handoffSeqRef.current;
    setHandoffPending(true);
    haptics.impact('medium');
    try {
      const result = await api.handoff(sessionId, driving ? 'agent' : 'user');
      if (handoffSeqRef.current === seq) {
        setSession(current =>
          current && current.sessionId === sessionId
            ? { ...current, controlOwner: result.session.control_owner }
            : current,
        );
        if (result.session.control_owner === 'user') {
          // Fit the remote viewport to this phone now that we drive.
          send({ type: 'resize', ...viewportRef.current });
        } else {
          releaseMouse();
        }
      }
    } catch {
      // Reconcile from REST instead of waiting for a push that may
      // already have happened.
      try {
        const listed = await api.sessions();
        const mine = listed.sessions.find(entry => entry.session_id === sessionId);
        if (mine && handoffSeqRef.current === seq) {
          setSession(current =>
            current && current.sessionId === sessionId
              ? { ...current, controlOwner: mine.control_owner }
              : current,
          );
        }
      } catch {
        // Still unreachable; the reconnect path re-reads session state.
      }
    } finally {
      if (handoffSeqRef.current === seq) {
        setHandoffPending(false);
      }
    }
  };

  const goAddress = () => {
    const url = normalizeBrowserUrl(address);
    if (url && drivingEffective && send({ type: 'navigate', url })) {
      markLoading();
      setTyped('');
      setZoom(IDENTITY_ZOOM);
      Keyboard.dismiss();
    }
  };

  /** Live typing: every keystroke (and IME commit) reaches the page. */
  const onTypedChange = (next: string) => {
    if (!drivingEffective) {
      return;
    }
    const diff = typingDiff(typed, next);
    for (let index = 0; index < diff.backspaces; index += 1) {
      if (!send({ type: 'keydown', key: 'Backspace' })) {
        return;
      }
    }
    if (diff.text && !send({ type: 'type', text: diff.text })) {
      return;
    }
    setTyped(next);
  };

  const pressEnter = () => {
    if (send({ type: 'keydown', key: 'Enter' })) {
      setTyped('');
    }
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
    pinchStartX: number;
    pinchStartY: number;
    watchTapTimer: ReturnType<typeof setTimeout> | null;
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
    pinchStartX: 0,
    pinchStartY: 0,
    watchTapTimer: null,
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
    if (touches.length >= 2) {
      clearLongPress();
      releaseMouse();
      const [a, b] = touches;
      gesture.current.mode = 'pinch';
      gesture.current.pinchDistance = Math.hypot(
        a.locationX - b.locationX,
        a.locationY - b.locationY,
      );
      gesture.current.pinchZoom = zoomRef.current;
      gesture.current.pinchStartX = (a.locationX + b.locationX) / 2;
      gesture.current.pinchStartY = (a.locationY + b.locationY) / 2;
      gesture.current.lastX = gesture.current.pinchStartX;
      gesture.current.lastY = gesture.current.pinchStartY;
      gesture.current.pendingDx = 0;
      gesture.current.pendingDy = 0;
      gesture.current.lastTapTime = 0;
      return;
    }
    gesture.current.pendingDx = 0;
    gesture.current.pendingDy = 0;
    const { locationX, locationY } = event.nativeEvent;
    const timestamp = Date.now();
    gesture.current.mode = 'pending';
    gesture.current.startX = locationX;
    gesture.current.startY = locationY;
    gesture.current.lastX = locationX;
    gesture.current.lastY = locationY;
    gesture.current.startTime = timestamp;
    clearLongPress();
    if (drivingEffectiveRef.current && zoomRef.current.scale <= 1) {
      // Hold still → drag (text selection, sliders); move early → scroll.
      gesture.current.longPressTimer = setTimeout(() => {
        if (gesture.current.mode !== 'pending' || !drivingEffectiveRef.current) {
          return;
        }
        gesture.current.mode = 'drag';
        haptics.impact('light');
        const point = touchPoint(gesture.current.lastX, gesture.current.lastY);
        if (point) {
          send({ type: 'mousedown', ...point, button: 'left', buttons: 1 });
        }
      }, 320);
    }
  };

  const onTouchMove = (event: GestureResponderEvent) => {
    const touches = event.nativeEvent.touches;
    const g = gesture.current;
    if (g.mode === 'pinch') {
      if (touches.length < 2) {
        // One finger left: hand over to pan from where it is.
        g.mode = zoomRef.current.scale > 1 ? 'pan' : 'idle';
        g.lastX = event.nativeEvent.locationX;
        g.lastY = event.nativeEvent.locationY;
        return;
      }
      const [a, b] = touches;
      const distance = Math.hypot(a.locationX - b.locationX, a.locationY - b.locationY);
      const centreX = (a.locationX + b.locationX) / 2;
      const centreY = (a.locationY + b.locationY) / 2;
      if (g.pinchDistance > 0) {
        const next = pinchZoomAt(
          g.pinchZoom,
          { x: g.pinchStartX, y: g.pinchStartY },
          { x: centreX, y: centreY },
          distance / g.pinchDistance,
          boxRef.current,
        );
        zoomRef.current = next;
        setZoom(next);
      }
      return;
    }
    const { locationX, locationY } = event.nativeEvent;
    const timestamp = Date.now();
    const dx = locationX - g.lastX;
    const dy = locationY - g.lastY;
    if (g.mode === 'pending') {
      if (Math.hypot(locationX - g.startX, locationY - g.startY) < 10) {
        g.lastX = locationX;
        g.lastY = locationY;
        return;
      }
      clearLongPress();
      g.lastTapTime = 0;
      g.mode = zoomRef.current.scale > 1 ? 'pan' : 'scroll';
    }
    if (g.mode === 'pan') {
      setZoom(current =>
        clampZoom({ ...current, tx: current.tx + dx, ty: current.ty + dy }, boxRef.current),
      );
    } else if (g.mode === 'scroll' && drivingEffectiveRef.current) {
      g.pendingDx += dx;
      g.pendingDy += dy;
      if (timestamp - g.lastSent >= 40) {
        const point = touchPoint(locationX, locationY);
        const event2 = point
          ? scrollInputEvent(
              point,
              { dx: g.pendingDx, dy: g.pendingDy },
              boxRef.current,
              viewportRef.current,
            )
          : null;
        if (event2 && send(event2)) {
          g.lastSent = timestamp;
          g.pendingDx = 0;
          g.pendingDy = 0;
        }
      }
    } else if (g.mode === 'drag' && drivingEffectiveRef.current) {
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

  const onTouchEnd = (event: GestureResponderEvent, cancelled = false) => {
    const g = gesture.current;
    clearLongPress();
    const { locationX, locationY } = event.nativeEvent;
    const timestamp = Date.now();
    if (g.mode === 'scroll' && !cancelled && drivingEffectiveRef.current) {
      // Flush the tail the 40ms throttle was still holding.
      const point = touchPoint(locationX, locationY);
      const flush = point
        ? scrollInputEvent(
            point,
            { dx: g.pendingDx, dy: g.pendingDy },
            boxRef.current,
            viewportRef.current,
          )
        : null;
      if (flush) {
        send(flush);
      }
    }
    g.pendingDx = 0;
    g.pendingDy = 0;
    if (g.mode === 'drag') {
      const point = touchPoint(locationX, locationY);
      if (point && !cancelled) {
        send({ type: 'mousemove', ...point, button: 'left', buttons: 1 });
        send({ type: 'mouseup', ...point, button: 'left', buttons: 0 });
      } else {
        releaseMouse();
      }
    } else if (
      !cancelled &&
      g.mode === 'pending' &&
      timestamp - g.startTime < 350 &&
      Math.hypot(locationX - g.startX, locationY - g.startY) < 10
    ) {
      const isDoubleTap =
        timestamp - g.lastTapTime < 320 &&
        Math.hypot(locationX - g.lastTapX, locationY - g.lastTapY) < 48;
      if (isDoubleTap) {
        g.lastTapTime = 0;
        if (g.watchTapTimer) {
          clearTimeout(g.watchTapTimer);
          g.watchTapTimer = null;
        }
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
      } else {
        g.lastTapTime = timestamp;
        g.lastTapX = locationX;
        g.lastTapY = locationY;
        if (!drivingRef.current) {
          // Watching: defer the chrome toggle so a double-tap zoom does
          // not first resize the frame (and the remote viewport).
          if (g.watchTapTimer) {
            clearTimeout(g.watchTapTimer);
          }
          g.watchTapTimer = setTimeout(() => {
            g.watchTapTimer = null;
            setFullscreen(current => !current);
          }, 300);
        } else if (drivingEffectiveRef.current) {
          const point = touchPoint(locationX, locationY);
          if (point) {
            for (const input of tapInputEvents(point)) {
              send(input);
            }
            setTyped('');
          }
        }
      }
    }
    if (event.nativeEvent.touches.length === 0) {
      g.mode = 'idle';
    }
  };

  const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      clearLongPress();
      if (gesture.current.watchTapTimer) {
        clearTimeout(gesture.current.watchTapTimer);
      }
      if (resizeTimerRef.current) {
        clearTimeout(resizeTimerRef.current);
      }
      if (loadingTimerRef.current) {
        clearTimeout(loadingTimerRef.current);
      }
      releaseMouse();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const onFrameLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (
      Math.abs(width - boxRef.current.width) < 2 &&
      Math.abs(height - boxRef.current.height) < 2
    ) {
      return;
    }
    boxRef.current = { width, height };
    setBox({ width, height });
    setZoom(current => clampZoom(current, { width, height }));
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
      resizeTimerRef.current = setTimeout(() => {
        // Watchers never reflow the agent's page; takeover re-fits it.
        if (drivingEffectiveRef.current) {
          send({ type: 'resize', ...viewport });
        }
      }, 250);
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
      disabled={!drivingEffective}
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
      disabled={handoffPending}
      onPress={() => void toggleControl()}
      style={[
        styles.primaryButton,
        { backgroundColor: driving ? tokens.fill : tokens.controlTint },
      ]}
    >
      {driving ? (
        <Undo2 size={16} color={tokens.textPrimary} strokeWidth={2} />
      ) : (
        <Hand size={16} color={tokens.onControl} />
      )}
      <Text
        style={[styles.primaryLabel, { color: driving ? tokens.textPrimary : tokens.onControl }]}
      >
        {driving ? strings.browser.handBack : strings.browser.takeOver}
      </Text>
    </Pressable>
  );

  return (
    <View style={[styles.screen, { backgroundColor: tokens.bg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        {fullscreen ? (
          // iOS owns the navigation bar: hiding it takes an explicit
          // hidden header, unmounting alone leaves the bar up.
          <ScreenHeader hidden />
        ) : (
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
        )}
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
              style={[styles.primaryButton, { backgroundColor: tokens.controlTint }]}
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
                    <ChevronLeft size={20} color={tokens.controlTint} />,
                  )}
                  {navButton(
                    strings.browser.forward,
                    'browser-forward',
                    { type: 'goforward' },
                    <ChevronRight size={20} color={tokens.controlTint} />,
                  )}
                  {navButton(
                    strings.browser.reload,
                    'browser-reload',
                    { type: 'reload' },
                    <RotateCw size={18} color={tokens.controlTint} />,
                  )}
                  <View
                    style={[
                      styles.addressWrap,
                      { backgroundColor: tokens.fill },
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
                      editable={drivingEffective}
                      onChangeText={setAddressEdit}
                      onFocus={() => {
                        setAddressEdit(activeUrl);
                        setAddressFocused(true);
                      }}
                      onBlur={() => setAddressFocused(false)}
                      onSubmitEditing={goAddress}
                      placeholder={strings.browser.addressPlaceholder}
                      placeholderTextColor={tokens.textPlaceholder}
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="url"
                      returnKeyType="go"
                      selectTextOnFocus
                      testID="browser-address"
                      style={[
                        styles.address,
                        {
                          color: tokens.textPrimary,
                          textAlign: addressFocused ? 'left' : 'center',
                        },
                      ]}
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
                    style={[styles.iconButton, { opacity: activeUrl ? 1 : 0.4 }]}
                  >
                    <Share size={20} color={tokens.controlTint} />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={strings.browser.fullscreen}
                    testID="browser-fullscreen"
                    onPress={() => setFullscreen(true)}
                    style={styles.iconButton}
                  >
                    <Maximize2 size={18} color={tokens.controlTint} />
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
                        disabled={!drivingEffective}
                        onPress={() => {
                          if (send({ type: 'tab_switch', tab_id: tab.id })) {
                            markLoading();
                            setTyped('');
                            setZoom(IDENTITY_ZOOM);
                          }
                        }}
                        style={[
                          styles.tab,
                          { backgroundColor: tab.active ? tokens.accentSoft : tokens.fill },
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
                        style={[styles.tab, { backgroundColor: tokens.fill }]}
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
                fullscreen ? { marginTop: insets.top } : null,
                { backgroundColor: tokens.surface },
                {
                  borderColor: driving && !fullscreen ? tokens.success : 'transparent',
                  borderWidth: 2,
                },
              ]}
              onLayout={onFrameLayout}
              onStartShouldSetResponder={() => true}
              onMoveShouldSetResponder={() => true}
              onResponderTerminationRequest={() => false}
              onTouchStart={onTouchStart}
              onTouchMove={onTouchMove}
              onTouchEnd={onTouchEnd}
              onTouchCancel={event => onTouchEnd(event, true)}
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
                <View
                  pointerEvents="none"
                  style={[styles.reconnectBanner, { backgroundColor: tokens.surface }]}
                >
                  <Text style={[styles.statusLabel, { color: tokens.textPrimary }]}>
                    {strings.browser.reconnecting}
                  </Text>
                </View>
              ) : null}
              {fullscreen ? (
                <View
                  style={[
                    styles.fullscreenBar,
                    {
                      bottom: Math.max(16, insets.bottom + 8),
                      left: Math.max(12, insets.left + 8),
                      right: Math.max(12, insets.right + 8),
                    },
                  ]}
                  onTouchStart={event => event.stopPropagation()}
                  onTouchEnd={event => event.stopPropagation()}
                >
                  {statusPill}
                  {takeoverButton}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={strings.browser.exitFullscreen}
                    testID="browser-exit-fullscreen"
                    onPress={() => setFullscreen(false)}
                    style={[styles.floatingButton, { backgroundColor: tokens.surface }]}
                  >
                    <Minimize2 size={18} color={tokens.controlTint} />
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
                    placeholderTextColor={tokens.textPlaceholder}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="send"
                    testID="browser-type"
                    style={[
                      styles.typeInput,
                      { backgroundColor: tokens.fill, color: tokens.textPrimary },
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
      style={({ pressed }) => [styles.iconButton, { opacity: disabled ? 0.4 : pressed ? 0.35 : 1 }]}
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
    borderRadius: 999,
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
    borderRadius: 999,
    paddingHorizontal: 14,
    ...typeScale.subheadline,
  },
  primaryButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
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
    minHeight: 44,
    maxWidth: 220,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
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
