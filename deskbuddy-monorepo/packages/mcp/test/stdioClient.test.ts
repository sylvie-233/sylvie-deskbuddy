import { afterEach, describe, expect, it } from 'vitest';
import { StdioMcpClient } from '../src/stdioClient';
import { McpError } from '../src/types';
import type { McpNotification } from '../src/types';

const FAKE_SERVER_SCRIPT = String.raw`
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, terminal: false });
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }
let hasToken = false;
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', serverInfo: { name: 'Fake MCP', version: '1.2.3' }, capabilities: { tools: { listChanged: true } } } });
  } else if (msg.method === 'notifications/initialized') {
    if (msg.params && msg.params.hasToken) hasToken = true;
    send({ jsonrpc: '2.0', id: 9001, method: 'ping' });
    send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
  } else if (msg.id === 9001 && !msg.method) {
    if (msg.result && typeof msg.result === 'object') hasToken = true;
  } else if (msg.method === 'tools/list') {
    const cursor = msg.params && msg.params.cursor;
    if (!cursor) {
      send({ jsonrpc: '2.0', id: msg.id, result: {
        tools: [
          { name: 'echo', description: '回显文本', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
          { name: 'fail', inputSchema: { type: 'object' } },
          { name: 'bad_tool' }
        ],
        nextCursor: 'page-2'
      } });
    } else {
      send({ jsonrpc: '2.0', id: msg.id, result: {
        tools: [
          { name: 'structured', description: '结构化结果', inputSchema: { type: 'object' } },
          { name: 'rich', description: '', inputSchema: { type: 'object' } },
          { name: 'rpc_error', description: '', inputSchema: { type: 'object' } },
          { name: 'hang', description: '', inputSchema: { type: 'object' } },
          { name: 'crash', description: '', inputSchema: { type: 'object' } }
        ]
      } });
    }
  } else if (msg.method === 'tools/call') {
    const name = msg.params.name;
    const args = msg.params.arguments || {};
    if (name === 'echo') {
      process.stdout.write('non-json log line\n');
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'echo:' + String(args.text || '') + ':pong=' + String(hasToken) }] } });
    } else if (name === 'fail') {
      send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: 'boom' }] } });
    } else if (name === 'structured') {
      send({ jsonrpc: '2.0', id: msg.id, result: { structuredContent: { ok: true, n: 2 } } });
    } else if (name === 'rich') {
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [
        { type: 'image', mimeType: 'image/png', data: 'AAAA' },
        { type: 'resource', resource: { uri: 'file:///a.txt', text: 'res-text' } },
        { type: 'resource_link', name: '链接', uri: 'https://example.com' }
      ] } });
    } else if (name === 'rpc_error') {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: '参数不合法' } });
    } else if (name === 'crash') {
      process.stderr.write('fatal: crashed on purpose\n');
      process.exit(3);
    }
  }
});
`;

function createClient(overrides: { args?: string[]; timeoutMs?: number; env?: Record<string, string> } = {}): StdioMcpClient {
  return new StdioMcpClient({
    command: process.execPath,
    args: ['-e', FAKE_SERVER_SCRIPT, ...(overrides.args ?? [])],
    ...(overrides.env ? { env: overrides.env } : {}),
    ...(overrides.timeoutMs ? { timeoutMs: overrides.timeoutMs } : {}),
  });
}

const clients: StdioMcpClient[] = [];

function track(client: StdioMcpClient): StdioMcpClient {
  clients.push(client);
  return client;
}

afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolvePromise();
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        rejectPromise(new Error('waitFor timeout'));
      }
    }, 10);
  });
}

