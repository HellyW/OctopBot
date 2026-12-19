import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Check, File, Film, Image as ImageIcon, Music } from '@/platform/icons';

import {
  AssistantFiles,
  fileSourceFor,
  viewerImageFor,
  type ViewerImage,
} from '@/components/ChatFiles';
import { ImageViewer } from '@/components/ImageViewer';
import { PressableScale } from '@/components/PressableScale';
import { SearchField } from '@/components/SearchField';
import { SegmentedControl } from '@/components/SegmentedControl';
import { ThreadsApi, historyAttachments } from '@/core/api/threads';
import { chatFileFromUserAttachment, chatFilesFromHistory } from '@/core/chat/chat-files';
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
  const [category, setCategory] = useState<ResourceCategory>('all');
  const [query, setQuery] = useState('');
  const [agentId, setAgentId] = useState<string | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [viewer, setViewer] = useState<ViewerImage | null>(null);

  const access = useMemo(
    () => ({
      baseUrl: baseUrl ?? '',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      scope: `${baseUrl ?? ''}\n${user?.id ?? ''}`,
    }),
    [baseUrl, token, user?.id],
  );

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

  const iconFor = (item: ResourceItem) =>
    item.category === 'image' ? (
      <ImageIcon size={20} color={tokens.accent} />
    ) : item.category === 'video' ? (
      <Film size={20} color={tokens.accent} />
    ) : item.category === 'audio' ? (
      <Music size={20} color={tokens.accent} />
    ) : (
      <File size={20} color={tokens.accent} />
    );

  return (
    <View style={[styles.screen, { backgroundColor: tokens.groupedBg }]}>
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader title={strings.resources.title} onBack={() => router.back()} />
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
            <ScrollView
              horizontal
              testID="resources-agent-filter"
              accessibilityLabel={strings.resources.expertFilter}
              contentContainerStyle={styles.chips}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              showsHorizontalScrollIndicator={false}
            >
              <PressableScale
                accessibilityRole="button"
                accessibilityState={{ selected: agentId === null }}
                testID="resources-agent-all"
                onPress={() => setAgentId(null)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: agentId === null ? tokens.accent : tokens.overlaySubtle,
                    borderColor: agentId === null ? tokens.accent : tokens.borderSubtle,
                  },
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={[
                    styles.chipText,
                    {
                      color: agentId === null ? tokens.textInverse : tokens.textPrimary,
                      fontWeight: agentId === null ? '600' : '400',
                    },
                  ]}
                >
                  {strings.resources.all}
                </Text>
              </PressableScale>
              {agents.map(([id, name]) => (
                <PressableScale
                  key={id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: agentId === id }}
                  testID={`resources-agent-${id}`}
                  onPress={() => setAgentId(id)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: agentId === id ? tokens.accent : tokens.overlaySubtle,
                      borderColor: agentId === id ? tokens.accent : tokens.borderSubtle,
                    },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.chipText,
                      {
                        color: agentId === id ? tokens.textInverse : tokens.textPrimary,
                        fontWeight: agentId === id ? '600' : '400',
                      },
                    ]}
                  >
                    {name}
                  </Text>
                </PressableScale>
              ))}
            </ScrollView>
          ) : null}
          {selected.size > 0 ? (
            <View style={styles.actions}>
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
          <ActivityIndicator style={styles.loading} color={tokens.accent} />
        ) : visible.length === 0 ? (
          <Text style={[styles.empty, { color: tokens.textSecondary }]}>
            {strings.resources.empty}
          </Text>
        ) : (
          <FlatList
            data={visible}
            keyExtractor={item => item.id}
            contentContainerStyle={[styles.list, gutters, { paddingBottom: tabBarFootprint + 24 }]}
            showsVerticalScrollIndicator={false}
            showsHorizontalScrollIndicator={false}
            renderItem={({ item }) => (
              <PressableScale
                accessibilityRole="button"
                testID={`resource-${item.id}`}
                onLongPress={() => toggleSelect(item.id)}
                onPress={() => {
                  if (selected.size > 0) toggleSelect(item.id);
                  else if (item.category === 'image')
                    setViewer(
                      viewerImageFor(item.file, access, item.file.name || strings.chat.image),
                    );
                }}
                style={[
                  styles.row,
                  { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
                ]}
              >
                <View style={styles.rowHead}>
                  {iconFor(item)}
                  <View style={styles.rowTitles}>
                    <Text numberOfLines={1} style={[styles.name, { color: tokens.textPrimary }]}>
                      {item.file.name || strings.resources.unnamed}
                    </Text>
                    <Text numberOfLines={1} style={[styles.meta, { color: tokens.textSecondary }]}>
                      {item.agentName} · {item.threadTitle}
                      {item.at > 0 ? ` · ${new Date(item.at).toLocaleDateString()}` : ''}
                    </Text>
                  </View>
                  {selected.has(item.id) ? <Check size={20} color={tokens.accent} /> : null}
                </View>
                {item.category !== 'image' ? (
                  <AssistantFiles files={[item.file]} access={access} onOpenImage={setViewer} />
                ) : null}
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
            )}
          />
        )}
      </SafeAreaView>
      {viewer ? <ImageViewer image={viewer} onClose={() => setViewer(null)} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safe: { flex: 1 },
  controls: { gap: 12, paddingTop: 8 },
  chips: { flexDirection: 'row', flexWrap: 'nowrap', gap: 8, paddingEnd: 4 },
  chip: {
    minHeight: layout.hitTarget,
    maxWidth: 220,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipText: { ...typeScale.subheadline },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  action: { minHeight: layout.hitTarget, justifyContent: 'center' },
  loading: { marginTop: 48 },
  empty: { ...typeScale.body, textAlign: 'center', marginTop: 48, paddingHorizontal: 24 },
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
});
