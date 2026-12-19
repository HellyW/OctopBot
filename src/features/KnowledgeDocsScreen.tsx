import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { ChevronRight, FileText, FileUp, Folder, Plus, RefreshCw, X } from '@/platform/icons';

import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { ActionSheet } from '@/platform/action-sheet';
import { EmptyState, LoadErrorState, RefreshNotice, SkeletonList } from '@/components/ListStates';
import { IconButton } from '@/components/IconButton';
import { PressableHighlight } from '@/components/PressableHighlight';
import type { KnowledgeBase, KnowledgeDocument } from '@/core/api/types';
import { KnowledgeApi } from '@/core/api/knowledge';
import { classifyLoadError, type LoadErrorKind } from '@/core/api/load-error';
import { canWriteKnowledgeBase } from '@/core/knowledge/access';
import { editableKnowledgeName, renamedKnowledgeName } from '@/core/knowledge/names';
import {
  hasIndexingDocuments,
  knowledgeDocState,
  knowledgePollDelayMs,
} from '@/core/knowledge/status';
import { useAuth } from '@/features/auth';
import { KnowledgeFormSheet } from '@/features/KnowledgeFormSheet';
import { knowledgeErrorInfoMessage, knowledgeErrorMessage } from '@/features/knowledge-errors';
import {
  enqueueKnowledgeUploads,
  removeKnowledgeUpload,
  retryKnowledgeUpload,
  useKnowledgeUploads,
} from '@/features/knowledge-uploads';
import {
  useGatedLoad,
  useTransitionGate,
  type TransitionAwareNavigation,
} from '@/features/use-transition-gate';
import { useI18n } from '@/i18n/I18nProvider';
import { pickDocuments } from '@/platform/document-picker';
import { haptics } from '@/platform/haptics';
import {
  continuousCorners,
  layout,
  radius,
  typeScale,
  useTokens,
  useReadableGutters,
} from '@/theme';
import {
  isKnowledgeFolder,
  knowledgeChildPrefix,
  knowledgeDocumentId,
  knowledgeDocumentLabel,
} from '@/utils/knowledge-tree';
import { firstRouteParam } from '@/utils/route-params';

/** How long the add sheet takes to animate away before the file picker can open. */
const SHEET_CLOSE_MS = 400;

interface DocsPage {
  key: string;
  /** null until a load for this key has succeeded. */
  docs: KnowledgeDocument[] | null;
  /** The latest load failed; docs (if any) are from an earlier one. */
  error: LoadErrorKind | null;
}

type DocForm = { kind: 'note' } | { kind: 'rename'; doc: KnowledgeDocument };

/**
 * Documents under a knowledge base (or folder prefix). Files show their
 * indexing state and the list polls until every file is ready or failed.
 * On a base the user may write, the header uploads files (queued one at a
 * time, each with its own state) or adds a note, and a long press renames,
 * deletes or re-runs indexing; read-only bases offer none of it.
 */