describe('StdioMcpClient', () => {
  it('完成 initialize、接收通知与 ping 回复，并分页列出工具', async () => {
    const client = track(createClient());
    const notifications: McpNotification[] = [];
    client.onNotification((notification) => notifications.push(notification));
    const init = await client.connect();
    expect(init.protocolVersion).toBe('2025-03-26');
    expect(init.serverInfo).toEqual({ name: 'Fake MCP', version: '1.2.3' });
    expect(client.isConnected).toBe(true);
    await waitFor(() => notifications.some((item) => item.method === 'notifications/tools/list_changed'));

    const tools = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      'echo',
      'fail',
      'bad_tool',
      'structured',
      'rich',
      'rpc_error',
      'hang',
      'crash',
    ]);
    expect(tools.find((tool) => tool.name === 'echo')?.description).toBe('回显文本');
    expect(tools.find((tool) => tool.name === 'fail')?.description).toBe('');
  });

  it('调用工具并归一化文本/错误/结构化/富媒体结果', async () => {
    const client = track(createClient({ env: { FAKE_TOKEN: 'x' } }));
    const notifications: McpNotification[] = [];
    client.onNotification((notification) => notifications.push(notification));
    await client.connect();
    await waitFor(() => notifications.some((item) => item.method === 'notifications/tools/list_changed'));
    const echo = await client.callTool('echo', { text: '你好' });
    expect(echo.text).toBe('echo:你好:pong=true');
    expect(echo.isError).toBe(false);

    const fail = await client.callTool('fail', {});
    expect(fail.isError).toBe(true);
    expect(fail.text).toBe('boom');

    const structured = await client.callTool('structured', {});
    expect(structured.text).toBe('{"ok":true,"n":2}');
    expect(structured.structuredContent).toEqual({ ok: true, n: 2 });

    const rich = await client.callTool('rich', {});
    expect(rich.text).toBe('[图片：image/png]\nres-text\n[资源链接：链接 https://example.com]');
  });

  it('RPC 错误映射为 RPC_ERROR', async () => {
    const client = track(createClient());
    await client.connect();
    await expect(client.callTool('rpc_error', {})).rejects.toMatchObject({
      name: 'McpError',
      code: 'RPC_ERROR',
      message: '参数不合法',
    });
  });

  it('请求超时后仍可继续使用', async () => {
    const client = track(createClient());
    await client.connect();
    await expect(client.callTool('hang', {}, { timeoutMs: 200 })).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
    const echo = await client.callTool('echo', { text: 'again' });
    expect(echo.text).toContain('echo:again');
  });

  it('通过 AbortSignal 取消请求', async () => {
    const client = track(createClient());
    await client.connect();
    const controller = new AbortController();
    const pending = client.callTool('hang', {}, { signal: controller.signal, timeoutMs: 5000 });
    setTimeout(() => controller.abort(), 30);
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('进程异常退出时拒绝挂起请求并触发 onClose', async () => {
    const client = track(createClient());
    await client.connect();
    let closeReason = '';
    client.onClose((reason) => {
      closeReason = reason;
    });
    await expect(client.callTool('crash', {}, { timeoutMs: 5000 })).rejects.toMatchObject({
      code: 'PROCESS_EXITED',
    });
    expect(client.isConnected).toBe(false);
    expect(closeReason).toContain('code=3');
    expect(closeReason).toContain('crashed on purpose');
  });

  it('命令不存在时 connect 抛出 CONNECT_FAILED', async () => {
    const client = track(
      new StdioMcpClient({ command: 'definitely-not-a-real-mcp-binary-xyz', timeoutMs: 2000 }),
    );
    await expect(client.connect()).rejects.toMatchObject({ code: 'CONNECT_FAILED' });
    expect(client.isConnected).toBe(false);
  });

  it('close 终止子进程并拒绝挂起请求', async () => {
    const client = track(createClient());
    await client.connect();
    const pending = client.callTool('hang', {}, { timeoutMs: 5000 });
    client.close();
    await expect(pending).rejects.toMatchObject({ code: 'CLOSED' });
    expect(client.isConnected).toBe(false);
    await expect(client.listTools()).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });

  it('未连接时调用返回 NOT_CONNECTED', async () => {
    const client = track(createClient());
    await expect(client.listTools()).rejects.toBeInstanceOf(McpError);
    await expect(client.listTools()).rejects.toMatchObject({ code: 'NOT_CONNECTED' });
  });
});
