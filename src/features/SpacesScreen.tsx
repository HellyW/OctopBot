import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  PixelRatio,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import {
  ChevronLeft,
  CircleX,
  Ellipsis,
  LayoutGrid,
  Pencil,
  Plus,
  RotateCw,
  Search,
  Share,
  X,
} from '@/platform/icons';

import { IconButton } from '@/components/IconButton';
import { PressableScale } from '@/components/PressableScale';
import { cacheScope } from '@/core/data-cache';
import {
  buildSpaceHtml,
  buildSpaceRepairPrompt,
  filterSpaces,
  sortSpacesForList,
  spaceAgeBucket,
  spaceIssueSeverity,
  validateSpaceHtml,
  type SpaceIssue,
  type SpaceRecord,
} from '@/core/spaces';
import { copyText } from '@/platform/clipboard';
import { ActionSheet } from '@/platform/action-sheet';
import { KeyboardInsetView } from '@/platform/keyboard';
import { shareText } from '@/platform/share';
import { consentedDeviceTools, dispatchDeviceTool, type DeviceToolName } from '@/core/device-tools';
import { formatDeviceToolCall } from '@/core/device-tool-summary';
import { currentDeviceConsent } from '@/features/calendar-sync-context';
import { buildDeviceTools } from '@/platform/device-tools';
import { useDeviceToolsStore } from '@/store/device-tools-store';
import { useAppShell } from '@/features/app-shell';
import { putChatHandoff } from '@/features/chat-handoff';
import { useAuth } from '@/features/auth';
import {
  discoverDeliveredSpaces,
  loadSpaceHtml,
  markSpaceCreating,
  loadSpaceRegistry,
  loadSpaceState,
  removeSpace,
  saveSpaceState,
  setSpacePinned,
  touchSpaceOpened,
} from '@/features/spaces-store';
import { ensureMainChatThread } from '@/features/main-chat';
import { useI18n } from '@/i18n/I18nProvider';
import { SpaceWebView } from '@/platform/space-webview';
import { SpaceMiniAppView } from '@/features/SpaceMiniAppView';
import { isMiniAppContent, parseMiniApp, type MiniApp } from '@/core/space-miniapp';
import { haptics } from '@/platform/haptics';
import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { useTabBarFootprint } from '@/platform/tab-bar';
import { radius, typeScale, useReadableGutters, useTheme } from '@/theme';

/**
 * Spaces: MiniApp packages experts produced (spaces/<slug>.json, native
 * SDUI render; HTML only as marked advanced escape hatch) in their
 * workspace, delivered as files). Registry/HTML/state live in the
 * dedicated client space store; opening renders sandboxed with local
 * state, theme variables follow light/dark.
 */
