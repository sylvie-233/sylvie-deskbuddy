import type { ToolDefinition } from '@deskbuddy/types';
import { TOOL_NAMES } from '../constants';

export const SEARCH_FILES_TOOL: ToolDefinition = {
  name: TOOL_NAMES.searchFiles,
  description:
    '在已授权目录内递归搜索文件，可按文件名关键词、扩展名、修改时间范围和大小范围筛选，返回匹配的文件列表。时间使用毫秒时间戳，大小使用字节；结果会按排序方式截断到上限。',
  parameters: {
    type: 'object',
    description: '文件搜索条件（全部字段可选）',
    properties: {
      query: {
        type: 'string',
        description: '文件名关键词；空格分隔表示多个关键词都需匹配，不区分大小写',
      },
      extensions: {
        type: 'array',
        description: '扩展名筛选，例如 ["pdf", "docx"]；忽略大小写与前导点',
        items: { type: 'string' },
      },
      timeRange: {
        type: 'object',
        description: '修改时间范围（毫秒时间戳，闭区间）',
        properties: {
          from: { type: 'number', description: '起始时间（含）' },
          to: { type: 'number', description: '结束时间（含）' },
        },
        additionalProperties: false,
      },
      sizeRange: {
        type: 'object',
        description: '文件大小范围（字节，闭区间）',
        properties: {
          min: { type: 'number', description: '最小字节数（含）' },
          max: { type: 'number', description: '最大字节数（含）' },
        },
        additionalProperties: false,
      },
      limit: {
        type: 'number',
        description: '最多返回条数，会被限制在 1~100；省略时使用插件设置或默认 20',
      },
      directory: {
        type: 'string',
        description: '限定搜索的目录，必须位于已授权目录内；省略时搜索全部授权目录',
      },
      sort: {
        type: 'string',
        enum: ['modified_desc', 'modified_asc', 'name_asc', 'size_desc'],
        description: '排序方式：modified_desc 修改时间降序（默认）、modified_asc 修改时间升序、name_asc 名称升序、size_desc 大小降序',
      },
    },
    additionalProperties: false,
  },
};

export const LIST_DIRECTORY_TOOL: ToolDefinition = {
  name: TOOL_NAMES.listDirectory,
  description:
    '列出指定目录下的直接子项（文件夹与文件），用于逐级浏览已授权目录；省略 path 时返回已授权根目录列表。',
  parameters: {
    type: 'object',
    description: '目录浏览参数',
    properties: {
      path: {
        type: 'string',
        description: '要浏览的目录路径，必须位于已授权目录内；省略时返回已授权根目录列表',
      },
    },
    additionalProperties: false,
  },
};

export const OPEN_FILE_TOOL: ToolDefinition = {
  name: TOOL_NAMES.openFile,
  description: '使用系统默认程序打开授权目录内的文件。',
  parameters: {
    type: 'object',
    description: '打开文件参数',
    properties: {
      path: {
        type: 'string',
        description: '要打开的文件路径，必须位于已授权目录内',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
};

export const OPEN_FOLDER_TOOL: ToolDefinition = {
  name: TOOL_NAMES.openFolder,
  description: '在系统文件管理器中打开指定目录，或指定文件所在的目录。',
  parameters: {
    type: 'object',
    description: '打开所在目录参数',
    properties: {
      path: {
        type: 'string',
        description: '文件或目录路径，必须位于已授权目录内；若为文件则打开其所在目录',
      },
    },
    required: ['path'],
    additionalProperties: false,
  },
};

/** 插件暴露的全部工具定义（顺序与清单一致） */
export const TOOL_DEFINITIONS: ToolDefinition[] = [
  SEARCH_FILES_TOOL,
  LIST_DIRECTORY_TOOL,
  OPEN_FILE_TOOL,
  OPEN_FOLDER_TOOL,
];

export const TOOL_DEFINITION_MAP: ReadonlyMap<string, ToolDefinition> = new Map(
  TOOL_DEFINITIONS.map((definition) => [definition.name, definition]),
);
