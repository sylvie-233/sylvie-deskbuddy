import { describe, expect, it } from 'vitest';
import { toOpenAiMessages, toOpenAiTools } from '../src';

describe('toOpenAiMessages', () => {
  it('映射 system / user 消息并归一化空 content', () => {
    expect(
      toOpenAiMessages([
        { role: 'system', content: '你是桌宠' },
        { role: 'user', content: null },
      ]),
    ).toEqual([
      { role: 'system', content: '你是桌宠' },
      { role: 'user', content: '' },
    ]);
  });

  it('assistant 携带 toolCalls 时输出 tool_calls 并保留 null content', () => {
    const result = toOpenAiMessages([
      {
        role: 'assistant',
        content: null,
        toolCalls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"上海"}' },
          },
        ],
      },
      {
        role: 'assistant',
        content: '好的',
        toolCalls: [
          {
            id: 'call_2',
            type: 'function',
            function: { name: 'ping', arguments: '{}' },
          },
        ],
      },
    ]);

    expect(result).toEqual([
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"上海"}' },
          },
        ],
      },
      {
        role: 'assistant',
        content: '好的',
        tool_calls: [
          {
            id: 'call_2',
            type: 'function',
            function: { name: 'ping', arguments: '{}' },
          },
        ],
      },
    ]);
  });

  it('assistant 无 toolCalls 或 toolCalls 为空数组时按普通消息处理', () => {
    expect(toOpenAiMessages([{ role: 'assistant', content: null, toolCalls: [] }])).toEqual([
      { role: 'assistant', content: '' },
    ]);
  });

  it('tool 消息输出 tool_call_id 且 content 为 null 时转空字符串，不携带 toolName', () => {
    expect(
      toOpenAiMessages([
        { role: 'tool', content: null, toolCallId: 'call_1', toolName: 'get_weather' },
        { role: 'tool', content: '结果', toolCallId: 'call_2' },
      ]),
    ).toEqual([
      { role: 'tool', tool_call_id: 'call_1', content: '' },
      { role: 'tool', tool_call_id: 'call_2', content: '结果' },
    ]);
  });
});

describe('toOpenAiTools', () => {
  it('映射为 OpenAI function 工具 schema', () => {
    const tools = toOpenAiTools([
      {
        name: 'get_weather',
        description: '查询天气',
        parameters: {
          type: 'object',
          properties: { city: { type: 'string', description: '城市' } },
          required: ['city'],
        },
      },
    ]);

    expect(tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'get_weather',
          description: '查询天气',
          parameters: {
            type: 'object',
            properties: { city: { type: 'string', description: '城市' } },
            required: ['city'],
          },
        },
      },
    ]);
  });
});
