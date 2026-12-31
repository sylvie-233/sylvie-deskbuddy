import { isRecord } from '@deskbuddy/core';
import type {
  McpCallToolResult,
  McpInitializeResult,
  McpRemoteTool,
  McpRequestOptions,
} from './types';
import { MCP_DEFAULT_TIMEOUT_MS, MCP_MAX_RESULT_CHARS, McpError } from './types';

/** JSON-RPC 请求消息 */
export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: unknown;
}

/** JSON-RPC 通知消息 */
export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

/** 解析 initialize 响应 */
export function parseInitializeResult(raw: unknown): McpInitializeResult {
  if (!isRecord(raw)) {
    throw new McpError('PROTOCOL_ERROR', 'MCP 服务器 initialize 返回格式非法');
  }
  const protocolVersion =
    typeof raw.protocolVersion === 'string' && raw.protocolVersion.length > 0
      ? raw.protocolVersion
      : '';
  if (protocolVersion.length === 0) {
    throw new McpError('PROTOCOL_ERROR', 'MCP 服务器未返回 protocolVersion');
  }
  const result: McpInitializeResult = { protocolVersion };
  if (isRecord(raw.serverInfo)) {
    const name = typeof raw.serverInfo.name === 'string' ? raw.serverInfo.name : undefined;
    const version = typeof raw.serverInfo.version === 'string' ? raw.serverInfo.version : undefined;
    result.serverInfo = { ...(name !== undefined ? { name } : {}), ...(version !== undefined ? { version } : {}) };
  }
  if (isRecord(raw.capabilities)) result.capabilities = { ...raw.capabilities };
  return result;
}

/** 解析 tools/list 响应中的工具数组（过滤非法项并按名称去重） */
export function parseToolList(raw: unknown): McpRemoteTool[] {
  if (!isRecord(raw) || !Array.isArray(raw.tools)) return [];
  const seen = new Set<string>();
  const tools: McpRemoteTool[] = [];
  for (const item of raw.tools) {
    if (!isRecord(item)) continue;
    if (typeof item.name !== 'string' || item.name.trim().length === 0) continue;
    const name = item.name.trim();
    if (seen.has(name)) continue;
    seen.add(name);
    const description = typeof item.description === 'string' ? item.description.trim() : '';
    tools.push({ name, description, inputSchema: item.inputSchema });
    if (tools.length >= 200) break;
  }
  return tools;
}

/** 读取分页游标（若存在） */
export function readNextCursor(raw: unknown): string | undefined {
  if (!isRecord(raw)) return undefined;
  return typeof raw.nextCursor === 'string' && raw.nextCursor.length > 0 ? raw.nextCursor : undefined;
}

function stringifyTruncated(value: unknown, maxChars: number): string {
  let text: string;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (typeof text !== 'string') return '';
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

/** 将 MCP 工具结果 content 数组转换为可读文本 */
export function formatMcpContent(content: unknown[]): string {
  const parts: string[] = [];
  for (const item of content) {
    if (!isRecord(item)) {
      parts.push(stringifyTruncated(item, 2000));
      continue;
    }
    const type = typeof item.type === 'string' ? item.type : '';
    if (type === 'text' && typeof item.text === 'string') {
      parts.push(item.text);
    } else if (type === 'image') {
      const mime = typeof item.mimeType === 'string' && item.mimeType ? item.mimeType : 'image';
      parts.push(`[图片：${mime}]`);
    } else if (type === 'audio') {
      const mime = typeof item.mimeType === 'string' && item.mimeType ? item.mimeType : 'audio';
      parts.push(`[音频：${mime}]`);
    } else if (type === 'resource' && isRecord(item.resource)) {
      const resource = item.resource;
      if (typeof resource.text === 'string') {
        parts.push(resource.text);
      } else {
        const uri = typeof resource.uri === 'string' ? resource.uri : '';
        parts.push(`[资源：${uri || '未知'}]`);
      }
    } else if (type === 'resource_link') {
      const uri = typeof item.uri === 'string' ? item.uri : '';
      const name = typeof item.name === 'string' ? item.name : '';
      parts.push(`[资源链接：${name || uri}${name && uri ? ` ${uri}` : ''}]`);
    } else {
      parts.push(stringifyTruncated(item, 2000));
    }
  }
  return parts.join('\n');
}

/** 归一化 tools/call 响应 */
export function parseCallToolResult(raw: unknown, toolName: string): McpCallToolResult {
  if (!isRecord(raw)) {
    throw new McpError('PROTOCOL_ERROR', `MCP 工具 ${toolName} 返回格式非法`);
  }
  const content = Array.isArray(raw.content) ? raw.content : [];
  const isError = raw.isError === true;
  let text = formatMcpContent(content);
  if (text.trim().length === 0 && raw.structuredContent !== undefined) {
    text = stringifyTruncated(raw.structuredContent, MCP_MAX_RESULT_CHARS);
  }
  if (text.trim().length === 0) {
    text = stringifyTruncated(raw, MCP_MAX_RESULT_CHARS);
  }
  if (text.length > MCP_MAX_RESULT_CHARS) {
    text = `${text.slice(0, MCP_MAX_RESULT_CHARS)}\n…（内容过长已截断）`;
  }
  const result: McpCallToolResult = { text, isError, content, raw };
  if (raw.structuredContent !== undefined) result.structuredContent = raw.structuredContent;
  return result;
}

/** 将 JSON-RPC error 对象转为 McpError */
export function rpcErrorFrom(error: unknown, method: string): McpError {
  if (!isRecord(error)) {
    return new McpError('RPC_ERROR', `MCP 请求 ${method} 失败`, { method });
  }
  const code = typeof error.code === 'number' && Number.isFinite(error.code) ? error.code : undefined;
  const message =
    typeof error.message === 'string' && error.message.trim().length > 0
      ? error.message.trim()
      : `MCP 请求 ${method} 失败`;
  return new McpError('RPC_ERROR', message, {
    method,
    ...(code !== undefined ? { rpcCode: code } : {}),
    ...(error.data !== undefined ? { data: error.data } : {}),
  });
}

/** 计算请求超时时间：显式值优先，其次默认值，最小 100ms */
export function resolveTimeout(options: McpRequestOptions | undefined, fallback = MCP_DEFAULT_TIMEOUT_MS): number {
  const value = options?.timeoutMs;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.max(100, Math.floor(value));
  }
  return fallback;
}

/** 判断 JSON-RPC 消息是否为带 id 的响应 */
export function isJsonRpcResponse(
  value: unknown,
): value is { id: number | string; result?: unknown; error?: unknown } {
  if (!isRecord(value)) return false;
  if (typeof value.method === 'string') return false;
  const hasId = typeof value.id === 'number' || typeof value.id === 'string';
  if (!hasId) return false;
  return Object.prototype.hasOwnProperty.call(value, 'result') || Object.prototype.hasOwnProperty.call(value, 'error');
}
