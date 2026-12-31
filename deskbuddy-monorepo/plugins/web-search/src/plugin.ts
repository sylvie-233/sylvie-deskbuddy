import {
  ERROR_RETRIABLE,
  defaultErrorMessage,
  isRecord,
  toAppError,
  validateToolArgs,
} from '@deskbuddy/core';
import type {
  DeskBuddyPlugin,
  ErrorCode,
  PluginContext,
  PluginManifest,
  PluginResult,
  ToolDefinition,
} from '@deskbuddy/types';
import {
  fetchWebPage,
  resolveSearchSettings,
  searchWeb,
} from './network';

const WEB_SEARCH_TOOL: ToolDefinition = {
  name: 'web_search',
  description:
    '联网搜索公开网页，返回标题、链接与摘要；适合查询实时信息、新闻、文档与事实。查询会发送给外部搜索服务，隐私模式下不可用。',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: '搜索关键词或问题（1-300 字符）',
        minLength: 1,
        maxLength: 300,
      },
      maxResults: {
        type: 'number',
        description: '返回结果条数（1-10，默认 5）',
        minimum: 1,
        maximum: 10,
      },
      site: {
        type: 'string',
        description: '可选：仅搜索指定网站域名，如 github.com',
      },
    },
    required: ['query'],
    additionalProperties: false,
  },
};

const FETCH_URL_TOOL: ToolDefinition = {
  name: 'fetch_url',
  description:
    '读取指定公开网页（仅 http/https）并提取正文，用于进一步查看搜索结果或文档页面；不适合需要登录的页面。隐私模式下不可用。',
  parameters: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: '要读取的网页地址（仅 http/https）',
        minLength: 1,
        maxLength: 2048,
      },
      maxChars: {
        type: 'number',
        description: '最多返回的正文字符数（500-12000，默认 4000）',
        minimum: 500,
        maximum: 12000,
      },
    },
    required: ['url'],
    additionalProperties: false,
  },
};

export const webSearchManifest: PluginManifest = {
  id: 'web-search',
  name: '联网搜索',
  version: '0.1.0',
  description: '联网搜索公开网页并读取网页正文（需要网络连接）',
  permissions: ['network:custom'],
  tools: [WEB_SEARCH_TOOL, FETCH_URL_TOOL],
  settings: [
    {
      key: 'provider',
      label: '搜索提供方',
      type: 'select',
      default: 'bing',
      options: [
        { label: '必应 RSS（免密钥）', value: 'bing' },
        { label: 'SearXNG 实例', value: 'searxng' },
      ],
    },
    {
      key: 'region',
      label: '搜索地区/语言',
      type: 'string',
      default: 'zh-CN',
      placeholder: 'zh-CN 或 en-US',
    },
    {
      key: 'maxResults',
      label: '默认结果条数（1-10）',
      type: 'number',
      default: 5,
    },
    {
      key: 'timeoutMs',
      label: '请求超时毫秒（2000-30000）',
      type: 'number',
      default: 15000,
    },
    {
      key: 'searxngBaseUrl',
      label: 'SearXNG 地址（启用该提供方时必填）',
      type: 'string',
      default: '',
      placeholder: 'https://searx.example.com',
    },
  ],
  cards: ['web-search', 'web-page'],
  hooks: {},
  entry: './src/index.ts',
};

const TOOL_DEFINITION_MAP = new Map<string, ToolDefinition>([
  [WEB_SEARCH_TOOL.name, WEB_SEARCH_TOOL],
  [FETCH_URL_TOOL.name, FETCH_URL_TOOL],
]);

function errorResult(
  tool: string,
  code: ErrorCode,
  message?: string,
  retriable?: boolean,
): PluginResult<null> {
  const text =
    typeof message === 'string' && message.trim().length > 0
      ? message
      : defaultErrorMessage(code);
  return {
    ok: false,
    tool,
    data: null,
    message: text,
    error: {
      code,
      message: text,
      retriable: retriable ?? ERROR_RETRIABLE[code] ?? false,
    },
  };
}

function formatValidationIssues(issues: { path: string; message: string }[]): string {
  const first = issues[0];
  if (!first) return '工具参数不合法';
  return `工具参数不合法：${first.path} ${first.message}`;
}

function isPrivacyMode(context: PluginContext): boolean {
  return context.appSettings?.privacy?.privacyMode === true;
}

export async function executeWebSearchTool(
  toolName: string,
  args: unknown,
  context: PluginContext,
): Promise<PluginResult> {
  const definition = TOOL_DEFINITION_MAP.get(toolName);
  if (!definition) {
    return errorResult(toolName, 'PLUGIN_PARAM_INVALID', `未知工具：${toolName}`);
  }
  if (context.signal?.aborted) {
    return errorResult(toolName, 'CHAT_CANCELLED', '本轮对话已取消');
  }
  const issues = validateToolArgs(definition, args);
  if (issues.length > 0) {
    return errorResult(toolName, 'PLUGIN_PARAM_INVALID', formatValidationIssues(issues));
  }
  if (isPrivacyMode(context)) {
    return errorResult(
      toolName,
      'PERMISSION_DENIED',
      '隐私模式下已禁用联网搜索与网页读取，请先在设置中关闭隐私模式',
    );
  }

  const record = isRecord(args) ? args : {};
  const settings = resolveSearchSettings(
    isRecord(context.pluginSettings) ? context.pluginSettings : {},
  );
  try {
    if (toolName === 'web_search') {
      const query = typeof record.query === 'string' ? record.query.trim() : '';
      if (query.length === 0) {
        return errorResult(toolName, 'PLUGIN_PARAM_INVALID', '搜索关键词不能为空');
      }
      const site = typeof record.site === 'string' ? record.site : undefined;
      const maxResults =
        typeof record.maxResults === 'number' && Number.isFinite(record.maxResults)
          ? record.maxResults
          : undefined;
      const data = await searchWeb(
        { query, site, maxResults },
        settings,
        { signal: context.signal },
      );
      const message =
        data.results.length > 0
          ? `找到 ${data.results.length} 条与「${data.query}」相关的结果`
          : `未找到与「${data.query}」相关的结果`;
      return { ok: true, tool: toolName, data, message, cardType: 'web-search' };
    }

    if (toolName === 'fetch_url') {
      const url = typeof record.url === 'string' ? record.url.trim() : '';
      if (url.length === 0) {
        return errorResult(toolName, 'PLUGIN_PARAM_INVALID', '网页地址不能为空');
      }
      const maxChars =
        typeof record.maxChars === 'number' && Number.isFinite(record.maxChars)
          ? record.maxChars
          : 4000;
      const data = await fetchWebPage({
        url,
        maxChars,
        timeoutMs: settings.timeoutMs,
        signal: context.signal,
        now: () => context.services.now(),
      });
      const truncatedNote = data.truncated ? '，已截断' : '';
      return {
        ok: true,
        tool: toolName,
        data,
        message: `已读取网页「${data.title}」（${data.text.length} 字符${truncatedNote}）`,
        cardType: 'web-page',
      };
    }

    return errorResult(toolName, 'PLUGIN_PARAM_INVALID', `未知工具：${toolName}`);
  } catch (error) {
    const appError = toAppError(error, 'PLUGIN_FAILED');
    return errorResult(toolName, appError.code, appError.message, appError.retriable);
  }
}

export const webSearchPlugin: DeskBuddyPlugin = {
  manifest: webSearchManifest,
  execute: executeWebSearchTool,
};
