import type { ChatCompletionRequest } from '../src';
import type { ModelConfig } from '@deskbuddy/types';

export const DEFAULT_MODEL: ModelConfig = {
  provider: 'openai-compatible',
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-test-key',
  model: 'test-model',
  temperature: 0.7,
  maxOutputTokens: 2048,
};

export type RequestOverrides = Omit<Partial<ChatCompletionRequest>, 'model'> & {
  model?: Partial<ModelConfig>;
};

export function makeRequest(overrides: RequestOverrides = {}): ChatCompletionRequest {
  const { model, ...rest } = overrides;
  return {
    messages: [{ role: 'user', content: '你好' }],
    ...rest,
    model: { ...DEFAULT_MODEL, ...model },
  };
}

export async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = [];
  for await (const item of iterable) {
    items.push(item);
  }
  return items;
}

export interface CapturedCall {
  url: string;
  init: RequestInit;
}

export function createFetchStub(
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
): {
  fetchImpl: typeof fetch;
  calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const effectiveInit = init ?? {};
    calls.push({ url, init: effectiveInit });
    return handler(url, effectiveInit);
  };
  return { fetchImpl: fetchImpl as typeof fetch, calls };
}

export function firstCall(calls: CapturedCall[]): CapturedCall {
  const call = calls[0];
  if (!call) throw new Error('fetch 未被调用');
  return call;
}

export function parseJsonBody(init: RequestInit): Record<string, unknown> {
  if (typeof init.body !== 'string') {
    throw new Error('请求体应为 JSON 字符串');
  }
  const parsed: unknown = JSON.parse(init.body);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('请求体应为 JSON 对象');
  }
  return parsed as Record<string, unknown>;
}

export function requestHeaders(init: RequestInit): Record<string, string> {
  const headers = init.headers;
  if (!headers || Array.isArray(headers) || headers instanceof Headers) {
    throw new Error('测试期望 headers 为普通对象');
  }
  return headers as Record<string, string>;
}

/** 按字节切分 UTF-8 文本，用于构造跨块拆分多字节字符的流 */
export function encodeChunks(text: string, cutPoints: number[] = []): Uint8Array[] {
  const bytes = new TextEncoder().encode(text);
  const cuts = cutPoints
    .filter((point) => point > 0 && point < bytes.length)
    .sort((a, b) => a - b);
  const chunks: Uint8Array[] = [];
  let start = 0;
  for (const cut of cuts) {
    chunks.push(bytes.slice(start, cut));
    start = cut;
  }
  chunks.push(bytes.slice(start));
  return chunks;
}

export function bytesToStream(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

export function sseResponse(
  text: string,
  options: { cutPoints?: number[]; headers?: Record<string, string> } = {},
): Response {
  const { cutPoints = [], headers = {} } = options;
  return new Response(bytesToStream(encodeChunks(text, cutPoints)), {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      ...headers,
    },
  });
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...headers,
    },
  });
}

export function errorResponse(body: string, status: number, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...headers,
    },
  });
}

/** 构造 OpenAI SSE 数据行 */
export function sseEvent(payload: unknown): string {
  return `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`;
}
