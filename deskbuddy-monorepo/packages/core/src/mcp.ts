import type {
  JsonSchema,
  McpServerConfig,
  McpServerInput,
  McpTransport,
} from '@deskbuddy/types';
import { BuddyError } from './errors';
import { isRecord } from './guards';

/** MCP 服务器配置上限与默认值 */
export const MCP_LIMITS = {
  maxServers: 20,
  nameMaxChars: 40,
  descriptionMaxChars: 200,
  commandMaxChars: 500,
  argsMaxCount: 50,
  argMaxChars: 500,
  cwdMaxChars: 500,
  envMaxEntries: 50,
  envKeyMaxChars: 100,
  envValueMaxChars: 4000,
  urlMaxChars: 2000,
  headersMaxEntries: 30,
  headerKeyMaxChars: 100,
  headerValueMaxChars: 2000,
  timeoutMinMs: 1000,
  timeoutMaxMs: 120000,
  defaultTimeoutMs: 15000,
  maxToolsPerServer: 64,
  toolNameMaxChars: 64,
  serverIdMaxChars: 24,
} as const;

/** 服务器 ID 合法格式（与 PluginRegistry 插件 ID 规则兼容） */
export const MCP_SERVER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,23}$/;
/** 暴露给模型的工具名合法格式（OpenAI 兼容 Function Calling） */
export const MCP_TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const MCP_TRANSPORTS: readonly McpTransport[] = ['stdio', 'http'];

/** 归一化后的 MCP 服务器输入（必填字段均有值） */
export interface NormalizedMcpServerInput extends McpServerInput {
  name: string;
  description: string;
  enabled: boolean;
  transport: McpTransport;
  autoApprove: boolean;
  args?: string[];
  env?: Record<string, string>;
  headers?: Record<string, string>;
  command?: string;
  cwd?: string;
  url?: string;
  timeoutMs?: number;
}

function invalid(message: string): never {
  throw new BuddyError('PLUGIN_PARAM_INVALID', message);
}

function readTrimmedString(value: unknown, label: string, maxChars: number, required: boolean): string {
  if (value === undefined || value === null) {
    if (required) invalid(`${label}不能为空`);
    return '';
  }
  if (typeof value !== 'string') invalid(`${label}必须是字符串`);
  const trimmed = value.trim();
  if (required && trimmed.length === 0) invalid(`${label}不能为空`);
  if (trimmed.length > maxChars) invalid(`${label}不能超过 ${maxChars} 个字符`);
  return trimmed;
}

function readOptionalString(value: unknown, label: string, maxChars: number, required: boolean): string | undefined {
  const text = readTrimmedString(value, label, maxChars, required);
  return text.length > 0 ? text : undefined;
}

function readRecordEntries(
  value: unknown,
  label: string,
  maxEntries: number,
  keyMax: number,
  valueMax: number,
): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) invalid(`${label}必须是键值对对象`);
  const entries = Object.entries(value);
  if (entries.length === 0) return undefined;
  if (entries.length > maxEntries) invalid(`${label}最多 ${maxEntries} 项`);
  const result: Record<string, string> = {};
  for (const [rawKey, rawValue] of entries) {
    const key = rawKey.trim();
    if (key.length === 0) invalid(`${label}的键不能为空`);
    if (key.length > keyMax) invalid(`${label}的键不能超过 ${keyMax} 个字符`);
    if (typeof rawValue !== 'string') invalid(`${label}的值必须是字符串`);
    if (rawValue.length > valueMax) invalid(`${label}的值不能超过 ${valueMax} 个字符`);
    result[key] = rawValue;
  }
  return result;
}

