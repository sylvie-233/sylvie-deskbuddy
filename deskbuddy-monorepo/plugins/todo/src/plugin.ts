import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  createAppError,
  createId,
  isFiniteNumber,
  isPathInside,
  isRecord,
  toAppError,
} from '@deskbuddy/core';
import type {
  DeskBuddyPlugin,
  ErrorCode,
  PluginContext,
  PluginManifest,
  PluginResult,
  TodoData,
  TodoItem,
  TodoListData,
  ToolDefinition,
} from '@deskbuddy/types';

const TODO_FILE_NAME = 'items.json';

const CREATE_TODO_TOOL: ToolDefinition = {
  name: 'create_todo',
  description: '记录一条本地待办事项',
  parameters: {
    type: 'object',
    properties: {
      text: {
        type: 'string',
        description: '待办内容',
      },
      dueAt: {
        type: 'number',
        description: '可选截止时间（毫秒时间戳，必须为正数）',
      },
    },
    required: ['text'],
    additionalProperties: false,
  },
};

const LIST_TODOS_TOOL: ToolDefinition = {
  name: 'list_todos',
  description: '列出本地待办事项（未完成优先，按截止/创建时间倒序）',
  parameters: {
    type: 'object',
    properties: {
      includeDone: {
        type: 'boolean',
        description: '是否包含已完成事项（默认包含）',
      },
    },
    additionalProperties: false,
  },
};

const COMPLETE_TODO_TOOL: ToolDefinition = {
  name: 'complete_todo',
  description: '把指定待办标记为已完成或恢复为未完成',
  parameters: {
    type: 'object',
    properties: {
      todoId: {
        type: 'string',
        description: '待办 ID',
      },
      done: {
        type: 'boolean',
        description: '目标完成状态（默认 true 标记完成）',
      },
    },
    required: ['todoId'],
    additionalProperties: false,
  },
};

const DELETE_TODO_TOOL: ToolDefinition = {
  name: 'delete_todo',
  description: '删除指定待办事项',
  parameters: {
    type: 'object',
    properties: {
      todoId: {
        type: 'string',
        description: '待办 ID',
      },
    },
    required: ['todoId'],
    additionalProperties: false,
  },
};

export const todoManifest: PluginManifest = {
  id: 'todo',
  name: '待办',
  version: '0.1.0',
  description: '记录与管理本地待办事项',
  permissions: ['fs:write'],
  tools: [CREATE_TODO_TOOL, LIST_TODOS_TOOL, COMPLETE_TODO_TOOL, DELETE_TODO_TOOL],
  settings: [],
  cards: ['todo', 'todo-list'],
  hooks: {},
  entry: './src/index.ts',
};

function errorResult(tool: string, code: ErrorCode, message: string, data: unknown = null): PluginResult {
  const error = createAppError(code, message);
  return { ok: false, tool, data, message: error.message, error };
}

function errnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function fsErrorResult(
  tool: string,
  error: unknown,
  permissionMessage: string,
  fallbackMessage: string,
): PluginResult {
  const code = errnoCode(error);
  if (code === 'EACCES' || code === 'EPERM') {
    return errorResult(tool, 'PERMISSION_DENIED', permissionMessage);
  }
  const appError = toAppError(error, 'PLUGIN_FAILED');
  return {
    ok: false,
    tool,
    data: null,
    message: appError.message || fallbackMessage,
    error: appError,
  };
}

function normalizeArgs(args: unknown): Record<string, unknown> | null {
  if (args === undefined || args === null) return {};
  return isRecord(args) ? args : null;
}

function resolveNow(context: PluginContext): number {
  const value = context.services.now();
  return Number.isFinite(value) ? value : 0;
}

interface TodoStorePaths {
  root: string;
  file: string;
}

function resolveTodoPaths(context: PluginContext): TodoStorePaths | null {
  const todoDir = context.services?.paths?.todoDir;
  if (typeof todoDir !== 'string' || todoDir.trim().length === 0) return null;
  const root = resolve(todoDir);
  return { root, file: join(root, TODO_FILE_NAME) };
}

function isTodoItem(value: unknown): value is TodoItem {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.text === 'string' &&
    typeof value.done === 'boolean' &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt) &&
    (value.dueAt === undefined || isFiniteNumber(value.dueAt))
  );
}

