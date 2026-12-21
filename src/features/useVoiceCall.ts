import { useCallback, useEffect, useRef, useState } from 'react';

import { AgentsApi } from '@/core/api/agents';
import { SettingsApi } from '@/core/api/settings';
import {
  CallEngine,
  TaskBusy,
  type CallTaskView,
  type EndReason,
  type EngineEvent,
  type StartTask,
  type TaskEvent,
} from '@/core/voice-call/engine';
import {
  cueHaptic,
  cueSounds,
  levelStep,
  ringLevel,
  upsertCaption,
  type CallCue,
  type CallPhase,
  type CallRoute,
  type CallState,
  type Caption,
} from '@/core/voice-call/policy';
import {
  PERSONA_FILES,
  recentLines,
  type CallLine,
  type PersonaFile,
} from '@/core/voice-call/prompts';
import { MicGate, sensitivityProfile } from '@/core/voice-call/mic-gate';
import type { CallErrorCode } from '@/core/voice-call/realtime';
import { voiceFor } from '@/core/voice-call/settings';
import { sameTaskEvent, threadTaskEvent, type ThreadTaskView } from '@/core/voice-call/thread-task';
import type { ChatTurn } from '@/core/chat/turn-reducer';
import { useAuth } from '@/features/auth';
import { useVoiceCallSettings } from '@/features/voice-call-settings-context';
import { useI18n } from '@/i18n/I18nProvider';
import { announce } from '@/platform/announce';
import { haptics } from '@/platform/haptics';
import { connectRealtimeSocket } from '@/platform/realtime-socket';
import { callAudio, startCallAudio } from '@/platform/voice-call-audio';
import { localSpeech } from '@/platform/local-speech';
import { SentenceStream } from '@/core/speech/sentence-stream';

/** Route param: the conversation opens straight into a call (from the chat home). */
export const CALL_ON_OPEN_PARAM = 'call';

/** The thread the call belongs to: where tasks go and how they are followed. */
export interface VoiceCallThread {
  view: ThreadTaskView;
  /** Sends a task as a user turn of the thread; null when no turn can be sent now. */
  send: ((text: string) => void) | null;
  /** Stops the turn that is running. */
  stop: () => void;
  /** Answers the approval card the turn paused on; false when there is none to answer. */
  decide: (approve: boolean) => boolean;
}

export interface CallEnding {
  reason: EndReason;
  seconds: number;
  error: CallErrorCode | null;
}

export interface VoiceCall {
  phase: CallPhase;
  state: CallState;
  captions: Caption[];
  muted: boolean;
  speakerOn: boolean;
  route: CallRoute | null;
  upstreamReconnecting: boolean;
  audioInterrupted: boolean;
  /** Seconds left when the time-limit warning showed; null before. */
  timeLimit: number | null;
  showHeadphoneTip: boolean;
  task: CallTaskView | null;
  /** A task chip button was tapped and the chat has not moved on yet. */
  taskAnswered: boolean;
  /** A tap just interrupted the expert (the "Interrupted" badge shows). */
  interrupted: boolean;
  /** Bumps when the call connects (the connect burst). */
  connectedCount: number;
  ending: CallEnding | null;
  /** When the call connected (ms); null while connecting. */
  startedAt: number | null;
  voice: string;
  /** Loudness 0…1 of whoever is talking (the portrait's ring). */
  level: number;
  hangUp: () => void;
  interrupt: () => void;
  setMuted: (muted: boolean) => void;
  setSpeaker: (on: boolean) => void;
  changeVoice: (voice: string) => void;
  cancelTask: () => void;
  confirmTask: (approve: boolean) => void;
}

const PERSONA_TIMEOUT_MS = 4_000;
/** How long the "Interrupted" badge stays after a tap. */
const INTERRUPTED_BADGE_MS = 1_250;
/** The headphone tip shows once, on the first call, for this long. */
const HEADPHONE_TIP_MS = 6_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/** The thread's typed messages the call continues from. */
function threadLines(turns: readonly ChatTurn[]): CallLine[] {
  return recentLines(
    turns.flatMap((turn): CallLine[] => {
      if (turn.kind === 'user') {
        return [{ role: 'user', text: turn.text }];
      }
      if (turn.kind === 'assistant' && !turn.intermediate) {
        return [{ role: 'assistant', text: turn.text }];
      }
      return [];
    }),
  );
}

function deviceTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

interface ActiveTask {
  sent: string;
  stopped: boolean;
  last: TaskEvent | null;
  report: (event: TaskEvent) => void;
}

