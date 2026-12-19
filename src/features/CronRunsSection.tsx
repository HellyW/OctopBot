import { StyleSheet, Text, View } from 'react-native';
import { ChevronRight } from '@/platform/icons';

import { PressableHighlight } from '@/components/PressableHighlight';
import { SettingsRow, SettingsSection } from '@/components/Settings';
import type { CronRun } from '@/core/api/types';
import type { CronRunsState } from '@/features/use-cron-runs';
import { useI18n } from '@/i18n/I18nProvider';
import { layout, radius, typeScale, useTokens } from '@/theme';
import {
  formatRunTime,
  runDurationSeconds,
  runExcerpt,
  runStatusTone,
  type RunTone,
} from '@/utils/cron-runs';

/**
 * Recent runs of a routine, newest first: when it ran (server time zone),
 * status, duration and the start of the result or error. A run that wrote
 * into a conversation opens it. Hidden on servers without run history.
 */
export function CronRunsSection({
  state,
  runs,
  total,
  loadingMore,
  timezone,
  onRetry,
  onLoadMore,
  onOpen,
}: {
  state: CronRunsState;
  runs: CronRun[];
  total: number;
  loadingMore: boolean;
  timezone: string | null;
  onRetry: () => void;
  onLoadMore: () => void;
  onOpen: (run: CronRun) => void;
}) {
  const tokens = useTokens();
  const { t: strings, locale } = useI18n();

  if (state === 'unsupported') {
    return null;
  }

  const toneColor = (tone: RunTone): string => {
    switch (tone) {
      case 'success':
        return tokens.success;
      case 'danger':
        return tokens.danger;
      case 'active':
        return tokens.accent;
      case 'neutral':
        return tokens.textTertiary;
    }
  };

  const hasMore = state === 'ready' && runs.length < total;

  return (
    <SettingsSection title={strings.automation.runsTitle}>
      {state === 'loading' ? (
        <View style={styles.message}>
          <Text style={[styles.messageText, { color: tokens.textTertiary }]}>
            {strings.common.loading}
          </Text>
        </View>
      ) : null}
      {state === 'failed' ? (
        <>
          <View
            style={[styles.message, styles.messageDivided, { borderBottomColor: tokens.separator }]}
          >
            <Text style={[styles.messageText, { color: tokens.textSecondary }]}>
              {strings.automation.runsLoadFailed}
            </Text>
          </View>
          <SettingsRow
            title={strings.automation.retry}
            onPress={onRetry}
            last
            testID="cron-runs-retry"
          />
        </>
      ) : null}
      {state === 'ready' && runs.length === 0 ? (
        <View style={styles.message} testID="cron-runs-empty">
          <Text style={[styles.messageText, { color: tokens.textTertiary }]}>
            {strings.automation.runsEmpty}
          </Text>
        </View>
      ) : null}
      {state === 'ready'
        ? runs.map((run, index) => {
            const when = formatRunTime(run.started_at ?? run.created_at, locale, timezone);
            const status = strings.automation.runStatus[run.status] ?? run.status;
            const seconds = runDurationSeconds(run);
            const duration = seconds === null ? null : strings.automation.runDuration(seconds);
            const excerpt = runExcerpt(run);
            const meta = duration ? `${status} · ${duration}` : status;
            const opens = run.thread_id.length > 0;
            const last = index === runs.length - 1 && !hasMore;
            return (
              <PressableHighlight
                key={run.run_id}
                accessibilityRole={opens ? 'button' : 'text'}
                accessibilityLabel={[when, meta, excerpt?.text].filter(Boolean).join(', ')}
                accessibilityHint={opens ? strings.automation.runOpenHint : undefined}
                disabled={!opens}
                highlightInset="inset"
                highlightRadius={radius.field}
                onPress={() => onOpen(run)}
                style={styles.row}
                testID={`cron-run-${run.run_id}`}
              >
                <View
                  style={[
                    styles.rowBody,
                    { borderBottomColor: tokens.separator },
                    last ? styles.rowBodyLast : null,
                  ]}
                >
                  <View style={styles.rowText}>
                    <View style={styles.rowTop}>
                      <Text style={[styles.when, { color: tokens.textBody }]} numberOfLines={1}>
                        {when}
                      </Text>
                      <View
                        style={[
                          styles.dot,
                          { backgroundColor: toneColor(runStatusTone(run.status)) },
                        ]}
                      />
                      <Text
                        style={[styles.meta, { color: tokens.textSecondary }]}
                        numberOfLines={1}
                      >
                        {meta}
                      </Text>
                    </View>
                    {excerpt ? (
                      <Text
                        style={[
                          styles.excerpt,
                          { color: excerpt.isError ? tokens.danger : tokens.textSecondary },
                        ]}
                        numberOfLines={2}
                      >
                        {excerpt.text}
                      </Text>
                    ) : null}
                  </View>
                  {opens ? <ChevronRight size={18} color={tokens.textPlaceholder} /> : null}
                </View>
              </PressableHighlight>
            );
          })
        : null}
      {hasMore ? (
        <SettingsRow
          title={loadingMore ? strings.automation.runsLoadingMore : strings.automation.runsShowMore}
          onPress={loadingMore ? undefined : onLoadMore}
          last
          testID="cron-runs-more"
        />
      ) : null}
    </SettingsSection>
  );
}

const styles = StyleSheet.create({
  message: {
    minHeight: layout.rowMinHeight,
    justifyContent: 'center',
    paddingHorizontal: layout.screenMargin,
    paddingVertical: 11,
  },
  messageDivided: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  messageText: {
    ...typeScale.body,
  },
  row: {
    paddingLeft: layout.screenMargin,
  },
  rowBody: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: layout.rowMinHeight,
    paddingRight: layout.screenMargin,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowBodyLast: {
    borderBottomWidth: 0,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  rowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  when: {
    ...typeScale.body,
    flexShrink: 1,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginLeft: 'auto',
  },
  meta: {
    ...typeScale.footnote,
    flexShrink: 0,
  },
  excerpt: {
    ...typeScale.footnote,
  },
});