function readArgs(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) invalid('args 必须是字符串数组');
  if (value.length > MCP_LIMITS.argsMaxCount) {
    invalid(`args 最多 ${MCP_LIMITS.argsMaxCount} 项`);
  }
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') invalid('args 的每一项都必须是字符串');
    if (item.length > MCP_LIMITS.argMaxChars) {
      invalid(`args 每项不能超过 ${MCP_LIMITS.argMaxChars} 个字符`);
    }
    result.push(item);
  }
  return result.length > 0 ? result : undefined;
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function readTransport(value: unknown, fallback: McpTransport): McpTransport {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'string' && (MCP_TRANSPORTS as readonly string[]).includes(value)) {
    return value as McpTransport;
  }
  invalid('transport 仅支持 stdio 或 http');
}

function readTimeout(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    invalid('timeoutMs 必须是整数毫秒');
  }
  if (value < MCP_LIMITS.timeoutMinMs || value > MCP_LIMITS.timeoutMaxMs) {
    invalid(`timeoutMs 需在 ${MCP_LIMITS.timeoutMinMs} 到 ${MCP_LIMITS.timeoutMaxMs} 毫秒之间`);
  }
  return value;
}

function normalizeMcpServerInputInternal(
  raw: unknown,
  base: NormalizedMcpServerInput | null,
): NormalizedMcpServerInput {
  if (!isRecord(raw)) invalid('MCP 服务器配置必须是对象');
  const transport = readTransport(raw.transport, base?.transport ?? 'stdio');
  const switchedTransport = base !== null && base.transport !== transport;

  const name = readTrimmedString(
    raw.name !== undefined ? raw.name : base?.name,
    'name',
    MCP_LIMITS.nameMaxChars,
    true,
  );
  const description = readTrimmedString(
    raw.description !== undefined ? raw.description : base?.description,
    'description',
    MCP_LIMITS.descriptionMaxChars,
    false,
  );

  let enabled = base?.enabled ?? true;
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') invalid('enabled 必须是布尔值');
    enabled = raw.enabled;
  }
  let autoApprove = base?.autoApprove ?? false;
  if (raw.autoApprove !== undefined) {
    if (typeof raw.autoApprove !== 'boolean') invalid('autoApprove 必须是布尔值');
    autoApprove = raw.autoApprove;
  }
  const rawTimeout = raw.timeoutMs !== undefined ? raw.timeoutMs : base?.timeoutMs;
  const timeoutMs = readTimeout(rawTimeout);

  const result: NormalizedMcpServerInput = {
    name,
    description,
    enabled,
    transport,
    autoApprove,
  };
  if (timeoutMs !== undefined) result.timeoutMs = timeoutMs;

  if (transport === 'stdio') {
    const commandSource = raw.command !== undefined && raw.command !== null ? raw.command : !switchedTransport ? base?.command : undefined;
    const command = readOptionalString(commandSource, 'command', MCP_LIMITS.commandMaxChars, true);
    if (!command) invalid('stdio 模式的 command 不能为空');
    result.command = command;

    const rawArgs = raw.args !== undefined ? raw.args : !switchedTransport ? base?.args : undefined;
    const args = readArgs(rawArgs);
    if (args) result.args = args;

    const rawEnv = raw.env !== undefined ? raw.env : !switchedTransport ? base?.env : undefined;
    const env = readRecordEntries(
      rawEnv,
      'env',
      MCP_LIMITS.envMaxEntries,
      MCP_LIMITS.envKeyMaxChars,
      MCP_LIMITS.envValueMaxChars,
    );
    if (env) result.env = env;

    const rawCwd = raw.cwd !== undefined ? raw.cwd : !switchedTransport ? base?.cwd : undefined;
    const cwd = readOptionalString(rawCwd, 'cwd', MCP_LIMITS.cwdMaxChars, false);
    if (cwd) result.cwd = cwd;
  } else {
    const rawUrl = raw.url !== undefined && raw.url !== null ? raw.url : !switchedTransport ? base?.url : undefined;
    const url = readOptionalString(rawUrl, 'url', MCP_LIMITS.urlMaxChars, true);
    if (!url) invalid('http 模式的 url 不能为空');
    if (!isValidHttpUrl(url)) invalid('url 必须是合法的 http 或 https 地址');
    result.url = url;

    const rawHeaders = raw.headers !== undefined ? raw.headers : !switchedTransport ? base?.headers : undefined;
    const headers = readRecordEntries(
      rawHeaders,
      'headers',
      MCP_LIMITS.headersMaxEntries,
      MCP_LIMITS.headerKeyMaxChars,
      MCP_LIMITS.headerValueMaxChars,
    );
    if (headers) result.headers = headers;
  }

  return result;
}

