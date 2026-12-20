import {
  decisiveLesson,
  formatLessonsForPrompt,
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
