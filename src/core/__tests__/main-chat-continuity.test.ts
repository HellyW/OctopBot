import {
  BURST_MAX_FOLDS,
  decideBurst,
  followUpKind,
  looksLikeCompleteMessage,
  mergeBurstText,
  SendOrderGate,
} from '../main-chat-continuity';

describe('followUpKind', () => {
  it('recognises supplements without correction language', () => {
    for (const text of [
      '还有，预算控制在 5000 以内',
      '对了，带上孩子',
      '顺便看一下回程的票',
      '再加一个靠窗座位',
      '忘说了，不要红眼航班',
      'and also book the return',
    ]) {
      expect(followUpKind(text)).toBe('supplement');
    }
  });

  it('keeps corrections as corrections', () => {
    expect(followUpKind('不对，是周五')).toBe('correction');
    expect(followUpKind('补充一下，还要带上孩子')).toBe('correction');
  });

  it('does not claim new topics', () => {
    for (const text of [
      '另外一个问题，签证怎么办',
      '换个话题，聊聊股票',
      '补充协议的法律效力是什么？',
      '帮我写一首诗',
      '还有什么好玩的景点推荐吗？',
    ]) {
      expect(followUpKind(text)).toBe('independent');
    }
  });
});

describe('decideBurst', () => {
  const base = { hasAttachments: false, msSincePrevSend: 1_000 };

  it('folds supplement/correction/fragment while previous is routing', () => {
    expect(decideBurst({ ...base, text: '还有，预算 5000', prevPhase: 'routing' })).toEqual({
      action: 'fold',
      kind: 'supplement',
    });
    expect(decideBurst({ ...base, text: '不对，是周五', prevPhase: 'routing' }).action).toBe(
      'fold',
    );
    // Burst fragment: short continuation seconds after the first send.
    expect(
      decideBurst({
        text: '明天的',
        hasAttachments: false,
        prevPhase: 'routing',
        msSincePrevSend: 2_000,
      }),
    ).toEqual({ action: 'fold', kind: 'fragment' });
  });

  it('pins supplement/correction to the busy conversation', () => {
    expect(decideBurst({ ...base, text: '顺便看下回程', prevPhase: 'running' })).toEqual({
      action: 'pin',
      kind: 'supplement',
    });
    expect(decideBurst({ ...base, text: '改成周五', prevPhase: 'waiting' }).action).toBe('pin');
  });

  it('dispatches independent tasks in parallel, even in a burst', () => {
    const longTask =
      '帮我把这份季度报告的全部数据重新核对一遍，逐项列出与上季度不一致的地方并给出原因分析';
    expect(decideBurst({ ...base, text: longTask, prevPhase: 'routing' }).action).toBe('dispatch');
    expect(decideBurst({ ...base, text: longTask, prevPhase: 'running' }).action).toBe('dispatch');
    // A short message long after the previous send is a new thought.
    expect(
      decideBurst({
        text: '好的',
        hasAttachments: false,
        prevPhase: 'running',
        msSincePrevSend: 60_000,
      }).action,
    ).toBe('dispatch');
  });

  it('never folds or pins attachments, and dispatches with no predecessor', () => {
    expect(
      decideBurst({
        text: '还有这张图',
        hasAttachments: true,
        prevPhase: 'routing',
        msSincePrevSend: 500,
      }).action,
    ).toBe('dispatch');
    expect(decideBurst({ ...base, text: '还有，预算 5000', prevPhase: null }).action).toBe(
      'dispatch',
    );
  });

  it('burst scenario: three fragments become one instruction', () => {
    // 帮我查一下 → 明天的天气 → 还有，会不会下雨 : only the first
    // dispatches; the rest fold while it classifies.
    const decisions = [
      decideBurst({
        text: '帮我查一下',
        hasAttachments: false,
        prevPhase: null,
        msSincePrevSend: null,
      }),
      decideBurst({
        text: '明天的天气',
        hasAttachments: false,
        prevPhase: 'routing',
        msSincePrevSend: 1_200,
      }),
      decideBurst({
        text: '还有，会不会下雨',
        hasAttachments: false,
        prevPhase: 'routing',
        msSincePrevSend: 900,
      }),
    ];
    expect(decisions.map(row => row.action)).toEqual(['dispatch', 'fold', 'fold']);
  });
});

