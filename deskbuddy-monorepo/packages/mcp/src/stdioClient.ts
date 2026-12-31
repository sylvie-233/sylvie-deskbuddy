import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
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
  MCP_STDERR_TAIL_CHARS,
  McpError,
} from './types';

export interface StdioMcpClientOptions {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  timeoutMs?: number;
  /** 测试注入平台标识 */
  platform?: NodeJS.Platform;
  /** 测试注入 clientInfo */
  clientInfo?: { name: string; version: string };
}

interface PendingRequest {
  method: string;
  resolve: (value: unknown) => void;
  reject: (reason: McpError) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanup: () => void;
}

const MAX_BUFFER_CHARS = 10_000_000;

function isBareCommand(command: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(command) && !/\.(exe|cmd|bat|com)$/i.test(command);
}

function isEnoent(error: unknown): boolean {
  return isRecord(error) && error.code === 'ENOENT';
}

/**
 * 判断 Windows 下的裸命令是否通过 .cmd/.bat 垫片提供（如 npx、pnpm、uvx）：
 * 这类命令无法在不经过 shell 的情况下 spawn，需要回退到 shell 模式。
 * 找不到该命令时返回 false，避免把不存在的命令交给 cmd.exe 误执行。
 */
function hasWindowsShim(command: string, envPath: string | undefined): boolean {
  const pathValue = envPath ?? '';
  const extensions = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => ext.length > 0);
  for (const dir of pathValue.split(delimiter)) {
    const trimmed = dir.trim().replace(/^"|"$/g, '');
    if (trimmed.length === 0) continue;
    for (const ext of extensions) {
      if (!existsSync(join(trimmed, `${command}${ext}`))) continue;
      return ext === '.cmd' || ext === '.bat';
    }
  }
  return false;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 基于 stdin/stdout 换行分隔 JSON-RPC 2.0 的 MCP stdio 客户端。
 * - 启动子进程（不经过 shell；Windows 下裸命令如 npx 启动失败时回退到 shell 以便解析 .cmd）；
 * - 支持 initialize / tools/list（分页）/ tools/call、server 通知与 ping；
 * - 请求超时、AbortSignal 取消、进程异常退出时拒绝所有挂起请求；
 * - 持续排空 stderr（避免管道阻塞），仅保留尾部用于诊断。
 */
export class StdioMcpClient implements McpClient {
  private readonly options: StdioMcpClientOptions;
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly notificationHandlers = new Set<(notification: McpNotification) => void>();
  private readonly closeHandlers = new Set<(reason: string) => void>();
  private buffer = '';
  private stderrTail = '';
  private closed = false;
  private initializeResult: McpInitializeResult | null = null;

  constructor(options: StdioMcpClientOptions) {
    this.options = options;
  }

  get isConnected(): boolean {
    const child = this.child;
    return !this.closed && child !== null && child.exitCode === null && !child.killed;
  }

  get initialize(): McpInitializeResult | null {
    return this.initializeResult;
  }

  /** 最近一次连接后 stderr 尾部（仅用于诊断/测试） */
  getStderrTail(): string {
    return this.stderrTail;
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

  private spawnAttempt(shell: boolean): Promise<ChildProcessWithoutNullStreams> {
    return new Promise((resolvePromise, rejectPromise) => {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn(this.options.command, [...(this.options.args ?? [])], {
          cwd: this.options.cwd,
          env: { ...process.env, ...(this.options.env ?? {}) },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          shell,
        });
      } catch (error) {
        rejectPromise(error);
        return;
      }
      const onSpawn = (): void => {
        child.off('error', onError);
        resolvePromise(child);
      };
      const onError = (error: Error): void => {
        child.off('spawn', onSpawn);
        rejectPromise(error);
      };
      child.once('spawn', onSpawn);
      child.once('error', onError);
    });
  }

  private async startChild(): Promise<ChildProcessWithoutNullStreams> {
    const platform = this.options.platform ?? process.platform;
    try {
      return await this.spawnAttempt(false);
    } catch (error) {
      if (
        platform === 'win32' &&
        isBareCommand(this.options.command) &&
        isEnoent(error) &&
        hasWindowsShim(this.options.command, process.env.PATH)
      ) {
        try {
          return await this.spawnAttempt(true);
        } catch (retryError) {
          throw new McpError(
            'CONNECT_FAILED',
            `无法启动 MCP 服务器进程（${this.options.command}）：${errorMessage(retryError)}`,
          );
        }
      }
      throw new McpError(
        'CONNECT_FAILED',
        `无法启动 MCP 服务器进程（${this.options.command}）：${errorMessage(error)}`,
      );
    }
  }

