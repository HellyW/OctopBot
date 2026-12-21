import { SentenceStream } from '../sentence-stream';

describe('SentenceStream', () => {
  it('releases sentences as they complete, once each', () => {
    const stream = new SentenceStream();
    expect(stream.push('你好')).toEqual([]);
    expect(stream.push('你好，今天天气不错。')).toEqual(['你好，今天天气不错。']);
    expect(stream.push('你好，今天天气不错。适合出门走走！还有')).toEqual(['适合出门走走！']);
    expect(stream.flush('你好，今天天气不错。适合出门走走！还有')).toEqual(['还有']);
    expect(stream.flush('你好，今天天气不错。适合出门走走！还有')).toEqual([]);
  });

  it('holds short fragments until they grow', () => {
    const stream = new SentenceStream();
    expect(stream.push('好。')).toEqual([]);
    expect(stream.push('好。那我们就这么定了。')).toEqual(['好。那我们就这么定了。']);
  });

  it('restarts when the text is rewritten', () => {
    const stream = new SentenceStream();
    stream.push('第一版回答已经说完了。');
    expect(stream.push('新回答从头开始说。')).toEqual(['新回答从头开始说。']);
  });
});
