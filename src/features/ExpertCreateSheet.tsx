import { useRef, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';

import { BottomSheet } from '@/components/BottomSheet';
import { PressableScale } from '@/components/PressableScale';
import { agentRuntimePhase } from '@/core/agent-runtime';
import { AgentsApi } from '@/core/api/agents';
import { OctopApiError } from '@/core/api/errors';
import type { AgentSummary } from '@/core/api/types';
import {
  buildExpertCreateBody,
  canSubmitExpertDraft,
  expertCreateFailure,
  type ExpertCreateFailure,
} from '@/core/expert-create';
import { invalidateAgentsCache, useAuth } from '@/features/auth';
import { useI18n } from '@/i18n/I18nProvider';
import { INPUT_TEXT_METRICS } from '@/platform/font-metrics';
import { haptics } from '@/platform/haptics';
import { continuousCorners, layout, radius, typeScale, useTokens } from '@/theme';

/**
 * Quick create: a name, an optional one-line description and an optional
 * role. Everything else (model, skills, knowledge, avatar) keeps the
 * server's defaults and stays a web-console job. The server loads the new
 * expert before answering; one that comes back stopped gets a start, and a
 * failed load is left to the chat banner, which shows the reason.
 */
export function ExpertCreateSheet({
  visible,
  onClose,
  onCreated,
}: {
  visible: boolean;
  onClose: () => void;
  /** Called with the new row; the caller refreshes the roster and opens it. */
  onCreated: (agent: AgentSummary) => void;
}) {
  const t = useTokens();
  const { t: strings } = useI18n();
  const { httpClient } = useAuth();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [rolePrompt, setRolePrompt] = useState('');
  const [creating, setCreating] = useState(false);
  const [failure, setFailure] = useState<ExpertCreateFailure | null>(null);
  // Bumped on dismiss so a create still in flight cannot act on a closed
  // (or reopened) sheet.
  const requestToken = useRef(0);
  const copy = strings.expertCreate;

  const draft = { name, description, rolePrompt };
  const canCreate = !creating && canSubmitExpertDraft(draft);

  const dismiss = () => {
    requestToken.current += 1;
    setName('');
    setDescription('');
    setRolePrompt('');
    setFailure(null);
    setCreating(false);
    onClose();
  };

  const create = async () => {
    if (!canCreate) {
      return;
    }
    const token = (requestToken.current += 1);
    const stale = () => requestToken.current !== token;
    setCreating(true);
    setFailure(null);
    const api = new AgentsApi(httpClient);
    try {
      const created = await api.create(buildExpertCreateBody(draft));
      if (agentRuntimePhase(created.state) === 'stopped') {
        // Current servers load on create; this covers one that does not.
        await api.start(created.agent_id).catch(() => undefined);
      }
      if (stale()) {
        return;
      }
      invalidateAgentsCache();
      haptics.notify('success');
      onCreated(created);
      dismiss();
    } catch (error) {
      if (!stale()) {
        setFailure(expertCreateFailure(error instanceof OctopApiError ? error.code : null));
        setCreating(false);
        haptics.notify('error');
      }
    }
  };

  const failureText = failure === null ? null : failure === 'generic' ? copy.failed : copy[failure];

  const fieldStyle = [
    styles.field,
    continuousCorners,
    { backgroundColor: t.fill, color: t.textBody },
  ];

  return (
    <BottomSheet
      visible={visible}
      onClose={dismiss}
      dismissLabel={strings.a11y.closeSheet}
      title={copy.title}
      scroll
      testID="expert-create"
    >
      <View style={styles.body}>
        <Text style={[styles.label, { color: t.textSecondary }]}>{copy.nameLabel}</Text>
        <TextInput
          {...INPUT_TEXT_METRICS}
          style={fieldStyle}
          accessibilityLabel={copy.nameLabel}
          placeholder={copy.namePlaceholder}
          placeholderTextColor={t.textPlaceholder}
          selectionColor={t.controlTint}
          value={name}
          onChangeText={value => setName(value.replace(/[\r\n]+/g, ''))}
          editable={!creating}
          multiline={false}
          numberOfLines={1}
          returnKeyType="next"
          submitBehavior="blurAndSubmit"
          testID="expert-create-name"
        />

        <Text style={[styles.label, { color: t.textSecondary }]}>{copy.descriptionLabel}</Text>
        <TextInput
          {...INPUT_TEXT_METRICS}
          style={fieldStyle}
          accessibilityLabel={copy.descriptionLabel}
          placeholder={copy.descriptionPlaceholder}
          placeholderTextColor={t.textPlaceholder}
          selectionColor={t.controlTint}
          value={description}
          onChangeText={value => setDescription(value.replace(/[\r\n]+/g, ''))}
          editable={!creating}
          multiline={false}
          numberOfLines={1}
          returnKeyType="next"
          submitBehavior="blurAndSubmit"
          testID="expert-create-description"
        />

        <Text style={[styles.label, { color: t.textSecondary }]}>{copy.roleLabel}</Text>
        <TextInput
          style={[
            styles.roleField,
            continuousCorners,
            { backgroundColor: t.fill, color: t.textBody },
          ]}
          accessibilityLabel={copy.roleLabel}
          accessibilityHint={copy.roleHint}
          placeholder={copy.rolePlaceholder}
          placeholderTextColor={t.textPlaceholder}
          selectionColor={t.controlTint}
          value={rolePrompt}
          onChangeText={setRolePrompt}
          editable={!creating}
          multiline
          testID="expert-create-role"
        />
        <Text style={[styles.hint, { color: t.textTertiary }]}>{copy.roleHint}</Text>

        {failureText ? (
          <Text
            style={[styles.hint, { color: t.danger }]}
            accessibilityLiveRegion="polite"
            testID="expert-create-error"
          >
            {failureText}
          </Text>
        ) : null}

        <PressableScale
          accessibilityRole="button"
          accessibilityState={{ disabled: !canCreate, busy: creating }}
          disabled={!canCreate}
          style={[
            styles.create,
            { backgroundColor: t.accent },
            !canCreate ? styles.createDisabled : null,
          ]}
          onPress={() => void create()}
          testID="expert-create-submit"
        >
          <Text style={[styles.createLabel, { color: t.textInverse }]}>
            {creating ? copy.creating : copy.create}
          </Text>
        </PressableScale>
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: layout.screenMargin,
    paddingBottom: 8,
    gap: 12,
  },
  label: {
    ...typeScale.footnote,
    marginTop: 8,
  },
  hint: {
    ...typeScale.footnote,
  },
  field: {
    ...typeScale.body,
    // A set lineHeight clips text and caret in single-line fields.
    lineHeight: undefined,
    borderRadius: radius.card,
    paddingHorizontal: 14,
    paddingVertical: 8,
    minHeight: layout.hitTarget,
    textAlignVertical: 'center',
  },
  roleField: {
    ...typeScale.body,
    borderRadius: radius.card,
    minHeight: 96,
    paddingHorizontal: 14,
    paddingVertical: 10,
    textAlignVertical: 'top',
  },
  create: {
    borderRadius: radius.card,
    ...continuousCorners,
    minHeight: layout.hitTarget,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  createDisabled: {
    opacity: 0.4,
  },
  createLabel: {
    ...typeScale.body,
    fontWeight: '600',
  },
});