/** 校验并归一化创建 MCP 服务器输入；非法时抛出 BuddyError('PLUGIN_PARAM_INVALID') */
export function normalizeMcpServerInput(raw: unknown): NormalizedMcpServerInput {
  return normalizeMcpServerInputInternal(raw, null);
}

/** 合并更新补丁并归一化；切换 transport 时丢弃旧连接方式的字段 */
export function mergeMcpServerPatch(
  current: McpServerConfig,
  patch: unknown,
): NormalizedMcpServerInput {
  if (!isRecord(patch)) invalid('更新内容必须是对象');
  const base: NormalizedMcpServerInput = {
    name: current.name,
    description: current.description,
    enabled: current.enabled,
    transport: current.transport,
    autoApprove: current.autoApprove,
    ...(current.command !== undefined ? { command: current.command } : {}),
    ...(current.args !== undefined ? { args: [...current.args] } : {}),
    ...(current.env !== undefined ? { env: { ...current.env } } : {}),
    ...(current.cwd !== undefined ? { cwd: current.cwd } : {}),
    ...(current.url !== undefined ? { url: current.url } : {}),
    ...(current.headers !== undefined ? { headers: { ...current.headers } } : {}),
    ...(current.timeoutMs !== undefined ? { timeoutMs: current.timeoutMs } : {}),
  };
  return normalizeMcpServerInputInternal(patch, base);
}

/** 由服务器名称生成合法且不冲突的 ID（如「阿里云云效」→ server / yunxiao 等） */
export function createMcpServerId(name: string, taken: Iterable<string>): string {
  const takenSet = new Set(taken);
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const base = slug.length > 0 ? slug.slice(0, MCP_LIMITS.serverIdMaxChars) : 'server';
  const normalizedBase = base.replace(/-+$/g, '') || 'server';
  if (!takenSet.has(normalizedBase)) return normalizedBase;
  for (let index = 2; index < 1000; index += 1) {
    const suffix = `-${index}`;
    const head = normalizedBase.slice(0, MCP_LIMITS.serverIdMaxChars - suffix.length).replace(/-+$/g, '');
    const candidate = `${head || 'server'}${suffix}`;
    if (!takenSet.has(candidate)) return candidate;
  }
  return `${normalizedBase.slice(0, MCP_LIMITS.serverIdMaxChars - 7)}-${Date.now().toString(36).slice(-6)}`;
}

/** 渲染进程可见的已存配置是否损坏/过期时，容错归一化为合法配置；非法返回 null */
export function normalizeStoredMcpServer(raw: unknown, now: number): McpServerConfig | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !MCP_SERVER_ID_PATTERN.test(raw.id)) return null;
  let normalized: NormalizedMcpServerInput;
  try {
    normalized = normalizeMcpServerInput(raw);
  } catch {
    return null;
  }
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now;
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt;
  return {
    id: raw.id,
    ...normalized,
    createdAt,
    updatedAt,
  };
}

/** 插件 ID（每个 MCP 服务器注册为一个动态插件） */
export function mcpPluginId(serverId: string): string {
  return `mcp-${serverId}`;
}

