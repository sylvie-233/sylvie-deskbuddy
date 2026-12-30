import { createId, isRecord } from '@deskbuddy/core';
import type { ToastKind } from '@deskbuddy/react';
import type {
  AppError,
  InvokeToolRequest,
  PluginResult,
} from '@deskbuddy/types';
import { useChatStore } from '../stores/chatStore';
import type { ToolCardEntry } from '../stores/chatStore';
import { messageFromError } from './errors';

/** 工具卡片交互动作：统一经 dispatchToolAction 兜底处理 */
export type ToolAction =
  | { type: 'open_file'; path: string }
  | { type: 'open_folder'; path: string }
  | { type: 'summarize_document'; path: string; maxLength?: number }
  | { type: 'create_note'; title?: string; content: string }
  | { type: 'complete_todo'; id: string; done: boolean }
  | { type: 'delete_todo'; id: string }
  | { type: 'invoke'; pluginId: string; tool: string; args: unknown };

export interface ToolActionOutcome {
  ok: boolean;
  result?: PluginResult;
  error?: AppError;
}

function notify(text: string, kind: ToastKind = 'info'): void {
  useChatStore.getState().pushToast(text, kind);
}

function errorFromResult(result: PluginResult): AppError {
  if (result.error) {
    return {
      code: result.error.code,
      message: result.error.message || result.message || '插件执行失败',
      retriable: result.error.retriable,
    };
  }
  return {
    code: 'PLUGIN_FAILED',
    message: result.message || '插件执行失败',
    retriable: true,
  };
}

function buildToolRequest(
  pluginId: string,
  tool: string,
  args: unknown,
  sessionId?: string | null,
): InvokeToolRequest {
  return {
    pluginId,
    tool,
    args,
    ...(typeof sessionId === 'string' && sessionId.length > 0 ? { sessionId } : {}),
  };
}

async function invokePluginToolRaw(
  pluginId: string,
  tool: string,
  args: unknown,
  sessionId: string | null | undefined,
  options: { silentFailure?: boolean } = {},
): Promise<PluginResult> {
  try {
    const result = await window.deskBuddy.agent.invokePluginTool(
      buildToolRequest(pluginId, tool, args, sessionId),
    );
    if (!result || typeof result !== 'object') {
      const message = '插件未返回有效结果';
      if (!options.silentFailure) notify(message, 'error');
      return {
        ok: false,
        tool,
        data: null,
        message,
        error: { code: 'PLUGIN_FAILED', message, retriable: true },
      };
    }
    if (!result.ok && !options.silentFailure) {
      notify(result.error?.message || result.message || '插件执行失败', 'error');
    }
    return result;
  } catch (error) {
    const message = messageFromError(error, '插件调用失败');
    if (!options.silentFailure) notify(message, 'error');
    return {
      ok: false,
      tool,
      data: null,
      message,
      error: { code: 'INTERNAL_ERROR', message, retriable: true },
    };
  }
}

async function openPath(
  path: string,
  kind: 'file' | 'folder',
): Promise<ToolActionOutcome> {
  const target = typeof path === 'string' ? path.trim() : '';
  const label = kind === 'file' ? '文件' : '文件夹';
  if (target.length === 0) {
    notify(`路径为空，无法打开${label}`, 'error');
    return { ok: false, error: { code: 'PLUGIN_PARAM_INVALID', message: '路径为空', retriable: false } };
  }
  try {
    const result =
      kind === 'file'
        ? await window.deskBuddy.fs.openFile(target)
        : await window.deskBuddy.fs.openFolder(target);
    if (!result || result.opened !== true) {
      const message = `无法打开${label}：${target}`;
      notify(message, 'error');
      return { ok: false, error: { code: 'INTERNAL_ERROR', message, retriable: true } };
    }
    return { ok: true };
  } catch (error) {
    const message = `打开${label}失败：${messageFromError(error)}`;
    notify(message, 'error');
    return { ok: false, error: { code: 'INTERNAL_ERROR', message, retriable: true } };
  }
}

