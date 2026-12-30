import { describe, expect, it } from 'vitest';
import { BuddyError } from '@deskbuddy/core';
import { OpenAICompatibleClient } from '../src';
import {
  collect,
  createFetchStub,
  jsonResponse,
  makeRequest,
  sseEvent,
  sseResponse,
} from './helpers';

describe('OpenAICompatibleClient 配置校验', () => {
  it('缺少 API Key（空串或纯空白）抛出 BuddyError AUTH_INVALID_KEY 且不发起请求', async () => {
    for (const apiKey of ['', '   ']) {
      const { fetchImpl, calls } = createFetchStub(() => jsonResponse({}));
      const client = new OpenAICompatibleClient({ fetch: fetchImpl });

      const error = await collect(
        client.chatStream(makeRequest({ model: { apiKey } })),
      ).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BuddyError);
      expect(error).toMatchObject({ code: 'AUTH_INVALID_KEY', retriable: false });
      expect(calls).toHaveLength(0);
    }
  });

  it('缺少 model 或 baseUrl 抛出 BuddyError INTERNAL_ERROR 且不发起请求', async () => {
    for (const model of [{ model: '' }, { model: '   ' }, { baseUrl: '' }, { baseUrl: '  ' }]) {
      const { fetchImpl, calls } = createFetchStub(() => jsonResponse({}));
      const client = new OpenAICompatibleClient({ fetch: fetchImpl });

      const error = await collect(client.chatStream(makeRequest({ model }))).catch(
        (e: unknown) => e,
      );

      expect(error).toBeInstanceOf(BuddyError);
      expect(error).toMatchObject({ code: 'INTERNAL_ERROR', retriable: false });
      expect(calls).toHaveLength(0);
    }
  });
});

describe('OpenAICompatibleClient 网络与取消', () => {
  it('fetch 因网络失败（TypeError）拒绝时映射为 AUTH_NETWORK 且可重试', async () => {
    const { fetchImpl, calls } = createFetchStub(() => {
      throw new TypeError('fetch failed');
    });
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const error = await collect(client.chatStream(makeRequest())).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BuddyError);
    expect(error).toMatchObject({ code: 'AUTH_NETWORK', retriable: true });
    expect((error as Error).message).toContain('fetch failed');
    expect(calls).toHaveLength(1);
  });

  it('fetch 抛出 AbortError 时映射为 CHAT_CANCELLED 且不可重试', async () => {
    const { fetchImpl } = createFetchStub(() => {
      throw new DOMException('The operation was aborted.', 'AbortError');
    });
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const error = await collect(client.chatStream(makeRequest())).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BuddyError);
    expect(error).toMatchObject({ code: 'CHAT_CANCELLED', retriable: false });
  });

  it('调用前 signal 已中止：直接抛出 CHAT_CANCELLED 且不发起 fetch', async () => {
    const controller = new AbortController();
    controller.abort();
    const { fetchImpl, calls } = createFetchStub(() => jsonResponse({}));
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const error = await collect(
      client.chatStream(makeRequest({ signal: controller.signal })),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(BuddyError);
    expect(error).toMatchObject({ code: 'CHAT_CANCELLED', retriable: false });
    expect(calls).toHaveLength(0);
  });

  it('fetch 返回后 signal 已中止：抛出 CHAT_CANCELLED', async () => {
    const controller = new AbortController();
    const { fetchImpl } = createFetchStub(() => {
      controller.abort();
      return jsonResponse({ choices: [{ message: { content: '不应返回' }, finish_reason: 'stop' }] });
    });
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const error = await collect(
      client.chatStream(makeRequest({ signal: controller.signal })),
    ).catch((e: unknown) => e);

    expect(error).toMatchObject({ code: 'CHAT_CANCELLED', retriable: false });
  });

  it('流式读取中途 abort：已产出的文本保留，下一次迭代以 CHAT_CANCELLED 结束', async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const hangingStream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(
          encoder.encode(sseEvent({ choices: [{ delta: { content: '第一段' } }] })),
        );
        // 故意不 close，模拟服务端持续连接
      },
    });
    const { fetchImpl } = createFetchStub(
      () => new Response(hangingStream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    );
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });
    const iterator = client
      .chatStream(makeRequest({ signal: controller.signal }))
      [Symbol.asyncIterator]();

    const first = await iterator.next();
    expect(first.done).toBe(false);
    expect(first.value).toEqual({ type: 'text_delta', delta: '第一段' });

    const pending = iterator.next();
    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: 'CHAT_CANCELLED', retriable: false });
  });

  it('读取流时 read 抛出 AbortError：映射为 CHAT_CANCELLED', async () => {
    const erroredStream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.error(new DOMException('The operation was aborted.', 'AbortError'));
      },
    });
    const { fetchImpl } = createFetchStub(
      () => new Response(erroredStream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    );
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const error = await collect(client.chatStream(makeRequest())).catch((e: unknown) => e);

    expect(error).toMatchObject({ code: 'CHAT_CANCELLED', retriable: false });
  });

  it('读取流时 read 抛出 TypeError：映射为 AUTH_NETWORK 且可重试', async () => {
    const erroredStream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.error(new TypeError('terminated'));
      },
    });
    const { fetchImpl } = createFetchStub(
      () => new Response(erroredStream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    );
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const error = await collect(client.chatStream(makeRequest())).catch((e: unknown) => e);

    expect(error).toMatchObject({ code: 'AUTH_NETWORK', retriable: true });
    expect((error as Error).message).toContain('terminated');
  });

  it('流提前结束且未收到 [DONE] 时仍组装工具调用并发出 done', async () => {
    const rawSse = [
      sseEvent({
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: 'call_early', type: 'function', function: { name: 'ping', arguments: '{"a":1}' } },
              ],
            },
          },
        ],
      }),
    ].join('');
    const { fetchImpl } = createFetchStub(() => sseResponse(rawSse));
    const client = new OpenAICompatibleClient({ fetch: fetchImpl });

    const events = await collect(client.chatStream(makeRequest()));

    expect(events.filter((event) => event.type === 'tool_call')).toEqual([
      {
        type: 'tool_call',
        toolCall: { id: 'call_early', type: 'function', function: { name: 'ping', arguments: '{"a":1}' } },
      },
    ]);
    expect(events.at(-1)).toEqual({ type: 'done' });
  });
});
