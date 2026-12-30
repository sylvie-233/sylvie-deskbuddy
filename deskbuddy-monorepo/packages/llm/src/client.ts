import type {
  ChatCompletionRequest,
  LlmClient,
  LlmStreamEvent,
  LlmToolCall,
  LlmUsage,
} from './types';
import { toOpenAiMessages, toOpenAiTools } from './messages';
import { buildChatCompletionsUrl } from './url';
import {
  createSseParser,
  ToolCallAccumulator,
  type ToolCallAccumulatorDelta,
} from './sse';
import {
  classifyHttpError,
  createCancelledError,
  createLlmError,
  isAbortError,
  mapLlmError,
  shortenText,
  toBuddyError,
} from './errors';

export interface OpenAICompatibleClientOptions {
  /** 可注入的 fetch 实现（测试或自定义运行环境使用） */
  fetch?: typeof fetch;
}

type ToolCallDeltaEvent = Extract<LlmStreamEvent, { type: 'tool_call_delta' }>;

interface StreamState {
  accumulator: ToolCallAccumulator;
  finishReason?: string;
  usage?: LlmUsage;
  /** 是否已解析到至少一个 JSON chunk */
  parsedChunk: boolean;
  /** 是否遇到 [DONE] */
  done: boolean;
}

interface CompletionResult {
  events: LlmStreamEvent[];
  finishReason?: string;
  usage?: LlmUsage;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 将 fetch / 响应体读取阶段的异常映射为 BuddyError；网络层异常统一可重试 */
function mapFetchError(error: unknown, signal?: AbortSignal) {
  if (signal?.aborted || isAbortError(error)) return createCancelledError();
  const mapped = mapLlmError(error);
  if (mapped.code !== 'INTERNAL_ERROR' || error instanceof TypeError) {
    return toBuddyError(mapped);
  }
  const detail = error instanceof Error ? shortenText(error.message, 160) : '';
  return createLlmError(
    'AUTH_NETWORK',
    `无法连接模型服务，请检查网络连接或 Base URL${detail ? `（${detail}）` : '。'}`,
    true,
  );
}

function resolveFetch(injected?: typeof fetch): typeof fetch {
  if (injected) return injected;
  const globalFetch = globalThis.fetch;
  if (typeof globalFetch === 'function') return globalFetch.bind(globalThis);
  return () => Promise.reject(new TypeError('当前运行环境不支持 fetch。'));
}

function validateRequest(request: ChatCompletionRequest): void {
  const model = request.model;
  if (!isRecord(model)) {
    throw createLlmError('INTERNAL_ERROR', '模型配置缺失，请先在设置中配置模型。', false);
  }
  const apiKey = typeof model.apiKey === 'string' ? model.apiKey.trim() : '';
  if (apiKey.length === 0) {
    throw createLlmError(
      'AUTH_INVALID_KEY',
      '未配置 API Key，请先在设置中填写有效的模型密钥。',
      false,
    );
  }
  const baseUrl = typeof model.baseUrl === 'string' ? model.baseUrl.trim() : '';
  if (baseUrl.length === 0) {
    throw createLlmError(
      'INTERNAL_ERROR',
      '模型 Base URL 未配置，请先在设置中填写接口地址。',
      false,
    );
  }
  if (typeof model.model !== 'string' || model.model.trim().length === 0) {
    throw createLlmError('INTERNAL_ERROR', '模型名称未配置，请先在设置中选择模型。', false);
  }
}

function buildRequestBody(
  request: ChatCompletionRequest,
  stream: boolean,
): Record<string, unknown> {
  const messages = Array.isArray(request.messages) ? request.messages : [];
  const body: Record<string, unknown> = {
    model: request.model.model,
    messages: toOpenAiMessages(messages),
    stream,
  };

  const temperature = request.temperature ?? request.model.temperature;
  if (typeof temperature === 'number' && Number.isFinite(temperature)) {
    body.temperature = temperature;
  }

  const maxTokens = request.maxOutputTokens ?? request.model.maxOutputTokens;
  if (typeof maxTokens === 'number' && Number.isFinite(maxTokens)) {
    body.max_tokens = maxTokens;
  }

  const tools = Array.isArray(request.tools) ? request.tools : [];
  if (tools.length > 0) {
    body.tools = toOpenAiTools(tools);
    body.tool_choice = 'auto';
  }

  return body;
}

function getResponseHeader(response: Response, name: string): string {
  const headers = response.headers as Headers | undefined;
  if (!headers) return '';
  if (typeof headers.get === 'function') {
    const value = headers.get(name);
    return typeof value === 'string' ? value : '';
  }
  const record = headers as unknown as Record<string, unknown>;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === target && typeof value === 'string') return value;
  }
  return '';
}

