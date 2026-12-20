import {
  BackHandler,
  type GestureResponderEvent,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import {
  type ComponentRef,
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import {
  BookOpen,
  CalendarClock,
  ChartNoAxesColumn,
  ChevronDown,
  FolderOpen,
  LayoutGrid,
  Puzzle,
  Globe,
  MessagesSquare,
  Search,
  Settings,
  Users,
} from '@/platform/icons';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { LogoHeader } from '@/components/icons';
import { AgentAvatar } from '@/components/AgentAvatar';
import { IconButton } from '@/components/IconButton';
import { Collapsible } from '@/components/Collapsible';
import { drawerWidth } from '@/core/adaptive-layout';
import { DrawerThreadRow } from '@/components/DrawerThreadRow';
import { EmptyState } from '@/components/ListStates';
import { PressableHighlight } from '@/components/PressableHighlight';
import { SearchField } from '@/components/SearchField';
import { TypingDots } from '@/components/TypingDots';
import { UnreadBadge } from '@/components/UnreadBadge';
import { strongestActivity, type ThreadActivity } from '@/core/chat/thread-activity';
import { useI18n } from '@/i18n/I18nProvider';
import { MaterialSurface } from '@/platform/material';
import { haptics } from '@/platform/haptics';
import { TextPrompt } from '@/platform/text-prompt';
import { countUnreadThreads } from '@/utils/count-unread';
import { DRAWER_SPRING, drawerDragProgress, drawerSnapTarget } from '@/utils/drawer-gesture';
import type { DrawerSection } from '@/utils/drawer-section';
import { filterThreadGroups, isDrawerGroupExpanded, sectionThreads } from '@/utils/drawer-threads';
import {
  CSS_EASE_OUT,
  EASE_SHEET,
  continuousCorners,
  layout,
  motion,
  radius,
  typeScale,
  useTokens,
} from '@/theme';
import { remoteExpertTag } from '@/utils/remote-expert';
import {
  MAIN_CHAT_DATA_THREAD_TITLE,
  MAIN_CHAT_ROUTER_THREAD_TITLE,
  MAIN_CHAT_THREAD_TITLE,
} from '@/core/main-chat';
import { useChatPreferencesStore } from '@/store/chat-preferences-store';

/** A touch that travels further than this (pt) is a drag, not a tap. */
const TAP_SLOP = 10;

/**
 * Press handlers for a drawer row that only fire for a real tap.
 *
 * The panel's swipe-to-close only claims a sideways drag past 12pt, and a
 * vertical-only scroll view does not claim one at all — so without this a
 * short swipe across a row that ends inside it would count as a press and
 * navigate.
 */
function useTap(onTap: () => void) {
  const origin = useRef<{ x: number; y: number } | null>(null);
  return {
    onPressIn: (event: GestureResponderEvent) => {
      origin.current = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY };
    },
    onPress: (event: GestureResponderEvent) => {
      // No origin means the press did not come from a touch (accessibility
      // activation, keyboard) — those always count.
      const from = origin.current;
      origin.current = null;
      if (
        from &&
        Math.hypot(event.nativeEvent.pageX - from.x, event.nativeEvent.pageY - from.y) > TAP_SLOP
      ) {
        return;
      }
      onTap();
    },
  };
}

/** Chevron that turns with the expand state (UI-thread CSS transition). */
function Chevron({ expanded, color }: { expanded: boolean; color: string }) {
  // Reduce Motion: the chevron snaps to its new angle instead of turning.
  const reduceMotion = useReducedMotion();
  return (
    <Animated.View
      style={[
        reduceMotion ? null : chevronTransition,
        { transform: [{ rotate: expanded ? '0deg' : '-90deg' }] },
      ]}
    >
      <ChevronDown size={16} color={color} />
    </Animated.View>
  );
}

export interface DrawerThread {
  threadId: string;
  /** Server title; empty when the conversation has none yet. */
  title: string;
  pinned: boolean;
  /** Server-reported unread messages; 0 = read. */
  unreadCount: number;
  /** Epoch ms of the last activity (falls back to creation); null when unknown. */
  lastActive: number | null;
  /** Reply in progress / waiting on the person / nothing to show. */
  activity: ThreadActivity;
}

export interface DrawerTaskGroup {
  name: string;
  agentId: string;
  items: DrawerThread[];
  /** True once this group's threads have been fetched. */
  threadsLoaded?: boolean;
  /** Server-side expert identity (lucide icon name + brand color). */
  iconName?: string | null;
  iconUrl?: string | null;
  color?: string | null;
  /** Expert on a peer Octop reached through a bridge link. */
  bridge?: boolean;
  bridgeConnectionName?: string;
}

/** The Today surface is removed until the server grows the APIs it needs
 *  (no entry anywhere; git history has the screen and digest). */
export type DrawerRoute =
  DrawerSection | 'knowledge' | 'usage' | 'settings' | 'connect' | 'resources' | 'browser' | 'spaces';

interface AppDrawerProps {
  /** Requested state; the drawer animates toward it. */
  visible: boolean;
  /**
   * Open fraction shared with the edge gesture and the main surface, so a
   * drag moves panel, scrim and content in the same frame.
   */
  progress: SharedValue<number>;
  onClose: () => void;
  /** Fired once the close animation has finished — the parent unmounts then. */
  onDismissed: () => void;
  /** The conversation on screen behind the drawer; its expert starts expanded. */
  activeChat: { agentId: string; threadId: string } | null;
  onNavigate: (route: DrawerRoute) => void;
  /** The section on screen behind the drawer; its row reads as current. */
  section: DrawerSection | null;
  /** Signed-in account shown at the foot of the drawer (opens 我的). */
  accountName: string;
  /** Task tree = agent groups with their threads. */
  groups: DrawerTaskGroup[];
  /** First expand of a group fetches its threads. */
  onGroupPress: (group: DrawerTaskGroup) => void;
  /** Opens an existing conversation. */
  onThreadPress: (group: DrawerTaskGroup, thread: DrawerThread) => void;
  onThreadPin: (group: DrawerTaskGroup, thread: DrawerThread) => void;
  onThreadRename: (group: DrawerTaskGroup, thread: DrawerThread, title: string) => void;
  onThreadDelete: (group: DrawerTaskGroup, thread: DrawerThread) => void;
}

/* Close thresholds live in `@/utils/drawer-gesture` so they stay testable. */
/**
 * Threads shown per expert before the rest are folded away. The task tree is
 * a switcher, not an archive: three rows cover what a person is likely to
 * reopen, and a whole roster of expanded groups would bury the nav rows.
 */
const THREAD_PREVIEW = 3;

// Reanimated CSS transition; not in StyleSheet.create (core style types do
// not know Reanimated's easing objects).
const chevronTransition = {
  transitionProperty: 'transform',
  transitionDuration: motion.state,
  transitionTimingFunction: CSS_EASE_OUT,
} as const;

/**
 * Left drawer per design: 40% scrim, 313-wide panel on tokens.bg (a little
 * wider on tablets, never the whole window; see `drawerWidth`) —
 * fixed logo + nav rows, then a 任务 section whose group list alone scrolls
 * (40px indented thread children). Open/close is `visible` timing; it closes
 * on a scrim tap, a leftward swipe on the panel, Android back and the
 * VoiceOver escape gesture.
 */
export function AppDrawer({
  visible,
  progress,
  onClose,
  onDismissed,
  activeChat,
  onNavigate,
  section,
  accountName,
  groups,
  onGroupPress,
  onThreadPress,
  onThreadPin,
  onThreadRename,
  onThreadDelete,
}: AppDrawerProps) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  // The panel grows by the leading inset and pads it back, so a landscape
  // cutout never sits over the rows.
  const panelWidth = drawerWidth(windowWidth, insets.left);
  const reduceMotion = useReducedMotion();
  // Open fraction when the current drag began.
  const dragStart = useSharedValue(1);
  const [expandedByAgent, setExpandedByAgent] = useState<Record<string, boolean>>({});
  // Whole 任务 section fold (its header chevron); search forces it open.
  const [tasksExpanded, setTasksExpanded] = useState(true);
  // Groups whose full thread list the reader asked for.
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState('');
  // Date sections are counted from when the drawer opened. The panel
  // stays mounted between opens, so refresh the clock while it is open
  // (a midnight crossed with the drawer up still relabels sections).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!visible) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [visible]);
  const searching = query.trim().length > 0;
  const searchRef = useRef<ComponentRef<typeof SearchField>>(null);
  // The rename prompt lives here, not in the row: typing in it must not be
  // able to refilter the row away, and the prompt with it. The target
  // outlives `renameOpen` so the sheet keeps its content while it slides out.
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<{
    group: DrawerTaskGroup;
    thread: DrawerThread;
  } | null>(null);
  // A row's menu or prompt takes over input: the search field gives up the
  // keyboard first, or keystrokes meant for the prompt land in the query.
  const releaseSearch = () => {
    searchRef.current?.blur();
    Keyboard.dismiss();
  };
  const mainChatEnabled = useChatPreferencesStore(s => s.mainChatEnabled);
  // The main-chat and router threads are machinery: the main chat is
  // reached through the 对话/主聊 nav row above, never as a thread row that
  // could be renamed, pinned or deleted out from under the routing.
  const visibleGroups = useMemo(
    () =>
      groups
        .map(group => ({
          ...group,
          items: group.items.filter(
            item =>
              item.title !== MAIN_CHAT_THREAD_TITLE &&
              item.title !== MAIN_CHAT_ROUTER_THREAD_TITLE &&
              item.title !== MAIN_CHAT_DATA_THREAD_TITLE,
          ),
        }))
        .filter(group => group.items.length > 0 || group.threadsLoaded !== true),
    [groups],
  );
  const unreadTotal = countUnreadThreads(visibleGroups);
  const shownGroups = useMemo(
    () => filterThreadGroups(visibleGroups, query, strings.chat.newThread),
    [visibleGroups, query, strings.chat.newThread],
  );

  // Pre-mounted closed so the first drag follows the finger without a
  // lazy mount mid-gesture: do not run the close settle until the drawer
  // has actually been open.
  const wasVisible = useRef(false);
  useEffect(() => {
    if (visible) {
      wasVisible.current = true;
      // Spring settle: a drag release hands its velocity to the panel
      // instead of restarting from a fixed curve. Reduce Motion fades.
      progress.set(
        reduceMotion
          ? withTiming(1, { duration: motion.sheet, easing: EASE_SHEET })
          : withSpring(1, DRAWER_SPRING),
      );
      return;
    }
    if (!wasVisible.current) {
      return;
    }
    // The search keyboard must not outlive the panel, and the next open
    // starts unfiltered with groups folded, as a fresh mount did.
    Keyboard.dismiss();
    setQuery('');
    setExpandedByAgent({});
    setRevealed({});
    const settle = (finished?: boolean) => {
      'worklet';
      if (finished) {
        scheduleOnRN(onDismissed);
      }
    };
    progress.set(
      reduceMotion
        ? withTiming(0, { duration: 240, easing: EASE_SHEET }, settle)
        : withSpring(0, DRAWER_SPRING, settle),
    );
  }, [visible, progress, onDismissed, reduceMotion]);

  // Android hardware back closes the drawer before it leaves the screen.
  useEffect(() => {
    if (!visible) {
      return;
    }
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [visible, onClose]);

  // A leftward drag on the panel pulls it shut, following the finger.
  // Vertical drags fail it so the thread list keeps scrolling. Under Reduce
  // Motion the same drag fades the panel instead of moving it, and a release
  // past the threshold still closes.
  const pan = useMemo(
    () =>
      Gesture.Pan()
        // Activate on a short horizontal move so the panel tracks the
        // finger early; a mostly-vertical drag still fails into the list
        // scroll. The pair is [lower bound, upper bound] — it must
        // straddle zero.
        .activeOffsetX([-8, 8])
        .failOffsetY([-16, 16])
        .enabled(visible)
        .onStart(() => {
          'worklet';
          dragStart.set(progress.get());
        })
        .onUpdate(event => {
          'worklet';
          // Shut only: a rightward drag cannot pull the panel past open.
          progress.set(drawerDragProgress(dragStart.get(), event.translationX, panelWidth));
        })
        .onEnd(event => {
          'worklet';
          if (drawerSnapTarget(progress.get(), event.velocityX, panelWidth) === 0) {
            // `visible` flips and the effect above springs the rest shut.
            scheduleOnRN(onClose);
            return;
          }
          progress.set(withSpring(1, { ...DRAWER_SPRING, velocity: event.velocityX / panelWidth }));
        })
        .onFinalize((_event, success) => {
          'worklet';
          // A cancelled gesture (system interruption, another recognizer
          // winning) never reaches onEnd — without this the panel would
          // stay parked mid-drag.
          if (!success) {
            progress.set(withSpring(1, DRAWER_SPRING));
          }
        }),
    [dragStart, onClose, panelWidth, progress, visible],
  );

  // Scrim and panel are both driven by compositor-only props (opacity,
  // transform) off the one shared value, so they land in the same frame.
  // Never animate a layout prop here: it is committed on a different path
  // and trails the transform, which opens a seam between the two.
  // Reduce Motion keeps the fade and drops the slide (HIG: fewer/gentler).
  const scrimStyle = useAnimatedStyle(() => ({
    opacity: progress.get(),
  }));
  const panelStyle = useAnimatedStyle(() => ({
    opacity: reduceMotion ? progress.get() : 1,
    transform: [{ translateX: reduceMotion ? 0 : -panelWidth * (1 - progress.get()) }],
  }));

  return (
    // The modal boundary holds the scrim and the panel, so VoiceOver can
    // still reach "Close menu" but nothing behind the drawer; the escape
    // gesture (two-finger Z) closes it.
    <View
      style={StyleSheet.absoluteFill}
      // Pre-mounted closed: fully inert until requested open, so the
      // scrim never eats touches (or VoiceOver focus) meant for the
      // conversation. During an opening drag the surface gesture owns
      // the touch; this overlay only takes input once open.
      pointerEvents={visible ? 'auto' : 'none'}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
      accessibilityViewIsModal={visible}
      onAccessibilityEscape={onClose}
    >
      {/* The close pan covers the scrim too: a leftward swipe anywhere on
          the overlay pulls the panel shut, not only on the panel itself. */}
      <GestureDetector gesture={pan}>
        <View style={StyleSheet.absoluteFill}>
          <Animated.View
            style={[StyleSheet.absoluteFill, scrimStyle, { backgroundColor: t.scrim }]}
          >
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel={strings.a11y.closeMenu}
              testID="drawer-scrim"
            />
          </Animated.View>
          <Animated.View
            accessibilityViewIsModal
            // Under Reduce Motion the panel fades in place instead of sliding
            // off screen — an opacity-0 view still hit-tests and stays in the
            // accessibility tree, so hide it from both once closed.
            pointerEvents={visible ? 'auto' : 'none'}
            accessibilityElementsHidden={!visible}
            importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
            style={[styles.panel, { width: panelWidth }, panelStyle]}
          >
            <MaterialSurface
              style={[
                styles.panelGlass,
                {
                  paddingLeft: insets.left,
                  // Design's 40pt top assumes a flat status bar; clear the notch.
                  paddingTop: Math.max(40, insets.top + 8),
                  paddingBottom: Math.max(20, insets.bottom + 16),
                },
              ]}
              fallbackStyle={{
                backgroundColor: t.bg,
                borderRightWidth: StyleSheet.hairlineWidth,
                borderRightColor: t.borderSubtle,
              }}
            >
              {/* Fixed chrome — only the task groups below scroll. */}
              <View style={styles.logoRow}>
                <LogoHeader width={62} height={21} color={t.textBody} />
              </View>

              {groups.length > 0 ? (
                <View style={styles.searchWrap}>
                  <SearchField
                    ref={searchRef}
                    value={query}
                    onChangeText={setQuery}
                    placeholder={strings.drawer.searchPlaceholder}
                    clearLabel={strings.drawer.clearSearch}
                    testID="drawer-search"
                  />
                </View>
              ) : null}

              {/* Results get the room while a query is typed; clearing it brings
            the destinations back. */}
              <View style={[styles.menuList, searching ? styles.hidden : null]}>
                <NavRow
                  icon={<MessagesSquare size={20} color={t.textBody} />}
                  label={mainChatEnabled ? strings.mainChat.title : strings.tabs.chat}
                  accessibilityLabel={
                    unreadTotal > 0 ? strings.a11y.unreadTab(strings.tabs.chat) : undefined
                  }
                  badge={unreadTotal > 0 ? <UnreadBadge count={unreadTotal} /> : null}
                  selected={section === 'chat'}
                  testID="drawer-chat"
                  onPress={() => onNavigate('chat')}
                />
                <NavRow
                  icon={<Users size={20} color={t.textBody} />}
                  label={strings.tabs.experts}
                  selected={section === 'experts'}
                  testID="drawer-experts"
                  onPress={() => onNavigate('experts')}
                />
                <NavRow
                  icon={<CalendarClock size={20} color={t.textBody} />}
                  label={strings.tabs.automation}
                  selected={section === 'automation'}
                  testID="drawer-automation"
                  onPress={() => onNavigate('automation')}
                />
                <View style={[styles.navDivider, { backgroundColor: t.separator }]} />
                <NavRow
                  icon={<BookOpen size={20} color={t.textBody} />}
                  label={strings.drawer.knowledge}
                  testID="drawer-knowledge"
                  onPress={() => onNavigate('knowledge')}
                />
                <NavRow
                  icon={<FolderOpen size={20} color={t.textBody} />}
                  label={strings.drawer.resources}
                  testID="drawer-resources"
                  onPress={() => onNavigate('resources')}
                />
                <NavRow
                  icon={<LayoutGrid size={20} color={t.textBody} />}
                  label={strings.drawer.spaces}
                  testID="drawer-spaces"
                  onPress={() => onNavigate('spaces')}
                />
                <NavRow
                  icon={<Globe size={20} color={t.textBody} />}
                  label={strings.browser.title}
                  testID="drawer-browser"
                  onPress={() => onNavigate('browser')}
                />
                <NavRow
                  icon={<Puzzle size={20} color={t.textBody} />}
                  label={strings.drawer.connectApps}
                  testID="drawer-connect"
                  onPress={() => onNavigate('connect')}
                />
                <NavRow
                  icon={<ChartNoAxesColumn size={20} color={t.textBody} />}
                  label={strings.drawer.tokens}
                  testID="drawer-tokens"
                  onPress={() => onNavigate('usage')}
                />
              </View>

              {groups.length > 0 ? (
                <View style={styles.tasksSection} testID="drawer-tasks">
                  <PressableHighlight
                    accessibilityRole="button"
                    accessibilityLabel={strings.drawer.tasks}
                    accessibilityState={{ expanded: searching || tasksExpanded }}
                    testID="drawer-tasks-toggle"
                    highlightInset="flush"
                    highlightRadius={radius.card}
                    style={styles.tasksHeader}
                    onPress={() => {
                      if (searching) return;
                      haptics.selection();
                      setTasksExpanded(prev => !prev);
                    }}
                  >
                    <Text
                      accessibilityRole="header"
                      style={[styles.tasksTitle, { color: t.textTertiary }]}
                    >
                      {strings.drawer.tasks}
                    </Text>
                    <Chevron expanded={searching || tasksExpanded} color={t.textTertiary} />
                  </PressableHighlight>
                  {searching || tasksExpanded ? (
                    <ScrollView
                      scrollsToTop={false}
                      style={styles.tasksScroll}
                      // Content width follows the scroll view — a fixed 313pt pin
                      // was a hairline wider than the bordered viewport and let
                      // iOS rubber-band the whole panel sideways. The list locks to
                      // the vertical axis so a sideways drag cannot move it either.
                      alwaysBounceHorizontal={false}
                      directionalLockEnabled
                      overScrollMode="never"
                      contentContainerStyle={styles.tasksScrollContent}
                      showsVerticalScrollIndicator={false}
                      showsHorizontalScrollIndicator={false}
                      // Scrolling the results puts the search keyboard away; a tap
                      // on a row still lands while it is up.
                      keyboardDismissMode="on-drag"
                      keyboardShouldPersistTaps="handled"
                    >
                      {shownGroups.map(group => {
                        // Matches are never hidden behind a collapsed group: a search
                        // opens every group and leaves the saved state for later.
                        const expanded = isDrawerGroupExpanded(
                          group.agentId,
                          activeChat?.agentId ?? null,
                          expandedByAgent,
                          searching,
                        );
                        // A search shows every match; otherwise the preview folds
                        // the rest away until asked for.
                        const showAll = searching || (revealed[group.agentId] ?? false);
                        const visible = showAll
                          ? group.items
                          : group.items.slice(0, THREAD_PREVIEW);
                        const hidden = group.items.length - visible.length;
                        const moreLabel = showAll
                          ? strings.drawer.showFewer
                          : strings.drawer.moreThreads(hidden);
                        // Conversations with unread messages — the group capsule
                        // counts rows, mirroring what each row shows.
                        const groupUnread = group.items.filter(item => item.unreadCount > 0).length;
                        // Live state the rows cannot show — the group is collapsed,
                        // or the conversation is folded past the preview — moves up
                        // to the group header.
                        const hiddenActivity = strongestActivity(
                          (expanded ? group.items.slice(visible.length) : group.items).map(
                            item => item.activity,
                          ),
                        );
                        const renderRow = (item: DrawerThread) => {
                          const title = item.title || strings.chat.newThread;
                          return (
                            <DrawerThreadRow
                              key={item.threadId}
                              thread={item}
                              title={title}
                              active={
                                activeChat?.agentId === group.agentId &&
                                activeChat?.threadId === item.threadId
                              }
                              onOpen={() => onThreadPress(group, { ...item, title })}
                              onPin={() => onThreadPin(group, item)}
                              onRename={() => {
                                releaseSearch();
                                setRenameTarget({ group, thread: item });
                                setRenameOpen(true);
                              }}
                              onDelete={() => onThreadDelete(group, item)}
                              onActionsOpen={releaseSearch}
                            />
                          );
                        };
                        return (
                          <View key={group.agentId}>
                            <GroupRow
                              group={group}
                              expanded={expanded}
                              unreadCount={groupUnread}
                              activity={hiddenActivity}
                              onPress={() => {
                                if (searching) {
                                  return;
                                }
                                setExpandedByAgent(prev => ({
                                  ...prev,
                                  [group.agentId]: !expanded,
                                }));
                                if (!expanded) {
                                  onGroupPress(group);
                                }
                              }}
                            />
                            <Collapsible expanded={expanded}>
                              {/* Date labels only on a full list: over a
                          three-row preview they would outnumber the rows. */}
                              {showAll
                                ? sectionThreads(visible, now).map(({ section, items }) => (
                                    <Fragment key={section}>
                                      <Text
                                        accessibilityRole="header"
                                        style={[styles.sectionLabel, { color: t.textTertiary }]}
                                        numberOfLines={1}
                                      >
                                        {strings.drawer.sections[section]}
                                      </Text>
                                      {items.map(renderRow)}
                                    </Fragment>
                                  ))
                                : visible.map(renderRow)}
                              {!searching && group.items.length > THREAD_PREVIEW ? (
                                <MoreThreadsRow
                                  label={moreLabel}
                                  testID={`drawer-more-${group.agentId}`}
                                  onPress={() => {
                                    haptics.selection();
                                    setRevealed(prev => ({ ...prev, [group.agentId]: !showAll }));
                                  }}
                                />
                              ) : null}
                              {group.threadsLoaded && group.items.length === 0 ? (
                                <Text style={[styles.childEmpty, { color: t.textTertiary }]}>
                                  —
                                </Text>
                              ) : null}
                            </Collapsible>
                          </View>
                        );
                      })}
                      {searching && shownGroups.length === 0 ? (
                        <View testID="drawer-search-empty">
                          <EmptyState
                            icon={<Search size={22} color={t.textTertiary} />}
                            title={strings.drawer.noResults}
                            hint={strings.drawer.noResultsHint}
                            inline
                          />
                        </View>
                      ) : null}
                    </ScrollView>
                  ) : null}
                </View>
              ) : (
                <View style={styles.fill} />
              )}

              <View style={[styles.footer, { borderTopColor: t.separator }]}>
                <AccountRow
                  name={accountName}
                  label={strings.tabs.me}
                  selected={section === 'me'}
                  onPress={() => onNavigate('me')}
                />
                <IconButton
                  label={strings.drawer.settings}
                  testID="drawer-settings"
                  onPress={() => onNavigate('settings')}
                >
                  <Settings size={22} color={t.textSecondary} />
                </IconButton>
              </View>
            </MaterialSurface>
          </Animated.View>
        </View>
      </GestureDetector>

      <TextPrompt
        visible={renameOpen}
        title={strings.drawer.renameTitle}
        // An untitled thread starts empty rather than with the placeholder.
        defaultValue={renameTarget?.thread.title ?? ''}
        placeholder={renameTarget?.thread.title || strings.chat.newThread}
        submitLabel={strings.drawer.renameSave}
        cancelLabel={strings.common.cancel}
        dismissLabel={strings.a11y.closeSheet}
        onSubmit={next => {
          if (renameTarget && next !== renameTarget.thread.title) {
            onThreadRename(renameTarget.group, renameTarget.thread, next);
          }
        }}
        onClose={() => setRenameOpen(false)}
        testID="thread-rename"
      />
    </View>
  );
}

/** Muted row that reveals or folds the threads past the preview. */
function MoreThreadsRow({
  label,
  testID,
  onPress,
}: {
  label: string;
  testID: string;
  onPress: () => void;
}) {
  const t = useTokens();
  const tap = useTap(onPress);
  return (
    <PressableHighlight
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={testID}
      highlightInset="flush"
      highlightRadius={radius.card}
      style={styles.moreRow}
      {...tap}
    >
      <Text style={[styles.moreLabel, { color: t.textSecondary }]}>{label}</Text>
    </PressableHighlight>
  );
}

/**
 * Agent group header: avatar, name, live-state marker, unread capsule and
 * the chevron.
 */
function GroupRow({
  group,
  expanded,
  unreadCount,
  activity,
  onPress,
}: {
  group: DrawerTaskGroup;
  expanded: boolean;
  unreadCount: number;
  /** Strongest state among the conversations not shown as rows. */
  activity: ThreadActivity;
  onPress: () => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const tag = remoteExpertTag(
    { bridge: group.bridge, bridge_connection_name: group.bridgeConnectionName },
    strings.experts.remoteTag,
  );
  const tap = useTap(onPress);
  const activityLabel = activity === 'idle' ? null : strings.drawer.groupActivity[activity];
  const accessibilityLabel = [group.name, tag, activityLabel].filter(Boolean).join(', ');
  return (
    <PressableHighlight
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ expanded }}
      testID={`drawer-group-${group.agentId}`}
      highlightInset="flush"
      highlightRadius={radius.card}
      style={styles.groupRow}
      {...tap}
    >
      <AgentAvatar
        name={group.name}
        iconName={group.iconName}
        iconUrl={group.iconUrl}
        color={group.color}
        size={20}
        fallbackTextSecondary={t.textBody}
      />
      <Text
        style={[styles.groupName, { color: t.textBody }]}
        numberOfLines={1}
        ellipsizeMode="tail"
      >
        {group.name}
      </Text>
      {tag ? (
        <Text style={[styles.groupTag, { color: t.textTertiary }]} numberOfLines={1}>
          {tag}
        </Text>
      ) : null}
      {activity === 'replying' ? <TypingDots compact color={t.accent} /> : null}
      {activity === 'needsAnswer' ? (
        // A ringed dot: the solid capsule beside it already means unread.
        <View
          testID={`drawer-group-needs-answer-${group.agentId}`}
          style={[styles.needsAnswerRing, { backgroundColor: t.accentSoft }]}
        >
          <View style={[styles.needsAnswerCore, { backgroundColor: t.accent }]} />
        </View>
      ) : null}
      {unreadCount > 0 ? <UnreadBadge count={unreadCount} /> : null}
      <Chevron expanded={expanded} color={t.textTertiary} />
    </PressableHighlight>
  );
}

