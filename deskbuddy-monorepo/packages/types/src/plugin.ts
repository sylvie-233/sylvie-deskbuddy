import type { ErrorCode, AppError } from './errors';
import type { MemoryPort } from './memory';
import type { PetStateHint } from './pet';
import type { ScheduleHostPort } from './schedule';
import type { AppSettings } from './settings';

/** JSON Schema（入参/结果结构描述，最小集；可按标准 JSON Schema 扩展） */
export interface JsonSchema {
  type: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  additionalProperties?: boolean | JsonSchema;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  default?: unknown;
}

/** 插件设置项定义 */
export interface PluginSettingDef {
  key: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'select';
  default?: unknown;
  options?: { label: string; value: unknown }[];
  placeholder?: string;
}

/** 插件生命周期钩子（v1 基线，预留扩展） */
export interface PluginHooks {
  onLoad?: () => void | Promise<void>;
  onUnload?: () => void | Promise<void>;
  onEnable?: () => void | Promise<void>;
  onDisable?: () => void | Promise<void>;
}

/** 模型可见工具定义（Function Calling schema） */
export interface ToolDefinition {
  name: string;
  description: string;
  parameters: JsonSchema;
  resultSchema?: JsonSchema;
  /** 宿主在调用前是否需要弹窗确认（如上传文档正文、写入记忆） */
  requiresConfirmation?: boolean;
  /** 确认弹窗标题/说明，未提供时由宿主生成默认文案 */
  confirmationTitle?: string;
  confirmationMessage?: string;
}

/** 插件权限码（技术规范 10.3） */
export type PluginPermission =
  | 'fs:read'
  | 'fs:write'
  | 'fs:open-external'
  | 'llm:summarize'
  | 'speech:access'
  | 'pet:expression'
  | 'network:custom';

/** 插件清单 */
export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  permissions: PluginPermission[];
  tools: ToolDefinition[];
  settings?: PluginSettingDef[];
  cards: string[];
  hooks: PluginHooks;
  entry: string;
}

export interface PluginError {
  code: ErrorCode;
  message: string;
  retriable: boolean;
  details?: Record<string, unknown>;
}

/** 插件统一返回结果 */
export interface PluginResult<T = unknown> {
  ok: boolean;
  tool: string;
  data: T;
  message: string;
  cardType?: string;
  permissions?: string[];
  error?: PluginError;
  state?: PetStateHint;
}

export interface ConfirmRequest {
  id: string;
  pluginId: string;
  pluginName: string;
  tool: string;
  title: string;
  message: string;
  details?: Record<string, string>;
  /** 是否可勾选“以后不再提示” */
  rememberable?: boolean;
}

export interface ConfirmDecision {
  approved: boolean;
  remember?: boolean;
}

export interface PluginLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

/** 宿主提供的用户数据目录（由主进程解析、白名单约束） */
export interface PluginPaths {
  userDataDir: string;
  notesDir: string;
  todoDir: string;
  memoryDir: string;
  logsDir: string;
}

/** 宿主提供给插件的服务能力，插件不得绕过它访问未声明能力 */
export interface PluginHostServices {
  getAppSettings(): AppSettings;
  getAuthorizedDirs(): string[];
  openFile(path: string): Promise<boolean>;
  openFolder(path: string): Promise<boolean>;
  summarize(input: {
    path: string;
    fileName: string;
    text: string;
    maxLength?: number;
    signal?: AbortSignal;
  }): Promise<string>;
  suggestPetState(hint: PetStateHint): void;
  /** 当前动作目录是否包含指定动作（含内置动作与模型自定义动作）；缺省时插件仅做格式校验 */
  isActionAvailable?(action: string): boolean;
  confirm(request: Omit<ConfirmRequest, 'id' | 'pluginId' | 'pluginName'>): Promise<ConfirmDecision>;
  memory: MemoryPort;
  /** 定时任务能力（由桌面宿主注入；缺省时定时任务插件返回不可用） */
  scheduler?: ScheduleHostPort;
  paths: PluginPaths;
  now(): number;
}

/** 单次工具调用的上下文 */
export interface PluginContext {
  pluginId: string;
  pluginSettings: Record<string, unknown>;
  appSettings: AppSettings;
  authorizedDirs: string[];
  services: PluginHostServices;
  logger: PluginLogger;
  signal?: AbortSignal;
  sessionId?: string;
}

/** 内置插件运行时实现：清单 + 统一执行入口 */
export interface DeskBuddyPlugin {
  readonly manifest: PluginManifest;
  execute(toolName: string, args: unknown, context: PluginContext): Promise<PluginResult>;
  onLoad?(context: PluginContext): void | Promise<void>;
  onUnload?(context: PluginContext): void | Promise<void>;
  onEnable?(): void | Promise<void>;
  onDisable?(): void | Promise<void>;
}

/** 渲染进程可见的插件摘要（脱敏、可序列化） */
export interface PluginSummary {
  id: string;
  name: string;
  version: string;
  description: string;
  permissions: PluginPermission[];
  tools: Pick<ToolDefinition, 'name' | 'description' | 'requiresConfirmation'>[];
  settings?: PluginSettingDef[];
  cards: string[];
  enabled: boolean;
}

export interface PluginCallLog {
  at: number;
  sessionId?: string;
  pluginId: string;
  tool: string;
  argsSummary: string;
  ok: boolean;
  resultSummary: string;
  error?: AppError;
  durationMs: number;
}