function isResponseOk(response: Response): boolean {
  if (typeof response.ok === 'boolean') return response.ok;
  const status = typeof response.status === 'number' ? response.status : 0;
  return status >= 200 && status < 300;
}

/** 读取响应文本；兼容仅实现 json() 的轻量 mock/适配器 */
async function readResponseText(response: Response): Promise<string> {
  if (typeof response.text === 'function') return response.text();
  const jsonFn = (response as { json?: unknown }).json;
  if (typeof jsonFn === 'function') {
    const data: unknown = await (jsonFn as () => Promise<unknown>).call(response);
    const serialized = JSON.stringify(data);
    return typeof serialized === 'string' ? serialized : '';
  }
  return '';
}

function isJsonContentType(contentType: string): boolean {
  return contentType.toLowerCase().includes('json');
}

function toFinishReason(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function pickNumber(record: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

function parseUsage(value: unknown): LlmUsage | undefined {
  if (!isRecord(value)) return undefined;
  const promptTokens = pickNumber(value, ['prompt_tokens', 'promptTokens']);
  const completionTokens = pickNumber(value, ['completion_tokens', 'completionTokens']);
  const totalTokens = pickNumber(value, ['total_tokens', 'totalTokens']);
  if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined) {
    return undefined;
  }
  const usage: LlmUsage = {};
  if (promptTokens !== undefined) usage.promptTokens = promptTokens;
  if (completionTokens !== undefined) usage.completionTokens = completionTokens;
  if (totalTokens !== undefined) usage.totalTokens = totalTokens;
  return usage;
}

function extractReasoning(message: Record<string, unknown>): string {
  if (typeof message.reasoning_content === 'string' && message.reasoning_content.length > 0) {
    return message.reasoning_content;
  }
  if (typeof message.reasoning === 'string' && message.reasoning.length > 0) {
    return message.reasoning;
  }
  return '';
}

function extractContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let text = '';
  for (const part of content) {
    if (typeof part === 'string') {
      text += part;
    } else if (isRecord(part)) {
      const type = typeof part.type === 'string' ? part.type : undefined;
      if (typeof part.text === 'string' && (type === undefined || type === 'text' || type === 'output_text')) {
        text += part.text;
      }
    }
  }
  return text;
}

function normalizeToolCallIndex(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return fallback;
}

function accumulateToolCallEntry(
  entry: Record<string, unknown>,
  arrayIndex: number,
  accumulator: ToolCallAccumulator,
): ToolCallAccumulatorDelta {
  const index = normalizeToolCallIndex(entry.index, arrayIndex);
  const fn = isRecord(entry.function) ? entry.function : undefined;
  const name =
    fn && typeof fn.name === 'string'
      ? fn.name
      : typeof entry.name === 'string'
        ? entry.name
        : undefined;
  const args =
    fn && typeof fn.arguments === 'string'
      ? fn.arguments
      : typeof entry.arguments === 'string'
        ? entry.arguments
        : undefined;
  const id = typeof entry.id === 'string' ? entry.id : undefined;
  const type = typeof entry.type === 'string' ? entry.type : undefined;
  return accumulator.add({ index, id, type, function: { name, arguments: args } });
}

function accumulateFunctionCall(
  raw: unknown,
  accumulator: ToolCallAccumulator,
): ToolCallAccumulatorDelta | undefined {
  if (!isRecord(raw)) return undefined;
  const name = typeof raw.name === 'string' ? raw.name : undefined;
  const args = typeof raw.arguments === 'string' ? raw.arguments : undefined;
  if (name === undefined && args === undefined) return undefined;
  return accumulator.add({ index: 0, function: { name, arguments: args } });
}

function buildToolCallDeltaEvent(delta: ToolCallAccumulatorDelta): ToolCallDeltaEvent {
  const event: ToolCallDeltaEvent = { type: 'tool_call_delta', index: delta.index };
  if (delta.id !== undefined) event.id = delta.id;
  if (delta.name !== undefined) event.name = delta.name;
  if (delta.argumentsDelta !== undefined) event.argumentsDelta = delta.argumentsDelta;
  return event;
}

