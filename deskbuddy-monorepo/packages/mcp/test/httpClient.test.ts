import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { HttpMcpClient } from '../src/httpClient';

interface RecordedRequest {
  method: string;
  headers: IncomingMessage['headers'];
  body: Record<string, unknown> | null;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rejectPromise);
  });
}

function jsonResponse(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const servers: Server[] = [];

async function startFakeServer(): Promise<{
  url: string;
  requests: RecordedRequest[];
  deleted: () => boolean;
}> {
  const requests: RecordedRequest[] = [];
  let deleteSeen = false;
  const server = createServer((req, res) => {
    void (async () => {
      if (req.method === 'DELETE') {
        deleteSeen = true;
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405);
        res.end();
        return;
      }
      const raw = await readBody(req);
      let message: Record<string, unknown> | null = null;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          message = parsed as Record<string, unknown>;
        }
      } catch {
        message = null;
      }
      requests.push({ method: req.method, headers: req.headers, body: message });
      if (!message) {
        res.writeHead(400);
        res.end('bad json');
        return;
      }
      if (!('id' in message) && typeof message.method === 'string') {
        res.writeHead(202);
        res.end();
        return;
      }
      const id = message.id;
      if (message.method === 'initialize') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Mcp-Session-Id': 'session-1',
        });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: '2025-03-26',
              serverInfo: { name: 'Fake HTTP', version: '0.1.0' },
              capabilities: { tools: {} },
            },
          }),
        );
        return;
      }
      if (message.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: '2.0',
            method: 'notifications/tools/list_changed',
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: {
              tools: [{ name: 'echo', description: '回显', inputSchema: { type: 'object' } }],
            },
          })}\n\n`,
        );
        res.end();
        return;
      }
      if (message.method === 'tools/call') {
        const params = (message.params ?? {}) as Record<string, unknown>;
        const name = typeof params.name === 'string' ? params.name : '';
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        if (name === 'echo') {
          jsonResponse(res, 200, {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: `http:${String(args.text ?? '')}` }] },
          });
          return;
        }
        if (name === 'sse_error') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.end(
            `data: ${JSON.stringify({
              jsonrpc: '2.0',
              id,
              result: { isError: true, content: [{ type: 'text', text: 'sse-boom' }] },
            })}\n\n`,
          );
          return;
        }
        if (name === 'http_500') {
          res.writeHead(500, { 'Content-Type': 'text/plain' });
          res.end('server exploded');
          return;
        }
        if (name === 'rpc_error') {
          jsonResponse(res, 200, {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: '未知工具' },
          });
          return;
        }
        if (name === 'hang') {
          // 故意不响应，直到客户端超时取消连接
          req.on('close', () => undefined);
          return;
        }
      }
      jsonResponse(res, 404, { error: 'not found' });
    })();
  });
  servers.push(server);
  await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
  const address = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${address.port}/mcp`, requests, deleted: () => deleteSeen };
}

const clients: HttpMcpClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  }
});

describe('HttpMcpClient', () => {
  it('完成 initialize、带会话头发送后续请求、解析 SSE 工具列表并调用工具', async () => {
    const fake = await startFakeServer();
    const client = new HttpMcpClient({
      url: fake.url,
      headers: { Authorization: 'Bearer test' },
    });
    clients.push(client);
    const notifications: string[] = [];
    client.onNotification((notification) => notifications.push(notification.method));

    const init = await client.connect();
    expect(init.protocolVersion).toBe('2025-03-26');
    expect(init.serverInfo).toEqual({ name: 'Fake HTTP', version: '0.1.0' });
    expect(client.isConnected).toBe(true);

    const tools = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['echo']);
    expect(notifications).toContain('notifications/tools/list_changed');

    const echo = await client.callTool('echo', { text: '你好' });
    expect(echo.text).toBe('http:你好');

    const sseError = await client.callTool('sse_error', {});
    expect(sseError.isError).toBe(true);
    expect(sseError.text).toBe('sse-boom');

    const listRequests = fake.requests.filter((item) => item.body?.method === 'tools/list');
    expect(listRequests.length).toBe(1);
    expect(listRequests[0]?.headers['mcp-session-id']).toBe('session-1');
    expect(listRequests[0]?.headers['mcp-protocol-version']).toBe('2025-03-26');
    expect(listRequests[0]?.headers.authorization).toBe('Bearer test');

    client.close();
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 80));
    expect(fake.deleted()).toBe(true);
  });

  it('HTTP 错误状态与 RPC 错误分别映射', async () => {
    const fake = await startFakeServer();
    const client = new HttpMcpClient({ url: fake.url });
    clients.push(client);
    await client.connect();
    await expect(client.callTool('http_500', {})).rejects.toMatchObject({
      code: 'TRANSPORT_ERROR',
      message: expect.stringContaining('500'),
    });
    await expect(client.callTool('rpc_error', {})).rejects.toMatchObject({
      code: 'RPC_ERROR',
      message: '未知工具',
    });
  });

  it('请求超时返回 TIMEOUT，取消返回 ABORTED', async () => {
    const fake = await startFakeServer();
    const client = new HttpMcpClient({ url: fake.url });
    clients.push(client);
    await client.connect();
    await expect(client.callTool('hang', {}, { timeoutMs: 150 })).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);
    await expect(
      client.callTool('hang', {}, { timeoutMs: 5000, signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'ABORTED' });
    const echo = await client.callTool('echo', { text: 'ok' });
    expect(echo.text).toBe('http:ok');
  });

  it('无法连接时返回 TRANSPORT_ERROR', async () => {
    const client = new HttpMcpClient({ url: 'http://127.0.0.1:1/mcp', timeoutMs: 1000 });
    clients.push(client);
    await expect(client.connect()).rejects.toMatchObject({ code: 'TRANSPORT_ERROR' });
  });
});
