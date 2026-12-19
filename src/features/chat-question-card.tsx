import { useReducer } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';
import { Check, ChevronDown, X } from '@/platform/icons';

import { IconButton } from '@/components/IconButton';
import { PressableScale } from '@/components/PressableScale';
import {
  allSettled,
  canAdvance,
  formatQuestionAnswers,
  initialQuestionFlow,
  isLastQuestion,
  isSettled,
  reduceQuestionFlow,
  QUESTION_ANSWER_MAX,
  type QuestionAnswer,
  type QuestionFlowAction,
} from '@/core/chat/question-flow';
import type { HitlCardQuestion } from '@/core/chat/turn-reducer';
import { useI18n } from '@/i18n/I18nProvider';
import { haptics } from '@/platform/haptics';
import {
  CSS_EASE_OUT,
  EASE_OUT,
  continuousCorners,
  layout,
  motion,
  radius,
  typeScale,
  useTheme,
} from '@/theme';

const QUESTION_ENTER = FadeIn.duration(motion.state).easing(EASE_OUT);
const NO_ANSWER: QuestionAnswer = { picked: [], other: '', skipped: false };

/**
 * `ask_user_question` card: one question at a time with progress dots, Back /
 * Next, Skip for one question, "You decide" for all of them, Close to end the
 * pause without answering, and a collapse control so the chat above can be
 * read while the card waits.
 */
