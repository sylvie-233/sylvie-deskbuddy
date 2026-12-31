import { describe, expect, it } from 'vitest';
import { PluginRegistry } from '@deskbuddy/agent-host';
import { createDefaultAppSettings, toPublicSettings } from '@deskbuddy/core';
import { McpError } from '@deskbuddy/mcp';
import type {
  McpCallToolResult,
  McpClient,
  McpInitializeResult,
  McpNotification,
  McpRemoteTool,
  McpRequestOptions,
} from '@deskbuddy/mcp';
import type {
  AppSettings,
  McpServerConfig,
  PluginContext,
  PluginResult,
} from '@deskbuddy/types';
import { McpService } from '../src/main/mcp';
import type { McpStore } from '../src/main/mcp';

function cloneConfig(config: McpServerConfig): McpServerConfig {
  return {
    ...config,
    ...(config.args ? { args: [...config.args] } : {}),
    ...(config.env ? { env: { ...config.env } } : {}),
    ...(config.headers ? { headers: { ...config.headers } } : {}),
  };
}

class MemoryMcpStore implements McpStore {
  servers: McpServerConfig[] = [];
  reads = 0;
  writes = 0;

  async readMcpServers(): Promise<McpServerConfig[]> {
    this.reads += 1;
    return this.servers.map(cloneConfig);
  }

  async writeMcpServers(servers: McpServerConfig[]): Promise<void> {
    this.writes += 1;
    this.servers = servers.map(cloneConfig);
  }
}

class FakeMcpClient implements McpClient {
  readonly serverId: string;
  connected = false;
  closed = false;
  connectCalls = 0;
  listCalls = 0;
  callCalls: { name: string; args: Record<string, unknown> }[] = [];
  remoteTools: McpRemoteTool[] = [
    {
      name: 'list_projects',
      description: '列出云效项目',
      inputSchema: { type: 'object', properties: { keyword: { type: 'string' } } },
    },
    {
      name: 'echo',
      description: '回显文本',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
    },
  ];
  failConnect: Error | null = null;
  failList: Error | null = null;
  callImpl: ((name: string, args: Record<string, unknown>) => Promise<McpCallToolResult>) | null =
    null;
  private notificationHandlers = new Set<(notification: McpNotification) => void>();
  private closeHandlers = new Set<(reason: string) => void>();

  constructor(serverId: string) {
    this.serverId = serverId;
  }

  get isConnected(): boolean {
    return this.connected;
  }

  async connect(_options?: McpRequestOptions): Promise<McpInitializeResult> {
    this.connectCalls += 1;
    if (this.failConnect) throw this.failConnect;
    this.connected = true;
    return {
      protocolVersion: '2024-11-05',
      serverInfo: { name: `fake-${this.serverId}`, version: '0.1.0' },
      capabilities: { tools: {} },
    };
  }