/** 读取待办数组；文件缺失、损坏或不是数组时回退为空数组 */
async function readTodos(filePath: string): Promise<TodoItem[]> {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch {
    return [];
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.trim().length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isTodoItem);
}

let tempSequence = 0;

function makeTempPath(root: string): string {
  tempSequence += 1;
  return join(root, `.${TODO_FILE_NAME}.${process.pid}.${tempSequence}.tmp`);
}

/** 原子写入待办数组：写同目录临时文件后重命名；Windows 占用/权限失败时删除旧文件重试 */
async function writeTodos(root: string, filePath: string, items: TodoItem[]): Promise<void> {
  if (!isPathInside(root, filePath)) {
    throw createAppError('PERMISSION_DENIED', '待办数据路径超出待办目录');
  }
  await mkdir(root, { recursive: true });
  const tempPath = makeTempPath(root);
  if (!isPathInside(root, tempPath)) {
    throw createAppError('PERMISSION_DENIED', '待办临时文件路径超出待办目录');
  }
  const payload = `${JSON.stringify(items, null, 2)}\n`;
  try {
    await writeFile(tempPath, payload, 'utf8');
    try {
      await rename(tempPath, filePath);
    } catch (error) {
      const code = errnoCode(error);
      if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY' || code === 'EEXIST') {
        await rm(filePath, { force: true });
        await rename(tempPath, filePath);
      } else {
        throw error;
      }
    }
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** 生成 `todo_` + 短 UUID；尽量避开已有 ID */
function createTodoId(existing: TodoItem[]): string {
  const used = new Set(existing.map((item) => item.id));
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const core = createId('').replace(/[^a-zA-Z0-9]/g, '');
    const id = `todo_${core.slice(0, 8)}`;
    if (!used.has(id)) return id;
  }
  const fallback = createId('').replace(/[^a-zA-Z0-9]/g, '');
  return `todo_${fallback.slice(0, 16)}`;
}

async function persistTodos(
  tool: string,
  paths: TodoStorePaths,
  items: TodoItem[],
): Promise<PluginResult | null> {
  try {
    await writeTodos(paths.root, paths.file, items);
    return null;
  } catch (error) {
    return fsErrorResult(tool, error, '没有权限写入待办数据', '保存待办失败');
  }
}

async function handleCreateTodo(
  args: Record<string, unknown>,
  context: PluginContext,
): Promise<PluginResult> {
  const tool = 'create_todo';

  if (typeof args.text !== 'string') {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', '待办内容不能为空');
  }
  const text = args.text.trim();
  if (text.length === 0) {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', '待办内容不能为空');
  }

  let dueAt: number | undefined;
  if (args.dueAt !== undefined) {
    if (typeof args.dueAt !== 'number' || !Number.isFinite(args.dueAt) || args.dueAt <= 0) {
      return errorResult(tool, 'PLUGIN_PARAM_INVALID', '截止时间不合法');
    }
    dueAt = args.dueAt;
  }

  const paths = resolveTodoPaths(context);
  if (paths === null) {
    return errorResult(tool, 'PLUGIN_FAILED', '待办目录未配置');
  }
  if (!isPathInside(paths.root, paths.file)) {
    return errorResult(tool, 'PERMISSION_DENIED', '待办数据路径超出待办目录');
  }

  const items = await readTodos(paths.file);
  const now = resolveNow(context);
  const item: TodoItem = {
    id: createTodoId(items),
    text,
    done: false,
    createdAt: now,
    updatedAt: now,
  };
  if (dueAt !== undefined) item.dueAt = dueAt;

  const next = [...items, item];
  const failure = await persistTodos(tool, paths, next);
  if (failure !== null) return failure;

  const data: TodoData = { todoId: item.id, item };
  return {
    ok: true,
    tool,
    data,
    message: `已记下待办：${text.slice(0, 30)}`,
    cardType: 'todo',
    state: { state: 'success', emotion: 'happy' },
  };
}

