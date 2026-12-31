import type { PluginRegistry } from '@deskbuddy/agent-host';
import {
  BuddyError,
  MCP_LIMITS,
  assignMcpToolNames,
  createMcpServerId,
  describeMcpServer,
  isRecord,
  mcpPluginId,
  mergeMcpServerPatch,
  normalizeMcpInputSchema,
  normalizeMcpServerInput,
  normalizeStoredMcpServer,
} from '@deskbuddy/core';
import { HttpMcpClient, MCP_DEFAULT_TIMEOUT_MS, MCP_DEFAULT_TOOL_TIMEOUT_MS, McpError, StdioMcpClient } from '@deskbuddy/mcp';
import type { McpClient, McpRemoteTool } from '@deskbuddy/mcp';
import type {
  DeskBuddyPlugin,
  McpServerConfig,
  McpServerInput,
  McpServerPatch,
  McpServerStatus,
  McpServerView,
  McpToolSummary,
  PluginContext,
  PluginError,
  PluginManifest,
  PluginResult,
  ToolDefinition,
} from '@deskbuddy/types';

/** McpService 依赖的最小存储接口（LocalStorage 已实现） */
export interface McpStore {
  readMcpServers(): Promise<McpServerConfig[]>;
  writeMcpServers(servers: McpServerConfig[]): Promise<void>;
}

export interface McpServiceHandlers {
  /** 服务器列表/状态/工具变化时回调（用于向渲染进程广播） */
  onChange?: (servers: McpServerView[]) => void;
}

export interface McpServiceOptions {
  store: McpStore;
  registry: PluginRegistry;
  /** 查询某插件在用户设置中是否启用（插件页签单独禁用某个 MCP 服务器时生效） */
  isPluginEnabled: (pluginId: string) => boolean;
  now?: () => number;
  /** 测试注入客户端工厂 */
  createClient?: (config: McpServerConfig) => McpClient;
}

interface RuntimeState {
  config: McpServerConfig;
  generation: number;
  status: McpServerStatus;
  client: McpClient | null;
  remoteTools: McpRemoteTool[];
  tools: McpToolSummary[];
  /** 暴露给模型的工具名 → MCP 服务器原始工具名 */
  toolMap: Map<string, string>;
  error?: string;
  lastConnectedAt?: number;
  protocolVersion?: string;
  serverName?: string;
  serverVersion?: string;
  cleanups: (() => void)[];
  refreshing: boolean;
}

const MAX_ERROR_CHARS = 500;

function describeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const text = raw.replace(/\s+/g, ' ').trim() || '未知错误';
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS)}…` : text;
}

function cloneConfig(config: McpServerConfig): McpServerConfig {
  return {
    ...config,
    ...(config.args ? { args: [...config.args] } : {}),
    ...(config.env ? { env: { ...config.env } } : {}),
    ...(config.headers ? { headers: { ...config.headers } } : {}),
  };
}

function errorResult(
  tool: string,
  code: PluginError['code'],
  message: string,
  retriable: boolean,
): PluginResult<null> {
  return {
    ok: false,
    tool,
    data: null,
    message,
    error: { code, message, retriable },
  };
}

/**
 * MCP 接入服务（零 Electron 依赖，可单测）：
 * - 读取/保存 userData/mcp/servers.json；
 * - 为每个启用的服务器建立客户端连接（stdio 子进程或 Streamable HTTP），发现工具并注册为动态插件 `mcp-<serverId>`；
 * - 工具调用经插件 `execute` 转发到 MCP 服务器，默认每次调用需要用户确认（autoApprove 可跳过）；
 * - 隐私模式下拒绝调用；连接异常/进程退出时更新状态并注销插件，不抛出未处理异常。
 */
export class McpService {
  private readonly store: McpStore;
  private readonly registry: PluginRegistry;
  private readonly isPluginEnabled: (pluginId: string) => boolean;
  private readonly now: () => number;
  private readonly createClient: (config: McpServerConfig) => McpClient;
  private handlers: McpServiceHandlers = {};
  private configs: McpServerConfig[] = [];
  private readonly runtimes = new Map<string, RuntimeState>();
  private readonly pendingConnects = new Set<Promise<void>>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: McpServiceOptions) {
    this.store = options.store;
    this.registry = options.registry;
    this.isPluginEnabled = options.isPluginEnabled;
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();
    this.createClient =
      typeof options.createClient === 'function'
        ? options.createClient
        : (config) => this.defaultCreateClient(config);
  }

  private defaultCreateClient(config: McpServerConfig): McpClient {
    const timeoutMs = config.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS;
    if (config.transport === 'http') {
      return new HttpMcpClient({
        url: config.url ?? '',
        ...(config.headers ? { headers: config.headers } : {}),
        timeoutMs,
      });
    }
    return new StdioMcpClient({
      command: config.command ?? '',
      ...(config.args ? { args: config.args } : {}),
      ...(config.env ? { env: config.env } : {}),
      ...(config.cwd ? { cwd: config.cwd } : {}),
      timeoutMs,
    });
  }

  setHandlers(handlers: McpServiceHandlers): void {
    this.handlers = { ...handlers };
  }

  private emitChanged(): void {
    const handler = this.handlers.onChange;
    if (typeof handler !== 'function') return;
    try {
      handler(this.list());
    } catch {
      // 广播失败不影响服务状态
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async persist(): Promise<void> {
    await this.store.writeMcpServers(this.configs.map(cloneConfig));
  }

  /** 启动：载入配置、为启用的服务器建立连接并注册插件；单台失败仅记录在状态中不抛出 */
  async init(): Promise<void> {
    const stored = await this.store.readMcpServers();
    const now = this.now();
    const seen = new Set<string>();
    const loaded: McpServerConfig[] = [];
    for (const raw of stored) {
      const normalized = normalizeStoredMcpServer(raw, now);
      if (!normalized || seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      loaded.push(normalized);
      if (loaded.length >= MCP_LIMITS.maxServers) break;
    }
    this.configs = loaded;
    for (const config of loaded) {
      this.installRuntime(config);
    }
    // 连接在后台进行，不阻塞应用启动；状态变化经 onChange 广播
    this.emitChanged();
  }

  /** 等待当前所有进行中的连接尝试结束（测试与启动阶段使用） */
  async ready(): Promise<void> {
    for (;;) {
      const pending = [...this.pendingConnects];
      if (pending.length === 0) break;
      await Promise.allSettled(pending);
    }
  }

  list(): McpServerView[] {
    return this.configs.map((config) => this.buildView(config.id));
  }

  private buildView(id: string): McpServerView {
    const config = this.configs.find((item) => item.id === id);
    const runtime = this.runtimes.get(id);
    const baseConfig = runtime?.config ?? config;
    if (!baseConfig) {
      throw new BuddyError('PLUGIN_PARAM_INVALID', `MCP 服务器不存在：${id}`);
    }
    const view: McpServerView = {
      config: cloneConfig(baseConfig),
      status: runtime?.status ?? 'disabled',
      tools: (runtime?.tools ?? []).map((tool) => ({ ...tool })),
    };
    if (runtime?.error !== undefined) view.error = runtime.error;
    if (runtime?.lastConnectedAt !== undefined) view.lastConnectedAt = runtime.lastConnectedAt;
    if (runtime?.protocolVersion !== undefined) view.protocolVersion = runtime.protocolVersion;
    if (runtime?.serverName !== undefined) view.serverName = runtime.serverName;
    if (runtime?.serverVersion !== undefined) view.serverVersion = runtime.serverVersion;
    return view;
  }

  create(input: McpServerInput): Promise<McpServerView> {
    return this.enqueue(async () => {
      const normalized = normalizeMcpServerInput(input);
      if (this.configs.length >= MCP_LIMITS.maxServers) {
        throw new BuddyError('PLUGIN_PARAM_INVALID', `最多只能添加 ${MCP_LIMITS.maxServers} 个 MCP 服务器`);
      }
      const now = this.now();
      const id = createMcpServerId(
        normalized.name,
        this.configs.map((item) => item.id),
      );
      const config: McpServerConfig = { id, ...normalized, createdAt: now, updatedAt: now };
      this.configs = [...this.configs, config];
      await this.persist();
      this.installRuntime(config);
      this.emitChanged();
      return this.buildView(id);
    });
  }

  update(id: string, patch: McpServerPatch): Promise<McpServerView | null> {
    return this.enqueue(async () => {
      const current = this.configs.find((item) => item.id === id);
      if (!current) return null;
      const normalized = mergeMcpServerPatch(current, patch);
      const next: McpServerConfig = {
        id,
        ...normalized,
        createdAt: current.createdAt,
        updatedAt: this.now(),
      };
      this.configs = this.configs.map((item) => (item.id === id ? next : item));
      await this.persist();
      await this.disconnectRuntime(id);
      this.installRuntime(next);
      this.emitChanged();
      return this.buildView(id);
    });
  }

  remove(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      if (!this.configs.some((item) => item.id === id)) return false;
      this.configs = this.configs.filter((item) => item.id !== id);
      await this.disconnectRuntime(id);
      this.runtimes.delete(id);
      await this.persist();
      this.emitChanged();
      return true;
    });
  }

  reconnect(id: string): Promise<McpServerView | null> {
    return this.enqueue(async () => {
      const config = this.configs.find((item) => item.id === id);
      if (!config) return null;
      await this.disconnectRuntime(id);
      this.installRuntime(config);
      this.emitChanged();
      return this.buildView(id);
    });
  }

  /** 停止全部连接并注销动态插件（应用退出或测试清理） */
  async stop(): Promise<void> {
    const ids = [...this.runtimes.keys()];
    for (const id of ids) {
      await this.disconnectRuntime(id);
    }
    this.runtimes.clear();
    this.configs = [];
  }

  private installRuntime(config: McpServerConfig): void {
    const previous = this.runtimes.get(config.id);
    const generation = (previous?.generation ?? 0) + 1;
    if (previous) {
      this.cleanupRuntimeHandles(previous);
    }
    const runtime: RuntimeState = {
      config: cloneConfig(config),
      generation,
      status: config.enabled ? 'connecting' : 'disabled',
      client: null,
      remoteTools: [],
      tools: [],
      toolMap: new Map(),
      cleanups: [],
      refreshing: false,
    };
    this.runtimes.set(config.id, runtime);
    if (!config.enabled) {
      void this.unregisterPlugin(config.id);
      return;
    }
    this.startConnect(runtime, generation);
  }

  private cleanupRuntimeHandles(runtime: RuntimeState): void {
    runtime.generation += 1;
    for (const cleanup of runtime.cleanups.splice(0)) {
      try {
        cleanup();
      } catch {
        // 忽略取消订阅异常
      }
    }
    const client = runtime.client;
    runtime.client = null;
    if (client) {
      try {
        client.close();
      } catch {
        // 忽略关闭异常
      }
    }
  }

  private async disconnectRuntime(id: string): Promise<void> {
    const runtime = this.runtimes.get(id);
    if (runtime) {
      this.cleanupRuntimeHandles(runtime);
      runtime.status = 'disabled';
      runtime.remoteTools = [];
      runtime.tools = [];
      runtime.toolMap.clear();
      runtime.error = undefined;
    }
    await this.unregisterPlugin(id);
  }

  private isCurrent(id: string, generation: number): boolean {
    const runtime = this.runtimes.get(id);
    return runtime !== undefined && runtime.generation === generation;
  }

  private startConnect(runtime: RuntimeState, generation: number): void {
    const task = this.runConnect(runtime, generation)
      .catch(() => undefined)
      .finally(() => {
        this.pendingConnects.delete(task);
      });
    this.pendingConnects.add(task);
  }

  private async runConnect(runtime: RuntimeState, generation: number): Promise<void> {
    const config = runtime.config;
    let client: McpClient;
    try {
      client = this.createClient(config);
    } catch (error) {
      if (!this.isCurrent(config.id, generation)) return;
      runtime.status = 'error';
      runtime.error = `无法创建 MCP 客户端：${describeError(error)}`;
      await this.unregisterPlugin(config.id);
      this.emitChanged();
      return;
    }
    runtime.client = client;
    const timeoutMs = config.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS;
    runtime.cleanups = [
      client.onNotification((notification) => {
        if (notification.method === 'notifications/tools/list_changed') {
          void this.refreshTools(config.id, generation);
        }
      }),
      client.onClose((reason) => {
        void this.handleUnexpectedClose(config.id, generation, reason);
      }),
    ];
    try {
      const init = await client.connect({ timeoutMs });
      const remoteTools = await client.listTools({ timeoutMs });
      if (!this.isCurrent(config.id, generation)) {
        client.close();
        return;
      }
      runtime.status = 'connected';
      runtime.error = undefined;
      runtime.lastConnectedAt = this.now();
      runtime.protocolVersion = init.protocolVersion;
      if (init.serverInfo?.name !== undefined) runtime.serverName = init.serverInfo.name;
      if (init.serverInfo?.version !== undefined) runtime.serverVersion = init.serverInfo.version;
      runtime.remoteTools = remoteTools.slice(0, MCP_LIMITS.maxToolsPerServer);
      await this.registerPlugin(runtime);
      if (!this.isCurrent(config.id, generation)) return;
      this.emitChanged();
    } catch (error) {
      if (!this.isCurrent(config.id, generation)) return;
      runtime.status = 'error';
      runtime.error = describeError(error);
      runtime.remoteTools = [];
      runtime.tools = [];
      runtime.toolMap.clear();
      await this.unregisterPlugin(config.id);
      this.emitChanged();
    }
  }

  private async refreshTools(id: string, generation: number): Promise<void> {
    const runtime = this.runtimes.get(id);
    if (!runtime || !this.isCurrent(id, generation)) return;
    if (runtime.status !== 'connected' || !runtime.client || runtime.refreshing) return;
    runtime.refreshing = true;
    try {
      const timeoutMs = runtime.config.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS;
      const remoteTools = await runtime.client.listTools({ timeoutMs });
      if (!this.isCurrent(id, generation) || runtime.status !== 'connected') return;
      runtime.remoteTools = remoteTools.slice(0, MCP_LIMITS.maxToolsPerServer);
      await this.registerPlugin(runtime);
      if (!this.isCurrent(id, generation)) return;
      this.emitChanged();
    } catch (error) {
      if (!this.isCurrent(id, generation)) return;
      runtime.error = `刷新工具列表失败：${describeError(error)}`;
      this.emitChanged();
    } finally {
      runtime.refreshing = false;
    }
  }

  private async handleUnexpectedClose(id: string, generation: number, reason: string): Promise<void> {
    const runtime = this.runtimes.get(id);
    if (!runtime || !this.isCurrent(id, generation)) return;
    runtime.generation += 1;
    runtime.client = null;
    runtime.status = 'error';
    runtime.error = `连接已断开：${describeError(new Error(reason))}`;
    runtime.remoteTools = [];
    runtime.tools = [];
    runtime.toolMap.clear();
    for (const cleanup of runtime.cleanups.splice(0)) {
      try {
        cleanup();
      } catch {
        // 忽略
      }
    }
    await this.unregisterPlugin(id);
    this.emitChanged();
  }

  private buildToolDefinitions(runtime: RuntimeState): ToolDefinition[] {
    const config = runtime.config;
    const assigned = assignMcpToolNames(config.id, runtime.remoteTools);
    const remoteByName = new Map(runtime.remoteTools.map((tool) => [tool.name, tool] as const));
    runtime.toolMap = new Map(assigned.map((item) => [item.exposed, item.original] as const));
    runtime.tools = assigned.map((item) => {
      const remote = remoteByName.get(item.original);
      return { name: item.exposed, description: remote?.description ?? '' };
    });
    return assigned.map((item) => {
      const remote = remoteByName.get(item.original);
      const description = remote?.description ?? '';
      const definition: ToolDefinition = {
        name: item.exposed,
        description: `[MCP:${config.name}] ${description || item.original}`,
        parameters: normalizeMcpInputSchema(remote?.inputSchema),
        requiresConfirmation: !config.autoApprove,
      };
      if (!config.autoApprove) {
        definition.confirmationTitle = `调用 MCP 工具 · ${config.name}`;
        definition.confirmationMessage = `允许通过 MCP 服务器「${config.name}」调用工具「${item.original}」吗？`;
      }
      return definition;
    });
  }

  private async registerPlugin(runtime: RuntimeState): Promise<void> {
    const config = runtime.config;
    const pluginId = mcpPluginId(config.id);
    const tools = this.buildToolDefinitions(runtime);
    const manifest: PluginManifest = {
      id: pluginId,
      name: `MCP · ${config.name}`,
      version: '1.0.0',
      description: config.description || `MCP 服务器：${describeMcpServer(config)}`,
      permissions: ['network:custom'],
      tools,
      cards: ['mcp-result'],
      hooks: {},
      entry: 'mcp',
    };
    const plugin: DeskBuddyPlugin = {
      manifest,
      execute: (toolName, args, context) => this.executeTool(config.id, toolName, args, context),
    };
    await this.unregisterPlugin(config.id);
    try {
      this.registry.register(plugin, { enabled: this.isPluginEnabled(pluginId) });
    } catch (error) {
      runtime.status = 'error';
      runtime.error = `注册 MCP 工具失败：${describeError(error)}`;
    }
  }

  private async unregisterPlugin(serverId: string): Promise<void> {
    const pluginId = mcpPluginId(serverId);
    if (!this.registry.get(pluginId)) return;
    try {
      await this.registry.unregister(pluginId);
    } catch {
      // 注销失败不影响后续流程
    }
  }

  private async executeTool(
    serverId: string,
    toolName: string,
    args: unknown,
    context: PluginContext,
  ): Promise<PluginResult> {
    const runtime = this.runtimes.get(serverId);
    const config = runtime?.config ?? this.configs.find((item) => item.id === serverId);
    const serverName = config?.name ?? serverId;
    if (!runtime || runtime.status !== 'connected' || !runtime.client) {
      return errorResult(
        toolName,
        'PLUGIN_FAILED',
        `MCP 服务器「${serverName}」未连接，请在设置 → MCP 接入中重新连接`,
        true,
      );
    }
    const privacyMode = context?.appSettings?.privacy?.privacyMode === true;
    if (privacyMode) {
      return errorResult(toolName, 'PERMISSION_DENIED', '隐私模式下已禁止调用 MCP 工具', false);
    }
    const originalName = runtime.toolMap.get(toolName);
    if (!originalName) {
      return errorResult(toolName, 'PLUGIN_PARAM_INVALID', `MCP 工具不存在：${toolName}`, false);
    }
    const timeoutMs = config?.timeoutMs ?? MCP_DEFAULT_TOOL_TIMEOUT_MS;
    try {
      const result = await runtime.client.callTool(
        originalName,
        isRecord(args) ? args : {},
        {
          timeoutMs,
          ...(context?.signal ? { signal: context.signal } : {}),
        },
      );
      const data: Record<string, unknown> = {
        serverId,
        serverName,
        tool: originalName,
        exposedTool: toolName,
        text: result.text,
        isError: result.isError,
        ...(result.structuredContent !== undefined
          ? { structuredContent: result.structuredContent }
          : {}),
      };
      const message = result.text.length > 0 ? result.text : result.isError ? 'MCP 工具返回错误' : 'MCP 工具调用完成';
      if (result.isError) {
        return {
          ok: false,
          tool: toolName,
          data,
          message,
          cardType: 'mcp-result',
          error: { code: 'PLUGIN_FAILED', message, retriable: false },
        };
      }
      return { ok: true, tool: toolName, data, message, cardType: 'mcp-result' };
    } catch (error) {
      if (context?.signal?.aborted) {
        return errorResult(toolName, 'PLUGIN_FAILED', 'MCP 工具调用已取消', true);
      }
      const retriable =
        error instanceof McpError &&
        (error.code === 'TIMEOUT' ||
          error.code === 'ABORTED' ||
          error.code === 'TRANSPORT_ERROR' ||
          error.code === 'PROCESS_EXITED' ||
          error.code === 'NOT_CONNECTED');
      return errorResult(
        toolName,
        'PLUGIN_FAILED',
        `MCP 工具调用失败：${describeError(error)}`,
        retriable,
      );
    }
  }
}
