import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Modal, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { LayoutGrid, Trash2, X } from '@/platform/icons';

import { IconButton } from '@/components/IconButton';
import { PressableScale } from '@/components/PressableScale';
import { cacheScope } from '@/core/data-cache';
import { buildSpaceHtml, spaceSlugFromPath, type SpaceRecord } from '@/core/spaces';
import type { ResourceItem } from '@/core/resources';
import { fileSourceFor } from '@/components/ChatFiles';
import { readDataCache } from '@/platform/data-cache';
import { readCachedFileText } from '@/platform/file-opener';
import { useAuth } from '@/features/auth';
import {
  loadSpaceHtml,
  loadSpaceRegistry,
  loadSpaceState,
  registerSpace,
  removeSpace,
  saveSpaceState,
} from '@/features/spaces-store';
import { useI18n } from '@/i18n/I18nProvider';
import { SpaceWebView } from '@/platform/space-webview';
import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { useTabBarFootprint } from '@/platform/tab-bar';
import { radius, typeScale, useReadableGutters, useTheme } from '@/theme';

/**
 * Spaces: interactive pages experts produced (spaces/<slug>.html in their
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
  const { baseUrl, token, user } = useAuth();
  const scope = useMemo(() => cacheScope(baseUrl, user?.id ?? null), [baseUrl, user?.id]);
  const [spaces, setSpaces] = useState<SpaceRecord[]>([]);
  const [open, setOpen] = useState<{ record: SpaceRecord; html: string } | null>(null);

  useEffect(() => {
    if (!scope) return;
    void (async () => {
      setSpaces(await loadSpaceRegistry(scope));
      // Discover spaces experts delivered as files (spaces/<slug>.html)
      // from the resource-library cache and register them into the
      // dedicated space store; re-registering keeps local state.
      const resources = await readDataCache<ResourceItem[]>(scope, 'resources');
      let changed = false;
      for (const item of resources ?? []) {
        const slug = spaceSlugFromPath(item.file.key) ?? spaceSlugFromPath(item.file.name);
        if (!slug) continue;
        try {
          const html = await readCachedFileText(
            fileSourceFor(item.file, {
              baseUrl: baseUrl ?? '',
              headers: token ? { Authorization: `Bearer ${token}` } : undefined,
              scope,
            }),
          );
          const record = await registerSpace(scope, {
            slug,
            agentId: item.agentId,
            agentName: item.agentName,
            sourcePath: `spaces/${slug}.html`,
            html,
          });
          if (record) changed = true;
        } catch {
          // One unreadable delivery must not blank the space list.
        }
      }
      if (changed) setSpaces(await loadSpaceRegistry(scope));
    })();
  }, [scope, baseUrl, token]);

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
      setOpen({
        record,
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
          },
          state,
        ),
      });
    },
    [scope, strings, tokens, resolvedMode],
  );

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

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: tokens.bg }]} edges={TOP_EDGES}>
      <ScreenHeader
        title={strings.spaces.title}
        onBack={() => router.back()}
      />
      <FlatList
        data={spaces}
        keyExtractor={item => item.id}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[gutters, styles.list, { paddingBottom: tabBarFootprint }]}
        ListEmptyComponent={
          <View style={styles.empty}>
            <LayoutGrid size={36} color={tokens.textTertiary} />
            <Text style={[styles.emptyTitle, { color: tokens.textPrimary }]}>
              {strings.spaces.empty}
            </Text>
            <Text style={[styles.emptyHint, { color: tokens.textSecondary }]}>
              {strings.spaces.emptyHint}
            </Text>
          </View>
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
              accessibilityLabel={strings.spaces.openSpace}
              onPress={() => void openSpace(item)}
              testID={`space-${item.slug}`}
            >
              <LayoutGrid size={22} color={tokens.accent} />
              <View style={styles.rowText}>
                <Text style={[styles.rowTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
                  {item.title}
                </Text>
                <Text style={[styles.rowSub, { color: tokens.textSecondary }]} numberOfLines={1}>
                  {strings.spaces.updatedBy(item.agentName)}
                </Text>
              </View>
            </PressableScale>
            <IconButton
              label={strings.spaces.delete}
              onPress={() => confirmDelete(item)}
              testID={`space-delete-${item.slug}`}
            >
              <Trash2 size={19} color={tokens.textSecondary} />
            </IconButton>
          </View>
        )}
      />
      {open ? (
        <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setOpen(null)}>
          <SafeAreaView style={[styles.root, { backgroundColor: tokens.bg }]}>
            <View style={styles.sheetHeader}>
              <IconButton label={strings.common.close} onPress={() => setOpen(null)} testID="space-close">
                <X size={22} color={tokens.textPrimary} />
              </IconButton>
              <Text style={[styles.sheetTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
                {open.record.title}
              </Text>
              <View style={styles.sheetSpacer} />
            </View>
            <SpaceWebView
              html={open.html}
              onStateChange={state => {
                if (scope) void saveSpaceState(scope, open.record.id, state);
              }}
            />
          </SafeAreaView>
        </Modal>
      ) : null}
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
  rowTitle: { ...typeScale.body },
  rowSub: { ...typeScale.footnote },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, minHeight: 44 },
  sheetTitle: { ...typeScale.headline, flex: 1, textAlign: 'center' },
  sheetSpacer: { width: 44 },
});
