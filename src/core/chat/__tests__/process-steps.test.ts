import type { HistoryMessage } from '../../api/types';
import {
  TOOL_FIELD_CAP,
  appendReasoning,
  appendToolCall,
  applyToolResult,
  exchangeProcessesFromHistory,
  settleRunningTools,
  type ToolStep,
  reasoningText,
  stepIsVisible,
  stepsFromHistory,
} from '../process-steps';

describe('appendReasoning', () => {
  it('opens a thinking step and grows it with each delta', () => {
    let steps = appendReasoning([], '先看');
    steps = appendReasoning(steps, '一下容器');
    expect(steps).toEqual([{ kind: 'thinking', text: '先看一下容器' }]);
  });

  it('starts a new step after a tool call', () => {
    let steps = appendToolCall([], { index: 0, name: 'shell' });
    steps = appendReasoning(steps, '结果发现了问题');
    expect(steps.map(s => s.kind)).toEqual(['tool', 'thinking']);
  });

  it('ignores empty deltas', () => {
    const steps = appendReasoning([], 'x');
    expect(appendReasoning(steps, '')).toBe(steps);
  });
});

describe('appendToolCall', () => {
  it('folds chunks of one call into a single step', () => {
    let steps = appendToolCall([], { index: 0, name: 'shell' });
    steps = appendToolCall(steps, { index: 0, name: 'shell' });
    expect(steps).toHaveLength(1);
  });

  it('prefers the display name, including when it arrives later', () => {
    let steps = appendToolCall([], { index: 2, name: 'browser_open' });
    steps = appendToolCall(steps, { index: 2, name: 'browser_open', displayName: '打开浏览器' });
    expect(steps).toEqual([
      { kind: 'tool', name: '打开浏览器', index: 2, tool: 'browser_open', status: 'running' },
    ]);
  });

  it('keeps separate steps for separate indexes', () => {
    let steps = appendToolCall([], { index: 0, name: 'a' });
    steps = appendToolCall(steps, { index: 1, name: 'b' });
    expect(steps).toHaveLength(2);
  });

  it('ignores empty-name chunks and preserves existing tool names', () => {
    expect(appendToolCall([], { index: 0, name: '  ' })).toEqual([]);
    const initial = appendToolCall([], { index: 0, name: 'read_file' });
    expect(appendToolCall(initial, { index: 0, name: '' })).toBe(initial);
  });

  it('updates interleaved parallel tool calls by index without duplicating', () => {
    let steps = appendToolCall([], { index: 0, name: 'read_file' });
    steps = appendToolCall(steps, { index: 1, name: 'grep_search' });
    steps = appendToolCall(steps, { index: 0, name: 'read_file', displayName: '读取文件' });
    expect(steps).toEqual([
      { kind: 'tool', name: '读取文件', index: 0, tool: 'read_file', status: 'running' },
      { kind: 'tool', name: 'grep_search', index: 1, tool: 'grep_search', status: 'running' },
    ]);
  });
});

describe('stepsFromHistory', () => {
  const assistant = (content: HistoryMessage['content']): HistoryMessage => ({
    role: 'assistant',
    content,
  });

  it('reads thinking and tool blocks from the latest assistant message', () => {
    const steps = stepsFromHistory([
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      assistant([
        { type: 'thinking', thinking: '先查状态' },
        { type: 'tool_use', name: 'shell', id: 't1', input: {} },
        { type: 'text', text: '好了' },
      ]),
    ]);
    expect(steps).toEqual([
      { kind: 'thinking', text: '先查状态' },
      { kind: 'tool', name: 'shell', index: 0, id: 't1', tool: 'shell' },
    ]);
  });

  it('returns nothing when the last answer carries no trace', () => {
    expect(stepsFromHistory([assistant([{ type: 'text', text: 'plain' }])])).toEqual([]);
  });

  it('returns nothing without an assistant message', () => {
    expect(stepsFromHistory([{ role: 'user', content: [] }])).toEqual([]);
  });
});

