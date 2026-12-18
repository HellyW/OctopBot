import { useCallback, useRef, useState, useEffect } from 'react';
import { Alert, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, useRouter } from 'expo-router';
import { BookOpen, Plus } from 'lucide-react-native';

import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { ActionSheet } from '@/platform/action-sheet';
import { EmptyState, LoadErrorState, RefreshNotice, SkeletonList } from '@/components/ListStates';
import { PressableHighlight } from '@/components/PressableHighlight';
import type { KnowledgeBase } from '@/core/api/types';
import { KnowledgeApi } from '@/core/api/knowledge';
import { classifyLoadError, type LoadErrorKind } from '@/core/api/load-error';
import { canCreateKnowledgeBase, canWriteKnowledgeBase } from '@/core/knowledge/access';
import { cacheScope } from '@/core/data-cache';
import { useAuth } from '@/features/auth';
import { readDataCache, writeDataCache } from '@/platform/data-cache';
import { KnowledgeFormSheet } from '@/features/KnowledgeFormSheet';
import { knowledgeErrorMessage } from '@/features/knowledge-errors';
import {
  useGatedLoad,
  useTransitionGate,
  type TransitionAwareNavigation,
} from '@/features/use-transition-gate';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import {
  continuousCorners,
  layout,
  radius,
  typeScale,
  useTokens,
  useReadableGutters,
} from '@/theme';

type BaseForm = { kind: 'create' } | { kind: 'rename'; base: KnowledgeBase };

/**
 * Knowledge-base list, opened from the drawer. Users with the knowledge
 * permission create bases from the header; bases they own (all of them for
 * an admin) take rename / delete from a long press. Shared bases owned by
 * someone else stay read-only, with no actions offered.
 */
