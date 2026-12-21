import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Check, Search } from '@/platform/icons';

import {
  FileGlyph,
  FilePreviewSheet,
  fileSourceFor,
  useFilePreview,
  useOpenFile,
  viewerImageFor,
  type FileAccess,
  type ViewerImage,
} from '@/components/ChatFiles';
import { RemoteImage } from '@/platform/remote-image';
import { VideoPoster } from '@/platform/video-player';
import { ImageViewer } from '@/components/ImageViewer';
import { PressableScale } from '@/components/PressableScale';
import { ListGroup } from '@/components/List';
import { EmptyState, LoadErrorState, SkeletonList } from '@/components/ListStates';
import { SearchField } from '@/components/SearchField';
import { SegmentedControl } from '@/components/SegmentedControl';
import { ThreadsApi, historyAttachments } from '@/core/api/threads';
import {
  chatFileFromUserAttachment,
  chatFilesFromHistory,
  fileTypeLabel,
  serverUrl,
} from '@/core/chat/chat-files';
import {
  filterResources,
  makeResourceItem,
  mergeResources,
  parseHiddenResources,
  type ResourceCategory,
  type ResourceItem,
} from '@/core/resources';
import { cacheScope } from '@/core/data-cache';
import {
  MAIN_CHAT_DATA_THREAD_TITLE,
  MAIN_CHAT_ROUTER_THREAD_TITLE,
  MAIN_CHAT_THREAD_TITLE,
} from '@/core/main-chat';
import { useAppShell } from '@/features/app-shell';
import { readDataCache, writeDataCache } from '@/platform/data-cache';
import { useAuth } from '@/features/auth';
import { useI18n } from '@/i18n/I18nProvider';
import { shareFile } from '@/platform/file-opener';
import { haptics } from '@/platform/haptics';
import { MenuPickerRow } from '@/platform/menu-picker-row';
import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { expoSecureStorage } from '@/platform/secure-store';
import { useTabBarFootprint } from '@/platform/tab-bar';
import {
  continuousCorners,
  layout,
  radius,
  typeScale,
  useReadableGutters,
  useTokens,
} from '@/theme';

const HIDDEN_KEY = 'resources.hidden';

/**
 * Resource library: aggregates delivered/attached files across every
 * expert's recent conversations. Pure client aggregation over thread
 * history; removing an item only hides it from this library (the server
 * file and conversation stay untouched).
 */