describe('reasoningText', () => {
  it('drops the newlines a burst trails behind it', () => {
    expect(reasoningText('先看容器状态。\n\n')).toBe('先看容器状态。');
  });

  it('keeps the blank line between paragraphs', () => {
    expect(reasoningText('\n第一段\n\n第二段\n')).toBe('第一段\n\n第二段');
  });

  it('folds runs of blank lines', () => {
    expect(reasoningText('第一段\n\n\n\n第二段')).toBe('第一段\n\n第二段');
  });

  it('collapses whitespace-only text to nothing', () => {
    expect(reasoningText('\n\n  ')).toBe('');
  });
});

describe('stepIsVisible', () => {
  it('skips a thinking step with no words', () => {
    expect(stepIsVisible({ kind: 'thinking', text: '\n \n' })).toBe(false);
  });

  it('keeps a thinking step with words', () => {
    expect(stepIsVisible({ kind: 'thinking', text: '先读取 skill' })).toBe(true);
  });

  it('keeps and drops tool calls by name', () => {
    expect(stepIsVisible({ kind: 'tool', name: '读取文件', index: 0 })).toBe(true);
    expect(stepIsVisible({ kind: 'tool', name: '  ', index: 0 })).toBe(false);
  });
});

describe('exchangeProcessesFromHistory', () => {
  it('attaches accumulated thinking and tools per exchange onto the visible reply index', () => {
    const messages: HistoryMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'q1' }] },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'inspect files' },
          { type: 'tool_use', name: 'read_file', id: 't1', input: {} },
        ],
      },
      {
        role: 'tool',
        content: [{ type: 'tool_result', id: 't1', name: 'read_file', output: 'ok' }],
      },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'answer 1' }],
      },
      { role: 'user', content: [{ type: 'text', text: 'q2' }] },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'answer 2' }],
      },
    ];
    const map = exchangeProcessesFromHistory(messages);
    expect(map.get(3)).toEqual({
      tools: 1,
      thinking: 1,
      steps: [
        { kind: 'thinking', text: 'inspect files' },
        {
          kind: 'tool',
          name: 'read_file',
          index: 0,
          id: 't1',
          tool: 'read_file',
          output: 'ok',
          status: 'done',
        },
      ],
    });
    expect(map.get(5)).toBeUndefined();
  });
});

