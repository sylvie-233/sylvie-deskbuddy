import { describe, expect, it } from 'vitest';
import { BuddyError } from '@deskbuddy/core';
import { OpenAICompatibleClient } from '../src';
import {
  collect,
  createFetchStub,
  errorResponse,
  firstCall,
  jsonResponse,
  makeRequest,
  parseJsonBody,
  requestHeaders,
  sseEvent,
  sseResponse,
} from './helpers';

describe('OpenAICompatibleClient 请求装配', () => {
  it('POST 到正确 URL，携带 Authorization/Content-Type 与完整请求体', async () => {
    const { fetchImpl, calls } = createFetchStub(() =>
      sseResponse(sseEvent({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }) + sseEvent('[DONE]')),
    );
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const request = makeRequest({
      model: {
        baseUrl: '  https://api.test/v1/  ',
        apiKey: '  sk-secret  ',
        model: 'my-model',
        temperature: 0.3,
        maxOutputTokens: 512,
      },
      messages: [
        { role: 'system', content: '系统提示' },
        { role: 'user', content: '你好' },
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
        { role: 'tool', content: null, toolCallId: 'call_1', toolName: 'get_weather' },
      ],
      tools: [
        {
          name: 'get_weather',
          description: '查询天气',
          parameters: {
            type: 'object',
            properties: { city: { type: 'string', description: '城市' } },
            required: ['city'],
          },
        },
      ],
      temperature: 0.2,
      maxOutputTokens: 256,
    });

    await collect(client.chatStream(request));

    expect(calls).toHaveLength(1);
    const call = firstCall(calls);
    expect(call.url).toBe('https://api.test/v1/chat/completions');
    expect(call.init.method).toBe('POST');
    expect(requestHeaders(call.init)).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer sk-secret',
    });
    expect(parseJsonBody(call.init)).toEqual({
      model: 'my-model',
      messages: [
        { role: 'system', content: '系统提示' },
        { role: 'user', content: '你好' },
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
        { role: 'tool', tool_call_id: 'call_1', content: '' },
      ],
      stream: true,
      temperature: 0.2,
      max_tokens: 256,
      tools: [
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
      ],
      tool_choice: 'auto',
    });
  });

  it('缺省温度与最大输出回落模型配置；无工具时不发送 tools 与 tool_choice', async () => {
    const { fetchImpl, calls } = createFetchStub(() =>
      sseResponse(sseEvent({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }) + sseEvent('[DONE]')),
    );
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    await collect(client.chatStream(makeRequest({ tools: [] })));

    const body = parseJsonBody(firstCall(calls).init);
    expect(body.temperature).toBe(0.7);
    expect(body.max_tokens).toBe(2048);
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('tool_choice');
  });

  it('非流式请求发送 stream:false', async () => {
    const { fetchImpl, calls } = createFetchStub(() =>
      jsonResponse({
        choices: [{ message: { role: 'assistant', content: '完整回复' }, finish_reason: 'stop' }],
      }),
    );
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const events = await collect(client.chatStream(makeRequest({ stream: false })));

    expect(parseJsonBody(firstCall(calls).init).stream).toBe(false);
    expect(events).toEqual([
      { type: 'text_delta', delta: '完整回复' },
      { type: 'done', finishReason: 'stop' },
    ]);
  });
});

