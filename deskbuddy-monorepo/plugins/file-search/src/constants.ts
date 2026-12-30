import { LIMITS } from '@deskbuddy/core';
import type { PluginPermission } from '@deskbuddy/types';

/** 插件唯一标识（与 plugin.json 保持一致） */
export const PLUGIN_ID = 'file-search';
export const PLUGIN_NAME = '文件检索';
export const PLUGIN_VERSION = '0.1.0';
export const PLUGIN_DESCRIPTION = '在已授权目录内搜索文件、浏览目录，并打开文件或所在文件夹';
export const PLUGIN_ENTRY = './src/index.ts';

/** 权限：仅读取授权目录，以及调用系统默认程序打开文件/目录 */
export const PLUGIN_PERMISSIONS: PluginPermission[] = ['fs:read', 'fs:open-external'];

/** 插件可返回的结果卡片类型 */
export const PLUGIN_CARDS: string[] = ['file-list', 'directory-list', 'file-open'];

/** 工具名常量（模型可见名称，与文档 5.6 一致） */
export const TOOL_NAMES = {
  searchFiles: 'search_files',
  listDirectory: 'list_directory',
  openFile: 'open_file',
  openFolder: 'open_folder',
} as const;

export type FileSearchToolName = (typeof TOOL_NAMES)[keyof typeof TOOL_NAMES];

/** 插件设置项：单次最多返回条数 */
export const SETTING_MAX_RESULTS = 'maxResults';
export const DEFAULT_MAX_RESULTS = LIMITS.fileSearchLimit;

/** 单次搜索返回条数硬上限（默认 20，可在 1~100 之间调整） */
export const MIN_SEARCH_LIMIT = 1;
export const MAX_SEARCH_LIMIT = 100;

/** 递归搜索安全上限：最大目录深度与最多扫描条目数 */
export const MAX_SEARCH_DEPTH = 12;
export const MAX_SCANNED_ENTRIES = 20000;

/** 目录浏览单次最多返回条目数 */
export const MAX_DIRECTORY_ENTRIES = 200;

/** 统一的“尚未授权目录”提示文案 */
export const NO_AUTHORIZED_DIRS_MESSAGE = '尚未授权任何目录，请先在设置中添加授权目录';

export const EMPTY_SEARCH_MESSAGE = '没有找到符合条件的文件';
export const OPEN_FILE_FAILED_MESSAGE = '无法打开文件';
export const OPEN_FOLDER_FAILED_MESSAGE = '无法打开所在目录';
export const OPEN_FOLDER_SUCCESS_MESSAGE = '已在文件管理器中打开所在目录';
export const CANCELED_MESSAGE = '操作已取消';
