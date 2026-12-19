import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { FileText } from '@/platform/icons';

import { ScreenHeader, TOP_EDGES } from '@/platform/screen-header';
import { EmptyState, LoadErrorState, RefreshNotice, SkeletonList } from '@/components/ListStates';
import { MarkdownDocument } from '@/components/MarkdownDocument';
import { KnowledgeApi } from '@/core/api/knowledge';
import { classifyLoadError, type LoadErrorKind } from '@/core/api/load-error';
import { chunkText, type TextChunk } from '@/core/text-chunks';
import { useAuth } from '@/features/auth';
import {
  useGatedLoad,
  useTransitionGate,
  type TransitionAwareNavigation,
} from '@/features/use-transition-gate';
import { useI18n } from '@/i18n/I18nProvider';
import { layout, typeScale, useTokens, useReadableGutters } from '@/theme';
import { isMarkdownFileName } from '@/utils/knowledge-tree';
import { firstRouteParam } from '@/utils/route-params';

/**
 * Preview of a knowledge document's extracted text. The server may parse or
 * OCR the file while the request is open and returns up to 200,000 characters,
 * so the call gets a long timeout and is cancelled when the screen leaves.
 * Markdown files render through MarkdownDocument; everything else is a
 * virtualized list of selectable paragraph chunks.
 */
export function KnowledgePreviewScreen() {
  const tokens = useTokens();
  const { t: strings } = useI18n();
  const { httpClient, user, ready } = useAuth();
  const router = useRouter();
  const navigation = useNavigation<TransitionAwareNavigation>();
  const insets = useSafeAreaInsets();
  const gutters = useReadableGutters();
  // The document fetch waits out the push so its render (markdown-scale
  // text) can never land mid-transition.
  const { waitSettled } = useTransitionGate(navigation);
  const params = useLocalSearchParams<{
    kbId?: string | string[];
    docId?: string | string[];
    title?: string | string[];
  }>();
  const kbId = firstRouteParam(params.kbId);
  const docId = firstRouteParam(params.docId);
  const title = firstRouteParam(params.title) || strings.knowledge.title;
  const markdown = isMarkdownFileName(title);

  const [text, setText] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<LoadErrorKind | null>(null);
  const [pending, setPending] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const requestSeq = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  // Leaving the screen cancels a slow extraction instead of letting it run
  // out its timeout in the background.
  useEffect(() => () => inFlight.current?.abort(), []);

  const load = useCallback((): Promise<void> => {
    requestSeq.current += 1;
    const seq = requestSeq.current;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    return (async () => {
      if (!kbId || !docId) {
        if (seq === requestSeq.current) {
          setLoadError('notFound');
          setPending(false);
          setRefreshing(false);
        }
        return;
      }
      try {
        const next = await new KnowledgeApi(httpClient).preview(kbId, docId, {
          signal: controller.signal,
        });
        if (seq !== requestSeq.current) {
          return;
        }
        setText(next);
        setLoadError(null);
      } catch (error) {
        if (seq !== requestSeq.current || controller.signal.aborted) {
          return;
        }
        setLoadError(classifyLoadError(error));
      } finally {
        if (seq === requestSeq.current) {
          setPending(false);
          setRefreshing(false);
        }
      }
    })();
  }, [httpClient, kbId, docId]);

  useGatedLoad(waitSettled, ready && !!user, load);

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
    } else if (kbId) {
      router.replace({ pathname: '/knowledge/[kbId]', params: { kbId } });
    } else {
      router.replace('/knowledge');
    }
  };

  const trimmed = text?.trim() ?? '';
  const chunks = useMemo(() => (text && !markdown ? chunkText(text) : []), [text, markdown]);

  let body: ReactElement | null = null;
  if (pending && text === null) {
    body = (
      <View>
        <View
          accessible
          accessibilityLiveRegion="polite"
          style={styles.preparing}
          testID="knowledge-preview-preparing"
        >
          <View style={styles.preparingRow}>
            <ActivityIndicator size="small" color={tokens.textSecondary} />
            <Text style={[styles.preparingTitle, { color: tokens.textSecondary }]}>
              {strings.knowledge.previewPreparing}
            </Text>
          </View>
          <Text style={[styles.preparingHint, { color: tokens.textTertiary }]}>
            {strings.knowledge.previewPreparingHint}
          </Text>
        </View>
        <SkeletonList rows={6} />
      </View>
    );
  } else if (text === null) {
    body = (
      <LoadErrorState
        title={strings.knowledge.previewError}
        error={loadError ?? 'other'}
        onRetry={retry}
        retryTestID="knowledge-preview-retry"
      />
    );
  } else if (!trimmed) {
    body = (
      <EmptyState
        icon={<FileText size={26} color={tokens.textTertiary} />}
        title={strings.knowledge.previewEmptyTitle}
        hint={strings.knowledge.previewEmptyHint}
      />
    );
  } else if (markdown) {
    body = (
      <View style={pending ? styles.dimmed : null} testID="knowledge-preview-text">
        <MarkdownDocument text={trimmed} format="markdown" />
      </View>
    );
  }

  const listHeader =
    text !== null && loadError !== null ? (
      <View style={styles.notice}>
        <RefreshNotice onRetry={onRefresh} testID="knowledge-preview-refresh-failed" />
      </View>
    ) : undefined;

  const renderChunk = ({ item }: { item: TextChunk }) => (
    <Text
      selectable
      style={[
        styles.body,
        { color: tokens.textBody },
        item.paragraphBreak ? styles.paragraphGap : null,
        pending ? styles.dimmed : null,
      ]}
    >
      {item.text}
    </Text>
  );

  return (
    <View style={[styles.screen, { backgroundColor: tokens.bg }]} testID="knowledge-preview">
      <SafeAreaView edges={TOP_EDGES} style={styles.safe}>
        <ScreenHeader title={title} onBack={goBack} />
        <FlatList
          data={body ? [] : chunks}
          keyExtractor={item => item.key}
          renderItem={renderChunk}
          extraData={pending}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={body ?? undefined}
          initialNumToRender={4}
          maxToRenderPerBatch={4}
          windowSize={7}
          contentContainerStyle={[styles.content, gutters, { paddingBottom: insets.bottom + 24 }]}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
          testID={body ? undefined : 'knowledge-preview-text'}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        />
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safe: { flex: 1 },
  content: {
    paddingHorizontal: layout.screenMargin,
    paddingTop: 8,
    flexGrow: 1,
  },
  body: {
    ...typeScale.body,
  },
  // One blank body line between paragraphs that landed in different chunks.
  paragraphGap: { marginTop: typeScale.body.lineHeight },
  dimmed: { opacity: 0.55 },
  notice: { marginBottom: 12 },
  preparing: {
    gap: 4,
    paddingVertical: 8,
  },
  preparingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  preparingTitle: {
    ...typeScale.subheadline,
  },
  preparingHint: {
    ...typeScale.footnote,
  },
});
