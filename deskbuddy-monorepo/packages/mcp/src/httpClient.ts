import { isRecord } from '@deskbuddy/core';
import {
  isJsonRpcResponse,
  parseCallToolResult,
  parseInitializeResult,
  parseToolList,
  readNextCursor,
  resolveTimeout,
  rpcErrorFrom,
} from './format';
import type {
  McpCallToolResult,
  McpClient,
  McpInitializeResult,
  McpNotification,
  McpRemoteTool,
  McpRequestOptions,
} from './types';
import {
  MCP_DEFAULT_TIMEOUT_MS,
  MCP_DEFAULT_TOOL_TIMEOUT_MS,
  MCP_PROTOCOL_VERSION,
  McpError,
} from './types';

export interface HttpMcpClientOptions {
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** 测试注入自定义 fetch */
  fetchFn?: typeof fetch;
  clientInfo?: { name: string; version: string };
}

const MAX_HTTP_BODY_CHARS = 2_000_000;
const ERROR_BODY_MAX_CHARS = 300;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function extractResponse(parsed: unknown, id: number, method: string): unknown {
  const list = Array.isArray(parsed) ? parsed : [parsed];
  for (const item of list) {
    if (isJsonRpcResponse(item) && String(item.id) === String(id)) {
      if (item.error !== undefined) throw rpcErrorFrom(item.error, method);
      return item.result;
    }
  }
  throw new McpError('PROTOCOL_ERROR', `MCP HTTP 响应缺少 ${method} 的结果`);
}

/** 从 SSE 事件块中提取 data 字段（多行 data: 以换行拼接） */
function extractSseData(block: string): string | null {
  const lines = block.split(/\r?\n/);
  const dataLines: string[] = [];
  for (const line of lines) {
    if (!line.startsWith('data:')) continue;
    const value = line.slice(5);
    dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
  }
  return dataLines.length > 0 ? dataLines.join('\n') : null;
}

/** 按空行切分已完成的 SSE 事件，返回事件块与剩余未完成文本 */
function splitSseEvents(buffer: string): { events: string[]; rest: string } {
  const events: string[] = [];
  const normalized = buffer.replace(/\r\n/g, '\n');
  let rest = normalized;
  let index = rest.indexOf('\n\n');
  while (index >= 0) {
    events.push(rest.slice(0, index));
    rest = rest.slice(index + 2);
    index = rest.indexOf('\n\n');
  }
  return { events, rest };
}

/**
 * MCP Streamable HTTP 客户端：向同一 URL POST JSON-RPC，响应可为 application/json 或 text/event-stream；
 * 支持 Mcp-Session-Id 会话头、关闭时尽力发送 DELETE、请求超时与取消。
 */
export class HttpMcpClient implements McpClient {
  private readonly options: HttpMcpClientOptions;
  private readonly fetchFn: typeof fetch;
  private nextId = 1;
  private readonly notificationHandlers = new Set<(notification: McpNotification) => void>();
  private readonly closeHandlers = new Set<(reason: string) => void>();
  private readonly activeControllers = new Set<AbortController>();
  private sessionId: string | undefined;
  private protocolVersion: string | undefined;
  private initializeResult: McpInitializeResult | null = null;
  private closed = false;

  constructor(options: HttpMcpClientOptions) {
    this.options = options;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  get isConnected(): boolean {
    return !this.closed && this.initializeResult !== null;
  }

  get initialize(): McpInitializeResult | null {
    return this.initializeResult;
  }

  onNotification(handler: (notification: McpNotification) => void): () => void {
    this.notificationHandlers.add(handler);
    return () => {
      this.notificationHandlers.delete(handler);
    };
  }

  onClose(handler: (reason: string) => void): () => void {
    this.closeHandlers.add(handler);
    return () => {
      this.closeHandlers.delete(handler);
    };
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(this.options.headers ?? {}),
    };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    if (this.protocolVersion) headers['MCP-Protocol-Version'] = this.protocolVersion;
    return headers;
  }

  private captureSession(response: Response): void {
    const sessionId = response.headers.get('mcp-session-id');
    if (sessionId && sessionId.trim().length > 0) this.sessionId = sessionId.trim();
  }

  private async readErrorBody(response: Response): Promise<string> {
    try {
      const text = await response.text();
      return text.replace(/\s+/g, ' ').trim().slice(0, ERROR_BODY_MAX_CHARS);
    } catch {
      return '';
    }
  }

  private emitNotification(notification: McpNotification): void {
    for (const handler of this.notificationHandlers) {
      try {
        handler(notification);
      } catch {
        // 通知处理器异常不影响响应解析
      }
    }
  }

