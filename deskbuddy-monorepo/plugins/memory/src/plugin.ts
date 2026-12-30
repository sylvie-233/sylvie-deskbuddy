import {
  LIMITS,
  clampInt,
  createAppError,
  isErrorCode,
  isOneOf,
  isRecord,
  isStringArray,
  toAppError,
} from '@deskbuddy/core';
import type {
  DeskBuddyPlugin,
  ErrorCode,
  MemoryCategory,
  MemoryEntry,
  MemoryRecallOptions,
  MemorySaveInput,
  PluginContext,
  PluginManifest,
  PluginResult,
  ToolDefinition,
} from '@deskbuddy/types';

const MEMORY_CATEGORIES: readonly MemoryCategory[] = ['personality', 'preference', 'fact'];
const WRITABLE_CATEGORIES: readonly MemoryCategory[] = ['preference', 'fact'];

const REMEMBER_FACT_TOOL: ToolDefinition = {
  name: 'remember_fact',
  description: '把用户的偏好或事实约定保存为本地长期记忆（需要用户确认；人格设定不可写入）',
  parameters: {
    type: 'object',
    properties: {
      category: {
        type: 'string',
        enum: [...WRITABLE_CATEGORIES],
        description: '记忆分类：偏好（preference）或事实约定（fact）',
      },
      content: {
        type: 'string',
        description: '要长期记住的内容',
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: '可选标签列表',
      },
    },
    required: ['category', 'content'],
    additionalProperties: false,
  },
  requiresConfirmation: true,
  confirmationTitle: '写入本地记忆',
  confirmationMessage: '允许把这条内容保存为长期记忆吗？',
};

const RECALL_MEMORY_TOOL: ToolDefinition = {
  name: 'recall_memory',
  description: '按关键词与分类检索本地长期记忆',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: '检索关键词或问题',
      },
      categories: {
        type: 'array',
        items: {
          type: 'string',
          enum: [...MEMORY_CATEGORIES],
        },
        description: '可选分类过滤',
      },
      limit: {
        type: 'number',
        description: '最多返回条数（1-20，默认 5）',
      },
    },
    required: ['query'],
    additionalProperties: false,
  },
};

const FORGET_MEMORY_TOOL: ToolDefinition = {
  name: 'forget_memory',
  description: '遗忘指定编号的本地记忆条目（人格设定只读，无法遗忘）',
  parameters: {
    type: 'object',
    properties: {
      memoryId: {
        type: 'string',
        description: '要遗忘的记忆条目 ID',
      },
    },
    required: ['memoryId'],
    additionalProperties: false,
  },
};

const LIST_MEMORIES_TOOL: ToolDefinition = {
  name: 'list_memories',
  description: '列出本地长期记忆条目，可按分类筛选',
  parameters: {
    type: 'object',
    properties: {
      category: {
        type: 'string',
        enum: [...MEMORY_CATEGORIES],
        description: '可选分类过滤',
      },
    },
    additionalProperties: false,
  },
};

export const memoryManifest: PluginManifest = {
  id: 'memory',
  name: '本地记忆',
  version: '0.1.0',
  description: '读写与遗忘本地长期记忆（偏好与事实可写，人格设定只读）',
  permissions: [],
  tools: [REMEMBER_FACT_TOOL, RECALL_MEMORY_TOOL, FORGET_MEMORY_TOOL, LIST_MEMORIES_TOOL],
  settings: [],
  cards: ['memory', 'memory-list'],
  hooks: {},
  entry: './src/index.ts',
};

const PRIVACY_MEMORY_DENIED_MESSAGE = '隐私模式下不可读取或上传记忆';

function errorResult(tool: string, code: ErrorCode, message: string, data: unknown = null): PluginResult {
  const error = createAppError(code, message);
  return { ok: false, tool, data, message: error.message, error };
}

/** 隐私模式下记忆读取类工具的失败结果，不读取任何记忆条目 */
function privacyDeniedResult(tool: string): PluginResult {
  return errorResult(tool, 'PERMISSION_DENIED', PRIVACY_MEMORY_DENIED_MESSAGE);
}

/**
 * 把记忆服务的异常映射为统一 PluginError：
 * - 已带合法 ErrorCode 的异常保留原错误码与可重试标记；
 * - 服务层参数校验类文案映射为 PLUGIN_PARAM_INVALID，只读类映射为 PERMISSION_DENIED；
 * - 其余统一为 PLUGIN_FAILED。
 */