export function KnowledgeDocsScreen() {
  const tokens = useTokens();
  const { t: strings } = useI18n();
  const { httpClient, user, ready } = useAuth();
  const router = useRouter();
  const navigation = useNavigation<TransitionAwareNavigation>();
  const insets = useSafeAreaInsets();
  const gutters = useReadableGutters();
  // The first docs fetch waits out the push so a fast LAN reply can never
  // land its render mid-transition.
  const { waitSettled } = useTransitionGate(navigation);
  const params = useLocalSearchParams<{ kbId?: string | string[]; prefix?: string | string[] }>();
  const kbId = firstRouteParam(params.kbId);
  const prefix = firstRouteParam(params.prefix);
  const pageKey = `${kbId}\0${prefix}`;

  const [page, setPage] = useState<DocsPage | null>(null);
  const [base, setBase] = useState<KnowledgeBase | null>(null);
  // Server upload cap; unknown on servers without the capability route.
  const [maxBytes, setMaxBytes] = useState<number | undefined>(undefined);
  const [addOpen, setAddOpen] = useState(false);
  const [pending, setPending] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const requestSeq = useRef(0);
  const [actionDoc, setActionDoc] = useState<KnowledgeDocument | null>(null);
  const [form, setForm] = useState<DocForm | null>(null);
  // A fresh key per opening resets the form's fields.
  const [formKey, setFormKey] = useState(0);
  // When the current run of indexing polls began, for the back-off.
  const pollStartedAt = useRef<number | null>(null);

  const load = useCallback((): Promise<void> => {
    requestSeq.current += 1;
    const seq = requestSeq.current;
    const key = `${kbId}\0${prefix}`;
    return (async () => {
      if (!kbId) {
        if (seq === requestSeq.current) {
          setPage({ key, docs: null, error: 'notFound' });
          setPending(false);
          setRefreshing(false);
        }
        return;
      }
      try {
        const next = await new KnowledgeApi(httpClient).documents(kbId, prefix);
        if (seq !== requestSeq.current) {
          return;
        }
        setPage({ key, docs: next, error: null });
      } catch (error) {
        if (seq !== requestSeq.current) {
          return;
        }
        const kind = classifyLoadError(error);
        setPage(prev =>
          prev?.key === key && prev.docs !== null
            ? { ...prev, error: kind }
            : { key, docs: null, error: kind },
        );
      } finally {
        if (seq === requestSeq.current) {
          setPending(false);
          setRefreshing(false);
        }
      }
    })();
  }, [httpClient, kbId, prefix]);

  // The base row carries the owner, which decides whether any write action
  // is offered. A server without `GET /{kb_id}` is read through the list;
  // when neither answers, the screen stays read-only.
  const loadBase = useCallback(
    async (isCancelled: () => boolean): Promise<void> => {
      if (!kbId) {
        return;
      }
      const api = new KnowledgeApi(httpClient);
      const [row, cap] = await Promise.all([
        api
          .base(kbId)
          .catch(() =>
            api.bases().then(list => list.find(b => b.knowledge_base_id === kbId) ?? null),
          )
          .catch(() => null),
        api
          .capability()
          .then(c => c.limits?.max_document_bytes)
          .catch(() => undefined),
      ]);
      if (!isCancelled()) {
        setBase(row);
        setMaxBytes(typeof cap === 'number' && cap > 0 ? cap : undefined);
      }
    },
    [httpClient, kbId],
  );

  useGatedLoad(waitSettled, ready && !!user, load);
  useGatedLoad(waitSettled, ready && !!user, loadBase);

  const { items: uploads, completed: uploadsCompleted } = useKnowledgeUploads(
    httpClient,
    kbId,
    prefix,
  );
  // A finished upload becomes a document row: reload to show it (and its
  // indexing status, which the poll below then follows).
  const seenCompleted = useRef(uploadsCompleted);
  useEffect(() => {
    if (uploadsCompleted !== seenCompleted.current) {
      seenCompleted.current = uploadsCompleted;
      void load();
    }
  }, [uploadsCompleted, load]);

  const current = page?.key === pageKey ? page : null;
  const writable = base?.knowledge_base_id === kbId && canWriteKnowledgeBase(user, base);
  const indexing = current !== null && current.docs !== null && hasIndexingDocuments(current.docs);

  // Poll while files are indexing and the screen is in front. Each reply
  // replaces `current`, which re-arms the next poll; leaving the screen or
  // every file settling stops it.
  useFocusEffect(
    useCallback(() => {
      if (!indexing || current === null) {
        pollStartedAt.current = null;
        return;
      }
      pollStartedAt.current ??= Date.now();
      const timer = setTimeout(
        () => void load(),
        knowledgePollDelayMs(Date.now() - pollStartedAt.current),
      );
      return () => clearTimeout(timer);
    }, [indexing, current, load]),
  );

  const onRefresh = () => {
    setRefreshing(true);
    void load();
  };

  const retry = () => {
    setPending(true);
    void load();
  };

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/knowledge');
    }
  };

  const openDoc = (doc: KnowledgeDocument) => {
    haptics.selection();
    const docId = knowledgeDocumentId(doc);
    if (isKnowledgeFolder(doc)) {
      router.push({
        pathname: '/knowledge/[kbId]',
        params: { kbId, prefix: knowledgeChildPrefix(doc) },
      });
      return;
    }
    if (!docId) {
      return;
    }
    router.push({
      pathname: '/knowledge/[kbId]/[docId]',
      params: { kbId, docId, title: knowledgeDocumentLabel(doc) },
    });
  };

  const openForm = (next: DocForm) => {
    setFormKey(key => key + 1);
    setForm(next);
  };

  const openAdd = () => {
    haptics.selection();
    setAddOpen(true);
  };

  const pickFiles = async () => {
    let picked;
    try {
      picked = await pickDocuments();
    } catch {
      Alert.alert(strings.knowledge.uploadFiles, strings.knowledge.pickUnavailable);
      return;
    }
    if (picked.length > 0) {
      enqueueKnowledgeUploads(httpClient, picked, { kbId, folder: prefix, maxBytes });
    }
  };

  /** Applies a change to the visible rows only (a reload brings the truth). */
  const patchDocs = (change: (docs: KnowledgeDocument[]) => KnowledgeDocument[]) => {
    setPage(prev =>
      prev?.key === pageKey && prev.docs !== null ? { ...prev, docs: change(prev.docs) } : prev,
    );
  };

  const api = new KnowledgeApi(httpClient);

  const submitForm = async (name: string, body: string): Promise<string | null> => {
    if (!form) {
      return null;
    }
    try {
      if (form.kind === 'note') {
        await api.createTextDocument(kbId, { name, content: body, path: prefix || undefined });
      } else {
        const docId = knowledgeDocumentId(form.doc);
        const label = knowledgeDocumentLabel(form.doc);
        const next = renamedKnowledgeName(label, name, isKnowledgeFolder(form.doc));
        if (next === label) {
          return null;
        }
        await api.renameDocument(kbId, docId, next);
      }
      void load();
      return null;
    } catch (error) {
      return knowledgeErrorMessage(strings, error);
    }
  };

  const showFailure = (error: unknown) => {
    haptics.notify('error');
    Alert.alert(strings.knowledge.actionFailed, knowledgeErrorMessage(strings, error));
  };

  const deleteDoc = (doc: KnowledgeDocument) => {
    const docId = knowledgeDocumentId(doc);
    // Optimistic: the row leaves now; a failure reloads the truth.
    patchDocs(docs => docs.filter(d => knowledgeDocumentId(d) !== docId));
    api
      .deleteDocument(kbId, docId)
      .then(() => haptics.impact('medium'))
      .catch((error: unknown) => {
        showFailure(error);
        void load();
      });
  };

  const confirmDelete = (doc: KnowledgeDocument) => {
    haptics.notify('warning');
    Alert.alert(
      strings.knowledge.deleteDocTitle(knowledgeDocumentLabel(doc)),
      isKnowledgeFolder(doc)
        ? strings.knowledge.deleteFolderMessage
        : strings.knowledge.deleteDocMessage,
      [
        { text: strings.common.cancel, style: 'cancel' },
        {
          text: strings.knowledge.delete,
          style: 'destructive',
          onPress: () => deleteDoc(doc),
        },
      ],
    );
  };

  const reindex = (doc: KnowledgeDocument) => {
    const docId = knowledgeDocumentId(doc);
    haptics.selection();
    // Shows "waiting" at once; the reply (or the next poll) confirms it.
    patchDocs(docs =>
      docs.map(d =>
        knowledgeDocumentId(d) === docId ? { ...d, status: 'pending', error_message: '' } : d,
      ),
    );
    api
      .reindexDocument(kbId, docId)
      .then(() => load())
      .catch((error: unknown) => {
        showFailure(error);
        void load();
      });
  };

  const statusLabel = (doc: KnowledgeDocument): string | null => {
    const state = knowledgeDocState(doc);
    return state && state !== 'ready' ? strings.knowledge.status[state] : null;
  };

  const folderName = prefix ? prefix.split('/').filter(Boolean).pop() : undefined;
  const title = folderName || base?.name || strings.knowledge.title;

  let body: ReactNode;
  // A retry after a failed first load goes back to the skeleton.
  if (current === null || (current.docs === null && pending)) {
    body = <SkeletonList rows={5} />;
  } else if (current.docs === null) {
    body = (
      <LoadErrorState
        title={strings.knowledge.docsErrorTitle}
        error={current.error ?? 'other'}
        onRetry={retry}
        retryTestID="knowledge-docs-retry"
      />
    );
  } else if (current.docs.length === 0) {
    body = (
      <EmptyState
        icon={<FileText size={26} color={tokens.textTertiary} />}
        title={strings.knowledge.docsEmptyTitle}
        hint={writable ? strings.knowledge.docsEmptyHintWritable : strings.knowledge.docsEmptyHint}
        action={
          writable
            ? { label: strings.knowledge.add, onPress: openAdd, testID: 'knowledge-add-empty' }
            : undefined
        }
      />
    );
  } else {
    body = (
      <View
        style={[
          styles.list,
          { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
          pending ? styles.dimmed : null,
        ]}
      >
        {current.docs.map((doc, index, docs) => {
          const label = knowledgeDocumentLabel(doc);
          const folder = isKnowledgeFolder(doc);
          const docId = knowledgeDocumentId(doc) || label;
          const state = knowledgeDocState(doc);
          const status = statusLabel(doc);
          const actionable = writable && knowledgeDocumentId(doc) !== '';
          return (
            <PressableHighlight
              key={docId}
              accessibilityRole="button"
              accessibilityLabel={[label, folder ? strings.knowledge.folder : null, status]
                .filter(Boolean)
                .join(', ')}
              accessibilityHint={actionable ? strings.knowledge.docActionsHint : undefined}
              accessibilityActions={
                actionable
                  ? [
                      ...(state === 'failed'
                        ? [{ name: 'reindex', label: strings.knowledge.retryIndex }]
                        : []),
                      { name: 'rename', label: strings.knowledge.rename },
                      { name: 'delete', label: strings.knowledge.delete },
                    ]
                  : undefined
              }
              onAccessibilityAction={event => {
                const action = event.nativeEvent.actionName;
                if (action === 'reindex') {
                  reindex(doc);
                } else if (action === 'rename') {
                  openForm({ kind: 'rename', doc });
                } else if (action === 'delete') {
                  confirmDelete(doc);
                }
              }}
              onLongPress={
                actionable
                  ? () => {
                      haptics.selection();
                      setActionDoc(doc);
                    }
                  : undefined
              }
              delayLongPress={350}
              testID={`knowledge-doc-${docId}`}
              highlightInset="inset"
              highlightRadius={radius.field}
              style={[
                styles.row,
                index < docs.length - 1
                  ? {
                      borderBottomWidth: StyleSheet.hairlineWidth,
                      borderBottomColor: tokens.separator,
                    }
                  : null,
              ]}
              onPress={() => openDoc(doc)}
            >
              {folder ? (
                <Folder size={20} color={tokens.textSecondary} />
              ) : (
                <FileText size={20} color={tokens.textSecondary} />
              )}
              <View style={styles.rowText}>
                <Text style={[styles.title, { color: tokens.textPrimary }]} numberOfLines={1}>
                  {label}
                </Text>
                {status ? (
                  <Text
                    style={[
                      styles.status,
                      { color: state === 'failed' ? tokens.danger : tokens.textSecondary },
                    ]}
                    numberOfLines={1}
                    testID={`knowledge-doc-status-${docId}`}
                  >
                    {status}
                  </Text>
                ) : null}
              </View>
              {state === 'failed' && actionable ? (
                <IconButton
                  label={strings.knowledge.retryIndex}
                  size={32}
                  onPress={() => reindex(doc)}
                  testID={`knowledge-doc-retry-${docId}`}
                >
                  <RefreshCw size={18} color={tokens.textSecondary} />
                </IconButton>
              ) : null}
              {folder ? <ChevronRight size={18} color={tokens.textTertiary} /> : null}
            </PressableHighlight>
          );
        })}
      </View>
    );
  }

  const formDoc = form?.kind === 'rename' ? form.doc : null;
  const formDocLabel = formDoc ? knowledgeDocumentLabel(formDoc) : '';
  const formDocFolder = formDoc ? isKnowledgeFolder(formDoc) : false;

  return (
    <View style={[styles.screen, { backgroundColor: tokens.groupedBg }]} testID="knowledge-docs">
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader
          title={title}
          onBack={goBack}
          onCompose={writable ? openAdd : undefined}
          composeLabel={strings.knowledge.addTitle}
          composeIcon={<Plus size={22} color={tokens.textBody} />}
          composeSymbol="plus"
        />
        <ScrollView
          contentContainerStyle={[styles.content, gutters, { paddingBottom: insets.bottom + 24 }]}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        >
          {current !== null && current.docs !== null && current.error !== null ? (
            <View style={styles.notice}>
              <RefreshNotice onRetry={onRefresh} testID="knowledge-docs-refresh-failed" />
            </View>
          ) : null}
          {uploads.length > 0 ? (
            <View style={styles.uploads}>
              <Text style={[styles.sectionLabel, { color: tokens.textSecondary }]}>
                {strings.knowledge.uploadsTitle}
              </Text>
              <View
                style={[
                  styles.list,
                  { backgroundColor: tokens.surface, borderColor: tokens.borderSubtle },
                ]}
                testID="knowledge-uploads"
              >
                {uploads.map((item, index) => {
                  const detail =
                    item.state === 'failed'
                      ? knowledgeErrorInfoMessage(strings, item.error ?? { kind: 'unknown' })
                      : strings.knowledge.upload[item.state];
                  return (
                    <View
                      key={item.id}
                      accessible
                      accessibilityLabel={`${item.filename}, ${detail}`}
                      accessibilityActions={[
                        ...(item.state === 'failed'
                          ? [{ name: 'retry', label: strings.knowledge.retryUpload }]
                          : []),
                        ...(item.state !== 'uploading'
                          ? [{ name: 'remove', label: strings.knowledge.removeUpload }]
                          : []),
                      ]}
                      onAccessibilityAction={event => {
                        if (event.nativeEvent.actionName === 'retry') {
                          retryKnowledgeUpload(httpClient, item.id);
                        } else if (event.nativeEvent.actionName === 'remove') {
                          removeKnowledgeUpload(httpClient, item.id);
                        }
                      }}
                      style={[
                        styles.row,
                        index < uploads.length - 1
                          ? {
                              borderBottomWidth: StyleSheet.hairlineWidth,
                              borderBottomColor: tokens.separator,
                            }
                          : null,
                      ]}
                      testID={`knowledge-upload-${item.state}`}
                    >
                      <FileUp size={20} color={tokens.textSecondary} />
                      <View style={styles.rowText}>
                        <Text
                          style={[styles.title, { color: tokens.textPrimary }]}
                          numberOfLines={1}
                        >
                          {item.filename}
                        </Text>
                        <Text
                          style={[
                            styles.status,
                            {
                              color: item.state === 'failed' ? tokens.danger : tokens.textSecondary,
                            },
                          ]}
                          numberOfLines={2}
                        >
                          {detail}
                        </Text>
                      </View>
                      {item.state === 'uploading' ? (
                        <ActivityIndicator color={tokens.textSecondary} />
                      ) : null}
                      {item.state === 'failed' ? (
                        <IconButton
                          label={strings.knowledge.retryUpload}
                          size={32}
                          onPress={() => {
                            haptics.selection();
                            retryKnowledgeUpload(httpClient, item.id);
                          }}
                          testID={`knowledge-upload-retry-${item.id}`}
                        >
                          <RefreshCw size={18} color={tokens.textSecondary} />
                        </IconButton>
                      ) : null}
                      {item.state !== 'uploading' ? (
                        <IconButton
                          label={strings.knowledge.removeUpload}
                          size={32}
                          onPress={() => {
                            haptics.selection();
                            removeKnowledgeUpload(httpClient, item.id);
                          }}
                          testID={`knowledge-upload-remove-${item.id}`}
                        >
                          <X size={18} color={tokens.textTertiary} />
                        </IconButton>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            </View>
          ) : null}
          {uploads.length > 0 && current?.docs?.length === 0 && current.error === null
            ? null
            : body}
        </ScrollView>
      </SafeAreaView>

      <ActionSheet
        visible={addOpen}
        title={strings.knowledge.addTitle}
        items={[
          {
            label: strings.knowledge.uploadFiles,
            // iOS drops a picker presented while the system sheet is still
            // animating away, so wait for it to finish closing.
            onPress: () => setTimeout(() => void pickFiles(), SHEET_CLOSE_MS),
          },
          { label: strings.knowledge.newNote, onPress: () => openForm({ kind: 'note' }) },
        ]}
        cancelLabel={strings.common.cancel}
        dismissLabel={strings.a11y.closeSheet}
        onClose={() => setAddOpen(false)}
        testID="knowledge-add-actions"
      />

      <ActionSheet
        visible={actionDoc !== null}
        title={actionDoc ? knowledgeDocumentLabel(actionDoc) : ''}
        message={
          actionDoc && knowledgeDocState(actionDoc) === 'failed'
            ? actionDoc.error_message || undefined
            : undefined
        }
        items={
          actionDoc
            ? [
                ...(knowledgeDocState(actionDoc) === 'failed'
                  ? [{ label: strings.knowledge.retryIndex, onPress: () => reindex(actionDoc) }]
                  : []),
                {
                  label: strings.knowledge.rename,
                  onPress: () => openForm({ kind: 'rename', doc: actionDoc }),
                },
                {
                  label: strings.knowledge.delete,
                  destructive: true,
                  onPress: () => confirmDelete(actionDoc),
                },
              ]
            : []
        }
        cancelLabel={strings.common.cancel}
        dismissLabel={strings.a11y.closeSheet}
        onClose={() => setActionDoc(null)}
        testID="knowledge-doc-actions"
      />

      <KnowledgeFormSheet
        key={formKey}
        visible={form !== null}
        onClose={() => setForm(null)}
        title={
          formDoc
            ? formDocFolder
              ? strings.knowledge.renameFolderTitle
              : strings.knowledge.renameFileTitle
            : strings.knowledge.newNote
        }
        nameKind={formDoc ? 'document' : 'note'}
        namePlaceholder={formDoc ? undefined : strings.knowledge.noteNamePlaceholder}
        initialName={formDoc ? editableKnowledgeName(formDocLabel, formDocFolder) : ''}
        body={
          formDoc
            ? undefined
            : {
                label: strings.knowledge.noteContentLabel,
                placeholder: strings.knowledge.noteContentPlaceholder,
                tall: true,
              }
        }
        submitLabel={formDoc ? strings.knowledge.save : strings.knowledge.create}
        busyLabel={formDoc ? strings.knowledge.saving : strings.knowledge.creating}
        onSubmit={submitForm}
        testID="knowledge-doc-form"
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
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  rowText: { flex: 1, gap: 2 },
  uploads: { marginBottom: 20, gap: 6 },
  sectionLabel: { ...typeScale.footnote, paddingHorizontal: 16 },
  title: { ...typeScale.body },
  status: { ...typeScale.footnote },
});