/**
 * One voice call with an expert, from dialing to the end panel: the realtime
 * engine, the native audio, the cues and the thread the call's tasks run in.
 * The call starts on mount and hangs up on unmount.
 */
export function useVoiceCall({
  agentId,
  name,
  thread,
}: {
  agentId: string;
  name: string;
  thread: VoiceCallThread;
}): VoiceCall {
  const { httpClient } = useAuth();
  const { t: strings, locale } = useI18n();
  const settings = useVoiceCallSettings();

  const [phase, setPhase] = useState<CallPhase>('connecting');
  const [state, setState] = useState<CallState>('listening');
  const [captions, setCaptions] = useState<Caption[]>([]);
  const [muted, setMutedState] = useState(false);
  const [speakerOn, setSpeakerOn] = useState(settings.prefs.speaker);
  const [route, setRoute] = useState<CallRoute | null>(null);
  const [upstreamReconnecting, setUpstreamReconnecting] = useState(false);
  const [audioInterrupted, setAudioInterrupted] = useState(false);
  const [timeLimit, setTimeLimit] = useState<number | null>(null);
  const [showHeadphoneTip, setShowHeadphoneTip] = useState(false);
  const [task, setTask] = useState<CallTaskView | null>(null);
  const [taskAnswered, setTaskAnswered] = useState(false);
  const [interrupted, setInterrupted] = useState(false);
  const interruptTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [connectedCount, setConnectedCount] = useState(0);
  const [ending, setEnding] = useState<CallEnding | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [voice, setVoice] = useState(() => voiceFor(settings.prefs, agentId));
  const [micLevel, setMicLevel] = useState(0);
  const [botLevel, setBotLevel] = useState(0);

  const engineRef = useRef<CallEngine | null>(null);
  const micGate = useRef(new MicGate(sensitivityProfile(settings.prefs.sensitivity).gate));
  /** Saver mode: sentences of the current answer already handed to the system voice. */
  const sentenceStream = useRef(new SentenceStream());
  const saverRef = useRef(settings.prefs.costMode === 'saver');
  const releaseAudio = useRef<(() => void) | null>(null);
  const stateRef = useRef<CallState>('listening');
  const phaseRef = useRef<CallPhase>('connecting');
  const mutedRef = useRef(false);
  const activeTask = useRef<ActiveTask | null>(null);
  const threadRef = useRef(thread);
  const settingsRef = useRef(settings);
  const stringsRef = useRef(strings);
  useEffect(() => {
    threadRef.current = thread;
    settingsRef.current = settings;
    stringsRef.current = strings;
  });

  /** A cue sound (not over the model's voice) and its haptic; the mic hears silence meanwhile. */
  const cue = useCallback((name: Exclude<CallCue, 'dialing'>) => {
    const kind = cueHaptic(name);
    if (kind === 'light' || kind === 'medium') {
      haptics.impact(kind);
    } else {
      haptics.notify(kind);
    }
    const botSpeaking = phaseRef.current === 'live' && stateRef.current === 'bot_speaking';
    if (!cueSounds(botSpeaking)) {
      return;
    }
    const length = callAudio.playCue(name);
    if (length > 0) {
      callAudio.holdMicrophone(length + 0.15);
    }
  }, []);

  const stopAudio = useCallback(() => {
    callAudio.stopDialing();
    const release = releaseAudio.current;
    releaseAudio.current = null;
    release?.();
  }, []);

  // Follows the task's turn in the thread and tells the engine what changed.
  useEffect(() => {
    const current = activeTask.current;
    if (!current) {
      return;
    }
    const event = threadTaskEvent(thread.view, current.sent, current.stopped);
    if (sameTaskEvent(current.last, event)) {
      return;
    }
    current.last = event;
    if (event.kind !== 'step' && event.kind !== 'confirm') {
      activeTask.current = null;
    }
    if (event.kind !== 'confirm') {
      setTaskAnswered(false);
    }
    current.report(event);
  }, [thread.view]);

  const startTask = useCallback<StartTask>((text, report) => {
    const current = threadRef.current;
    if (current.view.busy || current.view.hitl || !current.send) {
      throw new TaskBusy();
    }
    const entry: ActiveTask = { sent: text, stopped: false, last: null, report };
    activeTask.current = entry;
    current.send(text);
    return {
      cancel: () => {
        entry.stopped = true;
        threadRef.current.stop();
      },
      decide: approve => {
        if (activeTask.current !== entry) {
          return false;
        }
        return threadRef.current.decide(approve);
      },
      release: () => {
        if (activeTask.current === entry) {
          activeTask.current = null;
        }
      },
    };
  }, []);

  const onEngineEvent = useCallback(
    (event: EngineEvent) => {
      switch (event.type) {
        case 'ready': {
          phaseRef.current = 'live';
          setPhase('live');
          setStartedAt(Date.now());
          setConnectedCount(count => count + 1);
          callAudio.stopDialing();
          micGate.current.reset();
          const engine = engineRef.current;
          void startCallAudio(
            settingsRef.current.prefs.speaker,
            {
              onFrame: (pcm, level) => {
                const gated = micGate.current.push(pcm);
                engineRef.current?.audio(gated.pcm);
                setMicLevel(levelStep(gated.audible ? level : 0));
              },
              onBotLevel: level => setBotLevel(level),
              onInterrupted: (on, micFailed) => {
                if (micFailed) {
                  engineRef.current?.abort('MIC_UNAVAILABLE');
                  return;
                }
                setAudioInterrupted(on);
                if (on) {
                  micGate.current.reset();
                  setMicLevel(0);
                  setBotLevel(0);
                }
              },
              onRoute: next => setRoute(next),
            },
            {
              title: stringsRef.current.call.ongoingTitle,
              text: stringsRef.current.call.ongoingText,
              channel: stringsRef.current.call.start,
            },
          ).then(
            release => {
              if (engineRef.current !== engine || engine?.isEnded) {
                release();
                return;
              }
              releaseAudio.current = release;
              callAudio.setMuted(mutedRef.current);
              cue('connected');
              announce(stringsRef.current.call.connected);
            },
            () => {
              engine?.abort('MIC_UNAVAILABLE');
            },
          );
          const prefs = settingsRef.current.prefs;
          if (!prefs.headphoneTipShown && !callAudio.hasExternalOutput()) {
            settingsRef.current.update({ headphoneTipShown: true });
            setShowHeadphoneTip(true);
            setTimeout(() => setShowHeadphoneTip(false), HEADPHONE_TIP_MS);
          }
          return;
        }
        case 'state':
          stateRef.current = event.state;
          setState(event.state);
          if (event.state !== 'bot_speaking') {
            setBotLevel(0);
          }
          return;
        case 'interrupted':
          callAudio.flush();
          localSpeech.stop();
          sentenceStream.current.reset();
          setBotLevel(0);
          return;
        case 'audio':
          callAudio.play(event.pcm);
          return;
        case 'transcript':
          if (saverRef.current && event.speaker === 'bot') {
            const language = locale === 'zh' ? 'zh-CN' : 'en-US';
            const chunks = event.final
              ? [
                  ...sentenceStream.current.push(event.text),
                  ...sentenceStream.current.flush(event.text),
                ]
              : sentenceStream.current.push(event.text);
            for (const chunk of chunks) {
              localSpeech.speak(chunk, language);
            }
            if (event.final) {
              sentenceStream.current.reset();
            }
          }
          setCaptions(previous =>
            upsertCaption(previous, {
              id: event.id,
              speaker: event.speaker,
              text: event.text,
              final: event.final,
            }),
          );
          return;
        case 'notice':
          if (event.code === 'reconnecting') {
            micGate.current.reset();
            setUpstreamReconnecting(true);
            cue('reconnecting');
            announce(stringsRef.current.call.reconnecting);
          } else if (event.code === 'reconnected') {
            setUpstreamReconnecting(false);
            cue('reconnected');
          } else if (event.code === 'time_limit') {
            setTimeLimit(event.secondsLeft);
            cue('warning');
            announce(
              stringsRef.current.call.timeLimit(Math.max(1, Math.round(event.secondsLeft / 60))),
            );
          }
          return;
        case 'task':
          setTask(event.task);
          if (event.task.status === 'confirm') {
            haptics.impact('light');
          }
          return;
        case 'ended': {
          const failed = event.error !== null && event.reason !== 'hangup';
          phaseRef.current = 'ended';
          setPhase('ended');
          setEnding({ reason: event.reason, seconds: event.seconds, error: event.error });
          setMicLevel(0);
          setBotLevel(0);
          localSpeech.stop();
          setUpstreamReconnecting(false);
          stopAudio();
          // The cue plays after the call's audio session is gone (the system plays it).
          cue(failed ? 'failed' : 'ended');
          announce(failed ? stringsRef.current.call.failed : stringsRef.current.call.ended);
          return;
        }
      }
    },
    [cue, stopAudio, locale],
  );

  // Dial on mount; hang up on unmount.
  useEffect(() => {
    let cancelled = false;
    callAudio.startDialing();
    haptics.impact('light');
    void (async () => {
      const current = settingsRef.current;
      const endpoint = await current.readEndpoint();
      if (cancelled) {
        return;
      }
      const agents = new AgentsApi(httpClient);
      const [timezone, ...files] = await Promise.all([
        withTimeout(new SettingsApi(httpClient).getTimezone(), PERSONA_TIMEOUT_MS),
        ...PERSONA_FILES.map(file =>
          withTimeout(agents.workspaceFile(agentId, file.path), PERSONA_TIMEOUT_MS),
        ),
      ]);
      if (cancelled) {
        return;
      }
      const persona: Partial<Record<PersonaFile, string>> = {};
      PERSONA_FILES.forEach((file, index) => {
        const content = files[index]?.content;
        if (typeof content === 'string' && content.trim()) {
          persona[file.path] = content;
        }
      });
      const engine = new CallEngine({
        endpoint: endpoint ?? {
          apiKey: '',
          url: current.endpoint.url,
          model: current.endpoint.model,
        },
        voice: voiceFor(current.prefs, agentId),
        greeting: current.prefs.greeting,
        locale,
        name,
        timezone: timezone ?? deviceTimezone(),
        persona,
        recent: threadLines(threadRef.current.view.turns),
        vadThreshold: sensitivityProfile(current.prefs.sensitivity).vadThreshold,
        textOnly: current.prefs.costMode === 'saver',
        connect: connectRealtimeSocket,
        startTask,
        onEvent: onEngineEvent,
      });
      engineRef.current = engine;
      if (!endpoint) {
        engine.abort('VOICE_CALL_KEY_REQUIRED');
        return;
      }
      await engine.start();
    })();
    return () => {
      cancelled = true;
      const engine = engineRef.current;
      engineRef.current = null;
      engine?.hangup();
      stopAudio();
      if (interruptTimer.current) {
        clearTimeout(interruptTimer.current);
      }
    };
    // The call is dialed once per mount; later changes reach it through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hangUp = useCallback(() => {
    haptics.impact('medium');
    const engine = engineRef.current;
    if (engine) {
      engine.hangup();
      return;
    }
    // Still reading the key / persona: end without a session.
    phaseRef.current = 'ended';
    setPhase('ended');
    setEnding({ reason: 'hangup', seconds: 0, error: null });
    stopAudio();
  }, [stopAudio]);

  const interrupt = useCallback(() => {
    if (phaseRef.current !== 'live') {
      return;
    }
    haptics.impact('light');
    engineRef.current?.interrupt();
    callAudio.flush();
    localSpeech.stop();
    sentenceStream.current.reset();
    setBotLevel(0);
    setInterrupted(true);
    if (interruptTimer.current) {
      clearTimeout(interruptTimer.current);
    }
    interruptTimer.current = setTimeout(() => {
      interruptTimer.current = null;
      setInterrupted(false);
    }, INTERRUPTED_BADGE_MS);
  }, []);

  const setMuted = useCallback(
    (next: boolean) => {
      mutedRef.current = next;
      setMutedState(next);
      micGate.current.reset();
      callAudio.setMuted(next);
      cue(next ? 'mute_on' : 'mute_off');
    },
    [cue],
  );

  const setSpeaker = useCallback((on: boolean) => {
    haptics.selection();
    setSpeakerOn(on);
    callAudio.setSpeaker(on);
    // The last choice becomes the default for the next call.
    settingsRef.current.update({ speaker: on });
  }, []);

  const changeVoice = useCallback(
    (next: string) => {
      const engine = engineRef.current;
      if (!engine || phaseRef.current !== 'live' || next === engine.voice) {
        return;
      }
      haptics.selection();
      setVoice(next);
      // The new voice is this expert's from now on.
      settingsRef.current.setAgentVoice(agentId, next);
      callAudio.flush();
      void engine.switchVoice(next).then(() => {
        if (engineRef.current === engine) {
          setVoice(engine.voice);
        }
      });
    },
    [agentId],
  );

  const cancelTask = useCallback(() => {
    haptics.impact('light');
    engineRef.current?.cancelTask();
  }, []);

  const confirmTask = useCallback((approve: boolean) => {
    haptics.impact('light');
    setTaskAnswered(true);
    engineRef.current?.confirmTask(approve);
  }, []);

  return {
    phase,
    state,
    captions,
    muted,
    speakerOn,
    route,
    upstreamReconnecting,
    audioInterrupted,
    timeLimit,
    showHeadphoneTip,
    task,
    taskAnswered,
    interrupted,
    connectedCount,
    ending,
    startedAt,
    voice,
    level: ringLevel(state, micLevel, botLevel),
    hangUp,
    interrupt,
    setMuted,
    setSpeaker,
    changeVoice,
    cancelTask,
    confirmTask,
  };
}
