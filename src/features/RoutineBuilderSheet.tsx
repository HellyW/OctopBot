import { useRef, useState } from 'react';
import { Alert, StyleSheet, Text, TextInput, View } from 'react-native';

import { BottomSheet } from '@/components/BottomSheet';
import { ListGroup, ListRow } from '@/components/List';
import { PressableScale } from '@/components/PressableScale';
import { CronApi } from '@/core/api/knowledge';
import type { AgentSummary, CronJob } from '@/core/api/types';
import { useAuth } from '@/features/auth';
import { useI18n } from '@/i18n/I18nProvider';
import { ActionSheet } from '@/platform/action-sheet';
import { INPUT_TEXT_METRICS } from '@/platform/font-metrics';
import { haptics } from '@/platform/haptics';
import { continuousCorners, layout, radius, typeScale, useTokens } from '@/theme';
import {
  CRON_PRESETS,
  cronTrigger,
  isValidCronExpression,
  type CronPresetId,
} from '@/utils/cron-trigger';
import {
  ROUTINE_NAME_MAX_LENGTH,
  editableSchedule,
  hasRoutineDraft,
  isPromptEditable,
  pickRoutineExpert,
  routinePatch,
  triggerForChoice,
} from '@/utils/routine-edit';

// The expert the last routine was created for, so the next builder starts
// there. Kept for the app session only.
let lastUsedExpertId: string | null = null;

const CHIP_HEIGHT = 36;
const CHIP_SLOP = (layout.hitTarget - CHIP_HEIGHT) / 2;

type ScheduleChoice = CronPresetId | 'briefings' | 'distill' | 'custom' | 'keep';

const PRESET_ORDER: ScheduleChoice[] = [
  'daily',
  'weekdays',
  'weekly',
  'hourly',
  'briefings',
  'distill',
  'custom',
];

// Briefings and distill create fixed jobs, so editing offers only the
// generic rhythms; `keep` leads when the saved trigger is none of them.
const EDIT_ORDER: ScheduleChoice[] = ['daily', 'weekdays', 'weekly', 'hourly', 'custom'];

type RoutineBuilderSheetProps = {
  visible: boolean;
  onClose: () => void;
} & (
  | {
      mode?: 'create';
      agents: AgentSummary[];
      /** Server timezone the presets run in, when known. */
      timezone?: string | null;
      onCreated: () => void;
    }
  | {
      mode: 'edit';
      agentId: string;
      /** The saved job; the draft is seeded from it on mount, so remount per edit. */
      job: CronJob;
      /** Server timezone the schedule runs in, when known. */
      timezone: string | null;
      onSaved: (job: CronJob) => void;
    }
);

/**
 * The routine builder: pick an expert, say what it should do, choose when.
 * Presets cover the common rhythms; the briefings preset creates the
 * morning/evening pair in one tap; a custom cron expression is validated
 * before it leaves the device. Creation goes through the same CronApi the
 * roster toggles use — the server runs the turn and pushes the result.
 *
 * In edit mode the same sheet is seeded from a saved job (name, prompt,
 * schedule) and saves only the changed fields through PATCH. The expert is
 * fixed: a job cannot move between experts.
 */
