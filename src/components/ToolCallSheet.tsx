import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Check, Copy } from '@/platform/icons';

import { BottomSheet } from '@/components/BottomSheet';
import { IconButton } from '@/components/IconButton';
import { PressableScale } from '@/components/PressableScale';
import { TOOL_FIELD_CAP, type ToolStep } from '@/core/chat/process-steps';
import { collapsedPreview, toolInputView, toolOutputView } from '@/core/chat/tool-details';
import { useI18n } from '@/i18n/I18nProvider';
import type { Dict } from '@/i18n/strings';
import { copyText } from '@/platform/clipboard';
import { haptics } from '@/platform/haptics';
import { CODE_FONT } from '@/theme/code-font';
import { continuousCorners, layout, radius, typeScale, useTokens } from '@/theme';

/** Characters of input or output drawn before "Show all". */
const COLLAPSED_CHARS = 2000;

/** Status and duration of a call as one line, e.g. "Done · 1.2 s". */
export function toolStatusLine(step: ToolStep, copy: Dict['chat']): string {
  const parts: string[] = [];
  if (step.status) {
    parts.push(copy.toolStatus[step.status]);
  }
  if (step.durationMs !== undefined) {
    parts.push(copy.toolDuration(step.durationMs));
  }
  return parts.join(' · ');
}

/**
 * Input and output of one tool call, in a sheet. Values are selectable and
 * each section copies its whole text; long text opens collapsed. The body
 * is only built while the sheet is open.
 */
export function ToolCallSheet({
  step,
  visible,
  onClose,
  onDismissed,
}: {
  step: ToolStep | null;
  visible: boolean;
  onClose: () => void;
  onDismissed: () => void;
}) {
  const { t: strings } = useI18n();
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      onDismissed={onDismissed}
      dismissLabel={strings.a11y.closeSheet}
      title={step?.name}
      scroll
      testID="tool-call-sheet"
    >
      {step ? <ToolCallBody step={step} /> : null}
    </BottomSheet>
  );
}

function ToolCallBody({ step }: { step: ToolStep }) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const statusLine = toolStatusLine(step, strings.chat);
  const input = useMemo(() => toolInputView(step.input), [step.input]);
  const output = useMemo(() => toolOutputView(step.output), [step.output]);
  const running = step.status === 'running';

  let outputBody;
  if (output) {
    outputBody = <CollapsibleCode text={output} testID="tool-call-output" />;
  } else {
    outputBody = (
      <Text style={[styles.empty, { color: t.textTertiary }]}>
        {running ? strings.chat.toolWaiting : strings.chat.toolNoOutput}
      </Text>
    );
  }

  return (
    <View style={styles.body}>
      {statusLine ? (
        <Text
          style={[styles.status, { color: step.status === 'error' ? t.danger : t.textSecondary }]}
          testID="tool-call-status"
        >
          {statusLine}
        </Text>
      ) : null}

      <Section
        title={strings.chat.toolInput}
        copyLabel={strings.chat.toolCopyInput}
        copyText={input.pretty}
        testID="tool-call-copy-input"
      >
        {input.fields.length > 0 ? (
          <View style={styles.fields}>
            {input.fields.map(field => (
              <View key={field.key} style={styles.field}>
                <Text style={[styles.fieldKey, { color: t.textTertiary }]}>{field.key}</Text>
                <Text selectable style={[styles.fieldValue, { color: t.textBody }]}>
                  {field.value}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        {input.pretty ? (
          <CollapsibleCode text={input.pretty} testID="tool-call-input" />
        ) : (
          <Text style={[styles.empty, { color: t.textTertiary }]}>{strings.chat.toolNoInput}</Text>
        )}
      </Section>

      <Section
        title={strings.chat.toolOutput}
        copyLabel={strings.chat.toolCopyOutput}
        copyText={output}
        testID="tool-call-copy-output"
      >
        {outputBody}
        {step.outputLength !== undefined ? (
          <Text style={[styles.note, { color: t.textTertiary }]}>
            {strings.chat.toolOutputCut(Math.round(TOOL_FIELD_CAP / 1024))}
          </Text>
        ) : null}
      </Section>
    </View>
  );
}

function Section({
  title,
  copyLabel,
  copyText: text,
  testID,
  children,
}: {
  title: string;
  copyLabel: string;
  copyText: string;
  testID: string;
  children: ReactNode;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => setCopied(false), 2400);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text accessibilityRole="header" style={[styles.sectionTitle, { color: t.textSecondary }]}>
          {title}
        </Text>
        {text ? (
          <IconButton
            label={copied ? strings.chat.copied : copyLabel}
            testID={testID}
            size={36}
            onPress={() => {
              void copyText(text).then(done => {
                if (done) {
                  haptics.selection();
                  setCopied(true);
                }
              });
            }}
          >
            {copied ? (
              <Check size={18} color={t.textTertiary} />
            ) : (
              <Copy size={18} color={t.textTertiary} />
            )}
          </IconButton>
        ) : null}
      </View>
      {children}
    </View>
  );
}

/** Monospace, selectable text that opens collapsed when it is long. */
function CollapsibleCode({ text, testID }: { text: string; testID: string }) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const preview = useMemo(() => collapsedPreview(text, COLLAPSED_CHARS), [text]);
  const shown = expanded || preview === null ? text : `${preview}\n…`;
  return (
    <View style={styles.codeWrap}>
      <View style={[styles.code, { backgroundColor: t.overlaySubtle }]}>
        <Text selectable style={[styles.codeText, { color: t.textBody }]} testID={testID}>
          {shown}
        </Text>
      </View>
      {preview !== null ? (
        <PressableScale
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          testID={`${testID}-more`}
          dimTo={0.6}
          scaleTo={1}
          style={styles.more}
          onPress={() => {
            haptics.selection();
            setExpanded(value => !value);
          }}
        >
          <Text style={[styles.moreLabel, { color: t.accent }]}>
            {expanded ? strings.chat.toolShowLess : strings.chat.toolShowAll}
          </Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: layout.screenMargin,
    paddingBottom: 16,
    gap: 20,
  },
  status: {
    ...typeScale.subheadline,
  },
  section: {
    gap: 8,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: layout.hitTarget,
  },
  sectionTitle: {
    ...typeScale.footnote,
    fontWeight: '600',
  },
  fields: {
    gap: 8,
  },
  field: {
    gap: 2,
  },
  fieldKey: {
    ...typeScale.caption1,
  },
  fieldValue: {
    ...typeScale.subheadline,
  },
  codeWrap: {
    gap: 4,
  },
  code: {
    borderRadius: radius.field,
    ...continuousCorners,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  codeText: {
    ...typeScale.footnote,
    fontFamily: CODE_FONT,
  },
  more: {
    alignSelf: 'flex-start',
    justifyContent: 'center',
    minHeight: layout.hitTarget,
  },
  moreLabel: {
    ...typeScale.subheadline,
    fontWeight: '600',
  },
  empty: {
    ...typeScale.subheadline,
  },
  note: {
    ...typeScale.footnote,
  },
});