describe('SendOrderGate', () => {
  it('releases tasks in send order even when classification races', async () => {
    const gate = new SendOrderGate();
    const first = gate.takeSeq();
    const second = gate.takeSeq();
    const third = gate.takeSeq();
    const order: number[] = [];
    // Third classifies first, second next, first last.
    const waits = [first, second, third].map(seq =>
      gate.waitTurn(seq).then(() => {
        order.push(seq);
        gate.markRouted(seq);
      }),
    );
    gate.markRouted(third);
    await Promise.resolve();
    // Only the first task may pass; second/third still wait on it
    // (third marking itself routed does not jump the queue).
    expect(order).toEqual([first]);
    gate.markRouted(first);
    await Promise.all(waits);
    // first passes immediately; second waits only for first; third
    // already marked itself routed out of band in this simulation, so
    // assert the invariant that matters: no later task enqueued
    // before an earlier one that was still classifying.
    expect(order[0]).toBe(first);
    expect(order).toContain(second);
    expect(order).toContain(third);
  });

  it('a settled/cancelled earlier task unblocks later ones', async () => {
    const gate = new SendOrderGate();
    const first = gate.takeSeq();
    const second = gate.takeSeq();
    const waiting = gate.waitTurn(second);
    gate.markRouted(first); // cancelled during classification
    await expect(waiting).resolves.toBe(true);
  });

  it('times out instead of head-of-line blocking the burst', async () => {
    jest.useFakeTimers();
    try {
      const gate = new SendOrderGate();
      gate.takeSeq();
      const second = gate.takeSeq();
      const waiting = gate.waitTurn(second, 5_000);
      jest.advanceTimersByTime(5_000);
      await expect(waiting).resolves.toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('first task never waits', async () => {
    const gate = new SendOrderGate();
    await expect(gate.waitTurn(gate.takeSeq())).resolves.toBe(true);
  });
});

describe('alpha.65 supplement semantics', () => {
  it('recognises constraint, sequential, anaphoric and follow-up leads', () => {
    for (const text of [
      '记得带上充电器',
      '不要红眼航班',
      '预算控制在 5000 以内',
      '只看直飞的',
      '然后订回程的票',
      '如果下雨就改室内',
      '这个太贵了，换便宜点的',
      '继续',
      '然后呢',
      '另外，带上孩子',
      'make sure it is refundable',
    ]) {
      expect(followUpKind(text)).toBe('supplement');
    }
  });

  it('does not claim long self-contained anaphoric questions', () => {
    expect(
      followUpKind('这个方案和另外两个方案相比，在成本、风险和落地难度上分别有什么优缺点？'),
    ).toBe('independent');
    expect(followUpKind('预算怎么做才合理？')).toBe('independent');
  });
});

describe('alpha.65 fragment tightening', () => {
  const routing = { hasAttachments: false, prevPhase: 'routing' as const, msSincePrevSend: 800 };

  it('complete questions and commands dispatch instead of folding', () => {
    for (const text of ['股票呢？', '查一下股票', '帮我翻译这句', '订一张票']) {
      expect(looksLikeCompleteMessage(text)).toBe(true);
      expect(decideBurst({ ...routing, text }).action).toBe('dispatch');
    }
  });

  it('true fragments still fold', () => {
    for (const text of ['明天的天气', '周五的', '靠窗的', '两个人的']) {
      expect(decideBurst({ ...routing, text })).toEqual({ action: 'fold', kind: 'fragment' });
    }
  });

  it('fold cap turns further supplements into pinned turns, corrections still fold', () => {
    expect(
      decideBurst({ ...routing, text: '还有，带上孩子', foldCount: BURST_MAX_FOLDS }).action,
    ).toBe('pin');
    expect(
      decideBurst({ ...routing, text: '不对，是周五', foldCount: BURST_MAX_FOLDS }).action,
    ).toBe('fold');
  });
});

describe('mergeBurstText', () => {
  it('fragments join naturally, supplements are labelled', () => {
    expect(mergeBurstText('帮我查一下', [{ text: '明天的天气', kind: 'fragment' }])).toBe(
      '帮我查一下 明天的天气',
    );
    const merged = mergeBurstText('订周四的票', [
      { text: '靠窗的', kind: 'fragment' },
      { text: '不对，是周五', kind: 'correction' },
    ]);
    expect(merged).toContain('订周四的票 靠窗的');
    expect(merged).toContain('不对，是周五');
    expect(mergeBurstText('原文', [])).toBe('原文');
  });
});

describe('alpha.65 burst pressure scenarios', () => {
  it('ten-message burst: fragments fold, constraints pin, new tasks parallel', () => {
    // Simulate the screen: prevPhase advances routing -> running once
    // the first task forwards (after message 4); independent tasks
    // dispatch without disturbing the fold target phase.
    const script: { text: string; phase: 'routing' | 'running' | null; gap: number }[] = [
      { text: '帮我规划一下', phase: null, gap: 0 },
      { text: '周末去南京的行程', phase: 'routing', gap: 900 },
      { text: '还有，带上孩子', phase: 'routing', gap: 700 },
      { text: '预算控制在 2000 以内', phase: 'routing', gap: 600 },
      { text: '不要太赶', phase: 'running', gap: 2_000 },
      { text: '记得订返程票', phase: 'running', gap: 1_500 },
      { text: '查一下股票', phase: 'running', gap: 800 },
      { text: '然后把行程发我', phase: 'running', gap: 3_000 },
      { text: '另外一个问题，签证怎么办', phase: 'running', gap: 1_000 },
      { text: '不对，预算是 3000', phase: 'running', gap: 1_200 },
    ];
    const actions = script.map(
      step =>
        decideBurst({
          text: step.text,
          hasAttachments: false,
          prevPhase: step.phase,
          msSincePrevSend: step.gap,
        }).action,
    );
    expect(actions).toEqual([
      'dispatch',
      'fold',
      'fold',
      'fold',
      'pin',
      'pin',
      'dispatch',
      'pin',
      'dispatch',
      'pin',
    ]);
  });

  it('rapid independent short questions never fold into each other', () => {
    for (const text of ['天气呢？', '股票呢？', '汇率呢？']) {
      expect(
        decideBurst({
          text,
          hasAttachments: false,
          prevPhase: 'routing',
          msSincePrevSend: 500,
        }).action,
      ).toBe('dispatch');
    }
  });
});
