import {
  buildDeviceManifest,
  deviceRelevance,
  fastPathCall,
  formatDeviceResult,
  localDeviceProtocolEnabled,
  noteServerDevicePresence,
  parseDeviceCall,
  resetServerDevicePresenceForTests,
  stripDeviceCall,
} from '../device-protocol';
import { DEVICE_TOOL_SPECS, type DeviceTool } from '../device-tools';

const tools: DeviceTool[] = DEVICE_TOOL_SPECS.map(spec => ({
  ...spec,
  execute: async () => null,
}));
const names = new Set(tools.map(tool => tool.name));

describe('deviceRelevance', () => {
  it.each([
    '我现在在哪',
    '帮我看看今天的日程',
    '提醒我明天交报告',
    '打电话给妈妈',
    '发短信给 10086',
    '读一下剪贴板',
    '今天走了多少步',
    '查一下通讯录里张三的号码',
    '导航到机场',
    'where am i right now',
    'show my calendar today',
    'call mom please',
  ])('hits: %s', text => {
    expect(deviceRelevance(text)).toBe(true);
  });

  it.each(['帮我写一首诗', '解释一下量子纠缠', '这个方案有什么风险', 'hello there', ''])(
    'misses: %s',
    text => {
      expect(deviceRelevance(text)).toBe(false);
    },
  );
});

describe('buildDeviceManifest', () => {
  it('lists tools with schemas and the protocol block', () => {
    const manifest = buildDeviceManifest(tools, new Date('2026-12-20T02:00:00Z'));
    expect(manifest).toContain('location.current');
    expect(manifest).toContain('calendar.create_event');
    expect(manifest).toContain('```octop-device');
    expect(manifest).toContain('[device-result]');
    expect(manifest).toContain('2026-12-20T02:00:00.000Z');
  });
});

describe('parseDeviceCall', () => {
  it('parses a clean protocol block', () => {
    const text = '```octop-device\n{"tool":"location.current","input":{}}\n```';
    expect(parseDeviceCall(text, names)).toEqual({ tool: 'location.current', input: {} });
  });

  it('tolerates surrounding prose and a missing input', () => {
    const text = '好的。\n```octop-device\n{"tool":"reminders.list"}\n```\n';
    expect(parseDeviceCall(text, names)).toEqual({ tool: 'reminders.list', input: {} });
  });

  it('rejects unconsented tools, bad JSON and non-object input', () => {
    expect(
      parseDeviceCall('```octop-device\n{"tool":"shell.exec","input":{}}\n```', names),
    ).toBeNull();
    expect(parseDeviceCall('```octop-device\nnot json\n```', names)).toBeNull();
    expect(
      parseDeviceCall('```octop-device\n{"tool":"location.current","input":"x"}\n```', names),
    ).toBeNull();
    expect(parseDeviceCall('普通回答，没有协议块', names)).toBeNull();
  });

  it('skips an invalid block and finds a later valid one', () => {
    const text =
      '```octop-device\n{"tool":"nope"}\n```\n```octop-device\n{"tool":"health.summary","input":{"days":7}}\n```';
    expect(parseDeviceCall(text, names)).toEqual({
      tool: 'health.summary',
      input: { days: 7 },
    });
  });
});

describe('stripDeviceCall', () => {
  it('removes protocol blocks and keeps prose', () => {
    const text = '结果如下。\n```octop-device\n{"tool":"location.current"}\n```\n';
    expect(stripDeviceCall(text)).toBe('结果如下。');
    expect(stripDeviceCall('```octop-device\n{"tool":"location.current"}\n```')).toBe('');
  });
});

describe('fastPathCall', () => {
  it.each([
    ['我现在在哪', 'location.current'],
    ['获取我的位置', 'location.current'],
    ['今天走了多少步', 'health.summary'],
    ['读一下剪贴板内容', 'clipboard.read'],
    ['看看今天的日程', 'calendar.list_events'],
    ['这周有什么安排', 'calendar.list_events'],
    ['查看我的提醒事项', 'reminders.list'],
    ['where am i', 'location.current'],
  ])('%s -> %s', (text, tool) => {
    expect(fastPathCall(text, tools)?.tool).toBe(tool);
  });

  it('never fast-paths writes or vague mentions', () => {
    expect(fastPathCall('提醒我明天交报告', tools)).toBeNull();
    expect(fastPathCall('帮我建一个日程', tools)).toBeNull();
    expect(fastPathCall('打电话给妈妈', tools)).toBeNull();
    expect(fastPathCall('日程管理有什么好方法', tools)).toBeNull();
  });

  it('respects the consented set', () => {
    const withoutLocation = tools.filter(tool => tool.name !== 'location.current');
    expect(fastPathCall('我现在在哪', withoutLocation)).toBeNull();
  });

  it('sizes the calendar window by phrasing', () => {
    expect(fastPathCall('今天的日程', tools)?.input).toEqual({ days: 2 });
    expect(fastPathCall('这周的日程', tools)?.input).toEqual({ days: 7 });
  });
});

describe('formatDeviceResult', () => {
  it('formats success with JSON payload', () => {
    const text = formatDeviceResult('health.summary', { ok: true, output: { steps: 8000 } });
    expect(text).toContain('[device-result] tool=health.summary status=ok');
    expect(text).toContain('"steps":8000');
  });

  it('formats failure and truncates huge payloads', () => {
    const err = formatDeviceResult('location.current', { ok: false, error: '用户已拒绝' });
    expect(err).toContain('status=error');
    expect(err).toContain('用户已拒绝');
    const big = formatDeviceResult('photos.list', { ok: true, output: 'x'.repeat(20000) });
    expect(big.length).toBeLessThan(7000);
    expect(big).toContain('truncated');
  });
});

describe('server presence switch', () => {
  afterEach(() => resetServerDevicePresenceForTests());

  it('local protocol stands down once server presence is proven', () => {
    expect(localDeviceProtocolEnabled()).toBe(true);
    noteServerDevicePresence();
    expect(localDeviceProtocolEnabled()).toBe(false);
  });
});