export function RoutineBuilderSheet(props: RoutineBuilderSheetProps) {
  const { visible, onClose } = props;
  const editing = props.mode === 'edit' ? props : null;
  const agents = props.mode === 'edit' ? [] : props.agents;
  const t = useTokens();
  const { t: strings } = useI18n();
  const { httpClient } = useAuth();
  const [initialSchedule] = useState(() =>
    editing ? editableSchedule(editing.job.trigger) : null,
  );
  const [agentId, setAgentId] = useState<string | null>(null);
  const [lastUsedId] = useState(() => lastUsedExpertId);
  const [expertPickerOpen, setExpertPickerOpen] = useState(false);
  const [name, setName] = useState(() => editing?.job.name ?? '');
  const [prompt, setPrompt] = useState(() => editing?.job.prompt ?? '');
  const [schedule, setSchedule] = useState<ScheduleChoice>(
    () => initialSchedule?.choice ?? 'daily',
  );
  const [customExpr, setCustomExpr] = useState(() => initialSchedule?.expr ?? '');
  const [creating, setCreating] = useState(false);
  const [failed, setFailed] = useState(false);
  const [partial, setPartial] = useState(false);
  // Bumped on dismiss so an in-flight create cannot fire success side
  // effects (haptics, reload, second dismiss) into a closed/reopened sheet.
  const requestToken = useRef(0);

  const picked = pickRoutineExpert(agents, agentId, lastUsedId);
  const timezone = props.mode === 'edit' ? props.timezone : (props.timezone ?? null);

  // The draft clears on dismiss (an event, not an effect), so the next open
  // starts fresh while the expert pick persists across openings.
  const dismiss = () => {
    requestToken.current += 1;
    if (editing) {
      // The parent remounts the sheet for the next edit; keep the fields
      // in place while the sheet slides away.
      setFailed(false);
      setCreating(false);
      onClose();
      return;
    }
    setPrompt('');
    setCustomExpr('');
    setSchedule('daily');
    setFailed(false);
    setPartial(false);
    setCreating(false);
    onClose();
  };

  const presetLabel = (choice: ScheduleChoice): string => {
    switch (choice) {
      case 'daily':
        return strings.automation.presetDaily;
      case 'weekdays':
        return strings.automation.presetWeekdays;
      case 'weekly':
        return strings.automation.presetWeekly;
      case 'hourly':
        return strings.automation.presetHourly;
      case 'briefings':
        return strings.automation.presetBriefings;
      case 'distill':
        return strings.automation.presetDistill;
      case 'custom':
        return strings.automation.customCron;
      case 'keep':
        return strings.automation.keepSchedule;
    }
  };

  const promptEditable = editing ? isPromptEditable(editing.job) : true;
  const scheduleOrder: ScheduleChoice[] = editing
    ? initialSchedule?.choice === 'keep'
      ? ['keep', ...EDIT_ORDER]
      : EDIT_ORDER
    : PRESET_ORDER;

  const customValid = isValidCronExpression(customExpr);
  const canCreate =
    picked !== null &&
    !creating &&
    (schedule === 'briefings' || schedule === 'distill' || prompt.trim().length > 0) &&
    (schedule !== 'custom' || customValid);

  const editPatch =
    editing && schedule !== 'briefings' && schedule !== 'distill'
      ? routinePatch(editing.job, {
          name,
          prompt,
          trigger: triggerForChoice(schedule, customExpr),
        })
      : null;
  const canSave =
    editing !== null &&
    !creating &&
    editPatch !== null &&
    (!promptEditable || prompt.trim().length > 0) &&
    (schedule !== 'custom' || customValid);

  const canSubmit = editing ? canSave : canCreate;

  // Typed input is not thrown away by a stray scrim tap, swipe or back press.
  // Only while open: edit mode keeps its fields during the exit slide, and a
  // tap on the fading scrim must not ask again.
  const dirty = visible && (editing ? editPatch !== null : hasRoutineDraft(prompt, customExpr));
  const confirmDiscard = () => {
    Alert.alert(
      editing ? strings.automation.discardChangesTitle : strings.automation.discardTitle,
      undefined,
      [
        { text: strings.automation.keepEditing, style: 'cancel' },
        { text: strings.automation.discard, style: 'destructive', onPress: dismiss },
      ],
    );
  };

  const save = async () => {
    if (!editing || !editPatch || !canSave) {
      return;
    }
    const token = (requestToken.current += 1);
    const stale = () => requestToken.current !== token;
    setCreating(true);
    setFailed(false);
    try {
      const updated = await new CronApi(httpClient).update(
        editing.agentId,
        editing.job.id,
        editPatch,
      );
      if (stale()) {
        return;
      }
      haptics.notify('success');
      editing.onSaved(updated);
      dismiss();
    } catch {
      if (!stale()) {
        setFailed(true);
        haptics.notify('error');
      }
    } finally {
      if (!stale()) {
        setCreating(false);
      }
    }
  };

  const create = async () => {
    // `keep` only exists while editing.
    if (props.mode === 'edit' || schedule === 'keep') {
      return;
    }
    const { onCreated } = props;
    if (!picked || !canCreate) {
      return;
    }
    const token = (requestToken.current += 1);
    const stale = () => requestToken.current !== token;
    setCreating(true);
    setFailed(false);
    setPartial(false);
    const api = new CronApi(httpClient);
    try {
      if (schedule === 'briefings') {
        const morning = await api.create(picked.agent_id, {
          name: strings.automation.briefingMorningName,
          trigger: CRON_PRESETS.briefingMorning,
          prompt: strings.automation.briefingMorningPrompt,
          enabled: true,
          task_type: 'agent',
        });
        try {
          await api.create(picked.agent_id, {
            name: strings.automation.briefingEveningName,
            trigger: CRON_PRESETS.briefingEvening,
            prompt: strings.automation.briefingEveningPrompt,
            enabled: true,
            task_type: 'agent',
          });
        } catch (eveningError) {
          // The pair is one product: roll the morning job back so a retry
          // cannot duplicate it. If the rollback also fails, surface the
          // orphan in the roster instead of hiding it.
          const rolledBack = await api
            .remove(picked.agent_id, morning.id)
            .then(() => true)
            .catch(() => false);
          if (!rolledBack && !stale()) {
            setPartial(true);
            onCreated();
          }
          throw eveningError;
        }
      } else if (schedule === 'distill') {
        await api.create(picked.agent_id, {
          name: strings.automation.distillName,
          trigger: 'cron:0 8 * * *',
          prompt: strings.automation.distillPrompt,
          enabled: true,
          task_type: 'agent',
        });
      } else {
        const trigger = schedule === 'custom' ? cronTrigger(customExpr) : CRON_PRESETS[schedule];
        await api.create(picked.agent_id, {
          trigger,
          prompt: prompt.trim(),
          enabled: true,
          task_type: 'agent',
        });
      }
      if (stale()) {
        return;
      }
      lastUsedExpertId = picked.agent_id;
      haptics.notify('success');
      onCreated();
      dismiss();
    } catch {
      if (!stale()) {
        setFailed(true);
        haptics.notify('error');
      }
    } finally {
      if (!stale()) {
        setCreating(false);
      }
    }
  };

  return (
    <BottomSheet
      visible={visible}
      onClose={dismiss}
      onRequestClose={dirty ? confirmDiscard : undefined}
      dismissLabel={strings.a11y.closeSheet}
      title={editing ? strings.automation.editTitle : strings.automation.builderTitle}
      scroll
      testID="routine-builder"
    >
      <View style={styles.body}>
        {editing ? (
          <>
            <Text accessibilityRole="header" style={[styles.label, { color: t.textSecondary }]}>
              {strings.automation.nameLabel}
            </Text>
            <TextInput
              {...INPUT_TEXT_METRICS}
              style={[
                styles.cronField,
                continuousCorners,
                { backgroundColor: t.fill, color: t.textBody },
              ]}
              accessibilityLabel={strings.automation.nameLabel}
              placeholder={strings.automation.namePlaceholder}
              placeholderTextColor={t.textPlaceholder}
              selectionColor={t.controlTint}
              maxLength={ROUTINE_NAME_MAX_LENGTH}
              multiline={false}
              numberOfLines={1}
              returnKeyType="done"
              submitBehavior="blurAndSubmit"
              editable={!creating}
              value={name}
              onChangeText={value => setName(value.replace(/[\r\n]+/g, ''))}
              testID="routine-name"
            />
          </>
        ) : null}
        {editing ? null : agents.length === 0 ? (
          <Text style={[styles.hint, { color: t.textTertiary }]}>{strings.chatHome.noExperts}</Text>
        ) : (
          // One row with the current choice; the list of experts opens on
          // demand so it never pushes the prompt and schedule off screen.
          <ListGroup>
            <ListRow
              title={strings.automation.expertLabel}
              value={picked?.name}
              disclosure={agents.length > 1}
              onPress={
                agents.length > 1
                  ? () => {
                      if (creating) {
                        return;
                      }
                      haptics.selection();
                      setExpertPickerOpen(true);
                    }
                  : undefined
              }
              accessibilityHint={agents.length > 1 ? strings.automation.chooseExpert : undefined}
              testID="routine-expert"
              last
            />
          </ListGroup>
        )}

        {!promptEditable ? (
          <Text style={[styles.hint, { color: t.textSecondary }]}>
            {strings.automation.scriptPromptHint}
          </Text>
        ) : schedule === 'briefings' || schedule === 'distill' ? (
          <Text style={[styles.hint, { color: t.textSecondary }]}>
            {schedule === 'distill'
              ? strings.automation.distillHint
              : strings.automation.briefingsHint}
          </Text>
        ) : (
          <>
            <Text accessibilityRole="header" style={[styles.label, { color: t.textSecondary }]}>
              {strings.automation.promptLabel}
            </Text>
            <TextInput
              accessibilityLabel={strings.automation.promptLabel}
              style={[
                styles.promptField,
                continuousCorners,
                { backgroundColor: t.fill, color: t.textBody },
              ]}
              placeholder={strings.automation.promptPlaceholder}
              placeholderTextColor={t.textPlaceholder}
              selectionColor={t.controlTint}
              value={prompt}
              onChangeText={setPrompt}
              multiline
              testID="routine-prompt"
            />
          </>
        )}

        <Text accessibilityRole="header" style={[styles.label, { color: t.textSecondary }]}>
          {strings.automation.scheduleLabel}
        </Text>
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={strings.automation.scheduleLabel}
          style={styles.chips}
        >
          {scheduleOrder.map(choice => {
            const active = schedule === choice;
            return (
              <PressableScale
                key={choice}
                accessibilityRole="radio"
                accessibilityState={{ selected: active, disabled: creating }}
                disabled={creating}
                // The 36pt chip reaches the 44pt target through slop; the
                // 8pt row gap keeps neighbouring targets from overlapping.
                hitSlop={CHIP_SLOP}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active ? t.accentSoft : t.fill,
                  },
                ]}
                onPress={() => {
                  haptics.selection();
                  setSchedule(choice);
                }}
                testID={`routine-schedule-${choice}`}
              >
                <Text style={[styles.chipLabel, { color: active ? t.accent : t.textBody }]}>
                  {presetLabel(choice)}
                </Text>
              </PressableScale>
            );
          })}
        </View>

        {schedule === 'custom' ? (
          <>
            <TextInput
              {...INPUT_TEXT_METRICS}
              accessibilityLabel={strings.automation.customCron}
              style={[
                styles.cronField,
                continuousCorners,
                { backgroundColor: t.fill, color: t.textBody },
              ]}
              placeholder="0 9 * * *"
              placeholderTextColor={t.textPlaceholder}
              selectionColor={t.controlTint}
              autoCapitalize="none"
              autoCorrect={false}
              multiline={false}
              numberOfLines={1}
              returnKeyType="done"
              submitBehavior="blurAndSubmit"
              value={customExpr}
              onChangeText={value => setCustomExpr(value.replace(/[\r\n]+/g, ''))}
              testID="routine-cron"
            />
            {customExpr.trim().length > 0 && !customValid ? (
              <Text style={[styles.error, { color: t.danger }]}>
                {strings.automation.customCronInvalid}
              </Text>
            ) : null}
          </>
        ) : null}

        {timezone ? (
          <Text style={[styles.note, { color: t.textTertiary }]}>
            {strings.automation.scheduleTimezone(timezone)}
          </Text>
        ) : null}

        {failed ? (
          <Text style={[styles.error, { color: t.danger }]}>
            {editing
              ? strings.automation.saveFailed
              : partial
                ? strings.automation.briefingsPartialFailed
                : strings.automation.createFailed}
          </Text>
        ) : null}

        <PressableScale
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSubmit }}
          disabled={!canSubmit}
          style={[
            styles.create,
            { backgroundColor: t.accent },
            !canSubmit ? styles.createDisabled : null,
          ]}
          onPress={() => void (editing ? save() : create())}
          testID={editing ? 'routine-save' : 'routine-create'}
        >
          <Text style={[styles.createLabel, { color: t.textInverse }]}>
            {editing
              ? creating
                ? strings.automation.saving
                : strings.automation.save
              : creating
                ? strings.automation.creating
                : strings.automation.create}
          </Text>
        </PressableScale>
        {/* The expert picker; the system sheet on iOS, drawn elsewhere. */}
        <ActionSheet
          visible={expertPickerOpen}
          title={strings.automation.chooseExpert}
          items={agents.map(agent => ({
            label: agent.name,
            onPress: () => setAgentId(agent.agent_id),
            testID: `routine-expert-${agent.agent_id}`,
          }))}
          cancelLabel={strings.common.cancel}
          dismissLabel={strings.a11y.closeSheet}
          onClose={() => setExpertPickerOpen(false)}
          testID="routine-expert-picker"
        />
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
    ...typeScale.callout,
  },
  promptField: {
    ...typeScale.body,
    borderRadius: radius.card,
    minHeight: 96,
    paddingHorizontal: 14,
    paddingVertical: 10,
    textAlignVertical: 'top',
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    borderRadius: radius.pill,
    ...continuousCorners,
    paddingHorizontal: 14,
    minHeight: CHIP_HEIGHT,
    justifyContent: 'center',
  },
  chipLabel: {
    ...typeScale.subheadline,
  },
  cronField: {
    ...typeScale.body,
    // A set lineHeight clips text and caret in single-line fields.
    lineHeight: undefined,
    borderRadius: radius.card,
    paddingHorizontal: 14,
    paddingVertical: 8,
    minHeight: layout.hitTarget,
    textAlignVertical: 'center',
  },
  error: {
    ...typeScale.footnote,
  },
  note: {
    ...typeScale.footnote,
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
    opacity: 0.45,
  },
  createLabel: {
    ...typeScale.body,
    fontWeight: '600',
  },
});
