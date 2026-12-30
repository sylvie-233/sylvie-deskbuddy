import { describe, expect, it } from 'vitest';
import { createSseParser, parseSseLines, ToolCallAccumulator } from '../src';

describe('createSseParser', () => {
  it('处理跨块拆分的行、注释、event/id 字段与多个事件', () => {
    const parser = createSseParser();

    expect(parser.push(': keep-alive\n\nevent: message\nid: 1\ndata: {"a":1}\n\ndata: {"b":')).toEqual([
      '{"a":1}',
    ]);
    expect(parser.push('2}\n\n')).toEqual(['{"b":2}']);
    expect(parser.flush()).toEqual([]);
  });

  it('处理跨块拆分的 CRLF 与空行分隔', () => {
    const parser = createSseParser();
    expect(parser.push('data: 1\r')).toEqual([]);
    expect(parser.push('\n\r\ndata: 2\r\n\r\n')).toEqual(['1', '2']);
  });

  it('同一事件内的多行 data 用换行连接', () => {
    const parser = createSseParser();
    expect(parser.push('data: line1\ndata: line2\n\n')).toEqual(['line1\nline2']);
  });

  it('仅移除 data 冒号后的一个可选空格', () => {
    const parser = createSseParser();
    expect(parser.push('data:  {"x":1}\n\n')).toEqual([' {"x":1}']);
    expect(parser.push('data:{"x":2}\n\n')).toEqual(['{"x":2}']);
  });

  it('flush 派发末尾未以空行结束的事件', () => {
    const parser = createSseParser();
    expect(parser.push('data: tail')).toEqual([]);
    expect(parser.flush()).toEqual(['tail']);
    expect(parser.flush()).toEqual([]);
  });

  it('去除首个块开头的 BOM', () => {
    const parser = createSseParser();
    expect(parser.push('\uFEFFdata: hi\n\n')).toEqual(['hi']);
  });

  it('feed / end 为 push / flush 的别名', () => {
    const parser = createSseParser();
    expect(parser.feed('data: x\n\n')).toEqual(['x']);
    expect(parser.push('data: y')).toEqual([]);
    expect(parser.end()).toEqual(['y']);
  });
});

describe('parseSseLines', () => {
  it('解析完整 SSE 文本', () => {
    expect(parseSseLines('data: a\n\ndata: [DONE]\n\n')).toEqual(['a', '[DONE]']);
  });

  it('解析逐行集合', () => {
    expect(parseSseLines([': c', 'event: x', 'data: a', '', 'data: b'])).toEqual(['a', 'b']);
  });
});

describe('ToolCallAccumulator', () => {
  it('按 index 拼接 arguments 与名称/ID 分片并输出 delta', () => {
    const accumulator = new ToolCallAccumulator();

    expect(
      accumulator.add({
        index: 0,
        id: 'call_abc',
        type: 'function',
        function: { name: 'get_weather', arguments: '' },
      }),
    ).toEqual({
      index: 0,
      id: 'call_abc',
      name: 'get_weather',
      argumentsDelta: '',
    });

    expect(accumulator.add({ index: 0, function: { arguments: '{"city":' } })).toEqual({
      index: 0,
      argumentsDelta: '{"city":',
    });
    expect(accumulator.add({ index: 0, function: { arguments: '"上海"}' } })).toEqual({
      index: 0,
      argumentsDelta: '"上海"}',
    });

    expect(accumulator.size).toBe(1);
    expect(accumulator.get(0)).toEqual({
      id: 'call_abc',
      name: 'get_weather',
      arguments: '{"city":"上海"}',
    });
    expect(accumulator.finish()).toEqual([
      {
        id: 'call_abc',
        type: 'function',
        function: { name: 'get_weather', arguments: '{"city":"上海"}' },
      },
    ]);
  });

  it('拼接分片给出的 id 与 name，且重复下发完整值时不重复拼接', () => {
    const accumulator = new ToolCallAccumulator();
    accumulator.add({ index: 1, id: 'call_', function: { name: 'get_' } });
    accumulator.add({ index: 1, id: '1', function: { name: 'weather', arguments: '{}' } });
    accumulator.add({ index: 1, id: 'call_1', function: { name: 'get_weather', arguments: '' } });

    expect(accumulator.toToolCalls()).toEqual([
      {
        id: 'call_1',
        type: 'function',
        function: { name: 'get_weather', arguments: '{}' },
      },
    ]);
  });

  it('缺少 id 时回退 call_${index}，缺少或空白 arguments 时回退 {}', () => {
    const accumulator = new ToolCallAccumulator();
    accumulator.add(2, { function: { name: 'ping' } });
    accumulator.add({ index: 0, id: 'call_0', function: { name: 'noop', arguments: '   ' } });

    expect(accumulator.toToolCalls()).toEqual([
      {
        id: 'call_0',
        type: 'function',
        function: { name: 'noop', arguments: '{}' },
      },
      {
        id: 'call_2',
        type: 'function',
        function: { name: 'ping', arguments: '{}' },
      },
    ]);
  });

  it('按 index 升序组装，不依赖到达顺序', () => {
    const accumulator = new ToolCallAccumulator();
    accumulator.add({ index: 3, id: 'c', function: { name: 'third', arguments: '{"n":3}' } });
    accumulator.add({ index: 1, id: 'a', function: { name: 'first', arguments: '{"n":1}' } });
    accumulator.add({ index: 2, id: 'b', function: { name: 'second', arguments: '{"n":2}' } });

    expect(accumulator.toToolCalls().map((call) => call.id)).toEqual(['a', 'b', 'c']);
    expect(accumulator.toToolCalls().map((call) => call.function.arguments)).toEqual([
      '{"n":1}',
      '{"n":2}',
      '{"n":3}',
    ]);
  });

  it('get 返回副本，clear 清空累积', () => {
    const accumulator = new ToolCallAccumulator();
    accumulator.add({ index: 0, id: 'call_1', function: { name: 'x', arguments: '{}' } });
    const snapshot = accumulator.get(0);
    expect(snapshot).toBeDefined();
    if (snapshot) snapshot.name = 'mutated';
    expect(accumulator.get(0)?.name).toBe('x');

    accumulator.clear();
    expect(accumulator.size).toBe(0);
    expect(accumulator.toToolCalls()).toEqual([]);
    expect(accumulator.get(0)).toBeUndefined();
  });

  it('兼容字符串形式的 index', () => {
    const accumulator = new ToolCallAccumulator();
    accumulator.add({ index: '2' as unknown as number, id: 'call_2', function: { name: 'x' } });
    expect(accumulator.toToolCalls()[0]?.id).toBe('call_2');
  });
});
