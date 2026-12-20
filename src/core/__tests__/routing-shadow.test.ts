import {
  clampThresholds,
  emptyShadowState,
  parseShadowState,
  recordShadowDecision,
  recordShadowOutcome,
  routingQualitySummary,
  serializeShadowState,
  SHADOW_DEFAULT_THRESHOLDS,
} from '../routing-shadow';
import { buildExpertProfile, deriveRemitDescription } from '../routing-strategy';

describe('alpha.48 shadow evaluation', () => {
  it('records runner-up decisions without moving thresholds', () => {
    const state = recordShadowDecision(
      emptyShadowState(),
      {
        winnerAgentId: 'nas',
        runnerUpAgentId: 'coder',
        runnerUpName: '代码专家',
        winnerScore: 1.1,
        runnerUpScore: 0.6,
        margin: 0.5,
      },
      1000,
    );
    expect(state.decisions).toBe(1);
    expect(state.thresholds).toEqual(SHADOW_DEFAULT_THRESHOLDS);
  });

  it('wrong verdicts at small margins raise the bars, bounded', () => {
    let state = emptyShadowState();
    for (let i = 0; i < 40; i += 1) {
      state = recordShadowOutcome(state, { margin: 0.1, verdict: 'wrong', at: i });
    }
    expect(state.thresholds.minMargin).toBeLessThanOrEqual(0.45);
    expect(state.thresholds.minScore).toBeLessThanOrEqual(0.92);
    expect(state.thresholds.minMargin).toBeGreaterThan(SHADOW_DEFAULT_THRESHOLDS.minMargin);
    expect(state.recent.length).toBeLessThanOrEqual(50);
  });

  it('wrong verdicts at wide margins do not move the bars', () => {
    const state = recordShadowOutcome(emptyShadowState(), {
      margin: 0.8,
      verdict: 'reassign',
      at: 1,
    });
    expect(state.thresholds).toEqual(SHADOW_DEFAULT_THRESHOLDS);
  });

  it('right verdicts decay raised bars back, relax only after a proven streak', () => {
    let state = recordShadowOutcome(emptyShadowState(), { margin: 0.1, verdict: 'wrong', at: 1 });
    const raised = state.thresholds.minMargin;
    state = recordShadowOutcome(state, { margin: 0.5, verdict: 'right', at: 2 });
    expect(state.thresholds.minMargin).toBeLessThan(raised);
    // Below-default relaxation needs >=30 judged at >=90% right.
    let proven = emptyShadowState();
    for (let i = 0; i < 29; i += 1) {
      proven = recordShadowOutcome(proven, { margin: 0.5, verdict: 'right', at: i });
    }
    expect(proven.thresholds.minMargin).toBe(SHADOW_DEFAULT_THRESHOLDS.minMargin);
    proven = recordShadowOutcome(proven, { margin: 0.5, verdict: 'right', at: 99 });
    expect(proven.thresholds.minMargin).toBeLessThan(SHADOW_DEFAULT_THRESHOLDS.minMargin);
    expect(proven.thresholds.minMargin).toBeGreaterThanOrEqual(0.28);
  });

  it('parse clamps stored thresholds and survives garbage', () => {
    const state = parseShadowState(
      serializeShadowState({
        ...emptyShadowState(),
        thresholds: { minScore: 9, minMargin: -1 },
      }),
    );
    expect(state.thresholds).toEqual({ minScore: 0.92, minMargin: 0.28 });
    expect(parseShadowState('not json').thresholds).toEqual(SHADOW_DEFAULT_THRESHOLDS);
    expect(clampThresholds(null)).toEqual(SHADOW_DEFAULT_THRESHOLDS);
  });
});

describe('alpha.48 cold-start remit', () => {
  it('new expert gets a config remit line before any conversation', () => {
    const profile = buildExpertProfile({
      agentId: 'fresh',
      configTexts: ['负责家庭影音库整理与字幕匹配'],
      threads: [],
      name: '影音管家',
      now: 1000,
    });
    expect(profile.remitDescription).toContain('影音库');
    expect(profile.remitSource).toBe('config');
  });

  it('classifier remit supersedes config digest and survives rebuilds', () => {
    const first = buildExpertProfile({
      agentId: 'fresh',
      configTexts: ['负责家庭影音库整理'],
      threads: [],
      name: '影音管家',
      now: 1000,
      remitDescription: '影音库、字幕、转码与播放问题',
    });
    expect(first.remitSource).toBe('classifier');
    const rebuilt = buildExpertProfile({
      agentId: 'fresh',
      configTexts: ['负责家庭影音库整理'],
      threads: [],
      name: '影音管家',
      now: 2000,
      previous: first,
    });
    expect(rebuilt.remitDescription).toBe('影音库、字幕、转码与播放问题');
    expect(rebuilt.remitSource).toBe('classifier');
  });

  it('deriveRemitDescription falls back to keywords', () => {
    expect(deriveRemitDescription('影音管家', [], ['字幕', '转码'])).toContain('字幕');
    expect(deriveRemitDescription('影音管家', [], [])).toBe('');
  });
});

describe('alpha.49 routing quality summary', () => {
  it('rates per deciding layer, null without data', () => {
    expect(routingQualitySummary(emptyShadowState()).cascadeRate).toBeNull();
    let state = emptyShadowState();
    const rec = (method: 'cascade' | 'classifier' | 'context') =>
      recordShadowDecision(state, { method, winnerAgentId: 'a', runnerUpAgentId: null, runnerUpName: null, winnerScore: 1, runnerUpScore: 0, margin: 1 }, 1000);
    state = rec('cascade'); state = rec('cascade'); state = rec('classifier'); state = rec('context');
    state = recordShadowOutcome(state, { margin: 0.5, verdict: 'right', at: 2000 });
    const summary = routingQualitySummary(state);
    expect(summary.decisions).toBe(4);
    expect(summary.cascadeRate).toBe(0.5);
    expect(summary.classifierRate).toBe(0.25);
    expect(summary.rightRate).toBe(1);
    // Round-trips through storage.
    expect(parseShadowState(serializeShadowState(state)).byMethod.cascade).toBe(2);
  });
});