function buildDoneEvent(finishReason?: string, usage?: LlmUsage): LlmStreamEvent {
  const event: LlmStreamEvent = { type: 'done' };
  if (finishReason !== undefined) event.finishReason = finishReason;
  if (usage !== undefined) event.usage = usage;
  return event;
}

/** 识别 HTTP 200 响应体内嵌的错误对象（部分服务商流式/非流式均可能返回） */
function throwIfPayloadError(payload: Record<string, unknown>): void {
  const raw = payload.error;
  if (raw === undefined || raw === null) return;

  let message = '';
  let code = '';
  if (typeof raw === 'string') {
    message = raw;
  } else if (isRecord(raw)) {
    if (typeof raw.message === 'string') message = raw.message;
    if (typeof raw.code === 'string') code = raw.code;
    else if (typeof raw.type === 'string') code = raw.type;
  }
  if (!message && !code) return;

  const text = `${code} ${message}`.toLowerCase();
  const detail = shortenText(message || code, 200);
  if (/quota|insufficient[_ ]?(quota|credit|balance)|billing|credit[_ ]?balance|余额|额度|欠费/.test(text)) {
    throw createLlmError('AUTH_QUOTA', `模型服务返回额度不足错误：${detail}`, false);
  }
  if (/rate[_ -]?limit|too many requests|限流/.test(text)) {
    throw createLlmError('AUTH_RATE_LIMIT', `模型服务返回限流错误：${detail}`, true);
  }
  if (/api[_ -]?key|unauthor|authentication|invalid key|鉴权|密钥/.test(text)) {
    throw createLlmError('AUTH_INVALID_KEY', `模型服务鉴权失败：${detail}`, false);
  }
  throw createLlmError('INTERNAL_ERROR', `模型服务返回错误：${detail}`, false);
}

/** 解析非流式完整 JSON 的 choices/message，输出等价事件（不含 done） */
function parseCompletionObject(payload: Record<string, unknown>): CompletionResult {
  throwIfPayloadError(payload);

  const events: LlmStreamEvent[] = [];
  const usage = parseUsage(payload.usage);
  const choices = Array.isArray(payload.choices) ? payload.choices : [];
  const first = isRecord(choices[0]) ? choices[0] : undefined;
  const finishReason = first ? toFinishReason(first.finish_reason) : undefined;
  const accumulator = new ToolCallAccumulator();

  if (first) {
    const message = isRecord(first.message)
      ? first.message
      : isRecord(first.delta)
        ? first.delta
        : undefined;
    if (message) {
      const reasoning = extractReasoning(message);
      if (reasoning.length > 0) {
        events.push({ type: 'reasoning_delta', delta: reasoning });
      }
      const content = extractContent(message.content);
      if (content.length > 0) {
        events.push({ type: 'text_delta', delta: content });
      }
      if (Array.isArray(message.tool_calls)) {
        message.tool_calls.forEach((entry, arrayIndex) => {
          if (isRecord(entry)) {
            accumulateToolCallEntry(entry, arrayIndex, accumulator);
          }
        });
      }
      accumulateFunctionCall(message.function_call, accumulator);
    }
  }

  const toolCalls: LlmToolCall[] = accumulator.toToolCalls();
  for (const toolCall of toolCalls) {
    events.push({ type: 'tool_call', toolCall });
  }

  return { events, finishReason, usage };
}

function* parseJsonCompletion(text: string): Generator<LlmStreamEvent> {
  const trimmed = text.trim();
  if (!trimmed) {
    throw createLlmError('INTERNAL_ERROR', '模型返回了空响应，请稍后重试。', false);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(trimmed);
  } catch {
    throw createLlmError(
      'INTERNAL_ERROR',
      `模型返回内容不是有效的 JSON：${shortenText(trimmed, 160)}`,
      false,
    );
  }

  if (!isRecord(payload)) {
    throw createLlmError('INTERNAL_ERROR', '模型返回结构异常：应为 JSON 对象。', false);
  }

  const result = parseCompletionObject(payload);
  yield* result.events;
  yield buildDoneEvent(result.finishReason, result.usage);
}

