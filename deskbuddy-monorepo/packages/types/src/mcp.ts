/** MCP（Model Context Protocol）接入相关契约 */

/** 连接方式：stdio 启动本地子进程；http 连接远程 Streamable HTTP 服务 */
export type McpTransport = 'stdio' | 'http';

/** 持久化的 MCP 服务器配置（userData/mcp/servers.json） */
export interface McpServerConfig {
  /** 服务器唯一标识（小写字母、数字、短横线，最多 24 位），用于生成插件 ID 与工具名前缀 */
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  transport: McpTransport;
  /** stdio：可执行命令、参数、附加环境变量与工作目录 */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  /** http：服务地址与附加请求头 */
  url?: string;
  headers?: Record<string, string>;
  /** 是否跳过调用确认弹窗（false 时每次调用 MCP 工具都需要用户确认） */
  autoApprove: boolean;
  /** 单次请求超时（毫秒），缺省使用默认值 */
  timeoutMs?: number;
  createdAt: number;
  updatedAt: number;
}

/** 创建/更新 MCP 服务器时的输入 */
export interface McpServerInput {
  name: string;
  description?: string;
  enabled?: boolean;
  transport?: McpTransport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  autoApprove?: boolean;
  timeoutMs?: number;
}

export type McpServerPatch = Partial<McpServerInput>;

/** 模型可见的 MCP 工具摘要 */
export interface McpToolSummary {
  /** 暴露给模型的工具名（mcp__<serverId>__<sanitized>） */
  name: string;
  description: string;
}

export type McpServerStatus = 'disabled' | 'connecting' | 'connected' | 'error';

/** 渲染进程可见的 MCP 服务器状态视图（含原始配置，用于设置页展示与编辑） */
export interface McpServerView {
  config: McpServerConfig;
  status: McpServerStatus;
  tools: McpToolSummary[];
  error?: string;
  lastConnectedAt?: number;
  protocolVersion?: string;
  serverName?: string;
  serverVersion?: string;
}

/** Preload 暴露的 MCP 管理 API */
export interface McpApi {
  list(): Promise<McpServerView[]>;
  create(input: McpServerInput): Promise<McpServerView>;
  update(id: string, patch: McpServerPatch): Promise<McpServerView | null>;
  remove(id: string): Promise<boolean>;
  reconnect(id: string): Promise<McpServerView | null>;
  /** 订阅 MCP 服务器状态/列表变更广播 */
  onChanged(listener: (servers: McpServerView[]) => void): () => void;
}