describe('tool call details', () => {
  const only = (steps: ReturnType<typeof appendToolCall>): ToolStep => {
    const step = steps[0];
    if (step.kind !== 'tool') {
      throw new Error('expected a tool step');
    }
    return step;
  };

  it('collects streamed argument deltas and the call id', () => {
    let steps = appendToolCall([], { index: 0, name: 'shell', id: 'c1', args: '{"comm', at: 100 });
    steps = appendToolCall(steps, { index: 0, name: '', args: 'and":"ls"}' });
    expect(only(steps)).toMatchObject({
      id: 'c1',
      tool: 'shell',
      input: '{"command":"ls"}',
      status: 'running',
      startedAt: 100,
    });
  });

  it('starts a new step when the same index comes back with a new id', () => {
    let steps = appendToolCall([], { index: 0, name: 'shell', id: 'c1' });
    steps = appendToolCall(steps, { index: 0, name: 'shell', id: 'c2' });
    expect(steps).toHaveLength(2);
  });

  it('starts a new step for an id-less call after the previous one finished', () => {
    let steps = appendToolCall([], { index: 0, name: 'shell' });
    steps = applyToolResult(steps, { id: '', name: 'shell', output: 'ok', failed: false });
    steps = appendToolCall(steps, { index: 0, name: 'shell' });
    expect(steps).toHaveLength(2);
  });

  it('caps streamed arguments', () => {
    const big = 'x'.repeat(TOOL_FIELD_CAP + 10);
    const steps = appendToolCall([], { index: 0, name: 'write', args: big });
    expect(only(steps).input).toHaveLength(TOOL_FIELD_CAP);
    expect(appendToolCall(steps, { index: 0, name: '', args: 'more' })).toBe(steps);
  });

  it('serializes object arguments', () => {
    const steps = appendToolCall([], { index: 0, name: 'shell', args: { command: 'ls' } });
    expect(JSON.parse(only(steps).input ?? '')).toEqual({ command: 'ls' });
  });

  it('closes a call by id with output, status and duration', () => {
    let steps = appendToolCall([], { index: 0, name: 'a', id: 'c1', at: 1000 });
    steps = appendToolCall(steps, { index: 1, name: 'b', id: 'c2', at: 1000 });
    steps = applyToolResult(steps, { id: 'c2', name: 'b', output: 'boom', failed: true }, 1250);
    expect(steps[0]).toMatchObject({ status: 'running' });
    expect(steps[1]).toMatchObject({ output: 'boom', status: 'error', durationMs: 250 });
  });

  it('falls back to the earliest running call of the same tool', () => {
    let steps = appendToolCall([], { index: 0, name: 'a' });
    steps = appendToolCall(steps, { index: 1, name: 'b' });
    steps = applyToolResult(steps, { id: '', name: 'b', output: 'ok', failed: false });
    expect(steps.map(s => (s.kind === 'tool' ? s.status : null))).toEqual(['running', 'done']);
  });

  it('drops a result for a call it never saw', () => {
    const steps = appendToolCall([], { index: 0, name: 'a', id: 'c1' });
    const done = applyToolResult(steps, { id: 'c1', name: 'a', output: '', failed: false });
    expect(applyToolResult(done, { id: 'zz', name: 'q', output: 'x', failed: false })).toBe(done);
  });

  it('caps the output, records its full length and hides citation markers', () => {
    const big = 'y'.repeat(TOOL_FIELD_CAP * 2);
    let steps = appendToolCall([], { index: 0, name: 'read', id: 'c1' });
    steps = applyToolResult(steps, { id: 'c1', name: 'read', output: big, failed: false });
    expect(only(steps).output).toHaveLength(TOOL_FIELD_CAP);
    expect(only(steps).outputLength).toBe(big.length);

    let cited = appendToolCall([], { index: 0, name: 'search_knowledge', id: 'k1' });
    cited = applyToolResult(cited, {
      id: 'k1',
      name: 'search_knowledge',
      output: 'passages\n\n<!--octop-kb-citations:[{"doc_id":"d1"}]-->',
      failed: false,
    });
    expect(only(cited).output).toBe('passages');
  });

  it('marks calls left running as stopped', () => {
    let steps = appendToolCall([], { index: 0, name: 'a' });
    steps = settleRunningTools(steps);
    expect(only(steps).status).toBe('stopped');
    expect(settleRunningTools(steps)).toBe(steps);
  });

  it('reads a failed history call with its input', () => {
    const steps = stepsFromHistory([
      {
        role: 'assistant',
        content: [{ type: 'tool_use', name: 'shell', id: 't1', input: { command: 'ls' } }],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool_result',
            id: 't1',
            name: 'shell',
            output: 'boom',
            error_code: 'tool_error',
          },
        ],
      },
    ]);
    expect(steps).toEqual([
      {
        kind: 'tool',
        name: 'shell',
        index: 0,
        id: 't1',
        tool: 'shell',
        input: '{\n  "command": "ls"\n}',
        output: 'boom',
        status: 'error',
      },
    ]);
  });

  it('keeps history duration when both messages carry a time', () => {
    const map = exchangeProcessesFromHistory([
      { role: 'user', content: [{ type: 'text', text: 'q' }] },
      {
        role: 'assistant',
        timestamp: 1000,
        content: [{ type: 'tool_use', name: 'shell', id: 't1', input: { command: 'ls' } }],
      },
      {
        role: 'tool',
        timestamp: 1800,
        content: [{ type: 'tool_result', id: 't1', name: 'shell', output: 'a\nb' }],
      },
      { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
    ]);
    const step = map.get(3)?.steps[0];
    expect(step).toMatchObject({
      input: '{\n  "command": "ls"\n}',
      output: 'a\nb',
      status: 'done',
      durationMs: 800,
    });
  });

  it('omits duration when call and result share the same timestamp', () => {
    const map = exchangeProcessesFromHistory([
      { role: 'user', content: [{ type: 'text', text: 'q' }] },
      {
        role: 'assistant',
        timestamp: 1000,
        content: [{ type: 'tool_use', name: 'write_file', id: 't1', input: { path: 'a.md' } }],
      },
      {
        role: 'tool',
        timestamp: 1000,
        content: [{ type: 'tool_result', id: 't1', name: 'write_file', output: 'ok' }],
      },
      { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
    ]);
    const step = map.get(3)?.steps[0];
    expect(step).toMatchObject({ status: 'done', output: 'ok' });
    expect(step?.kind === 'tool' ? step.durationMs : undefined).toBeUndefined();
  });
});
