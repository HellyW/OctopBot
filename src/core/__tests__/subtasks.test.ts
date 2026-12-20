import { splitSubtasks } from '../subtasks';

describe('splitSubtasks numbered lists', () => {
  it('splits a dot-numbered list', () => {
    expect(splitSubtasks('1. 查一下明天的天气 2. 帮我订一张去上海的机票')).toEqual([
      '查一下明天的天气',
      '帮我订一张去上海的机票',
    ]);
  });

  it('splits a 、-numbered list across lines', () => {
    expect(
      splitSubtasks('1、整理本周的会议纪要\n2、把纪要发到项目群里\n3、更新下周的排期表'),
    ).toEqual(['整理本周的会议纪要', '把纪要发到项目群里', '更新下周的排期表']);
  });

  it('splits a circled-number list', () => {
    expect(splitSubtasks('①查一下快递到哪了 ②提醒我下午三点开会')).toEqual([
      '查一下快递到哪了',
      '提醒我下午三点开会',
    ]);
  });

  it('accepts a short intro announcing the list', () => {
    expect(splitSubtasks('帮我做两件事：1. 查一下明天的天气。2. 订一张去上海的机票。')).toEqual([
      '查一下明天的天气',
      '订一张去上海的机票',
    ]);
    expect(splitSubtasks('以下几件事 1、检查服务器的磁盘空间 2、清理过期的日志文件')).toEqual([
      '检查服务器的磁盘空间',
      '清理过期的日志文件',
    ]);
  });

  it('splits four items but not five', () => {
    expect(
      splitSubtasks('1. 查一下天气情况 2. 订一张机票 3. 订一间酒店 4. 租一辆车子'),
    ).toHaveLength(4);
    expect(
      splitSubtasks('1. 查一下天气情况 2. 订一张机票 3. 订一间酒店 4. 租一辆车子 5. 买一份保险'),
    ).toBeNull();
  });

  it('keeps decimals inside an item from becoming markers', () => {
    expect(splitSubtasks('1. 把图片放大到 1.5 倍 2. 导出成 PNG 格式')).toEqual([
      '把图片放大到 1.5 倍',
      '导出成 PNG 格式',
    ]);
  });
});

describe('splitSubtasks semicolon clauses', () => {
  it('splits on a semicolon with a parallel marker', () => {
    expect(splitSubtasks('查一下明天的天气；同时帮我订一张去上海的机票')).toEqual([
      '查一下明天的天气',
      '帮我订一张去上海的机票',
    ]);
  });

  it('accepts the other parallel markers and strips them', () => {
    expect(splitSubtasks('整理本周的会议纪要；另外把纪要发到项目群里')).toEqual([
      '整理本周的会议纪要',
      '把纪要发到项目群里',
    ]);
    expect(splitSubtasks('检查服务器的磁盘空间；顺便清理过期的日志文件')).toEqual([
      '检查服务器的磁盘空间',
      '清理过期的日志文件',
    ]);
    expect(splitSubtasks('查一下快递到哪了；还有，提醒我下午三点开会')).toEqual([
      '查一下快递到哪了',
      '提醒我下午三点开会',
    ]);
    expect(splitSubtasks('订一张去上海的机票；以及订一间市中心的酒店')).toEqual([
      '订一张去上海的机票',
      '订一间市中心的酒店',
    ]);
  });

  it('splits three clauses and tolerates a trailing semicolon', () => {
    expect(splitSubtasks('查一下明天的天气；同时订一张机票；另外订一间酒店；')).toEqual([
      '查一下明天的天气',
      '订一张机票',
      '订一间酒店',
    ]);
  });

  it('accepts a half-width semicolon', () => {
    expect(splitSubtasks('查一下明天的天气; 同时帮我订一张机票')).toEqual([
      '查一下明天的天气',
      '帮我订一张机票',
    ]);
  });
});