function fromServiceError(tool: string, error: unknown): PluginResult {
  if (typeof error === 'object' && error !== null) {
    const rawCode = (error as { code?: unknown }).code;
    if (isErrorCode(rawCode)) {
      const appError = toAppError(error, 'PLUGIN_FAILED');
      return { ok: false, tool, data: null, message: appError.message, error: appError };
    }
  }
  if (error instanceof Error) {
    const message = error.message;
    if (
      message.includes('不能为空') ||
      message.includes('不能超过') ||
      message.includes('非法记忆分类') ||
      message.includes('参数无效')
    ) {
      return errorResult(tool, 'PLUGIN_PARAM_INVALID', message);
    }
    if (message.includes('只读')) {
      return errorResult(tool, 'PERMISSION_DENIED', message);
    }
  }
  const appError = toAppError(error, 'PLUGIN_FAILED');
  return { ok: false, tool, data: null, message: appError.message, error: appError };
}

function normalizeArgs(args: unknown): Record<string, unknown> | null {
  if (args === undefined || args === null) return {};
  return isRecord(args) ? args : null;
}

function isMemoryCategory(value: unknown): value is MemoryCategory {
  return isOneOf(MEMORY_CATEGORIES, value);
}

interface RememberData {
  memoryId: string;
  entry: MemoryEntry;
}

interface MemoryListData {
  entries: MemoryEntry[];
}

interface ForgetData {
  forgotten: true;
  memoryId: string;
}

async function handleRememberFact(
  args: Record<string, unknown>,
  context: PluginContext,
): Promise<PluginResult> {
  const tool = 'remember_fact';

  const rawCategory = args.category;
  if (rawCategory === 'personality') {
    // 人格设定只读，仅设置页手动维护；对话与插件不得写入
    return errorResult(tool, 'PERMISSION_DENIED', '人格设定只读，无法通过对话写入');
  }
  if (rawCategory !== 'preference' && rawCategory !== 'fact') {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', '记忆分类仅支持 preference 或 fact');
  }

  if (typeof args.content !== 'string') {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', '记忆内容不能为空');
  }
  const content = args.content.trim();
  if (content.length === 0) {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', '记忆内容不能为空');
  }

  let tags: string[] | undefined;
  if (args.tags !== undefined) {
    if (!isStringArray(args.tags)) {
      return errorResult(tool, 'PLUGIN_PARAM_INVALID', '记忆标签必须为字符串数组');
    }
    tags = [...args.tags];
  }

  const memory = context.services?.memory;
  if (!memory || typeof memory.remember !== 'function') {
    return errorResult(tool, 'PLUGIN_FAILED', '宿主未提供本地记忆服务');
  }

  // 明确不传递 allowPersonalityWrite，确保插件无法改写人格设定
  const input: MemorySaveInput = {
    category: rawCategory,
    content,
    sourceSessionId: context.sessionId,
  };
  if (tags !== undefined) input.tags = tags;

  let entry: MemoryEntry;
  try {
    entry = await memory.remember(input);
  } catch (error) {
    return fromServiceError(tool, error);
  }
  if (!entry || typeof entry.id !== 'string' || entry.id.length === 0) {
    return errorResult(tool, 'PLUGIN_FAILED', '记忆服务返回了无效结果');
  }

  const data: RememberData = { memoryId: entry.id, entry };
  return {
    ok: true,
    tool,
    data,
    message: `已记住：${content.slice(0, 24)}`,
    cardType: 'memory',
    state: { state: 'success', emotion: 'happy' },
  };
}

async function handleRecallMemory(
  args: Record<string, unknown>,
  context: PluginContext,
): Promise<PluginResult> {
  const tool = 'recall_memory';

  // 隐私模式下不得读取记忆正文（双层防御：宿主也会过滤并拒绝该工具）
  if (context.appSettings?.privacy?.privacyMode === true) {
    return privacyDeniedResult(tool);
  }

  if (typeof args.query !== 'string') {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', '查询内容必须为字符串');
  }
  const query = args.query;

  let categories: MemoryCategory[] | undefined;
  if (args.categories !== undefined) {
    if (!Array.isArray(args.categories)) {
      return errorResult(tool, 'PLUGIN_PARAM_INVALID', '记忆分类不合法');
    }
    const parsed: MemoryCategory[] = [];
    for (const item of args.categories) {
      if (!isMemoryCategory(item)) {
        return errorResult(tool, 'PLUGIN_PARAM_INVALID', '记忆分类不合法');
      }
      parsed.push(item);
    }
    categories = parsed;
  }

  let limit: number = LIMITS.memoryInjectCount;
  if (args.limit !== undefined) {
    if (typeof args.limit !== 'number' || !Number.isFinite(args.limit)) {
      return errorResult(tool, 'PLUGIN_PARAM_INVALID', 'limit 参数必须为数字');
    }
    limit = clampInt(args.limit, 1, 20);
  }

  const memory = context.services?.memory;
  if (!memory || typeof memory.recall !== 'function') {
    return errorResult(tool, 'PLUGIN_FAILED', '宿主未提供本地记忆服务');
  }

  const options: MemoryRecallOptions = {
    categories,
    limit,
    maxChars: LIMITS.memoryInjectChars,
  };

  let result: MemoryEntry[];
  try {
    result = await memory.recall(query, options);
  } catch (error) {
    return fromServiceError(tool, error);
  }
  const entries = Array.isArray(result) ? result : [];

  const data: MemoryListData = { entries };
  return {
    ok: true,
    tool,
    data,
    message: entries.length > 0 ? `找到 ${entries.length} 条相关记忆` : '没有找到相关记忆',
    cardType: 'memory-list',
    state: { state: 'success', emotion: 'neutral' },
  };
}