/** 将一条 SSE data 负载解析为若干 JSON 对象；容忍畸形行与多行 data */
function decodeSsePayload(payload: string): {
  chunks: Record<string, unknown>[];
  done: boolean;
} {
  const trimmed = payload.trim();
  if (!trimmed) return { chunks: [], done: false };
  if (trimmed === '[DONE]') return { chunks: [], done: true };

  const chunks: Record<string, unknown>[] = [];
  const pushParsed = (value: unknown): void => {
    if (isRecord(value)) {
      chunks.push(value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (isRecord(item)) chunks.push(item);
      }
    }
  };

  try {
    pushParsed(JSON.parse(trimmed));
    return { chunks, done: false };
  } catch {
    // 兼容服务商未按空行分隔、或一个事件内多行 data 拼接的情形
  }

  let done = false;
  for (const rawLine of payload.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line === '[DONE]') {
      done = true;
      break;
    }
    try {
      pushParsed(JSON.parse(line));
    } catch {
      // 跳过畸形 chunk，不中断后续流
    }
  }
  return { chunks, done };
}

function createStreamState(): StreamState {
  return {
    accumulator: new ToolCallAccumulator(),
    parsedChunk: false,
    done: false,
  };
}

/** 处理单个流式 chunk（choices[0].delta 或 choices[0].message） */
function* appendStreamChunk(
  chunk: Record<string, unknown>,
  state: StreamState,
): Generator<LlmStreamEvent> {
  state.parsedChunk = true;
  throwIfPayloadError(chunk);

  const chunkUsage = parseUsage(chunk.usage);
  if (chunkUsage) state.usage = chunkUsage;

  const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
  const first = isRecord(choices[0]) ? choices[0] : undefined;
  if (!first) return;

  const finishReason = toFinishReason(first.finish_reason);
  if (finishReason !== undefined) state.finishReason = finishReason;

  const deltaCandidate = first.delta ?? first.message;
  const delta = isRecord(deltaCandidate) ? deltaCandidate : undefined;
  if (!delta) return;

  const reasoning = extractReasoning(delta);
  if (reasoning.length > 0) {
    yield { type: 'reasoning_delta', delta: reasoning };
  }

  const content = extractContent(delta.content);
  if (content.length > 0) {
    yield { type: 'text_delta', delta: content };
  }

  if (Array.isArray(delta.tool_calls)) {
    for (let i = 0; i < delta.tool_calls.length; i += 1) {
      const entry = delta.tool_calls[i];
      if (!isRecord(entry)) continue;
      const deltaCall = accumulateToolCallEntry(entry, i, state.accumulator);
      yield buildToolCallDeltaEvent(deltaCall);
    }
  }

  const legacyDelta = accumulateFunctionCall(delta.function_call, state.accumulator);
  if (legacyDelta) {
    yield buildToolCallDeltaEvent(legacyDelta);
  }
}

/** 按顺序处理一批 SSE data 负载，遇到 [DONE] 后停止 */
function* processSsePayloads(
  payloads: string[],
  state: StreamState,
): Generator<LlmStreamEvent> {
  for (const payload of payloads) {
    if (state.done) return;
    const { chunks, done } = decodeSsePayload(payload);
    for (const chunk of chunks) {
      yield* appendStreamChunk(chunk, state);
    }
    if (done) {
      state.done = true;
      return;
    }
  }
}

/** 收尾：必要时回退解析完整 JSON，随后输出组装后的 tool_call 与 done */
function* finalizeStream(
  state: StreamState,
  rawFallback?: string,
): Generator<LlmStreamEvent> {
  if (!state.parsedChunk && rawFallback) {
    const trimmed = rawFallback.trim();
    if (trimmed) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (isRecord(parsed)) {
          state.parsedChunk = true;
          const result = parseCompletionObject(parsed);
          yield* result.events;
          if (result.finishReason !== undefined) state.finishReason = result.finishReason;
          if (result.usage !== undefined) state.usage = result.usage;
        }
      } catch {
        // 容忍无法解析的非 SSE 文本，至少以 done 收尾
      }
    }
  }

  for (const toolCall of state.accumulator.toToolCalls()) {
    yield { type: 'tool_call', toolCall };
  }
  yield buildDoneEvent(state.finishReason, state.usage);
}

/** 当 response.body 不可用时的文本兜底解析 */
function* processTextBody(text: string, signal?: AbortSignal): Generator<LlmStreamEvent> {
  if (signal?.aborted) throw createCancelledError();
  const parser = createSseParser();
  const state = createStreamState();
  const payloads = [...parser.push(text), ...parser.flush()];
  yield* processSsePayloads(payloads, state);
  if (signal?.aborted) throw createCancelledError();
  yield* finalizeStream(state, text);
}