describe('OpenAICompatibleClient 流式解析', () => {
  it('正确解析跨块拆分 UTF-8（中文多字节被切开）的推理、文本、工具调用、用量与 [DONE]', async () => {
    const rawSse = [
      sseEvent({ choices: [{ delta: { reasoning_content: '先想一想' } }] }),
      sseEvent({ choices: [{ delta: { content: '你好' } }] }),
      sseEvent({ choices: [{ delta: { content: '，世界' } }] }),
      sseEvent({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'get_weather', arguments: '' },
                },
              ],
            },
          },
        ],
      }),
      sseEvent({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"city":' } }] } }] }),
      sseEvent({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"上海"}' } }] } }] }),
      sseEvent({
        choices: [{ delta: {}, finish_reason: 'tool_calls' }],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      }),
      sseEvent('[DONE]'),
    ].join('');

    const encoder = new TextEncoder();
    const helloIndex = rawSse.indexOf('你好');
    const helloByteStart = encoder.encode(rawSse.slice(0, helloIndex)).length;
    const shanghaiIndex = rawSse.indexOf('上海');
    const shanghaiByteStart = encoder.encode(rawSse.slice(0, shanghaiIndex)).length;
    // 在“你”的 3 个 UTF-8 字节中间切两刀，并在“上”的字节中间切一刀
    const cutPoints = [
      3,
      helloByteStart + 1,
      helloByteStart + 2,
      shanghaiByteStart + 1,
      rawSse.length - 1,
    ];

    const { fetchImpl } = createFetchStub(() => sseResponse(rawSse, { cutPoints }));
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const events = await collect(client.chatStream(makeRequest()));

    expect(events).toEqual([
      { type: 'reasoning_delta', delta: '先想一想' },
      { type: 'text_delta', delta: '你好' },
      { type: 'text_delta', delta: '，世界' },
      { type: 'tool_call_delta', index: 0, id: 'call_1', name: 'get_weather', argumentsDelta: '' },
      { type: 'tool_call_delta', index: 0, argumentsDelta: '{"city":' },
      { type: 'tool_call_delta', index: 0, argumentsDelta: '"上海"}' },
      {
        type: 'tool_call',
        toolCall: {
          id: 'call_1',
          type: 'function',
          function: { name: 'get_weather', arguments: '{"city":"上海"}' },
        },
      },
      {
        type: 'done',
        finishReason: 'tool_calls',
        usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
      },
    ]);
  });

  it('兼容服务端在 SSE 中返回 reasoning 字段与 choices[0].message', async () => {
    const rawSse = [
      sseEvent({ choices: [{ delta: { reasoning: '思考内容' } }] }),
      sseEvent({
        choices: [
          {
            message: {
              role: 'assistant',
              content: '最终回答',
              tool_calls: [{ id: 'call_msg', type: 'function', function: { name: 'ping', arguments: '{}' } }],
            },
            finish_reason: 'stop',
          },
        ],
      }),
      sseEvent('[DONE]'),
    ].join('');

    const { fetchImpl } = createFetchStub(() => sseResponse(rawSse));
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });
    const events = await collect(client.chatStream(makeRequest()));

    expect(events.filter((event) => event.type === 'reasoning_delta')).toEqual([
      { type: 'reasoning_delta', delta: '思考内容' },
    ]);
    expect(events.filter((event) => event.type === 'text_delta')).toEqual([
      { type: 'text_delta', delta: '最终回答' },
    ]);
    expect(events.filter((event) => event.type === 'tool_call')).toEqual([
      {
        type: 'tool_call',
        toolCall: {
          id: 'call_msg',
          type: 'function',
          function: { name: 'ping', arguments: '{}' },
        },
      },
    ]);
    expect(events.at(-1)).toEqual({ type: 'done', finishReason: 'stop' });
  });

  it('按 index 组装多个工具调用：缺省 id 回退 call_${index}，缺省 arguments 回退 {}', async () => {
    const rawSse = [
      sseEvent({
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 1, id: 'call_b', type: 'function', function: { name: 'second', arguments: '{"b":2}' } },
              ],
            },
          },
        ],
      }),
      sseEvent({
        choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'first', arguments: '   ' } }] }, finish_reason: 'tool_calls' }],
      }),
      sseEvent('[DONE]'),
    ].join('');

    const { fetchImpl } = createFetchStub(() => sseResponse(rawSse));
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });
    const events = await collect(client.chatStream(makeRequest()));

    expect(events.filter((event) => event.type === 'tool_call')).toEqual([
      {
        type: 'tool_call',
        toolCall: { id: 'call_0', type: 'function', function: { name: 'first', arguments: '{}' } },
      },
      {
        type: 'tool_call',
        toolCall: { id: 'call_b', type: 'function', function: { name: 'second', arguments: '{"b":2}' } },
      },
    ]);
  });

  it('工具调用没有 arguments 字段时默认 {}', async () => {
    const rawSse = [
      sseEvent({
        choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_no_args', function: { name: 'ping' } }] }, finish_reason: 'tool_calls' }],
      }),
      sseEvent('[DONE]'),
    ].join('');

    const { fetchImpl } = createFetchStub(() => sseResponse(rawSse));
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });
    const events = await collect(client.chatStream(makeRequest()));

    expect(events.filter((event) => event.type === 'tool_call')).toEqual([
      {
        type: 'tool_call',
        toolCall: { id: 'call_no_args', type: 'function', function: { name: 'ping', arguments: '{}' } },
      },
    ]);
  });

  it('保留先出现的 finish_reason，并解析末尾仅含 usage 的 chunk', async () => {
    const rawSse = [
      sseEvent({ choices: [{ delta: { content: 'a' } }] }),
      sseEvent({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      sseEvent({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }),
      sseEvent('[DONE]'),
    ].join('');

    const { fetchImpl } = createFetchStub(() => sseResponse(rawSse));
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });
    const events = await collect(client.chatStream(makeRequest()));

    expect(events).toEqual([
      { type: 'text_delta', delta: 'a' },
      { type: 'done', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 } },
    ]);
  });

  it('跳过畸形 JSON chunk，并兼容未用空行分隔的多行 data', async () => {
    const rawSse = [
      'data: {not-json}\n\n',
      'data: {"choices":[{"delta":{"content":"a"}}]}\n',
      'data: {"choices":[{"delta":{"content":"b"}}]}\n\n',
      sseEvent({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      sseEvent('[DONE]'),
    ].join('');

    const { fetchImpl } = createFetchStub(() => sseResponse(rawSse));
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });
    const events = await collect(client.chatStream(makeRequest()));

    expect(events).toEqual([
      { type: 'text_delta', delta: 'a' },
      { type: 'text_delta', delta: 'b' },
      { type: 'done', finishReason: 'stop' },
    ]);
  });

  it('流式请求收到 application/json 时按完整 JSON 响应解析', async () => {
    const { fetchImpl } = createFetchStub(() =>
      jsonResponse({
        choices: [
          {
            message: {
              role: 'assistant',
              content: '完整内容',
              tool_calls: [
                { id: 'call_json', type: 'function', function: { name: 'ping', arguments: '' } },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11 },
      }),
    );
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });
    const events = await collect(client.chatStream(makeRequest()));

    expect(events).toEqual([
      { type: 'text_delta', delta: '完整内容' },
      {
        type: 'tool_call',
        toolCall: { id: 'call_json', type: 'function', function: { name: 'ping', arguments: '{}' } },
      },
      {
        type: 'done',
        finishReason: 'tool_calls',
        usage: { promptTokens: 5, completionTokens: 6, totalTokens: 11 },
      },
    ]);
  });

  it('兼容流以字符串块返回的场景', async () => {
    const stringStream = new ReadableStream<string>({
      start(streamController) {
        streamController.enqueue(sseEvent({ choices: [{ delta: { content: '字符串块' } }] }));
        streamController.enqueue(sseEvent({ choices: [{ delta: {}, finish_reason: 'stop' }] }));
        streamController.enqueue(sseEvent('[DONE]'));
        streamController.close();
      },
    });
    const responseLike = {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: stringStream,
    } as unknown as Response;
    const { fetchImpl } = createFetchStub(() => responseLike);
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const events = await collect(client.chatStream(makeRequest()));

    expect(events).toEqual([
      { type: 'text_delta', delta: '字符串块' },
      { type: 'done', finishReason: 'stop' },
    ]);
  });

  it('response.body 为空时回退读取 response.text() 并解析 SSE', async () => {
    const rawSse = [
      sseEvent({ choices: [{ delta: { content: '兜底' } }] }),
      sseEvent({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      sseEvent('[DONE]'),
    ].join('');
    const responseLike = {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: null,
      text: async () => rawSse,
    } as unknown as Response;
    const { fetchImpl } = createFetchStub(() => responseLike);
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const events = await collect(client.chatStream(makeRequest()));

    expect(events).toEqual([
      { type: 'text_delta', delta: '兜底' },
      { type: 'done', finishReason: 'stop' },
    ]);
  });
});

describe('OpenAICompatibleClient 非流式解析', () => {
  it('解析完整 JSON 中的推理、文本、工具调用与用量', async () => {
    const completion = {
      id: 'chatcmpl-1',
      object: 'chat.completion',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: '你好呀',
            reasoning_content: '内部推理',
            tool_calls: [
              { id: 'call_a', type: 'function', function: { name: 'search', arguments: '{"q":"猫"}' } },
              { id: 'call_b', type: 'function', function: { name: 'ping', arguments: '' } },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 11, completion_tokens: 22, total_tokens: 33 },
    };
    const { fetchImpl } = createFetchStub(() => jsonResponse(completion));
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const events = await collect(client.chatStream(makeRequest({ stream: false })));

    expect(events).toEqual([
      { type: 'reasoning_delta', delta: '内部推理' },
      { type: 'text_delta', delta: '你好呀' },
      {
        type: 'tool_call',
        toolCall: { id: 'call_a', type: 'function', function: { name: 'search', arguments: '{"q":"猫"}' } },
      },
      {
        type: 'tool_call',
        toolCall: { id: 'call_b', type: 'function', function: { name: 'ping', arguments: '{}' } },
      },
      {
        type: 'done',
        finishReason: 'tool_calls',
        usage: { promptTokens: 11, completionTokens: 22, totalTokens: 33 },
      },
    ]);
  });

  it('兼容仅实现 json() 的轻量非流式响应 mock', async () => {
    const responseLike = {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({
        choices: [{ message: { role: 'assistant', content: '来自 json()' }, finish_reason: 'stop' }],
      }),
    } as unknown as Response;
    const { fetchImpl } = createFetchStub(() => responseLike);
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const events = await collect(client.chatStream(makeRequest({ stream: false })));

    expect(events).toEqual([
      { type: 'text_delta', delta: '来自 json()' },
      { type: 'done', finishReason: 'stop' },
    ]);
  });

  it('非流式响应为无法解析的 JSON 时抛出 INTERNAL_ERROR', async () => {
    const { fetchImpl } = createFetchStub(
      () => new Response('not-json', { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const error = await collect(client.chatStream(makeRequest({ stream: false }))).catch(
      (e: unknown) => e,
    );

    expect(error).toMatchObject({ code: 'INTERNAL_ERROR', retriable: false });
  });

  it('HTTP 200 响应体内嵌 error 时按错误语义抛出', async () => {
    const { fetchImpl } = createFetchStub(() =>
      jsonResponse({ error: { message: 'You exceeded your current quota', code: 'insufficient_quota' } }),
    );
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const error = await collect(client.chatStream(makeRequest({ stream: false }))).catch(
      (e: unknown) => e,
    );

    expect(error).toMatchObject({ code: 'AUTH_QUOTA', retriable: false });
  });
});

describe('OpenAICompatibleClient 流内错误事件', () => {
  it('SSE 中收到内嵌 error 对象时抛出映射后的错误', async () => {
    const rawSse = sseEvent({ error: { message: 'Rate limit exceeded, please retry', code: 'rate_limit_exceeded' } });
    const { fetchImpl } = createFetchStub(() => sseResponse(rawSse));
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const error = await collect(client.chatStream(makeRequest())).catch((e: unknown) => e);

    expect(error).toMatchObject({ code: 'AUTH_RATE_LIMIT', retriable: true });
  });
});

describe('OpenAICompatibleClient HTTP 错误映射', () => {
  const cases = [
    {
      status: 401,
      body: '{"error":{"message":"Invalid API key"}}',
      code: 'AUTH_INVALID_KEY',
      retriable: false,
      expected: 'Invalid API key',
    },
    {
      status: 402,
      body: 'payment required',
      code: 'AUTH_QUOTA',
      retriable: false,
      expected: 'payment required',
    },
    {
      status: 429,
      body: 'Rate limit reached',
      code: 'AUTH_RATE_LIMIT',
      retriable: true,
      expected: 'Rate limit reached',
    },
    {
      status: 429,
      body: '{"error":{"message":"insufficient_quota"}}',
      code: 'AUTH_QUOTA',
      retriable: false,
      expected: 'insufficient_quota',
    },
    {
      status: 500,
      body: 'internal server error',
      code: 'AUTH_NETWORK',
      retriable: true,
      expected: 'internal server error',
    },
    {
      status: 400,
      body: 'bad request',
      code: 'INTERNAL_ERROR',
      retriable: false,
      expected: 'bad request',
    },
  ] as const;

  for (const item of cases) {
    it(`HTTP ${item.status}（${item.code}）映射并携带状态与响应片段`, async () => {
      const { fetchImpl } = createFetchStub(() => errorResponse(item.body, item.status));
      const client = new OpenAICompatibleClient({ fetch: fetchImpl });

      const error = await collect(client.chatStream(makeRequest())).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BuddyError);
      expect(error).toMatchObject({ code: item.code, retriable: item.retriable });
      expect((error as Error).message).toContain(`HTTP ${item.status}`);
      expect((error as Error).message).toContain(item.expected);
    });
  }
});