async function summarizeDocument(
  path: string,
  maxLength: number | undefined,
  card: ToolCardEntry | null | undefined,
  sessionId: string | null | undefined,
): Promise<ToolActionOutcome> {
  const target = typeof path === 'string' ? path.trim() : '';
  if (target.length === 0) {
    const message = '文件路径为空，无法生成摘要';
    notify(message, 'error');
    return { ok: false, error: { code: 'PLUGIN_PARAM_INVALID', message, retriable: false } };
  }
  const args: Record<string, unknown> = { path: target };
  if (typeof maxLength === 'number' && Number.isFinite(maxLength) && maxLength > 0) {
    args.maxLength = Math.floor(maxLength);
  }
  const contextSessionId = card?.sessionId ?? sessionId ?? null;
  const result = await invokePluginToolRaw(
    'document-summary',
    'summarize_document',
    args,
    contextSessionId,
  );
  if (!result.ok) {
    return { ok: false, result, error: errorFromResult(result) };
  }
  useChatStore.getState().addToolCard({
    callId: createId('manual-summary'),
    pluginId: 'document-summary',
    pluginName: '文档摘要',
    tool: 'summarize_document',
    args,
    status: 'done',
    result,
    sessionId: contextSessionId,
  });
  notify('摘要已生成', 'success');
  return { ok: true, result };
}

async function handleTodoToggle(
  todoId: string,
  done: boolean,
  card: ToolCardEntry | null | undefined,
  sessionId: string | null | undefined,
): Promise<ToolActionOutcome> {
  const id = typeof todoId === 'string' ? todoId.trim() : '';
  if (id.length === 0) {
    const message = '待办 ID 缺失，无法更新待办状态';
    notify(message, 'error');
    return { ok: false, error: { code: 'PLUGIN_PARAM_INVALID', message, retriable: false } };
  }
  const contextSessionId = card?.sessionId ?? sessionId ?? null;
  // 实际 todo 插件 schema 要求 todoId；ToolResultCard 默认回调传入的是 { id, done }
  const result = await invokePluginToolRaw(
    'todo',
    'complete_todo',
    { todoId: id, done },
    contextSessionId,
  );
  if (!result.ok) {
    return { ok: false, result, error: errorFromResult(result) };
  }
  const listResult = await invokePluginToolRaw(
    'todo',
    'list_todos',
    { includeDone: true },
    contextSessionId,
    { silentFailure: true },
  );
  if (listResult.ok) {
    const store = useChatStore.getState();
    if (card) {
      store.replaceToolCard(card.callId, {
        pluginId: 'todo',
        tool: 'list_todos',
        result: listResult,
        args: { includeDone: true },
      });
    } else {
      store.addToolCard({
        callId: createId('manual-todo'),
        pluginId: 'todo',
        pluginName: '待办',
        tool: 'list_todos',
        args: { includeDone: true },
        status: 'done',
        result: listResult,
        sessionId: contextSessionId,
      });
    }
    notify(done ? '待办已完成' : '待办已恢复为未完成', 'success');
  } else {
    notify('待办已更新，但刷新列表失败，请重新发起查询', 'error');
  }
  return { ok: true, result };
}

async function handleTodoDelete(
  todoId: string,
  card: ToolCardEntry | null | undefined,
  sessionId: string | null | undefined,
): Promise<ToolActionOutcome> {
  const id = typeof todoId === 'string' ? todoId.trim() : '';
  if (id.length === 0) {
    const message = '待办 ID 缺失，无法删除待办';
    notify(message, 'error');
    return { ok: false, error: { code: 'PLUGIN_PARAM_INVALID', message, retriable: false } };
  }
  const contextSessionId = card?.sessionId ?? sessionId ?? null;
  const result = await invokePluginToolRaw(
    'todo',
    'delete_todo',
    { todoId: id },
    contextSessionId,
  );
  if (!result.ok) {
    return { ok: false, result, error: errorFromResult(result) };
  }
  const listResult = await invokePluginToolRaw(
    'todo',
    'list_todos',
    { includeDone: true },
    contextSessionId,
    { silentFailure: true },
  );
  if (listResult.ok) {
    const store = useChatStore.getState();
    if (card) {
      store.replaceToolCard(card.callId, {
        pluginId: 'todo',
        tool: 'list_todos',
        result: listResult,
        args: { includeDone: true },
      });
    } else {
      store.addToolCard({
        callId: createId('manual-todo'),
        pluginId: 'todo',
        pluginName: '待办',
        tool: 'list_todos',
        args: { includeDone: true },
        status: 'done',
        result: listResult,
        sessionId: contextSessionId,
      });
    }
    notify('待办已删除', 'success');
  } else {
    notify('待办已删除，但刷新列表失败，请重新发起查询', 'error');
  }
  return { ok: true, result };
}

