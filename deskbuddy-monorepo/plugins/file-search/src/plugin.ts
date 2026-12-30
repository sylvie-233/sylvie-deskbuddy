import { validateToolArgs } from '@deskbuddy/core';
import type { DeskBuddyPlugin, PluginContext, PluginManifest, PluginResult } from '@deskbuddy/types';
import {
  CANCELED_MESSAGE,
  DEFAULT_MAX_RESULTS,
  PLUGIN_CARDS,
  PLUGIN_DESCRIPTION,
  PLUGIN_ENTRY,
  PLUGIN_ID,
  PLUGIN_NAME,
  PLUGIN_PERMISSIONS,
  PLUGIN_VERSION,
  SETTING_MAX_RESULTS,
  TOOL_NAMES,
} from './constants';
import { FileSearchError, isAbortError } from './errors';
import { logError, resolveAuthorizedDirs } from './services/host';
import { executeListDirectory } from './tools/listDirectory';
import { executeOpenFile } from './tools/openFile';
import { executeOpenFolder } from './tools/openFolder';
import { errorResult, formatValidationIssues } from './tools/resultHelpers';
import { TOOL_DEFINITION_MAP, TOOL_DEFINITIONS } from './tools/schemas';
import { executeSearchFiles } from './tools/searchFiles';
import type { ListDirectoryArgs, OpenPathArgs, SearchFilesArgs } from './types';

/** 插件清单（与 package 根目录 plugin.json 保持一致） */
export const fileSearchManifest: PluginManifest = {
  id: PLUGIN_ID,
  name: PLUGIN_NAME,
  version: PLUGIN_VERSION,
  description: PLUGIN_DESCRIPTION,
  permissions: [...PLUGIN_PERMISSIONS],
  tools: TOOL_DEFINITIONS,
  settings: [
    {
      key: SETTING_MAX_RESULTS,
      label: '单次最多返回',
      type: 'number',
      default: DEFAULT_MAX_RESULTS,
    },
  ],
  cards: [...PLUGIN_CARDS],
  hooks: {},
  entry: PLUGIN_ENTRY,
};

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return '未知错误';
}

function mapExecutionError(tool: string, error: unknown, context: PluginContext): PluginResult {
  if (error instanceof FileSearchError) {
    return errorResult(tool, error.code, error.message, error.retriable);
  }
  if (isAbortError(error) || context.signal?.aborted) {
    return errorResult(tool, 'CHAT_CANCELLED', CANCELED_MESSAGE);
  }
  logError(context.logger, 'file-search 工具执行失败', { tool, reason: describeError(error) });
  return errorResult(tool, 'PLUGIN_FAILED', '文件检索执行失败，请稍后重试');
}

/**
 * 插件统一执行入口：
 * 1. 校验工具名与入参 schema；
 * 2. 读取本次授权目录；
 * 3. 分发到具体工具，统一映射异常为 PluginResult。
 */
export async function executeFileSearchTool(
  toolName: string,
  args: unknown,
  context: PluginContext,
): Promise<PluginResult> {
  const definition = TOOL_DEFINITION_MAP.get(toolName);
  if (!definition) {
    return errorResult(
      toolName,
      'PLUGIN_PARAM_INVALID',
      typeof toolName === 'string' && toolName.length > 0 ? `未知工具：${toolName}` : '未知工具',
    );
  }

  if (context.signal?.aborted) {
    return errorResult(toolName, 'CHAT_CANCELLED', CANCELED_MESSAGE);
  }

  const issues = validateToolArgs(definition, args);
  if (issues.length > 0) {
    return errorResult(toolName, 'PLUGIN_PARAM_INVALID', formatValidationIssues(issues));
  }

  const authorizedDirs = resolveAuthorizedDirs(context);

  try {
    switch (toolName) {
      case TOOL_NAMES.searchFiles:
        return await executeSearchFiles(args as SearchFilesArgs, context, authorizedDirs);
      case TOOL_NAMES.listDirectory:
        return await executeListDirectory(args as ListDirectoryArgs, context, authorizedDirs);
      case TOOL_NAMES.openFile:
        return await executeOpenFile(args as OpenPathArgs, context, authorizedDirs);
      case TOOL_NAMES.openFolder:
        return await executeOpenFolder(args as OpenPathArgs, context, authorizedDirs);
      default:
        return errorResult(toolName, 'PLUGIN_PARAM_INVALID', `未知工具：${toolName}`);
    }
  } catch (error) {
    return mapExecutionError(toolName, error, context);
  }
}

/** 内置文件检索插件运行时实例 */
export const fileSearchPlugin: DeskBuddyPlugin = {
  manifest: fileSearchManifest,
  execute: executeFileSearchTool,
};