async function handleForgetMemory(
  args: Record<string, unknown>,
  context: PluginContext,
): Promise<PluginResult> {
  const tool = 'forget_memory';

  const memoryId = typeof args.memoryId === 'string' ? args.memoryId.trim() : '';
  if (memoryId.length === 0) {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', '缺少记忆条目 ID');
  }

  const memory = context.services?.memory;
  if (!memory || typeof memory.forget !== 'function') {
    return errorResult(tool, 'PLUGIN_FAILED', '宿主未提供本地记忆服务');
  }

  let forgotten: boolean;
  try {
    forgotten = await memory.forget(memoryId);
  } catch (error) {
    return fromServiceError(tool, error);
  }

  if (!forgotten) {
    // 无法遗忘时区分“人格设定只读”与“条目不存在”
    if (typeof memory.list !== 'function') {
      return errorResult(tool, 'PLUGIN_FAILED', '宿主未提供本地记忆服务');
    }
    let entries: MemoryEntry[];
    try {
      entries = await memory.list();
    } catch (error) {
      return fromServiceError(tool, error);
    }
    const existing = (Array.isArray(entries) ? entries : []).find((entry) => entry.id === memoryId);
    if (existing && existing.category === 'personality') {
      return errorResult(tool, 'PERMISSION_DENIED', '人格设定只读，无法通过对话遗忘');
    }
    return errorResult(tool, 'MEMORY_NOT_FOUND', '未找到对应的记忆条目');
  }

  const data: ForgetData = { forgotten: true, memoryId };
  return {
    ok: true,
    tool,
    data,
    message: '已忘记这条记忆',
    cardType: 'memory',
    state: { state: 'success', emotion: 'calm' },
  };
}

async function handleListMemories(
  args: Record<string, unknown>,
  context: PluginContext,
): Promise<PluginResult> {
  const tool = 'list_memories';

  // 隐私模式下不得读取记忆正文（双层防御：宿主也会过滤并拒绝该工具）
  if (context.appSettings?.privacy?.privacyMode === true) {
    return privacyDeniedResult(tool);
  }

  let category: MemoryCategory | undefined;
  if (args.category !== undefined) {
    if (!isMemoryCategory(args.category)) {
      return errorResult(tool, 'PLUGIN_PARAM_INVALID', '记忆分类不合法');
    }
    category = args.category;
  }

  const memory = context.services?.memory;
  if (!memory || typeof memory.list !== 'function') {
    return errorResult(tool, 'PLUGIN_FAILED', '宿主未提供本地记忆服务');
  }

  let result: MemoryEntry[];
  try {
    result = await memory.list(category);
  } catch (error) {
    return fromServiceError(tool, error);
  }
  const entries = Array.isArray(result) ? result : [];

  const data: MemoryListData = { entries };
  return {
    ok: true,
    tool,
    data,
    message: `当前共有 ${entries.length} 条记忆`,
    cardType: 'memory-list',
    state: { state: 'success', emotion: 'neutral' },
  };
}

export const memoryPlugin: DeskBuddyPlugin = {
  manifest: memoryManifest,
  async execute(toolName, args, context): Promise<PluginResult> {
    try {
      if (context.signal?.aborted) {
        return errorResult(toolName, 'CHAT_CANCELLED', '本轮对话已取消');
      }
      const normalized = normalizeArgs(args);
      if (normalized === null) {
        return errorResult(toolName, 'PLUGIN_PARAM_INVALID', '工具参数必须是对象');
      }
      switch (toolName) {
        case 'remember_fact':
          return await handleRememberFact(normalized, context);
        case 'recall_memory':
          return await handleRecallMemory(normalized, context);
        case 'forget_memory':
          return await handleForgetMemory(normalized, context);
        case 'list_memories':
          return await handleListMemories(normalized, context);
        default:
          return errorResult(toolName, 'PLUGIN_PARAM_INVALID', `未知工具：${toolName}`);
      }
    } catch (error) {
      return fromServiceError(toolName, error);
    }
  },
};

export default memoryPlugin;