  private handleIncomingMessage(message: unknown, id: number, method: string): { matched: boolean; value?: unknown } {
    if (Array.isArray(message)) {
      for (const item of message) {
        const outcome = this.handleIncomingMessage(item, id, method);
        if (outcome.matched) return outcome;
      }
      return { matched: false };
    }
    if (!isRecord(message)) return { matched: false };
    if (typeof message.method === 'string') {
      const hasId =
        message.id !== undefined &&
        message.id !== null &&
        (typeof message.id === 'number' || typeof message.id === 'string');
      if (hasId) {
        // 服务器发起的请求：HTTP 模式下尽力回复不支持
        const response =
          message.method === 'ping'
            ? { jsonrpc: '2.0', id: message.id, result: {} }
            : {
                jsonrpc: '2.0',
                id: message.id,
                error: { code: -32601, message: `客户端不支持 ${message.method}` },
              };
        void this.postNotificationRaw(response);
      } else {
        const notification: McpNotification = { method: message.method };
        if (message.params !== undefined) notification.params = message.params;
        this.emitNotification(notification);
      }
      return { matched: false };
    }
    if (isJsonRpcResponse(message) && String(message.id) === String(id)) {
      if (message.error !== undefined) throw rpcErrorFrom(message.error, method);
      return { matched: true, value: message.result };
    }
    return { matched: false };
  }