  private attachChild(child: ChildProcessWithoutNullStreams): void {
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.handleData(chunk);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      this.stderrTail = `${this.stderrTail}${chunk}`.slice(-MCP_STDERR_TAIL_CHARS);
    });
    child.stdin.on('error', () => undefined);
    child.on('error', (error: Error) => {
      this.handleExit(`MCP 服务器进程错误：${error.message}`);
    });
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      this.handleExit(
        `MCP 服务器进程已退出（code=${code === null ? 'null' : String(code)}${signal ? `，signal=${signal}` : ''}）`,
      );
    });
  }

  async connect(options?: McpRequestOptions): Promise<McpInitializeResult> {
    if (this.child) {
      throw new McpError('CONNECT_FAILED', 'MCP 客户端已连接');
    }
    this.closed = false;
    const child = await this.startChild();
    this.child = child;
    this.attachChild(child);
    const timeoutMs = resolveTimeout(
      options,
      this.options.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS,
    );
    try {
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
      this.notify('notifications/initialized', {});
      return result;
    } catch (error) {
      this.close();
      throw error;
    }
  }

  private sendRaw(payload: unknown): void {
    const child = this.child;
    if (this.closed || !child || !child.stdin.writable) {
      throw new McpError('NOT_CONNECTED', 'MCP 服务器未连接');
    }
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch (error) {
      throw new McpError('TRANSPORT_ERROR', `写入 MCP 服务器失败：${errorMessage(error)}`);
    }
  }

  private safeSend(payload: unknown): void {
    try {
      this.sendRaw(payload);
    } catch {
      // 回复服务器请求失败不影响后续退出清理
    }
  }

  private notify(method: string, params?: unknown): void {
    this.sendRaw({
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    });
  }

  private request(method: string, params: unknown, options?: McpRequestOptions): Promise<unknown> {
    if (this.closed || !this.child) {
      return Promise.reject(new McpError('NOT_CONNECTED', 'MCP 服务器未连接'));
    }
    const signal = options?.signal;
    if (signal?.aborted) {
      return Promise.reject(new McpError('ABORTED', 'MCP 请求已取消'));
    }
    const id = this.nextId;
    this.nextId += 1;
    const timeoutMs = resolveTimeout(options);
    return new Promise<unknown>((resolvePromise, rejectPromise) => {
      const onAbort = (): void => {
        this.settleReject(id, new McpError('ABORTED', 'MCP 请求已取消'));
      };
      const timer = setTimeout(() => {
        this.settleReject(
          id,
          new McpError('TIMEOUT', `MCP 请求超时（${method}，${timeoutMs}ms）`, { method, timeoutMs }),
        );
      }, timeoutMs);
      const cleanup = (): void => {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      this.pending.set(id, { method, resolve: resolvePromise, reject: rejectPromise, timer, cleanup });
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      try {
        this.sendRaw({ jsonrpc: '2.0', id, method, params });
      } catch (error) {
        this.settleReject(
          id,
          error instanceof McpError
            ? error
            : new McpError('TRANSPORT_ERROR', `发送 MCP 请求失败：${errorMessage(error)}`),
        );
      }
    });
  }

  private settleReject(id: number, error: McpError): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    pending.cleanup();
    pending.reject(error);
  }

  private rejectAllPending(reason: string, code: McpError['code']): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const pending of entries) {
      pending.cleanup();
      pending.reject(new McpError(code, reason, { method: pending.method }));
    }
  }

  private handleData(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_BUFFER_CHARS) {
      this.buffer = '';
      this.handleExit('MCP 服务器输出超过大小限制');
      this.close();
      return;
    }
    let index = this.buffer.indexOf('\n');
    while (index >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '');
      this.buffer = this.buffer.slice(index + 1);
      if (line.trim().length > 0) this.handleLine(line);
      index = this.buffer.indexOf('\n');
    }
  }

  private handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // 忽略无法解析的输出行（部分服务器会向 stdout 打日志）
      return;
    }
    this.handleMessage(parsed);
  }

  private handleMessage(message: unknown): void {
    if (Array.isArray(message)) {
      for (const item of message) this.handleMessage(item);
      return;
    }
    if (!isRecord(message)) return;

    if (typeof message.method === 'string') {
      const hasRequestId =
        message.id !== undefined &&
        message.id !== null &&
        (typeof message.id === 'number' || typeof message.id === 'string');
      if (hasRequestId) {
        this.respondToServerRequest(message.id as number | string, message.method);
      } else {
        const notification: McpNotification = { method: message.method };
        if (message.params !== undefined) notification.params = message.params;
        for (const handler of this.notificationHandlers) {
          try {
            handler(notification);
          } catch {
            // 通知处理器异常不影响消息循环
          }
        }
      }
      return;
    }

    if (isJsonRpcResponse(message)) {
      const id = typeof message.id === 'number' ? message.id : Number(message.id);
      if (!Number.isFinite(id)) return;
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      pending.cleanup();
      if (message.error !== undefined) {
        pending.reject(rpcErrorFrom(message.error, pending.method));
      } else {
        pending.resolve(message.result);
      }
    }
  }

  private respondToServerRequest(id: number | string, method: string): void {
    if (method === 'ping') {
      this.safeSend({ jsonrpc: '2.0', id, result: {} });
      return;
    }
    if (method === 'roots/list') {
      this.safeSend({ jsonrpc: '2.0', id, result: { roots: [] } });
      return;
    }
    this.safeSend({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `客户端不支持 ${method}` },
    });
  }

  private handleExit(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.child = null;
    const tail = this.stderrTail.replace(/\s+/g, ' ').trim().slice(-300);
    const message = tail.length > 0 ? `${reason}：${tail}` : reason;
    this.rejectAllPending(message, 'PROCESS_EXITED');
    for (const handler of [...this.closeHandlers]) {
      try {
        handler(message);
      } catch {
        // 忽略关闭回调异常
      }
    }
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
    if (this.closed && !this.child) return;
    this.closed = true;
    const child = this.child;
    this.child = null;
    this.rejectAllPending('MCP 连接已关闭', 'CLOSED');
    if (child && child.exitCode === null && !child.killed) {
      try {
        child.stdin.end();
      } catch {
        // 忽略关闭 stdin 异常
      }
      try {
        child.kill();
      } catch {
        // 忽略终止进程异常
      }
    }
  }

}
