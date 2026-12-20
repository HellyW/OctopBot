import { shouldAskRouteChoice, type RouteChoiceCandidate } from '../routing-feedback';

const cand = (agentId: string, score: number): RouteChoiceCandidate => ({
  agentId,
  name: agentId,
  score,
  matched: ['挂载'],
});

describe('shouldAskRouteChoice', () => {
  it('asks when two experts are truly close', () => {
    const choice = shouldAskRouteChoice({
      ranked: [cand('nas', 0.62), cand('pt', 0.58), cand('default', 0.1)],
      defaultAgentId: 'default',
      confidence: 0.8,
      chosenAgentId: 'nas',
    });
    expect(choice?.candidates.map(row => row.agentId)).toEqual(['nas', 'pt']);
  });

  it('stays silent when one expert clearly wins', () => {
    expect(
      shouldAskRouteChoice({
        ranked: [cand('nas', 0.9), cand('pt', 0.4)],
        defaultAgentId: 'default',
        confidence: 0.9,
        chosenAgentId: 'nas',
      }),
    ).toBeNull();
  });

  it('asks on low classifier confidence with a real alternative', () => {
    const choice = shouldAskRouteChoice({
      ranked: [cand('nas', 0.8), cand('pt', 0.5)],
      defaultAgentId: 'default',
      confidence: 0.55,
      chosenAgentId: 'nas',
    });
    expect(choice?.candidates[0].agentId).toBe('nas');
  });

  it('never asks without two plausible non-default experts', () => {
    expect(
      shouldAskRouteChoice({
        ranked: [cand('nas', 0.62), cand('pt', 0.2)],
        defaultAgentId: 'default',
        confidence: 0.5,
        chosenAgentId: 'nas',
      }),
    ).toBeNull();
    expect(
      shouldAskRouteChoice({
        ranked: [cand('default', 0.62), cand('nas', 0.58)],
        defaultAgentId: 'default',
        confidence: 0.5,
        chosenAgentId: 'default',
      }),
    ).toBeNull();
  });

  it('intended pick leads so ignoring keeps the highest score', () => {
    const choice = shouldAskRouteChoice({
      ranked: [cand('pt', 0.6), cand('nas', 0.58)],
      defaultAgentId: 'default',
      confidence: null,
      chosenAgentId: 'nas',
    });
    expect(choice?.candidates.map(row => row.agentId)).toEqual(['nas', 'pt']);
  });
});