function NavRow({
  icon,
  label,
  onPress,
  selected,
  badge,
  accessibilityLabel,
  testID,
}: {
  icon: ReactNode;
  label: string;
  onPress: () => void;
  /** Trailing unread count (the chat section). */
  badge?: ReactNode;
  accessibilityLabel?: string;
  /** The section on screen: a filled row, like the current thread. */
  selected?: boolean;
  testID?: string;
}) {
  const t = useTokens();
  const tap = useTap(onPress);
  return (
    <PressableHighlight
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={selected === undefined ? undefined : { selected }}
      testID={testID}
      highlightInset="flush"
      highlightRadius={radius.card}
      style={[styles.navRow, selected ? { backgroundColor: t.fill } : null]}
      {...tap}
    >
      {icon}
      <Text
        style={[styles.navLabel, selected ? styles.navLabelSelected : null, { color: t.textBody }]}
        numberOfLines={1}
      >
        {label}
      </Text>
      {badge}
    </PressableHighlight>
  );
}

/** The signed-in account at the drawer's foot; opens 我的. */
function AccountRow({
  name,
  label,
  selected,
  onPress,
}: {
  name: string;
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const t = useTokens();
  const tap = useTap(onPress);
  return (
    <PressableHighlight
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${name}`}
      accessibilityState={{ selected }}
      testID="drawer-me"
      highlightInset="flush"
      highlightRadius={radius.card}
      style={[styles.accountRow, selected ? { backgroundColor: t.fill } : null]}
      {...tap}
    >
      <AgentAvatar name={name} size={32} fallbackTextSecondary={t.textSecondary} />
      <Text style={[styles.navLabel, { color: t.textBody }]} numberOfLines={1}>
        {name}
      </Text>
    </PressableHighlight>
  );
}

const styles = StyleSheet.create({
  panel: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    // iOS does not clip children by default; a row wider than the sheet would
    // otherwise draw over the scrim.
    overflow: 'hidden',
  },
  panelGlass: {
    flex: 1,
  },
  logoRow: {
    paddingHorizontal: 24,
    paddingBottom: 20,
  },
  searchWrap: {
    paddingHorizontal: 12,
    paddingBottom: 12,
  },
  menuList: {
    paddingHorizontal: 12,
    gap: 2,
  },
  hidden: {
    display: 'none',
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: layout.rowMinHeight,
    borderRadius: radius.card,
    ...continuousCorners,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  navLabel: {
    ...typeScale.body,
    fontWeight: '500',
    flex: 1,
  },
  navLabelSelected: {
    fontWeight: '600',
  },
  navDivider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 12,
    marginVertical: 6,
  },
  fill: {
    flex: 1,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 8,
    paddingTop: 8,
    paddingHorizontal: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  accountRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: layout.rowMinHeight,
    borderRadius: radius.card,
    ...continuousCorners,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  tasksSection: {
    // Design Frame 2147231496: section gap 4; rows carry their own rhythm.
    flex: 1,
    marginTop: 12,
    paddingHorizontal: 12,
    minHeight: 0,
  },
  tasksHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: layout.hitTarget,
    gap: 4,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 6,
  },
  tasksTitle: {
    ...typeScale.footnote,
  },
  tasksScroll: {
    flex: 1,
  },
  tasksScrollContent: {
    width: '100%',
    gap: 2,
    paddingBottom: 8,
  },
  groupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: layout.rowMinHeight,
    borderRadius: radius.card,
    ...continuousCorners,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  groupTag: {
    ...typeScale.caption1,
    flexShrink: 1,
    maxWidth: '45%',
  },
  groupName: {
    flex: 1,
    ...typeScale.body,
  },
  needsAnswerRing: {
    width: 14,
    height: 14,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  needsAnswerCore: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  moreRow: {
    minHeight: layout.rowMinHeight,
    justifyContent: 'center',
    paddingLeft: 40,
    paddingRight: 12,
    borderRadius: radius.card,
    ...continuousCorners,
    paddingVertical: 6,
  },
  moreLabel: {
    ...typeScale.subheadline,
  },
  sectionLabel: {
    ...typeScale.footnote,
    paddingLeft: 40,
    paddingRight: 12,
    paddingTop: 10,
    paddingBottom: 2,
  },
  childEmpty: {
    paddingLeft: 40,
    paddingVertical: 8,
    ...typeScale.callout,
  },
});