  private async postNotificationRaw(body: unknown): Promise<void> {
    if (this.closed) return;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        const response = await this.fetchFn(this.options.url, {
          method: 'POST',
          headers: this.buildHeaders(),
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        this.captureSession(response);
        await response.body?.cancel().catch(() => undefined);
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // 尽力回复，失败忽略
    }
  }

  private async readSseForId(response: Response, id: number, method: string): Promise<unknown> {
    const body = response.body;
    if (!body) throw new McpError('PROTOCOL_ERROR', 'MCP HTTP 流式响应为空');
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let total = 0;
    const processEvent = (block: string): { matched: boolean; value?: unknown } => {
      const data = extractSseData(block);
      if (data === null) return { matched: false };
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return { matched: false };
      }
      return this.handleIncomingMessage(parsed, id, method);
    };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = typeof value === 'string' ? value : decoder.decode(value, { stream: true });
        total += chunk.length;
        if (total > MAX_HTTP_BODY_CHARS) {
          throw new McpError('PROTOCOL_ERROR', 'MCP HTTP 流式响应过大');
        }
        buffer += chunk;
        const { events, rest } = splitSseEvents(buffer);
        buffer = rest;
        for (const event of events) {
          const outcome = processEvent(event);
          if (outcome.matched) return outcome.value;
        }
      }
      if (buffer.trim().length > 0) {
        const outcome = processEvent(buffer);
        if (outcome.matched) return outcome.value;
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // 忽略取消读取异常
      }
    }
    throw new McpError('PROTOCOL_ERROR', `MCP HTTP 流未返回 ${method} 的响应`);
  }

  private async request(method: string, params: unknown, options?: McpRequestOptions): Promise<unknown> {
    if (this.closed) throw new McpError('NOT_CONNECTED', 'MCP 服务器未连接');
    const external = options?.signal;
    if (external?.aborted) throw new McpError('ABORTED', 'MCP 请求已取消');
    const timeoutMs = resolveTimeout(options, this.options.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS);
    const controller = new AbortController();
    this.activeControllers.add(controller);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = (): void => controller.abort();
    if (external) external.addEventListener('abort', onAbort, { once: true });
    const id = this.nextId;
    this.nextId += 1;
    try {
      const response = await this.fetchFn(this.options.url, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        signal: controller.signal,
      });
      this.captureSession(response);
      if (!response.ok) {
        const detail = await this.readErrorBody(response);
        throw new McpError(
          'TRANSPORT_ERROR',
          `MCP HTTP 服务器返回 ${response.status}${detail ? `：${detail}` : ''}`,
        );
      }
      if (response.status === 202 || response.status === 204) {
        throw new McpError('PROTOCOL_ERROR', `MCP HTTP 服务器未返回 ${method} 的结果`);
      }
      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
      if (contentType.includes('text/event-stream') && response.body) {
        return await this.readSseForId(response, id, method);
      }
      const text = await response.text();
      if (text.length > MAX_HTTP_BODY_CHARS) {
        throw new McpError('PROTOCOL_ERROR', 'MCP HTTP 响应过大');
      }
      if (text.trim().length === 0) {
        throw new McpError('PROTOCOL_ERROR', `MCP HTTP 响应为空（${method}）`);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new McpError('PROTOCOL_ERROR', `MCP HTTP 响应不是合法 JSON（${method}）`);
      }
      return extractResponse(parsed, id, method);
    } catch (error) {
      if (error instanceof McpError) {
        if (external?.aborted && error.code !== 'ABORTED') {
          throw new McpError('ABORTED', 'MCP 请求已取消');
        }
        throw error;
      }
      if (external?.aborted) throw new McpError('ABORTED', 'MCP 请求已取消');
      if (timedOut) {
        throw new McpError('TIMEOUT', `MCP HTTP 请求超时（${method}，${timeoutMs}ms）`, {
          method,
          timeoutMs,
        });
      }
      throw new McpError('TRANSPORT_ERROR', `无法连接 MCP 服务器：${errorMessage(error)}`);
    } finally {
      clearTimeout(timer);
      this.activeControllers.delete(controller);
      if (external) external.removeEventListener('abort', onAbort);
    }
  }

  private async notify(method: string, params: unknown, options?: McpRequestOptions): Promise<void> {
    if (this.closed) throw new McpError('NOT_CONNECTED', 'MCP 服务器未连接');
    const external = options?.signal;
    if (external?.aborted) throw new McpError('ABORTED', 'MCP 请求已取消');
    const timeoutMs = resolveTimeout(options, this.options.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS);
    const controller = new AbortController();
    this.activeControllers.add(controller);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = (): void => controller.abort();
    if (external) external.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await this.fetchFn(this.options.url, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({ jsonrpc: '2.0', method, params }),
        signal: controller.signal,
      });
      this.captureSession(response);
      if (!response.ok) {
        const detail = await this.readErrorBody(response);
        throw new McpError(
          'TRANSPORT_ERROR',
          `MCP HTTP 通知失败（${response.status}）${detail ? `：${detail}` : ''}`,
        );
      }
      await response.body?.cancel().catch(() => undefined);
    } catch (error) {
      if (error instanceof McpError) throw error;
      if (external?.aborted) throw new McpError('ABORTED', 'MCP 请求已取消');
      if (timedOut) throw new McpError('TIMEOUT', `MCP HTTP 请求超时（${method}，${timeoutMs}ms）`);
      throw new McpError('TRANSPORT_ERROR', `无法连接 MCP 服务器：${errorMessage(error)}`);
    } finally {
      clearTimeout(timer);
      this.activeControllers.delete(controller);
      if (external) external.removeEventListener('abort', onAbort);
    }
  }

  async connect(options?: McpRequestOptions): Promise<McpInitializeResult> {
    if (this.initializeResult) {
      throw new McpError('CONNECT_FAILED', 'MCP 客户端已连接');
    }
    this.closed = false;
    const timeoutMs = resolveTimeout(
      options,
      this.options.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS,
    );
    const raw = await this.request(
      'initialize',
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: this.options.clientInfo ?? { name: 'sylvie-deskbuddy', version: '0.1.0' },
      },
      { ...(options ?? {}), timeoutMs },
    );
    const result = parseInitializeResult(raw);
    this.initializeResult = result;
    this.protocolVersion = result.protocolVersion;
    await this.notify('notifications/initialized', {}, { ...(options ?? {}), timeoutMs });
    return result;
  }

  async listTools(options?: McpRequestOptions): Promise<McpRemoteTool[]> {
    const all: McpRemoteTool[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const raw = await this.request('tools/list', cursor ? { cursor } : {}, options);
      for (const tool of parseToolList(raw)) {
        if (seen.has(tool.name)) continue;
        seen.add(tool.name);
        all.push(tool);
      }
      cursor = readNextCursor(raw);
      if (!cursor) break;
    }
    return all;
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    options?: McpRequestOptions,
  ): Promise<McpCallToolResult> {
    const raw = await this.request(
      'tools/call',
      { name, arguments: isRecord(args) ? args : {} },
      {
        timeoutMs: resolveTimeout(options, MCP_DEFAULT_TOOL_TIMEOUT_MS),
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
    return parseCallToolResult(raw, name);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const controller of this.activeControllers) {
      try {
        controller.abort();
      } catch {
        // 忽略取消异常
      }
    }
    this.activeControllers.clear();
    const sessionId = this.sessionId;
    if (sessionId) {
      const headers = this.buildHeaders();
      void this.fetchFn(this.options.url, { method: 'DELETE', headers })
        .then((response) => response.body?.cancel().catch(() => undefined))
        .catch(() => undefined);
    }
    for (const handler of [...this.closeHandlers]) {
      try {
        handler('MCP HTTP 连接已关闭');
      } catch {
        // 忽略关闭回调异常
      }
    }
  }
}