function compareTodoItems(a: TodoItem, b: TodoItem): number {
  if (a.done !== b.done) return a.done ? 1 : -1;
  const aTime = a.dueAt ?? a.createdAt;
  const bTime = b.dueAt ?? b.createdAt;
  if (aTime !== bTime) return bTime - aTime;
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

async function handleListTodos(
  args: Record<string, unknown>,
  context: PluginContext,
): Promise<PluginResult> {
  const tool = 'list_todos';

  let includeDone = true;
  if (args.includeDone !== undefined) {
    if (typeof args.includeDone !== 'boolean') {
      return errorResult(tool, 'PLUGIN_PARAM_INVALID', 'includeDone 参数必须为布尔值');
    }
    includeDone = args.includeDone;
  }

  const paths = resolveTodoPaths(context);
  if (paths === null) {
    return errorResult(tool, 'PLUGIN_FAILED', '待办目录未配置');
  }
  if (!isPathInside(paths.root, paths.file)) {
    return errorResult(tool, 'PERMISSION_DENIED', '待办数据路径超出待办目录');
  }

  const all = await readTodos(paths.file);
  const items = includeDone ? all : all.filter((item) => !item.done);
  items.sort(compareTodoItems);
  const unfinished = items.filter((item) => !item.done).length;

  const data: TodoListData = { items };
  return {
    ok: true,
    tool,
    data,
    message: `共有 ${items.length} 条待办，${unfinished} 条未完成`,
    cardType: 'todo-list',
    state: { state: 'success', emotion: 'neutral' },
  };
}

async function handleCompleteTodo(
  args: Record<string, unknown>,
  context: PluginContext,
): Promise<PluginResult> {
  const tool = 'complete_todo';

  const todoId = typeof args.todoId === 'string' ? args.todoId.trim() : '';
  if (todoId.length === 0) {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', '缺少待办 ID');
  }
  if (args.done !== undefined && typeof args.done !== 'boolean') {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', 'done 参数必须为布尔值');
  }
  const done = args.done ?? true;

  const paths = resolveTodoPaths(context);
  if (paths === null) {
    return errorResult(tool, 'PLUGIN_FAILED', '待办目录未配置');
  }
  if (!isPathInside(paths.root, paths.file)) {
    return errorResult(tool, 'PERMISSION_DENIED', '待办数据路径超出待办目录');
  }

  const items = await readTodos(paths.file);
  const index = items.findIndex((item) => item.id === todoId);
  const existing = index >= 0 ? items[index] : undefined;
  if (existing === undefined) {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', '未找到该待办');
  }

  const updated: TodoItem = {
    ...existing,
    done,
    updatedAt: resolveNow(context),
  };
  const next = [...items];
  next[index] = updated;

  const failure = await persistTodos(tool, paths, next);
  if (failure !== null) return failure;

  const data: TodoData = { todoId: updated.id, item: updated };
  return {
    ok: true,
    tool,
    data,
    message: done ? '待办已完成' : '已恢复为未完成',
    cardType: 'todo',
    state: { state: 'success', emotion: 'happy' },
  };
}

async function handleDeleteTodo(
  args: Record<string, unknown>,
  context: PluginContext,
): Promise<PluginResult> {
  const tool = 'delete_todo';

  const todoId = typeof args.todoId === 'string' ? args.todoId.trim() : '';
  if (todoId.length === 0) {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', '缺少待办 ID');
  }

  const paths = resolveTodoPaths(context);
  if (paths === null) {
    return errorResult(tool, 'PLUGIN_FAILED', '待办目录未配置');
  }
  if (!isPathInside(paths.root, paths.file)) {
    return errorResult(tool, 'PERMISSION_DENIED', '待办数据路径超出待办目录');
  }

  const items = await readTodos(paths.file);
  if (!items.some((item) => item.id === todoId)) {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', '未找到该待办');
  }

  const next = items.filter((item) => item.id !== todoId);
  const failure = await persistTodos(tool, paths, next);
  if (failure !== null) return failure;

  return {
    ok: true,
    tool,
    data: { todoId, deleted: true },
    message: '已删除待办',
    cardType: 'todo-list',
    state: { state: 'success', emotion: 'neutral' },
  };
}

export const todoPlugin: DeskBuddyPlugin = {
  manifest: todoManifest,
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
        case 'create_todo':
          return await handleCreateTodo(normalized, context);
        case 'list_todos':
          return await handleListTodos(normalized, context);
        case 'complete_todo':
          return await handleCompleteTodo(normalized, context);
        case 'delete_todo':
          return await handleDeleteTodo(normalized, context);
        default:
          return errorResult(toolName, 'PLUGIN_PARAM_INVALID', `未知工具：${toolName}`);
      }
    } catch (error) {
      return fsErrorResult(toolName, error, '没有权限访问待办数据', '待办插件执行失败');
    }
  },
};

export default todoPlugin;