function normalizeTodoId(args: Record<string, unknown>): string {
  if (typeof args.todoId === 'string' && args.todoId.trim().length > 0) {
    return args.todoId.trim();
  }
  if (typeof args.id === 'string' && args.id.trim().length > 0) {
    return args.id.trim();
  }
  return '';
}

async function dispatchInvoke(
  pluginId: string,
  tool: string,
  args: unknown,
  card: ToolCardEntry | null | undefined,
  sessionId: string | null | undefined,
): Promise<ToolActionOutcome> {
  const argsRecord: Record<string, unknown> = isRecord(args) ? args : {};
  if (pluginId === 'file-search' && tool === 'open_file') {
    const path = typeof argsRecord.path === 'string' ? argsRecord.path : '';
    return dispatchToolAction({ type: 'open_file', path }, card, sessionId);
  }
  if (pluginId === 'file-search' && tool === 'open_folder') {
    const path = typeof argsRecord.path === 'string' ? argsRecord.path : '';
    return dispatchToolAction({ type: 'open_folder', path }, card, sessionId);
  }
  if (pluginId === 'document-summary' && tool === 'summarize_document') {
    const path = typeof argsRecord.path === 'string' ? argsRecord.path : '';
    const maxLength =
      typeof argsRecord.maxLength === 'number'
        ? argsRecord.maxLength
        : typeof argsRecord.maxChars === 'number'
          ? argsRecord.maxChars
          : undefined;
    return summarizeDocument(path, maxLength, card, sessionId);
  }
  if (pluginId === 'todo' && tool === 'complete_todo') {
    const todoId = normalizeTodoId(argsRecord);
    const done = typeof argsRecord.done === 'boolean' ? argsRecord.done : true;
    return handleTodoToggle(todoId, done, card, sessionId);
  }
  if (pluginId === 'todo' && tool === 'delete_todo') {
    const todoId = normalizeTodoId(argsRecord);
    return handleTodoDelete(todoId, card, sessionId);
  }
  // note create_note 与其余工具：直接透传 invokePluginTool
  const contextSessionId = card?.sessionId ?? sessionId ?? null;
  const result = await invokePluginToolRaw(pluginId, tool, args, contextSessionId);
  return result.ok
    ? { ok: true, result }
    : { ok: false, result, error: errorFromResult(result) };
}

/**
 * 统一处理工具卡片回调：
 * - 文件/目录：fs.openFile / fs.openFolder；
 * - 文档摘要：invokePluginTool(document-summary.summarize_document) 并追加摘要卡片；
 * - 待办：归一化 todoId 后 invokePluginTool，并刷新卡片为最新列表；
 * - 其他（含 note.create_note）：统一透传 invokePluginTool。
 */
export async function dispatchToolAction(
  action: ToolAction,
  card?: ToolCardEntry | null,
  sessionId?: string | null,
): Promise<ToolActionOutcome> {
  if (!action || typeof action !== 'object') {
    return { ok: false, error: { code: 'INTERNAL_ERROR', message: '无效的工具动作', retriable: false } };
  }
  const contextSessionId = card?.sessionId ?? sessionId ?? null;
  switch (action.type) {
    case 'open_file':
      return openPath(action.path, 'file');
    case 'open_folder':
      return openPath(action.path, 'folder');
    case 'summarize_document':
      return summarizeDocument(action.path, action.maxLength, card, contextSessionId);
    case 'create_note': {
      const args: Record<string, unknown> = { content: action.content };
      if (typeof action.title === 'string' && action.title.trim().length > 0) {
        args.title = action.title.trim();
      }
      const result = await invokePluginToolRaw('note', 'create_note', args, contextSessionId);
      return result.ok
        ? { ok: true, result }
        : { ok: false, result, error: errorFromResult(result) };
    }
    case 'complete_todo':
      return handleTodoToggle(action.id, action.done, card, contextSessionId);
    case 'delete_todo':
      return handleTodoDelete(action.id, card, contextSessionId);
    case 'invoke':
      return dispatchInvoke(
        action.pluginId,
        action.tool,
        action.args,
        card,
        contextSessionId,
      );
    default:
      return { ok: false, error: { code: 'INTERNAL_ERROR', message: '未知的工具动作', retriable: false } };
  }
}
