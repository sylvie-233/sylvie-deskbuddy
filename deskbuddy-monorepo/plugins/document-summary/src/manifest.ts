import { LIMITS } from '@deskbuddy/core';
import type { JsonSchema, PluginManifest, PluginSettingDef, ToolDefinition } from '@deskbuddy/types';

/** 插件标识与清单常量（plugin.json 必须与本清单保持一致） */
export const DOCUMENT_SUMMARY_PLUGIN_ID = 'document-summary';
export const DOCUMENT_SUMMARY_PLUGIN_NAME = '文档摘要';
export const DOCUMENT_SUMMARY_PLUGIN_VERSION = '0.1.0';
export const DOCUMENT_SUMMARY_PLUGIN_DESCRIPTION =
  '读取授权目录内文档并生成要点摘要；上传正文前需用户确认，隐私模式不读取正文。';

/** 设置项：默认发送给模型的文本字符上限 */
export const DEFAULT_MAX_CHARS_SETTING_KEY = 'defaultMaxChars';
export const DEFAULT_MAX_CHARS_SETTING_VALUE = 12_000;

/** 工具参数边界 */
export const MIN_MAX_CHARS = 500;
export const MAX_MAX_CHARS = LIMITS.documentMaxChars;
export const DEFAULT_MAX_LENGTH = 600;
export const MIN_MAX_LENGTH = 100;
export const MAX_MAX_LENGTH = 2_000;

const READ_DOCUMENT_PARAMETERS: JsonSchema = {
  type: 'object',
  description: 'read_document 入参',
  properties: {
    path: {
      type: 'string',
      description: '授权目录内文档的绝对路径',
    },
    maxChars: {
      type: 'number',
      description: '返回文本的最大字符数（500-20000，默认取插件设置 defaultMaxChars）',
      minimum: MIN_MAX_CHARS,
      maximum: MAX_MAX_CHARS,
      default: DEFAULT_MAX_CHARS_SETTING_VALUE,
    },
  },
  required: ['path'],
  additionalProperties: false,
};

const READ_DOCUMENT_RESULT_SCHEMA: JsonSchema = {
  type: 'object',
  description: 'read_document 返回数据',
  properties: {
    document: {
      type: 'object',
      description: '统一文档解析结果（DocumentParseResult）',
    },
  },
  required: ['document'],
  additionalProperties: false,
};

const SUMMARIZE_DOCUMENT_PARAMETERS: JsonSchema = {
  type: 'object',
  description: 'summarize_document 入参',
  properties: {
    path: {
      type: 'string',
      description: '授权目录内文档的绝对路径',
    },
    maxLength: {
      type: 'number',
      description: '摘要目标长度（100-2000 字符，默认 600）',
      minimum: MIN_MAX_LENGTH,
      maximum: MAX_MAX_LENGTH,
      default: DEFAULT_MAX_LENGTH,
    },
    maxChars: {
      type: 'number',
      description: '发送给模型的文本最大字符数（500-20000，默认取插件设置 defaultMaxChars）',
      minimum: MIN_MAX_CHARS,
      maximum: MAX_MAX_CHARS,
      default: DEFAULT_MAX_CHARS_SETTING_VALUE,
    },
  },
  required: ['path'],
  additionalProperties: false,
};

const SUMMARIZE_DOCUMENT_RESULT_SCHEMA: JsonSchema = {
  type: 'object',
  description: 'summarize_document 返回数据',
  properties: {
    summary: {
      type: 'string',
      description: '要点摘要正文',
    },
    sourcePath: {
      type: 'string',
      description: '来源文档的真实绝对路径',
    },
    fileName: {
      type: 'string',
      description: '来源文件名',
    },
    truncated: {
      type: 'boolean',
      description: '发送给模型的文本是否经过截断',
    },
  },
  required: ['summary', 'sourcePath'],
  additionalProperties: false,
};

const readDocumentTool: ToolDefinition = {
  name: 'read_document',
  description:
    '读取授权目录内文档（txt/md/pdf/docx/xlsx/csv）的正文与元数据；返回文本会发送给模型，受隐私模式与上传前确认约束。',
  parameters: READ_DOCUMENT_PARAMETERS,
  resultSchema: READ_DOCUMENT_RESULT_SCHEMA,
};

const summarizeDocumentTool: ToolDefinition = {
  name: 'summarize_document',
  description:
    '解析授权目录内文档并经宿主调用模型生成要点摘要；正文上传前需用户确认，隐私模式下不读取正文。',
  parameters: SUMMARIZE_DOCUMENT_PARAMETERS,
  resultSchema: SUMMARIZE_DOCUMENT_RESULT_SCHEMA,
};

const defaultMaxCharsSetting: PluginSettingDef = {
  key: DEFAULT_MAX_CHARS_SETTING_KEY,
  label: '默认发送给模型的文本上限（字符）',
  type: 'number',
  default: DEFAULT_MAX_CHARS_SETTING_VALUE,
};

/** 插件清单（与 package 根目录 plugin.json 完全一致） */
export const documentSummaryManifest: PluginManifest = {
  id: DOCUMENT_SUMMARY_PLUGIN_ID,
  name: DOCUMENT_SUMMARY_PLUGIN_NAME,
  version: DOCUMENT_SUMMARY_PLUGIN_VERSION,
  description: DOCUMENT_SUMMARY_PLUGIN_DESCRIPTION,
  permissions: ['fs:read', 'llm:summarize'],
  tools: [readDocumentTool, summarizeDocumentTool],
  settings: [defaultMaxCharsSetting],
  cards: ['document-summary', 'document-read'],
  hooks: {},
  entry: './src/index.ts',
};