export function KnowledgeListScreen() {
  const tokens = useTokens();
  const { t: strings } = useI18n();
  const { httpClient, user, ready, baseUrl } = useAuth();
  const router = useRouter();
  const navigation = useNavigation<TransitionAwareNavigation>();
  const insets = useSafeAreaInsets();
  const gutters = useReadableGutters();
  // The first bases fetch waits out the push so a fast LAN reply can never
  // land its render mid-transition.
  const { waitSettled } = useTransitionGate(navigation);

  const [bases, setBases] = useState<KnowledgeBase[] | null>(null);
  const [loadError, setLoadError] = useState<LoadErrorKind | null>(null);
  const [pending, setPending] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const requestSeq = useRef(0);
  const [actionBase, setActionBase] = useState<KnowledgeBase | null>(null);
  const [form, setForm] = useState<BaseForm | null>(null);
  // A fresh key per opening resets the form's fields.
  const [formKey, setFormKey] = useState(0);
  // A created base opens once its sheet has left the screen.
  const openAfterDismiss = useRef<string | null>(null);

  const canCreate = canCreateKnowledgeBase(user);

  const basesRef = useRef<KnowledgeBase[] | null>(null);
  const lastAlertRef = useRef(0);
  const loadRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const load = useCallback((): Promise<void> => {
    requestSeq.current += 1;
    const seq = requestSeq.current;
    const scope = cacheScope(baseUrl, user?.id ?? null);
    // Cached bases first; the network answer replaces them when it lands.
    if (scope && basesRef.current === null) {
      void readDataCache<KnowledgeBase[]>(scope, 'knowledge-bases').then(cached => {
        if (cached && basesRef.current === null) {
          basesRef.current = cached;
          setBases(cached);
          setPending(false);
        }
      });
    }
    return (async () => {
      try {
        const next = await new KnowledgeApi(httpClient).bases();
        if (seq !== requestSeq.current) {
          return;
        }
        basesRef.current = next;
        setBases(next);
        setLoadError(null);
        if (scope) {
          void writeDataCache(scope, 'knowledge-bases', next);
        }
      } catch (error) {
        if (seq !== requestSeq.current) {
          return;
        }
        // Bases already on screen stay; a first load shows the error state.
        setLoadError(classifyLoadError(error));
        const now = Date.now();
        if (basesRef.current !== null && now - lastAlertRef.current > 60_000) {
          lastAlertRef.current = now;
          Alert.alert(strings.loadError.title, strings.loadError.refreshFailed, [
            { text: strings.common.cancel, style: 'cancel' },
            { text: strings.loadError.retry, onPress: () => void loadRef.current() },
          ]);
        }
      } finally {
        if (seq === requestSeq.current) {
          setPending(false);
          setRefreshing(false);
        }
      }
    })();
  }, [httpClient, baseUrl, user, strings]);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useGatedLoad(waitSettled, ready && !!user, load);

  const onRefresh = () => {
    setRefreshing(true);
    void load();
  };

  const retry = () => {
    setPending(true);
    setLoadError(null);
    void load();
  };

  const openForm = (next: BaseForm) => {
    setFormKey(key => key + 1);
    setForm(next);
  };

  const openCreate = () => {
    haptics.selection();
    openForm({ kind: 'create' });
  };

  const api = new KnowledgeApi(httpClient);

  const submitForm = async (name: string, description: string): Promise<string | null> => {
    if (!form) {
      return null;
    }
    try {
      if (form.kind === 'create') {
        const created = await api.createBase(name, description.trim());
        setBases(prev => [created, ...(prev ?? [])]);
        // A new base is empty: open it so the next step (adding to it) is one tap.
        openAfterDismiss.current = created.knowledge_base_id;
      } else {
        const kbId = form.base.knowledge_base_id;
        const updated = await api.renameBase(kbId, name);
        setBases(
          prev =>
            prev?.map(b =>
              b.knowledge_base_id === kbId ? { ...b, name: updated.name || name } : b,
            ) ?? prev,
        );
      }
      return null;
    } catch (error) {
      return knowledgeErrorMessage(strings, error);
    }
  };

  const deleteBase = (base: KnowledgeBase) => {
    const kbId = base.knowledge_base_id;
    // Optimistic: the row leaves now; a failure reloads the truth.
    setBases(prev => prev?.filter(b => b.knowledge_base_id !== kbId) ?? prev);
    api
      .deleteBase(kbId)
      .then(() => haptics.impact('medium'))
      .catch((error: unknown) => {
        haptics.notify('error');
        Alert.alert(strings.knowledge.actionFailed, knowledgeErrorMessage(strings, error));
        void load();
      });
  };

  const confirmDelete = (base: KnowledgeBase) => {
    haptics.notify('warning');
    Alert.alert(strings.knowledge.deleteBaseTitle(base.name), strings.knowledge.deleteBaseMessage, [
      { text: strings.common.cancel, style: 'cancel' },
      {
        text: strings.knowledge.delete,
        style: 'destructive',
        onPress: () => deleteBase(base),
      },
    ]);
  };

  // The root stack is anchored on the tabs, so there is always a screen to
  // go back to — a deep link lands on top of the chat home.
  const goBack = () => {
    router.back();
  };

  return (
    <View style={[styles.screen, { backgroundColor: tokens.bg }]} testID="knowledge-list">
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader
          title={strings.knowledge.title}
          onBack={goBack}
          onCompose={canCreate ? openCreate : undefined}
          composeLabel={strings.knowledge.newBase}
          composeIcon={<Plus size={22} color={tokens.textBody} />}
          composeSymbol="plus"
        />
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={[styles.content, gutters, { paddingBottom: insets.bottom + 24 }]}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={tokens.accent}
            />
          }
        >
          {bases !== null && loadError !== null ? (
            <View style={styles.notice}>
              <RefreshNotice onRetry={onRefresh} testID="knowledge-list-refresh-failed" />
            </View>
          ) : null}
          {bases === null && loadError !== null ? (
            <LoadErrorState
              title={strings.knowledge.errorTitle}
              error={loadError}
              onRetry={retry}
              retryTestID="knowledge-list-retry"
            />
          ) : bases === null ? (
            <SkeletonList rows={4} />
          ) : bases.length === 0 ? (
            <EmptyState
              icon={<BookOpen size={26} color={tokens.textTertiary} />}
              title={strings.knowledge.emptyTitle}
              hint={canCreate ? strings.knowledge.emptyHintCreate : strings.knowledge.emptyHint}
              action={
                canCreate
                  ? {
                      label: strings.knowledge.newBase,
                      onPress: openCreate,
                      testID: 'knowledge-create-empty',
                    }
                  : undefined
              }
            />
          ) : (
            <View
              style={[
                styles.list,
                { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
                pending ? styles.dimmed : null,
              ]}
            >
              {bases.map((base, index) => {
                const writable = canWriteKnowledgeBase(user, base);
                return (
                  <PressableHighlight
                    key={base.knowledge_base_id}
                    accessibilityRole="button"
                    accessibilityLabel={base.name}
                    accessibilityHint={writable ? strings.knowledge.baseActionsHint : undefined}
                    accessibilityActions={
                      writable
                        ? [
                            { name: 'rename', label: strings.knowledge.rename },
                            { name: 'delete', label: strings.knowledge.delete },
                          ]
                        : undefined
                    }
                    onAccessibilityAction={event => {
                      if (event.nativeEvent.actionName === 'rename') {
                        openForm({ kind: 'rename', base });
                      } else if (event.nativeEvent.actionName === 'delete') {
                        confirmDelete(base);
                      }
                    }}
                    onLongPress={
                      writable
                        ? () => {
                            haptics.selection();
                            setActionBase(base);
                          }
                        : undefined
                    }
                    delayLongPress={350}
                    testID={`knowledge-base-${base.knowledge_base_id}`}
                    highlightInset="inset"
                    highlightRadius={radius.field}
                    style={[
                      styles.row,
                      index < bases.length - 1
                        ? {
                            borderBottomWidth: StyleSheet.hairlineWidth,
                            borderBottomColor: tokens.separator,
                          }
                        : null,
                    ]}
                    onPress={() => {
                      haptics.selection();
                      router.push({
                        pathname: '/knowledge/[kbId]',
                        params: { kbId: base.knowledge_base_id },
                      });
                    }}
                  >
                    <View style={styles.rowText}>
                      <Text style={[styles.title, { color: tokens.textPrimary }]} numberOfLines={1}>
                        {base.name}
                      </Text>
                      {base.description ? (
                        <Text
                          style={[styles.subtitle, { color: tokens.textSecondary }]}
                          numberOfLines={2}
                        >
                          {base.description}
                        </Text>
                      ) : null}
                    </View>
                    {base.shared ? (
                      <Text style={[styles.badge, { color: tokens.textTertiary }]}>
                        {strings.knowledge.shared}
                      </Text>
                    ) : null}
                  </PressableHighlight>
                );
              })}
            </View>
          )}
        </ScrollView>
      </SafeAreaView>

      <ActionSheet
        visible={actionBase !== null}
        title={actionBase?.name ?? ''}
        items={
          actionBase
            ? [
                {
                  label: strings.knowledge.rename,
                  onPress: () => openForm({ kind: 'rename', base: actionBase }),
                },
                {
                  label: strings.knowledge.delete,
                  destructive: true,
                  onPress: () => confirmDelete(actionBase),
                },
              ]
            : []
        }
        cancelLabel={strings.common.cancel}
        dismissLabel={strings.a11y.closeSheet}
        onClose={() => setActionBase(null)}
        testID="knowledge-base-actions"
      />

      <KnowledgeFormSheet
        key={formKey}
        visible={form !== null}
        onClose={() => setForm(null)}
        onDismissed={() => {
          const kbId = openAfterDismiss.current;
          openAfterDismiss.current = null;
          if (kbId) {
            router.push({ pathname: '/knowledge/[kbId]', params: { kbId } });
          }
        }}
        title={
          form?.kind === 'rename' ? strings.knowledge.renameBaseTitle : strings.knowledge.newBase
        }
        nameKind="base"
        namePlaceholder={strings.knowledge.baseNamePlaceholder}
        initialName={form?.kind === 'rename' ? form.base.name : ''}
        body={
          form?.kind === 'create'
            ? {
                label: strings.knowledge.descriptionLabel,
                placeholder: strings.knowledge.descriptionPlaceholder,
              }
            : undefined
        }
        submitLabel={form?.kind === 'rename' ? strings.knowledge.save : strings.knowledge.create}
        busyLabel={form?.kind === 'rename' ? strings.knowledge.saving : strings.knowledge.creating}
        onSubmit={submitForm}
        testID="knowledge-base-form"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safe: { flex: 1 },
  content: {
    paddingHorizontal: layout.screenMargin,
    paddingTop: 8,
  },
  list: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card,
    ...continuousCorners,
    overflow: 'hidden',
  },
  dimmed: { opacity: 0.55 },
  notice: { marginBottom: 12 },
  row: {
    minHeight: layout.hitTarget,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  rowText: { flex: 1, gap: 2 },
  title: { ...typeScale.body },
  subtitle: { ...typeScale.footnote },
  badge: { ...typeScale.caption1 },
});