export function HitlQuestionStepper({
  questions,
  submitReady,
  answersRequired,
  instantSubmit,
  onSubmit,
  onDecideForMe,
  onClose,
  onInteract,
}: {
  questions: HitlCardQuestion[];
  /** Other parts of the pause (tool rows) are decided; Send may go. */
  submitReady: boolean;
  /** False once the user declined the question itself in a tool row. */
  answersRequired: boolean;
  /** One single-choice question and nothing else: the tap is the answer. */
  instantSubmit: boolean;
  /** The formatted reply, or null when the answers are not required. */
  onSubmit: (message: string | null) => void;
  onDecideForMe: () => void;
  onClose: () => void;
  /** Any answer edit — the card drops a decline picked for the question. */
  onInteract?: () => void;
}) {
  const { tokens } = useTheme();
  const { t: strings } = useI18n();
  const reduceMotion = useReducedMotion();
  const [state, dispatchFlow] = useReducer(
    (current: ReturnType<typeof initialQuestionFlow>, action: QuestionFlowAction) =>
      reduceQuestionFlow(questions, current, action),
    questions.length,
    initialQuestionFlow,
  );
  const count = questions.length;
  const question = questions[state.current] as HitlCardQuestion | undefined;
  if (!question) {
    return null;
  }
  const answer = state.answers[state.current] ?? NO_ANSWER;
  const last = isLastQuestion(state, questions);
  const message = formatQuestionAnswers(questions, state.answers, strings.chat.hitlSkippedAnswer);
  const answered = allSettled(state, questions) && message !== null;
  const canSend = submitReady && (answered || !answersRequired);
  const hasOptions = (question.options?.length ?? 0) > 0;

  const send = () => {
    if (!canSend) {
      return;
    }
    haptics.impact('light');
    onSubmit(answersRequired ? message : null);
  };

  const pick = (label: string) => {
    haptics.selection();
    onInteract?.();
    if (instantSubmit && count === 1 && submitReady && !question.multiSelect) {
      onSubmit(label);
      return;
    }
    dispatchFlow({ type: 'pick', label });
  };

  const step = (action: QuestionFlowAction) => {
    haptics.selection();
    dispatchFlow(action);
  };

  return (
    <View style={styles.stepper}>
      <View style={styles.titleRow}>
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={state.collapsed ? strings.chat.hitlExpand : strings.chat.hitlCollapse}
          accessibilityState={{ expanded: !state.collapsed }}
          testID="hitl-question-collapse"
          scaleTo={0.98}
          onPress={() => step({ type: 'toggleCollapsed' })}
          style={styles.titleButton}
        >
          <Text style={[styles.title, { color: tokens.textPrimary }]} numberOfLines={1}>
            {strings.chat.hitlQuestionTitle}
          </Text>
          {count > 1 ? (
            <Text style={[styles.progressText, { color: tokens.textTertiary }]}>
              {`${state.current + 1}/${count}`}
            </Text>
          ) : null}
          <View style={{ transform: [{ rotate: state.collapsed ? '180deg' : '0deg' }] }}>
            <ChevronDown size={16} color={tokens.textTertiary} />
          </View>
        </PressableScale>
        <IconButton
          label={strings.chat.hitlClose}
          testID="hitl-question-close"
          size={32}
          onPress={() => {
            haptics.impact('light');
            onClose();
          }}
        >
          <X size={18} color={tokens.textSecondary} />
        </IconButton>
      </View>

      {state.collapsed ? (
        <Text
          style={[styles.collapsedText, { color: tokens.textSecondary }]}
          numberOfLines={1}
          testID="hitl-question-collapsed"
        >
          {question.question}
        </Text>
      ) : (
        <>
          {count > 1 ? (
            <View
              style={styles.dots}
              accessible
              accessibilityLabel={strings.chat.hitlQuestionProgress(state.current + 1, count)}
            >
              {questions.map((q, index) => {
                const active = index === state.current;
                const done = isSettled(q, state.answers[index] ?? NO_ANSWER);
                return (
                  <Animated.View
                    key={`dot-${index}`}
                    style={[
                      styles.dot,
                      reduceMotion ? null : dotTransition,
                      {
                        width: active ? 20 : 8,
                        backgroundColor: active || done ? tokens.accent : tokens.borderStrong,
                        opacity: !active && done ? 0.45 : 1,
                      },
                    ]}
                  />
                );
              })}
            </View>
          ) : null}

          <Animated.View
            key={`q-${state.current}`}
            entering={QUESTION_ENTER}
            style={styles.question}
          >
            {question.header && question.header !== question.question ? (
              <Text
                style={[styles.questionHeader, { color: tokens.textTertiary }]}
                numberOfLines={1}
              >
                {question.header}
              </Text>
            ) : null}
            <Text style={[styles.questionText, { color: tokens.textPrimary }]}>
              {question.question}
            </Text>
            {question.multiSelect ? (
              <Text style={[styles.questionHint, { color: tokens.textTertiary }]}>
                {strings.chat.hitlMultiSelect}
              </Text>
            ) : null}
            {hasOptions ? (
              <View style={styles.options}>
                {question.options?.map((option, optionIndex) => {
                  const active = answer.picked.includes(option.label);
                  return (
                    <PressableScale
                      key={`opt-${state.current}-${optionIndex}`}
                      accessibilityRole={question.multiSelect ? 'checkbox' : 'radio'}
                      accessibilityState={{ checked: active }}
                      testID={`hitl-option-${state.current}-${optionIndex}`}
                      scaleTo={0.98}
                      onPress={() => pick(option.label)}
                      style={[
                        styles.option,
                        {
                          backgroundColor: active ? tokens.accent : tokens.overlaySubtle,
                          borderColor: active ? tokens.accent : tokens.borderSubtle,
                        },
                      ]}
                    >
                      <View style={styles.optionCopy}>
                        <Text
                          style={[
                            styles.optionLabel,
                            { color: active ? tokens.textInverse : tokens.textPrimary },
                          ]}
                        >
                          {option.label}
                        </Text>
                        {option.description ? (
                          <Text
                            style={[
                              styles.optionDesc,
                              { color: active ? tokens.textInverse : tokens.textSecondary },
                            ]}
                          >
                            {option.description}
                          </Text>
                        ) : null}
                      </View>
                      {active ? <Check size={16} color={tokens.textInverse} /> : null}
                    </PressableScale>
                  );
                })}
              </View>
            ) : null}
            <View
              style={[
                styles.inputRow,
                { backgroundColor: tokens.overlaySubtle, borderColor: tokens.borderSubtle },
              ]}
            >
              <TextInput
                testID={`hitl-other-${state.current}`}
                style={[styles.input, { color: tokens.textPrimary }]}
                value={answer.other}
                onChangeText={text => {
                  onInteract?.();
                  dispatchFlow({ type: 'other', text });
                }}
                placeholder={
                  hasOptions ? strings.chat.hitlOther : strings.chat.hitlAnswerPlaceholder
                }
                placeholderTextColor={tokens.textTertiary}
                selectionColor={tokens.controlTint}
                maxLength={QUESTION_ANSWER_MAX}
                returnKeyType={last ? 'send' : 'next'}
                onSubmitEditing={() => {
                  if (last) {
                    send();
                  } else if (canAdvance(state, questions)) {
                    step({ type: 'next' });
                  }
                }}
              />
            </View>
          </Animated.View>

          <View style={styles.footer}>
            <View style={styles.footerStart}>
              {state.current > 0 ? (
                <TextAction
                  label={strings.chat.hitlBack}
                  testID="hitl-question-back"
                  color={tokens.textSecondary}
                  onPress={() => step({ type: 'back' })}
                />
              ) : null}
              {count > 1 ? (
                <TextAction
                  label={strings.chat.hitlSkip}
                  testID="hitl-question-skip"
                  color={tokens.textSecondary}
                  onPress={() => {
                    onInteract?.();
                    step({ type: 'skip' });
                  }}
                />
              ) : null}
              <TextAction
                label={strings.chat.hitlYouDecide}
                testID="hitl-question-you-decide"
                color={submitReady ? tokens.accent : tokens.textTertiary}
                disabled={!submitReady}
                onPress={() => {
                  haptics.impact('light');
                  onDecideForMe();
                }}
              />
            </View>
            {last ? (
              <PressableScale
                accessibilityRole="button"
                accessibilityState={{ disabled: !canSend }}
                testID="hitl-submit"
                disabled={!canSend}
                onPress={send}
                style={[
                  styles.primary,
                  { backgroundColor: canSend ? tokens.accent : tokens.overlaySubtle },
                ]}
              >
                <Text
                  style={[
                    styles.primaryLabel,
                    { color: canSend ? tokens.textInverse : tokens.textTertiary },
                  ]}
                >
                  {strings.chat.hitlSubmit}
                </Text>
              </PressableScale>
            ) : (
              <PressableScale
                accessibilityRole="button"
                accessibilityState={{ disabled: !canAdvance(state, questions) }}
                testID="hitl-question-next"
                disabled={!canAdvance(state, questions)}
                onPress={() => step({ type: 'next' })}
                style={[
                  styles.primary,
                  {
                    backgroundColor: canAdvance(state, questions)
                      ? tokens.accent
                      : tokens.overlaySubtle,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.primaryLabel,
                    {
                      color: canAdvance(state, questions)
                        ? tokens.textInverse
                        : tokens.textTertiary,
                    },
                  ]}
                >
                  {strings.chat.hitlNext}
                </Text>
              </PressableScale>
            )}
          </View>
        </>
      )}
    </View>
  );
}

function TextAction({
  label,
  testID,
  color,
  disabled,
  onPress,
}: {
  label: string;
  testID: string;
  color: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityState={disabled ? { disabled } : undefined}
      testID={testID}
      disabled={disabled}
      dimTo={0.6}
      onPress={onPress}
      style={styles.textAction}
    >
      <Text style={[styles.textActionLabel, { color }]}>{label}</Text>
    </PressableScale>
  );
}

/** Dot width eases on the UI thread (Reanimated CSS transition). */
const dotTransition = {
  transitionProperty: 'width',
  transitionDuration: motion.state,
  transitionTimingFunction: CSS_EASE_OUT,
} as const;

const styles = StyleSheet.create({
  stepper: { gap: 12 },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  titleButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: layout.hitTarget,
  },
  title: { ...typeScale.headline, flexShrink: 1 },
  progressText: { ...typeScale.footnote, fontVariant: ['tabular-nums'] },
  collapsedText: { ...typeScale.footnote, marginTop: -8 },
  dots: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: {
    height: 6,
    borderRadius: 3,
  },
  question: { gap: 8 },
  questionHeader: { ...typeScale.caption1 },
  questionText: { ...typeScale.reading },
  questionHint: { ...typeScale.caption2 },
  options: { gap: 8 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: layout.hitTarget,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: radius.input,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
  },
  optionCopy: { flex: 1 },
  optionLabel: { ...typeScale.headline },
  optionDesc: { ...typeScale.caption1, marginTop: 2 },
  inputRow: {
    minHeight: layout.hitTarget,
    borderRadius: radius.input,
    ...continuousCorners,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    justifyContent: 'center',
  },
  input: {
    ...typeScale.body,
    minHeight: layout.hitTarget,
    paddingVertical: 0,
  },
  footer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    rowGap: 4,
  },
  footerStart: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    marginLeft: -8,
  },
  textAction: {
    minHeight: layout.hitTarget,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textActionLabel: { ...typeScale.subheadline, fontWeight: '600' },
  primary: {
    minHeight: layout.hitTarget,
    paddingHorizontal: 20,
    borderRadius: radius.pill,
    ...continuousCorners,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 'auto',
  },
  primaryLabel: { ...typeScale.headline },
});