describe('splitSubtasks refuses to split', () => {
  it('leaves a single task alone', () => {
    expect(splitSubtasks('帮我查一下明天的天气')).toBeNull();
    expect(splitSubtasks('')).toBeNull();
    expect(splitSubtasks('   ')).toBeNull();
  });

  it('leaves an ordinary long sentence alone', () => {
    expect(
      splitSubtasks(
        '昨天我去了一趟郊外的仓库，路上堵了很久，到了之后发现钥匙忘在办公室了，只好又折返回去拿，来回折腾了一下午才把东西搬完',
      ),
    ).toBeNull();
  });

  it('does not split a semicolon without a parallel marker', () => {
    expect(splitSubtasks('查一下明天的天气；把结果发到群里')).toBeNull();
    expect(splitSubtasks('服务器的磁盘快满了；日志文件占了大半空间')).toBeNull();
  });

  it('does not split when the parallel word is buried mid-clause', () => {
    expect(splitSubtasks('查一下明天的天气；看天气的同时看看湿度情况')).toBeNull();
  });

  it('does not split code fences, quotes, block quotes or URLs', () => {
    expect(splitSubtasks('1. 运行这段代码 ```\nconst a = 1;\n``` 2. 把结果发给我')).toBeNull();
    expect(splitSubtasks('他说“1. 查天气 2. 订机票”这两件事')).toBeNull();
    expect(splitSubtasks('> 1. 查一下明天的天气\n> 2. 订一张去上海的机票')).toBeNull();
    expect(splitSubtasks('1. 打开 https://example.com/page 看看 2. 把标题抄下来')).toBeNull();
  });

  it('does not split a series of questions', () => {
    expect(splitSubtasks('明天的天气怎么样？机票订好了吗？酒店呢？')).toBeNull();
    expect(splitSubtasks('1. 明天的天气怎么样？2. 机票订好了吗？')).toBeNull();
    expect(splitSubtasks('查一下明天的天气；同时机票订好了吗？')).toBeNull();
  });

  it('does not split fragments that depend on their neighbour', () => {
    expect(splitSubtasks('1. 查一下明天的天气 2. 然后把它发到群里')).toBeNull();
    expect(splitSubtasks('1. 整理本周的会议纪要 2. 这个发到项目群里')).toBeNull();
    expect(splitSubtasks('查一下明天的天气；同时接着订一张机票')).toBeNull();
    expect(splitSubtasks('同时查一下明天的天气；另外订一张机票')).toBeNull();
  });

  it('does not split fragments that are too short or trail off', () => {
    expect(splitSubtasks('1. 查天气 2. 订机票')).toBeNull();
    expect(splitSubtasks('1. 查一下明天的天气和 2. 订一张去上海的机票')).toBeNull();
    expect(splitSubtasks('查一下明天的天气；同时订票')).toBeNull();
  });

  it('does not split a non-sequential, mixed-style or excerpted list', () => {
    expect(splitSubtasks('1. 查一下明天的天气 3. 订一张去上海的机票')).toBeNull();
    expect(splitSubtasks('2. 查一下明天的天气 3. 订一张去上海的机票')).toBeNull();
    expect(splitSubtasks('1. 查一下明天的天气 ②订一张去上海的机票')).toBeNull();
    expect(splitSubtasks('1. 查一下明天的天气')).toBeNull();
  });

  it('does not drop a substantive sentence before the list', () => {
    expect(
      splitSubtasks('先帮我把昨天的报告发出去。1. 查一下明天的天气 2. 订一张去上海的机票'),
    ).toBeNull();
  });

  it('does not split comma enumerations or bullet lists', () => {
    expect(splitSubtasks('查一下天气，订一张机票，订一间酒店')).toBeNull();
    expect(splitSubtasks('- 查一下明天的天气\n- 订一张去上海的机票')).toBeNull();
  });

  it('does not split duplicate fragments', () => {
    expect(splitSubtasks('1. 查一下明天的天气 2. 查一下明天的天气')).toBeNull();
  });
});
