import type {
  AffinityLevel,
  BondState,
  ChatMessage,
  ChatRole,
  ChatSession,
  McpServerConfig,
  MemoryCategory,
  MemoryEntry,
  PluginCallLog,
  ScheduleItem,
  SessionEvent,
  SessionMeta,
  TodoItem,
} from '@deskbuddy/types';
import { isRecord } from './fsUtils';

/** 会话 ID 仅允许字母、数字、下划线与短横线，防止路径穿越 */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

export function isValidSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isChatRole(value: unknown): value is ChatRole {
  return value === 'system' || value === 'user' || value === 'assistant' || value === 'tool';
}

export function isChatMessage(value: unknown): value is ChatMessage {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    isChatRole(value.role) &&
    typeof value.content === 'string' &&
    isFiniteNumber(value.createdAt) &&
    (value.toolCallId === undefined || typeof value.toolCallId === 'string') &&
    (value.toolName === undefined || typeof value.toolName === 'string') &&
    (value.meta === undefined || isRecord(value.meta))
  );
}

/**
 * 校验并规整会话 JSON：ID 必须与文件名一致，消息列表过滤掉明显损坏的条目。
 * 传入损坏数据时返回 null。
 */
export function parseChatSession(id: string, value: unknown): ChatSession | null {
  if (!isRecord(value)) return null;
  if (value.id !== id) return null;
  if (typeof value.title !== 'string') return null;
  if (!isFiniteNumber(value.createdAt) || !isFiniteNumber(value.updatedAt)) return null;
  if (!Array.isArray(value.messages)) return null;
  const messages = value.messages.filter(isChatMessage);
  const messageCount = isFiniteNumber(value.messageCount) ? value.messageCount : messages.length;
  return {
    id,
    title: value.title,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    messageCount,
    messages,
  };
}

export function toSessionMeta(session: ChatSession): SessionMeta {
  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messageCount: session.messageCount,
  };
}

/** 轨迹事件：至少包含字符串 type、数值 at 与 payload 字段 */
export function isTraceEvent(value: unknown): value is SessionEvent {
  if (!isRecord(value)) return false;
  if (typeof value.type !== 'string') return false;
  if (!isFiniteNumber(value.at)) return false;
  return Object.prototype.hasOwnProperty.call(value, 'payload');
}

function isMemoryCategory(value: unknown): value is MemoryCategory {
  return value === 'personality' || value === 'preference' || value === 'fact';
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function isMemoryEntry(value: unknown): value is MemoryEntry {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    isMemoryCategory(value.category) &&
    typeof value.content === 'string' &&
    isStringArray(value.tags) &&
    (value.sourceSessionId === undefined || typeof value.sourceSessionId === 'string') &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt) &&
    typeof value.writable === 'boolean'
  );
}

function isAffinityLevel(value: unknown): value is AffinityLevel {
  return (
    value === 'stranger' || value === 'familiar' || value === 'trusted' || value === 'close'
  );
}

export function isBondState(value: unknown): value is BondState {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.score) &&
    isAffinityLevel(value.level) &&
    isFiniteNumber(value.metAt) &&
    isFiniteNumber(value.lastActiveAt) &&
    isFiniteNumber(value.lastPromotedAt) &&
    isFiniteNumber(value.interactions) &&
    typeof value.romanceEnabled === 'boolean'
  );
}

export function isTodoItem(value: unknown): value is TodoItem {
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

/** 定时任务条目结构校验（业务规则由 @deskbuddy/core 归一化） */
export function isScheduleItem(value: unknown): value is ScheduleItem {
  if (!isRecord(value)) return false;
  const modeOk = value.mode === 'reminder' || value.mode === 'agent';
  const kindOk =
    value.kind === 'once' ||
    value.kind === 'interval' ||
    value.kind === 'daily' ||
    value.kind === 'weekly';
  return (
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.prompt === 'string' &&
    modeOk &&
    kindOk &&
    typeof value.enabled === 'boolean' &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt) &&
    (value.at === undefined || isFiniteNumber(value.at)) &&
    (value.intervalMinutes === undefined || isFiniteNumber(value.intervalMinutes)) &&
    (value.timeOfDay === undefined || typeof value.timeOfDay === 'string') &&
    (value.weekdays === undefined ||
      (Array.isArray(value.weekdays) && value.weekdays.every(isFiniteNumber))) &&
    (value.nextRunAt === undefined || isFiniteNumber(value.nextRunAt)) &&
    (value.lastRunAt === undefined || isFiniteNumber(value.lastRunAt)) &&
    (value.lastStatus === undefined || value.lastStatus === 'success' || value.lastStatus === 'error') &&
    (value.lastMessage === undefined || typeof value.lastMessage === 'string') &&
    (value.lastError === undefined || typeof value.lastError === 'string')
  );
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!isRecord(value)) return false;
  return Object.values(value).every((item) => typeof item === 'string');
}

/** 结构校验：MCP 服务器配置（字段级类型检查，详细归一化由 @deskbuddy/core 完成） */
export function isMcpServerConfig(value: unknown): value is McpServerConfig {
  if (!isRecord(value)) return false;
  const transportOk = value.transport === 'stdio' || value.transport === 'http';
  return (
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.description === 'string' &&
    typeof value.enabled === 'boolean' &&
    typeof value.autoApprove === 'boolean' &&
    transportOk &&
    typeof value.createdAt === 'number' &&
    Number.isFinite(value.createdAt) &&
    typeof value.updatedAt === 'number' &&
    Number.isFinite(value.updatedAt) &&
    (value.command === undefined || typeof value.command === 'string') &&
    (value.args === undefined ||
      (Array.isArray(value.args) && value.args.every((item) => typeof item === 'string'))) &&
    (value.env === undefined || isStringRecord(value.env)) &&
    (value.cwd === undefined || typeof value.cwd === 'string') &&
    (value.url === undefined || typeof value.url === 'string') &&
    (value.headers === undefined || isStringRecord(value.headers)) &&
    (value.timeoutMs === undefined ||
      (typeof value.timeoutMs === 'number' && Number.isFinite(value.timeoutMs)))
  );
}

export function isPluginCallLog(value: unknown): value is PluginCallLog {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.at) &&
    typeof value.pluginId === 'string' &&
    typeof value.tool === 'string' &&
    typeof value.ok === 'boolean'
  );
}
