import {
  arbitrateLessons,
  decisiveLesson,
  formatLessonsForPrompt,
  lessonStrength,
  makeLesson,
  mergeLessons,
  parseLessonExtraction,
  parseLessons,
  relevantLessons,
  serializeLessons,
} from '../routing-lessons';

describe('routing lessons (alpha.40 self-learning)', () => {
  it('structures scene -> expert/conversation -> reason', () => {
    const lesson = makeLesson({
      kind: 'reassign',
      message: '存储池告警了硬盘还在线吗',
      fromAgentId: 'main',
      fromAgentName: '通用助手',
      toAgentId: 'nas',
      toAgentName: 'NAS 管家',
      threadId: 't-nas-2',
      threadTitle: '群晖存储池告警',
      at: 1000,
    });
    expect(lesson.keywords.length).toBeGreaterThan(0);
    expect(lesson.reason).toContain('NAS 管家');
    const note = formatLessonsForPrompt([lesson]);
    expect(note).toContain('分类教训记忆');
    expect(note).toContain('NAS 管家');
    expect(note).toContain('群晖存储池告警');
    expect(note).toContain('原分给通用助手是错的');
  });

  it('wrong verdict without a target teaches what not to pick', () => {
    const lesson = makeLesson({
      kind: 'wrong',
      message: '黄金补仓线到了吗',
      fromAgentId: 'nas',
      fromAgentName: 'NAS 管家',
      toAgentId: '',
      toAgentName: '',
      at: 1000,
    });
    expect(formatLessonsForPrompt([lesson])).toContain('不要分给NAS 管家');
    expect(decisiveLesson('黄金补仓线到了吗', [lesson])?.toAgentId).toBe('');
  });

  it('reinforces near-duplicates instead of stacking', () => {
    const first = makeLesson({
      kind: 'reassign',
      message: '存储池告警硬盘在线吗',
      toAgentId: 'nas',
      toAgentName: 'NAS 管家',
      at: 1000,
    });
    const second = makeLesson({
      kind: 'reassign',
      message: '存储池又告警了硬盘还在线吗',
      toAgentId: 'nas',
      toAgentName: 'NAS 管家',
      at: 2000,
    });
    const merged = mergeLessons([first], second);
    expect(merged).toHaveLength(1);
    expect(merged[0].hits).toBe(2);
  });

  it('relevant lessons rank by match; decisive needs a strong scene hit', () => {
    const nas = makeLesson({
      kind: 'reassign',
      message: '存储池告警硬盘在线',
      toAgentId: 'nas',
      toAgentName: 'NAS 管家',
      at: 1000,
    });
    const money = makeLesson({
      kind: 'reassign',
      message: '黄金积存金补仓',
      toAgentId: 'money',
      toAgentName: '理财参谋',
      at: 2000,
    });
    expect(relevantLessons('存储池硬盘又告警了', [money, nas])[0].toAgentId).toBe('nas');
    expect(decisiveLesson('存储池硬盘告警', [nas, money])?.toAgentId).toBe('nas');
    expect(decisiveLesson('今天天气怎么样', [nas, money])).toBeNull();
  });

  it('round-trips through serialisation tolerantly', () => {
    const lesson = makeLesson({
      kind: 'manual-thread',
      message: '挂载掉线了',
      toAgentId: 'nas',
      toAgentName: 'NAS 管家',
      threadId: 't1',
      threadTitle: '挂载问题',
      at: 1000,
    });
    expect(parseLessons(serializeLessons([lesson]))).toEqual([lesson]);
    expect(parseLessons(null)).toEqual([]);
    expect(parseLessons({ lessons: [{ bogus: true }] })).toEqual([]);
  });

  it('parses classifier lesson extraction, rejects junk', () => {
    expect(parseLessonExtraction('{"scene":"存储池告警类","reason":"归 NAS 管家维护"}')).toEqual({
      scene: '存储池告警类',
      reason: '归 NAS 管家维护',
    });
    expect(parseLessonExtraction('没有 JSON')).toBeNull();
  });
});

describe('lesson decay + conflict arbitration (alpha.41)', () => {
  const DAY = 86_400_000;
  const NOW = 1_800_000_000_000;
  const scene = '存储池告警硬盘在线';

  it('strength halves per half-life and expires unreinforced', () => {
    const lesson = makeLesson({
      kind: 'reassign',
      message: scene,
      toAgentId: 'nas',
      toAgentName: 'NAS 管家',
      at: NOW,
    });
    expect(lessonStrength(lesson, NOW)).toBeCloseTo(1);
    expect(lessonStrength(lesson, NOW + 90 * DAY)).toBeCloseTo(0.5);
    expect(lessonStrength(lesson, NOW + 271 * DAY)).toBe(0);
    // Reinforcement extends life.
    expect(lessonStrength({ ...lesson, hits: 3 }, NOW + 271 * DAY)).toBeGreaterThan(0);
  });

  it('a decayed lesson no longer decides alone; a fresh one does', () => {
    const old = makeLesson({
      kind: 'reassign',
      message: scene,
      toAgentId: 'nas',
      toAgentName: 'NAS 管家',
      at: NOW - 200 * DAY,
    });
    expect(decisiveLesson('存储池硬盘告警', [old], NOW)).toBeNull();
    const fresh = { ...old, at: NOW };
    expect(decisiveLesson('存储池硬盘告警', [fresh], NOW)?.toAgentId).toBe('nas');
    // Expired lessons leave the prompt set entirely.
    const expired = { ...old, at: NOW - 300 * DAY };
    expect(relevantLessons('存储池硬盘告警', [expired], undefined, NOW)).toEqual([]);
  });

  it('most recent manual switch wins a conflict, older lesson suppressed', () => {
    const older = makeLesson({
      kind: 'reassign',
      message: scene,
      fromAgentId: 'main',
      toAgentId: 'nas',
      toAgentName: 'NAS 管家',
      at: NOW - 10 * DAY,
    });
    const newer = makeLesson({
      kind: 'reassign',
      message: scene,
      fromAgentId: 'nas',
      toAgentId: 'home',
      toAgentName: '家庭自动化',
      at: NOW,
    });
    const arbitrated = arbitrateLessons([older, newer], NOW);
    expect(arbitrated.map(row => row.toAgentId)).toEqual(['home']);
    expect(decisiveLesson('存储池硬盘告警', [older, newer], NOW)?.toAgentId).toBe('home');
    // Write-time: merging the newer switch drops the older conflict.
    expect(mergeLessons([older], newer).map(row => row.toAgentId)).toEqual(['home']);
  });

  it('manual switch outranks an older right verdict on the same scene', () => {
    const right = makeLesson({
      kind: 'right',
      message: scene,
      toAgentId: 'nas',
      toAgentName: 'NAS 管家',
      at: NOW - DAY,
    });
    const manual = makeLesson({
      kind: 'manual-thread',
      message: scene,
      toAgentId: 'home',
      toAgentName: '家庭自动化',
      threadId: 't-home',
      at: NOW - 2 * DAY,
    });
    expect(arbitrateLessons([right, manual], NOW).map(row => row.toAgentId)).toEqual(['home']);
  });
});
