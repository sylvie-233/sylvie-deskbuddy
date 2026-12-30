import type { FileSortMode } from '@deskbuddy/core';
import type { FileMeta, FileSizeRange, FileTimeRange, PluginLogger } from '@deskbuddy/types';

/** search_files 工具入参（与 JSON Schema 对应） */
export interface SearchFilesArgs {
  query?: string;
  extensions?: string[];
  timeRange?: FileTimeRange;
  sizeRange?: FileSizeRange;
  limit?: number;
  directory?: string;
  sort?: FileSortMode;
}

/** list_directory 工具入参 */
export interface ListDirectoryArgs {
  path?: string;
}

/** open_file / open_folder 工具入参 */
export interface OpenPathArgs {
  path: string;
}

/** 搜索服务可选项（供插件与单元测试注入） */
export interface SearchFilesOptions {
  signal?: AbortSignal;
  logger?: PluginLogger;
  /** 最大目录深度，默认 12 */
  maxDepth?: number;
  /** 最大扫描条目数，默认 20000 */
  maxScannedEntries?: number;
  /** 排序方式，默认 modified_desc */
  sort?: FileSortMode;
}

/** 搜索服务结果（与 FileSearchData 结构一致） */
export interface SearchFilesServiceResult {
  files: FileMeta[];
  total: number;
  truncated: boolean;
}

/** 目录浏览服务可选项 */
export interface ListDirectoryOptions {
  signal?: AbortSignal;
  logger?: PluginLogger;
  /** 单次最多返回条目数，默认 200 */
  maxEntries?: number;
}