export function SpacesScreen() {
  const { tokens, resolvedMode } = useTheme();
  const { t: strings } = useI18n();
  const router = useRouter();
  const tabBarFootprint = useTabBarFootprint();
  const gutters = useReadableGutters();
  const { baseUrl, token, httpClient, user } = useAuth();
  const { drawerGroups } = useAppShell();
  const scope = useMemo(() => cacheScope(baseUrl, user?.id ?? null), [baseUrl, user?.id]);
  const [spaces, setSpaces] = useState<SpaceRecord[]>([]);
  const [open, setOpen] = useState<{
    record: SpaceRecord;
    html: string;
    issues: SpaceIssue[];
    miniApp?: MiniApp;
    initialState?: unknown;
  } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [ready, setReady] = useState(false);
  const [slow, setSlow] = useState(false);
  const [scriptError, setScriptError] = useState<string | null>(null);
  const readyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [savedTick, setSavedTick] = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [menuFor, setMenuFor] = useState<SpaceRecord | null>(null);
  const [deviceResult, setDeviceResult] = useState<{
    id: string;
    ok: boolean;
    output?: unknown;
    error?: string;
    nonce: number;
  } | null>(null);
  const [updatedIds, setUpdatedIds] = useState<ReadonlySet<string>>(new Set());
  // First registry read gates the empty state: no "no spaces" flash
  // while discovery is still scanning (alpha.56).
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState('');
  // Runtime page stack (alpha.80): native chrome mirrors depth/title.
  const [navState, setNavState] = useState<{ depth: number; title: string }>({ depth: 1, title: '' });
  const [navBackSignal, setNavBackSignal] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const armReadyTimer = useCallback(() => {
    setReady(false);
    setSlow(false);
    setScriptError(null);
    if (readyTimer.current) clearTimeout(readyTimer.current);
    readyTimer.current = setTimeout(() => setSlow(true), 8000);
  }, []);

  useEffect(
    () => () => {
      if (readyTimer.current) clearTimeout(readyTimer.current);
    },
    [],
  );

  const discover = useCallback(async () => {
    if (!scope) return;
    setSpaces(await loadSpaceRegistry(scope));
    setLoaded(true);
    setNow(Date.now());
    // Delivery-is-registration: scan experts' conversation history
    // directly (plus the resource cache) so a delivered space shows up
    // without the user opening the resource library first.
    const agents =
      drawerGroups.length > 0
        ? drawerGroups.map(group => ({
            agentId: group.agentId,
            agentName: group.name,
            threads: group.items.map(t => ({ threadId: t.threadId, title: t.title })),
          }))
        : [{ agentId: 'main', agentName: strings.chat.agentName, threads: [] }];
    const { registry, updatedIds: updatedNow } = await discoverDeliveredSpaces({
      scope,
      baseUrl: baseUrl ?? '',
      token,
      httpClient,
      agents,
    });
    if (updatedNow.length > 0) {
      setUpdatedIds(prev => new Set([...prev, ...updatedNow]));
    }
    setSpaces(registry);
  }, [scope, baseUrl, token, httpClient, drawerGroups, strings]);

  // Rediscover on focus: an expert may have updated a space in chat
  // while this screen was away — that closes the update loop.
  useFocusEffect(
    useCallback(() => {
      void discover();
    }, [discover]),
  );

  const openSpace = useCallback(
    async (record: SpaceRecord) => {
      if (!scope) return;
      const [html, state] = await Promise.all([
        loadSpaceHtml(scope, record.id),
        loadSpaceState(scope, record.id),
      ]);
      if (!html) {
        Alert.alert(strings.spaces.title, strings.spaces.missing);
        return;
      }
      armReadyTimer();
      setNavState({ depth: 1, title: '' });
      void touchSpaceOpened(scope, record.id);
      setUpdatedIds(prev => {
        if (!prev.has(record.id)) return prev;
        const next = new Set(prev);
        next.delete(record.id);
        return next;
      });
      const mini = isMiniAppContent(html) ? parseMiniApp(html) : null;
      if (mini?.app) {
        setReady(true);
        setOpen({ record, html, issues: [], miniApp: mini.app, initialState: state });
        return;
      }
      setOpen({
        record,
        issues: mini
          ? [{ code: 'html-not-allowed', severity: 'error' }]
          : validateSpaceHtml(html),
        html: buildSpaceHtml(
          html,
          {
            bg: tokens.bg,
            surface: tokens.surface,
            text: tokens.textPrimary,
            muted: tokens.textSecondary,
            accent: tokens.accent,
            border: tokens.borderSubtle,
            dark: resolvedMode === 'dark',
            fontScale: PixelRatio.getFontScale(),
          },
          state,
        ),
      });
    },
    [scope, strings, tokens, resolvedMode, armReadyTimer],
  );

  const openId = open?.record.id;
  const themeKey = `${resolvedMode}:${tokens.bg}:${tokens.accent}`;
  const lastThemeKey = useRef(themeKey);
  useEffect(() => {
    if (lastThemeKey.current === themeKey) return;
    lastThemeKey.current = themeKey;
    if (!openId || !scope) return;
    // Light/dark switched while a space is open: rebuild with new theme
    // variables, state untouched.
    void (async () => {
      const [html, state] = await Promise.all([
        loadSpaceHtml(scope, openId),
        loadSpaceState(scope, openId),
      ]);
      if (!html) return;
      setOpen(prev =>
        prev && prev.record.id === openId
          ? {
              ...prev,
              html: buildSpaceHtml(
                html,
                {
                  bg: tokens.bg,
                  surface: tokens.surface,
                  text: tokens.textPrimary,
                  muted: tokens.textSecondary,
                  accent: tokens.accent,
                  border: tokens.borderSubtle,
                  dark: resolvedMode === 'dark',
                  fontScale: PixelRatio.getFontScale(),
                },
                state,
              ),
            }
          : prev,
      );
      armReadyTimer();
      setReloadKey(key => key + 1);
    })();
  }, [themeKey, openId, scope, tokens, resolvedMode, armReadyTimer]);

  const handleDeviceRequest = useCallback(
    async (request: { id: string; tool: string; input: unknown }) => {
      const finish = (ok: boolean, output?: unknown, error?: string) =>
        setDeviceResult({ id: request.id, ok, output, error, nonce: Date.now() });
      const tools = consentedDeviceTools(buildDeviceTools(), currentDeviceConsent());
      const tool = tools.find(candidate => candidate.name === request.tool);
      if (!tool || !open) {
        finish(false, undefined, 'tool not available');
        return;
      }
      const card = formatDeviceToolCall(
        request.tool as DeviceToolName,
        request.input,
        strings.deviceTools.card,
      );
      const approved = await useDeviceToolsStore.getState().enqueueLocal({
        callId: `space-${open.record.slug}-${request.id}-${Date.now()}`,
        name: request.tool,
        input: request.input,
        summary: card.summary,
        detail: card.detail,
        threadId: open.record.threadId ?? null,
        agentId: open.record.agentId,
      });
      if (!approved) {
        finish(false, undefined, strings.deviceTools.cancelled);
        return;
      }
      const outcome = await dispatchDeviceTool(tools, request.tool, request.input);
      if (outcome.ok) finish(true, outcome.output);
      else finish(false, undefined, outcome.error);
    },
    [open, strings],
  );

  const copyRepair = useCallback(async () => {
    if (!open) return;
    const ok = await copyText(buildSpaceRepairPrompt(open.record, open.issues));
    if (ok) Alert.alert(strings.spaces.title, strings.spaces.repairCopied);
  }, [open, strings]);

  const confirmDelete = useCallback(
    (record: SpaceRecord) => {
      if (!scope) return;
      Alert.alert(strings.spaces.deleteTitle, strings.spaces.deleteMessage, [
        { text: strings.common.cancel, style: 'cancel' },
        {
          text: strings.spaces.delete,
          style: 'destructive',
          onPress: () => void removeSpace(scope, record.id).then(setSpaces),
        },
      ]);
    },
    [scope, strings],
  );

  const retryCreate = useCallback(
    async (record: SpaceRecord) => {
      if (!scope || !record.threadId) return;
      await markSpaceCreating(scope, record.id);
      setSpaces(await loadSpaceRegistry(scope));
      // Re-dispatch in the owning expert conversation; delivery will
      // replace this placeholder with the usable space.
      router.push({
        pathname: '/chat/[threadId]',
        params: {
          threadId: record.threadId,
          agent: record.agentId,
          title: record.agentName,
          ...(record.requestText
            ? { handoff: putChatHandoff(record.requestText, [], 'send') }
            : {}),
        },
      });
    },
    [scope, router],
  );

  const visibleSpaces = useMemo(
    () => sortSpacesForList(filterSpaces(spaces, query)),
    [spaces, query],
  );

  const ageLabel = useCallback(
    (at: number) => {
      const bucket = spaceAgeBucket(at, now);
      if (bucket.unit === 'now') return strings.spaces.ageNow;
      if (bucket.unit === 'minute') return strings.spaces.ageMinutes(bucket.value);
      if (bucket.unit === 'hour') return strings.spaces.ageHours(bucket.value);
      return strings.spaces.ageDays(bucket.value);
    },
    [strings, now],
  );

  // Creation starts in the main chat as a draft the user completes:
  // routing picks the expert, dispatch registers the 创建中 placeholder.
  const startCreate = useCallback(
    (draft: string) => {
      const agentId = drawerGroups[0]?.agentId ?? 'main';
      void (async () => {
        const mainThreadId = scope
          ? await ensureMainChatThread(httpClient, scope, agentId).catch(() => null)
          : null;
        router.push({
          pathname: '/chat/[threadId]',
          params: {
            threadId: 'open',
            agent: agentId,
            ...(mainThreadId ? { thread: mainThreadId } : {}),
            main: '1',
            title: strings.mainChat.title,
            handoff: putChatHandoff(draft, [], 'draft'),
          },
        });
      })();
    },
    [drawerGroups, httpClient, router, scope, strings],
  );

  const goExpert = useCallback(
    (record: SpaceRecord, draft?: string, send = false) => {
      if (!record.threadId) return;
      setOpen(null);
      router.push({
        pathname: '/chat/[threadId]',
        params: {
          threadId: record.threadId,
          agent: record.agentId,
          title: record.agentName,
          ...(draft
            ? { handoff: putChatHandoff(draft, [], send ? 'send' : 'draft') }
            : {}),
        },
      });
    },
    [router],
  );

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: tokens.bg }]} edges={TOP_EDGES}>
      <ScreenHeader
        title={strings.spaces.title}
        subtitle={loaded && spaces.length > 0 ? strings.spaces.count(spaces.length) : undefined}
        onBack={() => router.back()}
        onCompose={() => startCreate(strings.spaces.createDraft)}
        composeLabel={strings.spaces.newSpace}
        composeIcon={<Plus size={22} color={tokens.textPrimary} />}
      />
      {spaces.length > 3 ? (
        <View
          style={[
            styles.searchBar,
            gutters,
            { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Search size={17} color={tokens.textTertiary} />
          <TextInput
            style={[styles.searchInput, { color: tokens.textPrimary }]}
            value={query}
            onChangeText={setQuery}
            placeholder={strings.spaces.search}
            placeholderTextColor={tokens.textTertiary}
            returnKeyType="search"
            accessibilityRole="search"
            accessibilityLabel={strings.spaces.search}
            autoCapitalize="none"
            autoCorrect={false}
            testID="space-search"
          />
          {query.length > 0 ? (
            <IconButton
              label={strings.spaces.clearSearch}
              size={36}
              testID="space-search-clear"
              onPress={() => setQuery('')}
            >
              <CircleX size={17} color={tokens.textTertiary} />
            </IconButton>
          ) : null}
        </View>
      ) : null}
      <FlatList
        data={visibleSpaces}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={tokens.accent}
            onRefresh={() => {
              setRefreshing(true);
              void discover().finally(() => setRefreshing(false));
            }}
          />
        }
        keyExtractor={item => item.id}
        initialNumToRender={12}
        maxToRenderPerBatch={9}
        windowSize={7}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[gutters, styles.list, { paddingBottom: tabBarFootprint }]}
        ListEmptyComponent={
          !loaded ? (
            <View style={styles.loadingRows} testID="space-loading">
              {[0, 1, 2].map(i => (
                <View
                  key={i}
                  style={[
                    styles.row,
                    { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
                  ]}
                >
                  <View style={[styles.tile, { backgroundColor: tokens.fill }]} />
                  <View style={styles.rowText}>
                    <View style={[styles.skeletonBar, { backgroundColor: tokens.fill }]} />
                    <View
                      style={[styles.skeletonBar, styles.skeletonShort, { backgroundColor: tokens.fill }]}
                    />
                  </View>
                </View>
              ))}
            </View>
          ) : query.trim() ? (
            <View style={styles.empty}>
              <Text style={[styles.emptyTitle, { color: tokens.textPrimary }]}>
                {strings.spaces.noResults}
              </Text>
              <PressableScale
                accessibilityRole="button"
                testID="space-clear-search-empty"
                onPress={() => setQuery('')}
                style={[
                  styles.exampleChip,
                  { backgroundColor: tokens.accentSoft, borderColor: tokens.borderSubtle },
                ]}
              >
                <Text style={[styles.exampleText, { color: tokens.accent }]}>
                  {strings.spaces.clearSearch}
                </Text>
              </PressableScale>
            </View>
          ) : (
          <View style={styles.empty}>
            <LayoutGrid size={36} color={tokens.textTertiary} />
            <Text style={[styles.emptyTitle, { color: tokens.textPrimary }]}>
              {strings.spaces.empty}
            </Text>
            <Text style={[styles.emptyHint, { color: tokens.textSecondary }]}>
              {strings.spaces.emptyHint}
            </Text>
            <View style={styles.exampleRow}>
              {[
                strings.spaces.exampleHabit,
                strings.spaces.exampleLedger,
                strings.spaces.examplePlan,
              ].map(example => (
                <PressableScale
                  key={example}
                  style={[
                    styles.exampleChip,
                    { backgroundColor: tokens.accentSoft, borderColor: tokens.borderSubtle },
                  ]}
                  accessibilityLabel={example}
                  onPress={() => startCreate(example)}
                  testID={`space-example-${example}`}
                >
                  <Text style={[styles.exampleText, { color: tokens.accent }]}>{example}</Text>
                </PressableScale>
              ))}
            </View>
            <Text style={[styles.emptyHint, { color: tokens.textTertiary }]}>
              {strings.spaces.offlineHint}
            </Text>
          </View>
          )
        }
        renderItem={({ item }) => (
          <View
            style={[
              styles.row,
              { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
            ]}
          >
            <PressableScale
              style={styles.rowMain}
              accessibilityRole="button"
              accessibilityLabel={[
                item.title,
                item.status === 'creating'
                  ? strings.spaces.creating
                  : item.status === 'failed'
                    ? strings.spaces.createFailed
                    : item.agentName,
              ]
                .filter(Boolean)
                .join(', ')}
              onPress={() =>
                item.status === 'failed'
                  ? setMenuFor(item)
                  : item.status === 'creating'
                    ? goExpert(item)
                    : void openSpace(item)
              }
              onLongPress={() => setMenuFor(item)}
              testID={`space-${item.slug}`}
            >
              <View
                style={[
                  styles.tile,
                  {
                    backgroundColor:
                      item.status === 'failed' ? tokens.dangerSoft : tokens.accentSoft,
                  },
                ]}
              >
                {item.status === 'creating' ? (
                  <ActivityIndicator color={tokens.accent} />
                ) : (
                  <Text
                    style={[
                      styles.tileInitial,
                      { color: item.status === 'failed' ? tokens.danger : tokens.accent },
                    ]}
                  >
                    {item.title.trim().slice(0, 1) || '·'}
                  </Text>
                )}
              </View>
              <View style={styles.rowText}>
                <Text style={[styles.rowTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
                  {item.title}
                </Text>
                <Text style={[styles.rowSub, { color: tokens.textSecondary }]} numberOfLines={1}>
                  {item.status === 'creating'
                    ? `${strings.spaces.creatingBy(item.agentName)} · ${strings.spaces.waiting(Math.floor((now - item.updatedAt) / 60000))} · ${strings.spaces.viewProgress}`
                    : item.status === 'failed'
                      ? `${strings.spaces.createFailed} · ${strings.spaces.retry}`
                      : `${item.agentName} · ${ageLabel(item.updatedAt)}${item.pinned ? ` · ${strings.spaces.pinned}` : ''}`}
                  {(item.issues ?? []).some(
                    code => spaceIssueSeverity(code) === 'error',
                  )
                    ? ` · ${strings.spaces.needsFix}`
                    : ''}
                  {updatedIds.has(item.id) ? ` · ${strings.spaces.updated}` : ''}
                </Text>
              </View>
            </PressableScale>
            <IconButton
              label={`${item.title}, ${strings.spaces.moreActions}`}
              onPress={() => setMenuFor(item)}
              testID={`space-menu-button-${item.slug}`}
            >
              <Ellipsis size={20} color={tokens.textSecondary} />
            </IconButton>
          </View>
        )}
      />
      {open ? (
        <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setOpen(null)}>
          <SafeAreaView style={[styles.root, { backgroundColor: tokens.bg }]}>
            <View style={styles.sheetHeader}>
              {navState.depth > 1 ? (
                <IconButton
                  label={strings.spaces.back}
                  onPress={() => setNavBackSignal(n => n + 1)}
                  testID="space-nav-back"
                >
                  <ChevronLeft size={24} color={tokens.textPrimary} />
                </IconButton>
              ) : (
                <IconButton label={strings.common.close} onPress={() => setOpen(null)} testID="space-close">
                  <X size={22} color={tokens.textPrimary} />
                </IconButton>
              )}
              <Text style={[styles.sheetTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
                {navState.title || open.record.title}
              </Text>
              <View style={styles.sheetActions}>
                {savedTick ? (
                  <Text style={[styles.savedTick, { color: tokens.textSecondary }]}>
                    {strings.spaces.saved}
                  </Text>
                ) : null}
                {open.record.threadId ? (
                  <IconButton
                    label={strings.spaces.editWithExpert}
                    onPress={() =>
                      goExpert(open.record, strings.spaces.editDraft(open.record.title))
                    }
                    testID="space-edit"
                  >
                    <Pencil size={18} color={tokens.textPrimary} />
                  </IconButton>
                ) : null}
                <IconButton
                  label={strings.spaces.share}
                  onPress={() => {
                    if (!scope) return;
                    void loadSpaceHtml(scope, open.record.id).then(html => {
                      if (html) void shareText(html);
                    });
                  }}
                  testID="space-share"
                >
                  <Share size={18} color={tokens.textPrimary} />
                </IconButton>
                <IconButton
                  label={strings.spaces.reload}
                  onPress={() => {
                    armReadyTimer();
                    setReloadKey(key => key + 1);
                  }}
                  testID="space-reload"
                >
                  <RotateCw size={19} color={tokens.textPrimary} />
                </IconButton>
              </View>
            </View>
            {updatedIds.has(open.record.id) ? (
              <View
                style={[
                  styles.banner,
                  { backgroundColor: tokens.accentSoft, borderColor: tokens.borderSubtle },
                ]}
              >
                <Text style={[styles.bannerLine, { color: tokens.textPrimary }]}>
                  {strings.spaces.updatedHint}
                </Text>
                <PressableScale
                  style={[styles.bannerButton, { backgroundColor: tokens.accent }]}
                  accessibilityLabel={strings.spaces.reload}
                  onPress={() => {
                    setUpdatedIds(prev => {
                      const next = new Set(prev);
                      next.delete(open.record.id);
                      return next;
                    });
                    void openSpace(open.record);
                  }}
                  testID="space-reload-updated"
                >
                  <Text style={[styles.bannerButtonText, { color: tokens.textInverse }]}>
                    {strings.spaces.reload}
                  </Text>
                </PressableScale>
              </View>
            ) : null}
            {open.issues.some(issue => issue.severity === 'error') ? (
              <View
                style={[
                  styles.banner,
                  { backgroundColor: tokens.dangerSoft, borderColor: tokens.borderSubtle },
                ]}
              >
                <Text style={[styles.bannerTitle, { color: tokens.textPrimary }]}>
                  {strings.spaces.issuesTitle}
                </Text>
                {open.issues
                  .filter(issue => issue.severity === 'error')
                  .map(issue => (
                  <Text
                    key={issue.code}
                    style={[styles.bannerLine, { color: tokens.textSecondary }]}
                  >
                    · {strings.spaces.issue[issue.code]}
                  </Text>
                ))}
                <View style={styles.bannerActions}>
                  {open.record.threadId ? (
                    <PressableScale
                      style={[styles.bannerButton, { backgroundColor: tokens.accent }]}
                      accessibilityLabel={strings.spaces.sendRepair}
                      onPress={() =>
                        goExpert(
                          open.record,
                          buildSpaceRepairPrompt(open.record, open.issues),
                          true,
                        )
                      }
                      testID="space-send-repair"
                    >
                      <Text style={[styles.bannerButtonText, { color: tokens.textInverse }]}>
                        {strings.spaces.sendRepair}
                      </Text>
                    </PressableScale>
                  ) : null}
                  <PressableScale
                    style={styles.bannerGhost}
                    accessibilityLabel={strings.spaces.copyRepair}
                    onPress={() => void copyRepair()}
                    testID="space-copy-repair"
                  >
                    <Text style={[styles.bannerLine, { color: tokens.textSecondary }]}>
                      {strings.spaces.copyRepair}
                    </Text>
                  </PressableScale>
                </View>
              </View>
            ) : null}
            {scriptError ? (
              <View
                style={[
                  styles.banner,
                  { backgroundColor: tokens.dangerSoft, borderColor: tokens.borderSubtle },
                ]}
              >
                <Text style={[styles.bannerTitle, { color: tokens.textPrimary }]}>
                  {strings.spaces.scriptError}
                </Text>
                <Text
                  style={[styles.bannerLine, { color: tokens.textSecondary }]}
                  numberOfLines={2}
                >
                  {scriptError}
                </Text>
                <View style={styles.bannerActions}>
                  <PressableScale
                    style={[styles.bannerButton, { backgroundColor: tokens.accent }]}
                    accessibilityLabel={strings.spaces.retry}
                    onPress={() => {
                      armReadyTimer();
                      setReloadKey(key => key + 1);
                    }}
                    testID="space-retry"
                  >
                    <Text style={[styles.bannerButtonText, { color: tokens.textInverse }]}>
                      {strings.spaces.retry}
                    </Text>
                  </PressableScale>
                  <PressableScale
                    style={styles.bannerGhost}
                    accessibilityLabel={strings.spaces.dismiss}
                    onPress={() => setScriptError(null)}
                    testID="space-dismiss-error"
                  >
                    <Text style={[styles.bannerLine, { color: tokens.textSecondary }]}>
                      {strings.spaces.dismiss}
                    </Text>
                  </PressableScale>
                </View>
              </View>
            ) : null}
            <KeyboardInsetView style={styles.webWrap}>
              {open.miniApp ? (
                <SpaceMiniAppView
                  key={reloadKey}
                  app={open.miniApp}
                  initialState={open.initialState}
                  onStateChange={state => {
                    if (!scope) return;
                    void saveSpaceState(scope, open.record.id, state).then(() => {
                      setSavedTick(true);
                      if (savedTimer.current) clearTimeout(savedTimer.current);
                      savedTimer.current = setTimeout(() => setSavedTick(false), 1500);
                    });
                  }}
                  onNavState={nav => setNavState(nav)}
                  navBackSignal={navBackSignal}
                />
              ) : (
              <SpaceWebView
                key={reloadKey}
                html={open.html}
                onStateChange={state => {
                  if (!scope) return;
                  void saveSpaceState(scope, open.record.id, state).then(() => {
                    setSavedTick(true);
                    if (savedTimer.current) clearTimeout(savedTimer.current);
                    savedTimer.current = setTimeout(() => setSavedTick(false), 1500);
                  });
                }}
                onReady={() => {
                  setReady(true);
                  setSlow(false);
                  if (readyTimer.current) clearTimeout(readyTimer.current);
                }}
                onSpaceError={message => setScriptError(message)}
                onDeviceRequest={request => void handleDeviceRequest(request)}
                onNavState={nav => setNavState({ depth: nav.depth, title: nav.title })}
                onHaptic={kind => {
                  if (kind === 'selection') haptics.selection();
                  else if (kind === 'impact') haptics.impact();
                  else haptics.notify(kind);
                }}
                navBackSignal={navBackSignal}
                deviceResult={deviceResult}
              />
              )}
              {!ready && !open.miniApp ? (
                <View
                  style={[styles.loading, { backgroundColor: tokens.bg }]}
                  pointerEvents="none"
                >
                  <View style={styles.skeleton}>
                    <View style={[styles.skeletonBar, styles.skeletonTitle, { backgroundColor: tokens.fill }]} />
                    <View style={[styles.skeletonCard, { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle }]} />
                    <View style={[styles.skeletonBar, { backgroundColor: tokens.fill }]} />
                    <View style={[styles.skeletonBar, styles.skeletonShort, { backgroundColor: tokens.fill }]} />
                  </View>
                  <ActivityIndicator color={tokens.accent} />
                  <Text style={[styles.bannerLine, { color: tokens.textSecondary }]}>
                    {slow ? strings.spaces.loadSlow : strings.spaces.loading}
                  </Text>
                </View>
              ) : null}
            </KeyboardInsetView>
          </SafeAreaView>
        </Modal>
      ) : null}
      <ActionSheet
        visible={menuFor !== null}
        title={menuFor?.title ?? strings.spaces.title}
        cancelLabel={strings.common.cancel}
        dismissLabel={strings.common.close}
        onClose={() => setMenuFor(null)}
        testID="space-menu"
        items={
          menuFor
            ? [
                ...(menuFor.status === 'failed'
                  ? [
                      {
                        label: strings.spaces.retry,
                        testID: 'space-menu-retry',
                        onPress: () => void retryCreate(menuFor),
                      },
                    ]
                  : menuFor.status === 'creating'
                    ? [
                        {
                          label: strings.spaces.viewProgress,
                          testID: 'space-menu-progress',
                          onPress: () => goExpert(menuFor),
                        },
                      ]
                    : [
                        {
                          label: strings.spaces.openSpace,
                          testID: 'space-menu-open',
                          onPress: () => void openSpace(menuFor),
                        },
                        {
                          label: menuFor.pinned ? strings.spaces.unpin : strings.spaces.pin,
                          testID: 'space-menu-pin',
                          onPress: () => {
                            if (!scope) return;
                            void setSpacePinned(scope, menuFor.id, !menuFor.pinned).then(
                              setSpaces,
                            );
                          },
                        },
                      ]),
                ...(menuFor.threadId
                  ? [
                      {
                        label: strings.spaces.backToExpert,
                        testID: 'space-menu-expert',
                        onPress: () => goExpert(menuFor),
                      },
                    ]
                  : []),
                {
                  label: strings.spaces.share,
                  testID: 'space-menu-share',
                  onPress: () => {
                    if (!scope) return;
                    void loadSpaceHtml(scope, menuFor.id).then(html => {
                      if (html) void shareText(html);
                    });
                  },
                },
                {
                  label: strings.spaces.delete,
                  destructive: true,
                  testID: 'space-menu-delete',
                  onPress: () => confirmDelete(menuFor),
                },
              ]
            : []
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  list: { paddingTop: 16, gap: 8 },
  empty: { alignItems: 'center', gap: 8, paddingTop: 64 },
  emptyTitle: { ...typeScale.headline },
  emptyHint: { ...typeScale.subheadline, textAlign: 'center' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.actionCard,
    paddingHorizontal: 16,
    minHeight: 60,
  },
  rowMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 60 },
  rowText: { flex: 1, gap: 2 },
  tile: {
    width: 44,
    height: 44,
    borderRadius: radius.actionCard,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileInitial: { ...typeScale.headline },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
    marginHorizontal: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.actionCard,
    paddingHorizontal: 12,
    minHeight: 44,
  },
  searchInput: { flex: 1, ...typeScale.body, minHeight: 44 },
  loadingRows: { gap: 8 },
  exampleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: 8,
  },
  exampleChip: {
    minHeight: 44,
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 22,
    paddingHorizontal: 14,
  },
  exampleText: { ...typeScale.subheadline, fontWeight: '600' },
  rowTitle: { ...typeScale.body },
  rowSub: { ...typeScale.footnote },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, minHeight: 44 },
  sheetTitle: { ...typeScale.headline, flex: 1, textAlign: 'center' },
  sheetActions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  savedTick: { ...typeScale.footnote },
  skeleton: { width: '82%', maxWidth: 420, gap: 12 },
  skeletonBar: { height: 14, borderRadius: 7 },
  skeletonTitle: { width: '45%', height: 22, borderRadius: 11 },
  skeletonCard: {
    height: 120,
    borderRadius: radius.actionCard,
    borderWidth: StyleSheet.hairlineWidth,
  },
  skeletonShort: { width: '62%' },
  banner: {
    marginHorizontal: 16,
    marginBottom: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.actionCard,
    padding: 12,
    gap: 4,
  },
  bannerTitle: { ...typeScale.subheadline, fontWeight: '600' },
  bannerLine: { ...typeScale.footnote },
  bannerActions: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  bannerButton: {
    alignSelf: 'flex-start',
    minHeight: 44,
    justifyContent: 'center',
    borderRadius: radius.actionCard,
    paddingHorizontal: 14,
    marginTop: 4,
  },
  bannerButtonText: { ...typeScale.subheadline, fontWeight: '600' },
  bannerGhost: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  webWrap: { flex: 1 },
  loading: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
});