async function* readStreamEvents(
  response: Response,
  signal?: AbortSignal,
): AsyncGenerator<LlmStreamEvent, void, void> {
  const body = response.body;
  if (!body || typeof body.getReader !== 'function') {
    let text = '';
    try {
      text = await readResponseText(response);
    } catch (error) {
      throw mapFetchError(error, signal);
    }
    yield* processTextBody(text, signal);
    return;
  }

  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  const parser = createSseParser();
  const state = createStreamState();
  let rawFallback = '';
  let stopEarly = false;
  let completedNormally = false;
  let shouldCancel = false;

  const onAbort = signal
    ? () => {
        shouldCancel = true;
        void reader.cancel().catch(() => undefined);
      }
    : undefined;
  if (signal && onAbort) signal.addEventListener('abort', onAbort, { once: true });

  try {
    if (signal?.aborted) throw createCancelledError();

    while (true) {
      if (signal?.aborted) throw createCancelledError();
      const { value, done } = await reader.read();
      if (done) break;
      if (signal?.aborted) throw createCancelledError();
      if (!value || value.byteLength === 0) continue;

      // 标准 fetch 提供 Uint8Array；兼容个别测试/运行时直接产出字符串块
      const decoded =
        typeof (value as unknown) === 'string'
          ? (value as unknown as string)
          : decoder.decode(value, { stream: true });
      if (!decoded) continue;

      if (!state.parsedChunk) rawFallback += decoded;
      const payloads = parser.push(decoded);
      yield* processSsePayloads(payloads, state);
      if (state.parsedChunk) rawFallback = '';
      if (state.done) {
        stopEarly = true;
        shouldCancel = true;
        break;
      }
    }

    if (!stopEarly) {
      const tail = decoder.decode();
      if (tail) {
        if (!state.parsedChunk) rawFallback += tail;
        const tailPayloads = parser.push(tail);
        yield* processSsePayloads(tailPayloads, state);
        if (state.parsedChunk) rawFallback = '';
      }
      if (!state.done) {
        yield* processSsePayloads(parser.flush(), state);
      }
    }

    if (signal?.aborted) throw createCancelledError();
    yield* finalizeStream(state, state.parsedChunk ? undefined : rawFallback);
    completedNormally = true;
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) throw createCancelledError();
    throw toBuddyError(mapLlmError(error));
  } finally {
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    if (!completedNormally || shouldCancel) {
      try {
        await reader.cancel();
      } catch {
        // 已关闭或已取消的流忽略
      }
    }
    try {
      reader.releaseLock();
    } catch {
      // 释放锁失败不影响已产出的结果
    }
  }
}

/**
 * OpenAI 兼容 Chat Completions 客户端。
 * 仅使用全局 fetch（可注入），不依赖 Node 专属模块，可在主进程与测试环境运行。
 */
export class OpenAICompatibleClient implements LlmClient {
  private readonly injectedFetch?: typeof fetch;

  constructor(options: OpenAICompatibleClientOptions = {}) {
    this.injectedFetch = options.fetch;
  }

  async *chatStream(request: ChatCompletionRequest): AsyncGenerator<LlmStreamEvent, void, void> {
    validateRequest(request);
    const signal = request.signal;
    if (signal?.aborted) throw createCancelledError();

    const stream = request.stream !== false;
    const url = buildChatCompletionsUrl(request.model.baseUrl);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${request.model.apiKey.trim()}`,
    };
    const body = JSON.stringify(buildRequestBody(request, stream));
    const fetchFn = resolveFetch(this.injectedFetch);

    let response: Response;
    try {
      response = await fetchFn(url, {
        method: 'POST',
        headers,
        body,
        signal,
      });
    } catch (error) {
      throw mapFetchError(error, signal);
    }

    if (signal?.aborted) throw createCancelledError();

    if (!isResponseOk(response)) {
      let bodyText = '';
      try {
        bodyText = await readResponseText(response);
      } catch {
        // 读取错误响应体失败时仍按状态码分类
      }
      if (signal?.aborted) throw createCancelledError();
      throw toBuddyError(classifyHttpError(response.status, bodyText, response.headers));
    }

    const contentType = getResponseHeader(response, 'content-type');
    if (!stream || isJsonContentType(contentType)) {
      let text = '';
      try {
        text = await readResponseText(response);
      } catch (error) {
        throw mapFetchError(error, signal);
      }
      if (signal?.aborted) throw createCancelledError();
      yield* parseJsonCompletion(text);
      return;
    }

    yield* readStreamEvents(response, signal);
  }
}