  async listTools(_options?: McpRequestOptions): Promise<McpRemoteTool[]> {
    this.listCalls += 1;
    if (this.failList) throw this.failList;
    return this.remoteTools.map((tool) => ({ ...tool }));
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    _options?: McpRequestOptions,
  ): Promise<McpCallToolResult> {
    this.callCalls.push({ name, args: { ...args } });
    if (this.callImpl) return this.callImpl(name, args);
    return {
      text: `${this.serverId}:${name}:${JSON.stringify(args)}`,
      isError: false,
      content: [],
      raw: {},
    };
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

  close(): void {
    this.closed = true;
    this.connected = false;
  }

  emitNotification(method: string, params?: unknown): void {
    for (const handler of [...this.notificationHandlers]) {
      handler(params === undefined ? { method } : { method, params });
    }
  }

  emitClose(reason: string): void {
    this.connected = false;
    for (const handler of [...this.closeHandlers]) handler(reason);
  }
}

function stdioConfig(overrides: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    id: 'yunxiao',
    name: '阿里云云效',
    description: '云效 DevOps',
    enabled: true,
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'alibabacloud-devops-mcp-server'],
    env: { YUNXIAO_ACCESS_TOKEN: 'local-token' },
    autoApprove: false,
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

function setup(options: { initial?: McpServerConfig[]; pluginEnabled?: boolean } = {}) {
  const store = new MemoryMcpStore();
  store.servers = (options.initial ?? []).map(cloneConfig);
  const registry = new PluginRegistry();
  const clients: FakeMcpClient[] = [];
  const changes: number[] = [];
  const service = new McpService({
    store,
    registry,
    isPluginEnabled: () => options.pluginEnabled !== false,
    now: () => 1_000,
    createClient: (config) => {
      const client = new FakeMcpClient(config.id);
      clients.push(client);
      return client;
    },
  });
  service.setHandlers({
    onChange: (views) => {
      changes.push(views.length);
    },
  });
  return { store, registry, clients, service, changes };
}

function toolContext(overrides: Partial<AppSettings> = {}, signal?: AbortSignal): PluginContext {
  const settings = toPublicSettings({
    ...createDefaultAppSettings(),
    ...overrides,
  }) as AppSettings;
  return {
    pluginId: 'mcp-yunxiao',
    pluginSettings: {},
    appSettings: settings,
    authorizedDirs: [],
    services: {},
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    ...(signal ? { signal } : {}),
  } as unknown as PluginContext;
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 60; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('等待条件超时');
}

async function executeTool(
  registry: PluginRegistry,
  toolName: string,
  args: unknown,
  context: PluginContext,
  pluginId = 'mcp-yunxiao',
): Promise<PluginResult> {
  const binding = registry.resolveTool(pluginId, toolName);
  if (!binding) throw new Error(`工具未注册：${toolName}`);
  return binding.plugin.execute(toolName, args, context);
}

describe('McpService', () => {
  it('init 载入配置、过滤非法条目并连接启用服务器注册动态插件', async () => {
    const { store, registry, service, clients } = setup({
      initial: [
        stdioConfig(),
        stdioConfig({ id: 'off', name: '已停用服务', enabled: false }),
        { id: 'bad', name: '非法配置', transport: 'stdio', enabled: true } as McpServerConfig,
        stdioConfig({ id: 'yunxiao', name: '重复 ID' }),
      ],
    });
    await service.init();
    await service.ready();

    expect(store.reads).toBe(1);
    const views = service.list();
    expect(views.map((view) => view.config.id)).toEqual(['yunxiao', 'off']);
    const yunxiao = views[0];
    expect(yunxiao?.status).toBe('connected');
    expect(yunxiao?.protocolVersion).toBe('2024-11-05');
    expect(yunxiao?.serverName).toBe('fake-yunxiao');
    expect(yunxiao?.serverVersion).toBe('0.1.0');
    expect(yunxiao?.tools.map((tool) => tool.name)).toEqual([
      'mcp__yunxiao__list_projects',
      'mcp__yunxiao__echo',
    ]);
    expect(views[1]?.status).toBe('disabled');
    expect(views[1]?.tools).toEqual([]);

    expect(clients).toHaveLength(1);
    expect(registry.get('mcp-yunxiao')).toBeDefined();
    expect(registry.get('mcp-off')).toBeUndefined();
    const binding = registry.findTool('mcp__yunxiao__list_projects');
    expect(binding?.pluginId).toBe('mcp-yunxiao');
    expect(binding?.tool.description).toBe('[MCP:阿里云云效] 列出云效项目');
    expect(binding?.tool.requiresConfirmation).toBe(true);
    expect(binding?.tool.confirmationTitle).toBe('调用 MCP 工具 · 阿里云云效');
    expect(binding?.tool.confirmationMessage).toContain('list_projects');
    expect(binding?.tool.parameters.type).toBe('object');
  });

  it('连接失败时记录错误状态且不抛出，也不注册插件', async () => {
    const store = new MemoryMcpStore();
    store.servers = [stdioConfig()];
    const registry = new PluginRegistry();
    const service = new McpService({
      store,
      registry,
      isPluginEnabled: () => true,
      createClient: () => {
        const client = new FakeMcpClient('yunxiao');
        client.failConnect = new McpError('PROCESS_EXITED', '进程异常退出（code=1）');
        return client;
      },
    });
    await service.init();
    await service.ready();
    const view = service.list()[0];
    expect(view?.status).toBe('error');
    expect(view?.error).toContain('进程异常退出');
    expect(view?.tools).toEqual([]);
    expect(registry.get('mcp-yunxiao')).toBeUndefined();
  });

  it('create 校验输入、生成 ID、持久化并注册插件', async () => {
    const { store, registry, service, clients } = setup();
    await service.init();
    await expect(
      service.create({ name: '', transport: 'stdio', command: 'npx' }),
    ).rejects.toThrow(/name/);
    await expect(service.create({ name: '缺命令', transport: 'stdio' })).rejects.toThrow(/command/);

    const view = await service.create({
      name: '我的 服务',
      transport: 'stdio',
      command: 'node',
      args: ['server.js'],
      env: { TOKEN: 'abc' },
    });
    expect(view.config.id).toBe('server');
    expect(view.status).toBe('connecting');
    await service.ready();

    const connected = service.list()[0];
    expect(connected?.status).toBe('connected');
    expect(connected?.tools.map((tool) => tool.name)).toEqual([
      'mcp__server__list_projects',
      'mcp__server__echo',
    ]);
    expect(store.servers).toHaveLength(1);
    expect(store.servers[0]?.env).toEqual({ TOKEN: 'abc' });
    expect(registry.get('mcp-server')).toBeDefined();
    expect(clients).toHaveLength(1);

    const second = await service.create({ name: '我的 服务', url: 'https://example.com/mcp', transport: 'http' });
    expect(second.config.id).toBe('server-2');
    await service.ready();
    expect(store.servers).toHaveLength(2);
    expect(service.list().map((item) => item.status)).toEqual(['connected', 'connected']);
  });

  it('最多添加 20 个 MCP 服务器', async () => {
    const initial: McpServerConfig[] = Array.from({ length: 20 }, (_, index) =>
      stdioConfig({ id: `s-${index}`, name: `服务 ${index}`, enabled: false }),
    );
    const { service } = setup({ initial });
    await service.init();
    await service.ready();
    await expect(
      service.create({ name: '超出上限', transport: 'stdio', command: 'node' }),
    ).rejects.toThrow(/最多只能添加 20 个 MCP 服务器/);
  });

  it('update 合并补丁、切换自动批准与启停并重新注册插件', async () => {
    const { store, registry, service, clients } = setup({ initial: [stdioConfig()] });
    await service.init();
    await service.ready();
    expect(registry.findTool('mcp__yunxiao__echo')?.tool.requiresConfirmation).toBe(true);

    const updated = await service.update('yunxiao', { autoApprove: true, name: '云效' });
    expect(updated?.config.name).toBe('云效');
    expect(updated?.status).toBe('connecting');
    await service.ready();
    expect(service.list()[0]?.status).toBe('connected');
    const binding = registry.findTool('mcp__yunxiao__echo');
    expect(binding?.tool.requiresConfirmation).toBe(false);
    expect(binding?.tool.confirmationMessage).toBeUndefined();
    expect(binding?.tool.description).toBe('[MCP:云效] 回显文本');
    expect(clients).toHaveLength(2);
    expect(clients[0]?.closed).toBe(true);
    expect(store.servers[0]?.autoApprove).toBe(true);
    expect(store.servers[0]?.name).toBe('云效');

    const disabled = await service.update('yunxiao', { enabled: false });
    expect(disabled?.status).toBe('disabled');
    expect(registry.get('mcp-yunxiao')).toBeUndefined();
    expect(store.servers[0]?.enabled).toBe(false);

    const reenabled = await service.update('yunxiao', { enabled: true });
    expect(reenabled?.status).toBe('connecting');
    await service.ready();
    expect(registry.get('mcp-yunxiao')).toBeDefined();
    expect(clients).toHaveLength(3);

    await expect(service.update('missing', { name: 'x' })).resolves.toBeNull();
    await expect(service.update('yunxiao', { timeoutMs: 10 })).rejects.toThrow(/timeoutMs/);
  });

  it('切换 transport 时丢弃旧连接字段并重连', async () => {
    const { store, registry, service } = setup({ initial: [stdioConfig()] });
    await service.init();
    await service.ready();

    const view = await service.update('yunxiao', {
      transport: 'http',
      url: 'https://mcp.example.com/http',
      headers: { Authorization: 'Bearer local' },
    });
    await service.ready();
    expect(view?.config.transport).toBe('http');
    expect(view?.config.url).toBe('https://mcp.example.com/http');
    expect(view?.config.command).toBeUndefined();
    expect(view?.config.env).toBeUndefined();
    expect(store.servers[0]?.transport).toBe('http');
    expect(store.servers[0]?.headers).toEqual({ Authorization: 'Bearer local' });
    expect(registry.get('mcp-yunxiao')).toBeDefined();
  });

  it('remove 注销插件并持久化，reconnect 重建连接', async () => {
    const { store, registry, service, clients } = setup({ initial: [stdioConfig()] });
    await service.init();
    await service.ready();
    const first = clients[0];
    expect(first).toBeDefined();

    first?.emitClose('进程退出（code=3）');
    await waitFor(() => service.list()[0]?.status === 'error');
    expect(service.list()[0]?.error).toContain('连接已断开');
    expect(registry.get('mcp-yunxiao')).toBeUndefined();

    const reconnecting = await service.reconnect('yunxiao');
    expect(reconnecting?.status).toBe('connecting');
    await service.ready();
    expect(service.list()[0]?.status).toBe('connected');
    expect(registry.get('mcp-yunxiao')).toBeDefined();
    expect(clients).toHaveLength(2);
    expect(clients[1]?.closed).toBe(false);

    await expect(service.reconnect('missing')).resolves.toBeNull();
    await expect(service.remove('yunxiao')).resolves.toBe(true);
    expect(service.list()).toEqual([]);
    expect(store.servers).toEqual([]);
    expect(registry.get('mcp-yunxiao')).toBeUndefined();
    await expect(service.remove('yunxiao')).resolves.toBe(false);
  });

  it('收到 tools/list_changed 通知后刷新工具并更新插件', async () => {
    const { registry, service, clients } = setup({ initial: [stdioConfig()] });
    await service.init();
    await service.ready();
    const client = clients[0];
    expect(client).toBeDefined();
    if (!client) return;

    client.remoteTools = [
      {
        name: 'get_work_item',
        description: '查询工作项',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
      },
    ];
    client.emitNotification('notifications/tools/list_changed');
    await waitFor(() => service.list()[0]?.tools.length === 1);

    expect(service.list()[0]?.tools).toEqual([
      { name: 'mcp__yunxiao__get_work_item', description: '查询工作项' },
    ]);
    expect(registry.findTool('mcp__yunxiao__get_work_item')).toBeDefined();
    expect(registry.findTool('mcp__yunxiao__echo')).toBeUndefined();
  });

  it('execute 转发工具调用并归一化成功、远程错误与异常结果', async () => {
    const { registry, service, clients } = setup({ initial: [stdioConfig()] });
    await service.init();
    await service.ready();
    const client = clients[0];
    expect(client).toBeDefined();
    if (!client) return;

    const ok = await executeTool(
      registry,
      'mcp__yunxiao__echo',
      { text: '你好' },
      toolContext(),
    );
    expect(ok.ok).toBe(true);
    expect(ok.cardType).toBe('mcp-result');
    expect(ok.tool).toBe('mcp__yunxiao__echo');
    expect(ok.data).toMatchObject({
      serverId: 'yunxiao',
      serverName: '阿里云云效',
      tool: 'echo',
      exposedTool: 'mcp__yunxiao__echo',
      isError: false,
    });
    expect(ok.message).toBe('yunxiao:echo:{"text":"你好"}');
    expect(client.callCalls).toEqual([{ name: 'echo', args: { text: '你好' } }]);

    client.callImpl = async () => ({
      text: '参数错误：缺少项目 ID',
      isError: true,
      content: [],
      raw: {},
    });
    const remoteError = await executeTool(
      registry,
      'mcp__yunxiao__echo',
      { text: 'x' },
      toolContext(),
    );
    expect(remoteError.ok).toBe(false);
    expect(remoteError.error?.code).toBe('PLUGIN_FAILED');
    expect(remoteError.error?.retriable).toBe(false);
    expect(remoteError.message).toBe('参数错误：缺少项目 ID');
    expect(remoteError.cardType).toBe('mcp-result');

    client.callImpl = async () => {
      throw new McpError('TIMEOUT', '工具调用超时');
    };
    const timedOut = await executeTool(
      registry,
      'mcp__yunxiao__echo',
      { text: 'x' },
      toolContext(),
    );
    expect(timedOut.ok).toBe(false);
    expect(timedOut.error?.retriable).toBe(true);
    expect(timedOut.message).toContain('MCP 工具调用失败');

    const controller = new AbortController();
    client.callImpl = async () => {
      controller.abort();
      throw new McpError('ABORTED', '请求已取消');
    };
    const aborted = await executeTool(
      registry,
      'mcp__yunxiao__echo',
      { text: 'x' },
      toolContext({}, controller.signal),
    );
    expect(aborted.ok).toBe(false);
    expect(aborted.message).toBe('MCP 工具调用已取消');
    expect(aborted.error?.retriable).toBe(true);
  });

  it('隐私模式与未连接时拒绝调用，未知工具返回参数错误', async () => {
    const { registry, service, clients } = setup({ initial: [stdioConfig()] });
    await service.init();
    await service.ready();
    const client = clients[0];
    expect(client).toBeDefined();
    if (!client) return;

    const privacyContext = toolContext({
      privacy: {
        privacyMode: true,
        uploadDocumentConfirmed: false,
        logSavingEnabled: true,
      },
    });
    const denied = await executeTool(
      registry,
      'mcp__yunxiao__echo',
      { text: 'x' },
      privacyContext,
    );
    expect(denied.ok).toBe(false);
    expect(denied.error?.code).toBe('PERMISSION_DENIED');
    expect(denied.message).toContain('隐私模式');
    expect(client.callCalls).toEqual([]);

    const binding = registry.resolveTool('mcp-yunxiao', 'mcp__yunxiao__echo');
    expect(binding).toBeDefined();
    if (!binding) return;
    // 插件内部映射找不到的暴露名（模拟刷新后旧闭包调用）
    const missing = await binding.plugin.execute('mcp__yunxiao__gone', {}, toolContext());
    expect(missing.ok).toBe(false);
    expect(missing.error?.code).toBe('PLUGIN_PARAM_INVALID');

    client.emitClose('异常断开');
    await waitFor(() => service.list()[0]?.status === 'error');
    const offline = await binding.plugin.execute('mcp__yunxiao__echo', {}, toolContext());
    expect(offline.ok).toBe(false);
    expect(offline.error?.code).toBe('PLUGIN_FAILED');
    expect(offline.message).toContain('未连接');
  });

  it('插件页签单独禁用时不隐藏注册记录，stop 关闭连接并注销插件', async () => {
    const { registry, service, clients } = setup({
      initial: [stdioConfig()],
      pluginEnabled: false,
    });
    await service.init();
    await service.ready();
    expect(registry.get('mcp-yunxiao')).toBeDefined();
    expect(registry.isEnabled('mcp-yunxiao')).toBe(false);

    await service.stop();
    expect(clients[0]?.closed).toBe(true);
    expect(registry.get('mcp-yunxiao')).toBeUndefined();
    expect(service.list()).toEqual([]);
  });
});