/** 生成单个 MCP 工具暴露给模型的名称（不含去重后缀） */
export function sanitizeMcpToolName(serverId: string, toolName: string): string {
  const prefix = `mcp__${serverId}__`;
  const cleaned = toolName.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'tool';
  // 为去重后缀（最长 _999）预留空间
  const maxBase = Math.max(1, MCP_LIMITS.toolNameMaxChars - prefix.length - 4);
  return `${prefix}${cleaned.slice(0, maxBase)}`;
}

/**
 * 为一组 MCP 工具分配唯一的模型可见工具名，保持输入顺序。
 * 返回与输入等长的数组，元素为 `{ original, exposed }`。
 */
export function assignMcpToolNames(
  serverId: string,
  tools: readonly { name: string }[],
): { original: string; exposed: string }[] {
  const used = new Set<string>();
  const prefix = `mcp__${serverId}__`;
  const maxBase = Math.max(1, MCP_LIMITS.toolNameMaxChars - prefix.length - 4);
  return tools.map((tool) => {
    const cleaned = tool.name.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'tool';
    const base = `${prefix}${cleaned.slice(0, maxBase)}`;
    let exposed = base;
    let suffix = 2;
    while (used.has(exposed)) {
      const tail = `_${suffix}`;
      const head = base.slice(0, MCP_LIMITS.toolNameMaxChars - tail.length);
      exposed = `${head}${tail}`;
      suffix += 1;
    }
    used.add(exposed);
    return { original: tool.name, exposed };
  });
}

function sanitizeSchemaValue(value: unknown, depth: number): unknown {
  if (depth > 16) return undefined;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const item of value.slice(0, 200)) {
      const sanitized = sanitizeSchemaValue(item, depth + 1);
      if (sanitized !== undefined) items.push(sanitized);
    }
    return items;
  }
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    let count = 0;
    for (const [key, item] of Object.entries(value)) {
      if (count >= 120) break;
      const sanitized = sanitizeSchemaValue(item, depth + 1);
      if (sanitized === undefined) continue;
      result[key] = sanitized;
      count += 1;
    }
    return result;
  }
  return undefined;
}

/**
 * 将 MCP 工具返回的 inputSchema 归一化为本仓 JsonSchema：
 * 根必须是 type=object，properties 为对象，required 仅保留字符串；
 * 其余标准关键字原样保留（未知关键字由校验器忽略），并限制深度/体积防止异常数据。
 */
export function normalizeMcpInputSchema(raw: unknown): JsonSchema {
  const sanitized = sanitizeSchemaValue(raw, 0);
  const schema: Record<string, unknown> = isRecord(sanitized) ? { ...sanitized } : {};
  schema.type = 'object';
  if (!isRecord(schema.properties)) schema.properties = {};
  if (schema.required !== undefined) {
    if (Array.isArray(schema.required)) {
      const required = schema.required.filter((item): item is string => typeof item === 'string');
      if (required.length > 0) schema.required = required;
      else delete schema.required;
    } else {
      delete schema.required;
    }
  }
  return schema as unknown as JsonSchema;
}

/** 解析表单文本：args 每行一个参数，空行忽略 */
export function parseMcpArgsText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** 解析表单文本：每行 KEY=VALUE（按第一个等号拆分，忽略空行与以 # 开头的注释） */
export function parseMcpEnvText(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index <= 0) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();
    if (key.length > 0) result[key] = value;
  }
  return result;
}

/** 解析表单文本：每行 KEY: VALUE（按第一个冒号拆分，忽略空行与以 # 开头的注释） */
export function parseMcpHeadersText(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf(':');
    if (index <= 0) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();
    if (key.length > 0) result[key] = value;
  }
  return result;
}

/** 服务器地址/命令摘要，用于界面展示（不包含 env/headers 等敏感值） */
export function describeMcpServer(config: McpServerConfig): string {
  if (config.transport === 'http') return config.url ?? '';
  const args = config.args && config.args.length > 0 ? ` ${config.args.join(' ')}` : '';
  return `${config.command ?? ''}${args}`.trim();
}
