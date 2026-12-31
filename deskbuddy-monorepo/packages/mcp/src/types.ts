/** MCP 客户端共享类型与错误 */

export type McpErrorCode =
  | 'CONNECT_FAILED'
  | 'NOT_CONNECTED'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'PROTOCOL_ERROR'
  | 'RPC_ERROR'
  | 'PROCESS_EXITED'
  | 'TRANSPORT_ERROR'
  | 'CLOSED';

/** MCP 客户端统一错误 */
export class McpError extends Error {
  readonly code: McpErrorCode;
  readonly details?: Record<string, unknown>;
  override name = 'McpError';

  constructor(code: McpErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    if (details !== undefined) this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface McpRequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface McpInitializeResult {
  protocolVersion: string;
  serverInfo?: { name?: string; version?: string };
  capabilities?: Record<string, unknown>;
}

/** 服务器通过 tools/list 返回的原始工具定义 */
export interface McpRemoteTool {
  name: string;
  description: string;
  inputSchema: unknown;
}

/** 工具调用结果（内容已归一化为文本） */
export interface McpCallToolResult {
  text: string;
  isError: boolean;
  content: unknown[];
  structuredContent?: unknown;
  raw: Record<string, unknown>;
}

export interface McpNotification {
  method: string;
  params?: unknown;
}

/** 客户端统一接口（stdio 与 HTTP 实现） */
export interface McpClient {
  connect(options?: McpRequestOptions): Promise<McpInitializeResult>;
  listTools(options?: McpRequestOptions): Promise<McpRemoteTool[]>;
  callTool(
    name: string,
    args: Record<string, unknown>,
    options?: McpRequestOptions,
  ): Promise<McpCallToolResult>;
  onNotification(handler: (notification: McpNotification) => void): () => void;
  onClose(handler: (reason: string) => void): () => void;
  close(): void;
  readonly isConnected: boolean;
}

/** 协议版本（客户端发起 initialize 时声明） */
export const MCP_PROTOCOL_VERSION = '2024-11-05';
/** 默认单次请求超时（毫秒） */
export const MCP_DEFAULT_TIMEOUT_MS = 15000;
/** 工具调用默认超时（毫秒，按需由配置覆盖） */
export const MCP_DEFAULT_TOOL_TIMEOUT_MS = 60000;
/** 工具结果文本最大长度 */
export const MCP_MAX_RESULT_CHARS = 50000;
/** stderr 诊断尾部保留长度 */
export const MCP_STDERR_TAIL_CHARS = 4000;