export function ResourcesScreen() {
  const tokens = useTokens();
  const { t: strings } = useI18n();
  const router = useRouter();
  const tabBarFootprint = useTabBarFootprint();
  const gutters = useReadableGutters();
  const { drawerGroups } = useAppShell();
  const { baseUrl, token, httpClient, user } = useAuth();
  const [items, setItems] = useState<ResourceItem[]>([]);
  const [loading, setLoading] = useState(true);
  // Every history read failed and no cache is showing: an error with a
  // retry, never the "no resources yet" empty state.
  const [loadFailed, setLoadFailed] = useState(false);
  const [category, setCategory] = useState<ResourceCategory>('all');
  const [query, setQuery] = useState('');
  const [agentId, setAgentId] = useState<string | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [viewer, setViewer] = useState<ViewerImage | null>(null);
  const previewState = useFilePreview();

  const access = useMemo(
    () => ({
      baseUrl: baseUrl ?? '',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      scope: `${baseUrl ?? ''}\n${user?.id ?? ''}`,
    }),
    [baseUrl, token, user?.id],
  );

  const { open: openFileItem, busyKey } = useOpenFile(access, setViewer, previewState.preview.show);

  useEffect(() => {
    void expoSecureStorage
      .get(HIDDEN_KEY)
      .then(raw => setHidden(parseHiddenResources(raw)))
      .catch(() => undefined);
  }, []);

  const itemsRef = useRef<ResourceItem[]>([]);
  const lastAlertRef = useRef(0);
  const loadRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const load = useCallback(async () => {
    const scope = cacheScope(baseUrl, user?.id ?? null);
    // Cached library first; aggregation refreshes it in the background.
    if (scope && itemsRef.current.length === 0) {
      const cached = await readDataCache<ResourceItem[]>(scope, 'resources');
      if (cached && cached.length > 0 && itemsRef.current.length === 0) {
        itemsRef.current = cached;
        setItems(cached);
        setLoading(false);
      }
    }
    if (itemsRef.current.length === 0) {
      setLoading(true);
    }
    let failures = 0;
    let attempts = 0;
    const api = new ThreadsApi(httpClient);
    const collected: ResourceItem[] = [];
    const agents =
      drawerGroups.length > 0
        ? drawerGroups
        : [{ agentId: 'main', name: strings.chat.agentName, items: [] }];
    for (const group of agents) {
      let threads = group.items.map(t => ({ thread_id: t.threadId, title: t.title }));
      if (threads.length === 0) {
        try {
          threads = (await api.list(group.agentId, 30)).map(t => ({
            thread_id: t.thread_id,
            title: t.title ?? '',
          }));
        } catch {
          failures += 1;
          continue;
        }
      }
      // Main-chat/router threads are machinery with no delivered files;
      // scanning them wastes history calls and would label rows 主聊.
      const scannable = threads.filter(thread => {
        const title = thread.title.trim();
        return (
          title !== MAIN_CHAT_THREAD_TITLE &&
          title !== MAIN_CHAT_ROUTER_THREAD_TITLE &&
          title !== MAIN_CHAT_DATA_THREAD_TITLE
        );
      });
      for (const thread of scannable.slice(0, 30)) {
        attempts += 1;
        try {
          const page = await api.history(group.agentId, thread.thread_id, { limit: 100 });
          for (const message of page.messages) {
            const at =
              message.timestamp ?? (message.created_at ? Date.parse(message.created_at) : 0);
            for (const file of chatFilesFromHistory(message, group.agentId)) {
              collected.push(
                makeResourceItem({
                  file,
                  agentId: group.agentId,
                  agentName: group.name,
                  threadId: thread.thread_id,
                  threadTitle: thread.title,
                  at: Number.isFinite(at) ? at : 0,
                }),
              );
            }
            for (const attachment of historyAttachments(group.agentId, message) ?? []) {
              const file = chatFileFromUserAttachment(group.agentId, attachment);
              if (file) {
                collected.push(
                  makeResourceItem({
                    file,
                    agentId: group.agentId,
                    agentName: group.name,
                    threadId: thread.thread_id,
                    threadTitle: thread.title,
                    at: Number.isFinite(at) ? at : 0,
                  }),
                );
              }
            }
          }
        } catch {
          failures += 1;
          // One unreadable thread must not blank the library.
        }
      }
    }
    const merged = mergeResources(collected);
    if (merged.length > 0 || itemsRef.current.length === 0) {
      itemsRef.current = merged;
      setItems(merged);
      if (scope && merged.length > 0) {
        void writeDataCache(scope, 'resources', merged);
      }
    }
    setLoading(false);
    setLoadFailed(attempts > 0 && failures >= attempts && itemsRef.current.length === 0);
    // Everything failed while cached rows are showing: say so, keep them.
    const now = Date.now();
    if (
      attempts > 0 &&
      failures >= attempts &&
      itemsRef.current.length > 0 &&
      now - lastAlertRef.current > 60_000
    ) {
      lastAlertRef.current = now;
      Alert.alert(strings.loadError.title, strings.loadError.refreshFailed, [
        { text: strings.common.cancel, style: 'cancel' },
        { text: strings.loadError.retry, onPress: () => void loadRef.current() },
      ]);
    }
  }, [drawerGroups, httpClient, strings, baseUrl, user]);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);
  useEffect(() => {
    // Loading the library is the external-system sync.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const visible = useMemo(
    () => filterResources(items, { category, query, agentId, hidden }),
    [items, category, query, agentId, hidden],
  );
  const agents = useMemo(
    () => [...new Map(items.map(i => [i.agentId, i.agentName])).entries()],
    [items],
  );

  const persistHidden = (next: Set<string>) => {
    setHidden(next);
    void expoSecureStorage.set(HIDDEN_KEY, JSON.stringify([...next])).catch(() => undefined);
  };

  const toggleSelect = (id: string) => {
    haptics.selection();
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const removeSelected = () => {
    persistHidden(new Set([...hidden, ...selected]));
    setSelected(new Set());
  };

  const shareSelected = async () => {
    for (const item of visible.filter(i => selected.has(i.id))) {
      try {
        await shareFile(fileSourceFor(item.file, access));
      } catch {
        // Keep sharing the rest.
      }
    }
  };

  const openItem = (item: ResourceItem) => {
    if (selected.size > 0) {
      toggleSelect(item.id);
      return;
    }
    // Pictures go full-screen; video/documents/archives open the
    // preview sheet (play, office render, entry list, open-with).
    openFileItem(item.file);
  };
  const grid = category === 'image' || category === 'video';
  const filtered = query.trim().length > 0 || category !== 'all' || agentId !== null;
  const clearFilters = () => {
    setQuery('');
    setCategory('all');
    setAgentId(null);
  };

  return (
    <View style={[styles.screen, { backgroundColor: tokens.groupedBg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader
          title={strings.resources.title}
          subtitle={
            !loading && visible.length > 0 ? strings.resources.count(visible.length) : undefined
          }
          onBack={() => router.back()}
        />
        <View style={[styles.controls, gutters]}>
          <SearchField
            value={query}
            onChangeText={setQuery}
            placeholder={strings.resources.search}
            clearLabel={strings.common.cancel}
          />
          <SegmentedControl
            accessibilityLabel={strings.resources.title}
            value={category}
            onChange={setCategory}
            options={[
              { id: 'all', label: strings.resources.all },
              { id: 'image', label: strings.resources.images },
              { id: 'video', label: strings.resources.videos },
              { id: 'audio', label: strings.resources.audio },
              { id: 'file', label: strings.resources.files },
            ]}
          />
          {agents.length > 1 ? (
            <ListGroup>
              <MenuPickerRow
                title={strings.resources.expertFilter}
                value={agentId ?? 'all'}
                options={[
                  { id: 'all', label: strings.resources.allExperts, symbol: 'person.2' },
                  ...agents.map(([id, name]) => ({ id, label: name, symbol: 'person' })),
                ]}
                onChange={next => {
                  haptics.selection();
                  setAgentId(next === 'all' ? null : next);
                }}
                cancelLabel={strings.common.cancel}
                dismissLabel={strings.common.close}
                testID="resources-agent-filter"
                last
              />
            </ListGroup>
          ) : null}
          {selected.size > 0 ? (
            <View
              style={[
                styles.actions,
                continuousCorners,
                { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
              ]}
            >
              <Text style={{ color: tokens.textSecondary }}>
                {strings.resources.selected(selected.size)}
              </Text>
              <PressableScale
                accessibilityRole="button"
                testID="resources-share"
                onPress={() => void shareSelected()}
                style={styles.action}
              >
                <Text style={{ color: tokens.accent }}>{strings.resources.share}</Text>
              </PressableScale>
              <PressableScale
                accessibilityRole="button"
                testID="resources-remove"
                onPress={removeSelected}
                style={styles.action}
              >
                <Text style={{ color: tokens.danger }}>{strings.resources.remove}</Text>
              </PressableScale>
            </View>
          ) : null}
        </View>
        {loading ? (
          <View style={[styles.skeletonWrap, gutters]}>
            <SkeletonList rows={5} />
          </View>
        ) : loadFailed && items.length === 0 ? (
          <LoadErrorState
            title={strings.resources.errorTitle}
            error="network"
            onRetry={() => void load()}
            retryTestID="resources-retry"
          />
        ) : visible.length === 0 ? (
          filtered ? (
            <EmptyState
              icon={<Search size={34} color={tokens.textSecondary} />}
              title={strings.resources.noResults}
              hint={strings.resources.noResultsHint}
              action={{
                label: strings.resources.clearFilters,
                onPress: clearFilters,
                testID: 'resources-clear-filters',
              }}
            />
          ) : (
            <View style={styles.emptyWrap}>
              <View
                style={[
                  styles.emptyBadge,
                  continuousCorners,
                  { backgroundColor: tokens.overlaySubtle },
                ]}
              >
                <FileGlyph kind="other" label="" />
              </View>
              <Text style={[styles.empty, { color: tokens.textSecondary }]}>
                {strings.resources.empty}
              </Text>
            </View>
          )
        ) : (
          <FlatList
            key={grid ? 'resources-grid' : 'resources-list'}
            data={visible}
            numColumns={grid ? 3 : 1}
            keyExtractor={item => item.id}
            initialNumToRender={12}
            maxToRenderPerBatch={9}
            windowSize={7}
            contentContainerStyle={[styles.list, gutters, { paddingBottom: tabBarFootprint + 24 }]}
            columnWrapperStyle={grid ? styles.gridRow : undefined}
            showsVerticalScrollIndicator={false}
            showsHorizontalScrollIndicator={false}
            renderItem={({ item }) =>
              grid ? (
                <PressableScale
                  accessibilityRole="button"
                  accessibilityLabel={item.file.name || strings.resources.unnamed}
                  testID={`resource-${item.id}`}
                  onLongPress={() => toggleSelect(item.id)}
                  onPress={() => openItem(item)}
                  style={styles.gridCell}
                >
                  <View
                    style={[
                      styles.gridThumb,
                      continuousCorners,
                      { backgroundColor: tokens.overlaySubtle, borderColor: tokens.borderSubtle },
                    ]}
                  >
                    <ResourceThumb item={item} access={access} />
                    {item.category === 'video' ? (
                      <Text style={[styles.playMark, { color: tokens.textInverse }]}>▶</Text>
                    ) : null}
                    {selected.has(item.id) ? (
                      <View style={[styles.checkBadge, { backgroundColor: tokens.accent }]}>
                        <Check size={14} color={tokens.textInverse} />
                      </View>
                    ) : null}
                    {busyKey === item.file.key ? (
                      <ActivityIndicator style={styles.busyBadge} color={tokens.accent} />
                    ) : null}
                  </View>
                  <Text numberOfLines={1} style={[styles.gridName, { color: tokens.textPrimary }]}>
                    {item.file.name || strings.resources.unnamed}
                  </Text>
                  <Text numberOfLines={1} style={[styles.meta, { color: tokens.textSecondary }]}>
                    {item.agentName}
                    {item.at > 0 ? ` · ${new Date(item.at).toLocaleDateString()}` : ''}
                  </Text>
                </PressableScale>
              ) : (
                <PressableScale
                  accessibilityRole="button"
                  testID={`resource-${item.id}`}
                  onLongPress={() => toggleSelect(item.id)}
                  onPress={() => openItem(item)}
                  style={[
                    styles.row,
                    { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
                  ]}
                >
                  <View style={styles.rowHead}>
                    <View
                      style={[
                        styles.rowThumb,
                        continuousCorners,
                        { backgroundColor: tokens.overlaySubtle },
                      ]}
                    >
                      <ResourceThumb item={item} access={access} />
                      {item.category === 'video' ? (
                        <Text style={[styles.playMarkSmall, { color: tokens.textInverse }]}>▶</Text>
                      ) : null}
                    </View>
                    <View style={styles.rowTitles}>
                      <Text numberOfLines={1} style={[styles.name, { color: tokens.textPrimary }]}>
                        {item.file.name || strings.resources.unnamed}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[styles.meta, { color: tokens.textSecondary }]}
                      >
                        {item.agentName} · {item.threadTitle}
                        {item.at > 0 ? ` · ${new Date(item.at).toLocaleDateString()}` : ''}
                      </Text>
                    </View>
                    {busyKey === item.file.key ? (
                      <ActivityIndicator color={tokens.accent} />
                    ) : selected.has(item.id) ? (
                      <Check size={20} color={tokens.accent} />
                    ) : null}
                  </View>
                  <PressableScale
                    accessibilityRole="button"
                    testID={`resource-open-thread-${item.threadId}`}
                    onPress={() =>
                      router.push({
                        pathname: '/chat/[threadId]',
                        params: {
                          threadId: item.threadId,
                          agent: item.agentId,
                          title: item.threadTitle,
                        },
                      })
                    }
                    style={styles.openThread}
                  >
                    <Text style={{ color: tokens.accent }}>{strings.resources.openThread}</Text>
                  </PressableScale>
                </PressableScale>
              )
            }
          />
        )}
      </SafeAreaView>
      {viewer ? <ImageViewer image={viewer} onClose={() => setViewer(null)} /> : null}
      <FilePreviewSheet previewState={previewState} />
    </View>
  );
}

/** What a resource looks like before opening: picture, poster frame, glyph. */
function ResourceThumb({ item, access }: { item: ResourceItem; access: FileAccess }) {
  if (item.category === 'image') {
    const image = viewerImageFor(item.file, access, item.file.name);
    return (
      <RemoteImage
        uri={image.uri}
        headers={image.headers}
        style={styles.thumbFill}
        contentFit="cover"
        cachePolicy="memory-disk"
        recyclingKey={item.id}
      />
    );
  }
  if (item.category === 'video' && item.file.url) {
    return (
      <VideoPoster
        source={{ uri: serverUrl(access.baseUrl, item.file.url), headers: access.headers }}
        style={styles.thumbFill}
      />
    );
  }
  return (
    <View style={[styles.thumbFill, styles.glyphCenter]}>
      <FileGlyph kind={item.file.kind} label={fileTypeLabel(item.file.name) ?? ''} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safe: { flex: 1 },
  controls: { gap: 12, paddingTop: 8 },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
  },
  action: { minHeight: layout.hitTarget, justifyContent: 'center' },
  skeletonWrap: { paddingTop: 16 },
  emptyWrap: { alignItems: 'center', gap: 16, marginTop: 64, paddingHorizontal: 32 },
  emptyBadge: {
    width: 64,
    height: 64,
    borderRadius: radius.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  empty: { ...typeScale.body, textAlign: 'center' },
  list: { gap: 12, paddingTop: 16 },
  row: {
    borderRadius: radius.card,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 10,
  },
  rowHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowTitles: { flex: 1, gap: 2 },
  name: { ...typeScale.body, fontWeight: '600' },
  meta: { ...typeScale.footnote },
  openThread: { minHeight: layout.hitTarget, justifyContent: 'center', alignSelf: 'flex-start' },
  gridRow: { gap: 12 },
  gridCell: { flex: 1, gap: 4, paddingBottom: 8 },
  gridThumb: {
    aspectRatio: 1,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  gridName: { ...typeScale.footnote, fontWeight: '600' },
  rowThumb: {
    width: 56,
    height: 56,
    borderRadius: radius.card,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbFill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  glyphCenter: { alignItems: 'center', justifyContent: 'center' },
  playMark: { ...typeScale.title3, position: 'absolute' },
  playMarkSmall: { ...typeScale.subheadline, position: 'absolute' },
  checkBadge: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 22,
    height: 22,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  busyBadge: { position: 'absolute' },
});
