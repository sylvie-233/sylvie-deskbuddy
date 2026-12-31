import {
  ERROR_RETRIABLE,
  defaultErrorMessage,
  describeSchedule,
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
  ScheduleInput,
  ScheduleItem,
  ScheduleKind,
  ScheduleMode,
  ToolDefinition,
} from '@deskbuddy/types';

const CREATE_SCHEDULE_TOOL: ToolDefinition = {
  name: 'create_schedule',
  description:
    '创建本地定时任务：按规则在指定时间向宠物窗发送提醒（mode=reminder），或自动在对话窗发送一条消息（mode=agent）。用户要求「每天几点提醒我」「每隔多久做某事」「某时刻帮我…」时调用；需要用户确认。',
  parameters: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: '任务标题（1-80 字符）',
        minLength: 1,
        maxLength: 80,
      },
      prompt: {
        type: 'string',
        description: '提醒内容或要发给对话的消息（1-2000 字符）',
        minLength: 1,
        maxLength: 2000,
      },
      mode: {
        type: 'string',
        enum: ['reminder', 'agent'],
        description: '触发方式：reminder=宠物窗气泡提醒并朗读；agent=自动打开对话窗发送 prompt（默认 reminder）',
      },
      kind: {
        type: 'string',
        enum: ['once', 'interval', 'daily', 'weekly'],
        description: '重复规则：once=一次性 / interval=间隔重复 / daily=每天 / weekly=每周',
      },
      at: {
        type: 'number',
        description: '一次性任务触发时间（毫秒时间戳，必须晚于当前时间；kind=once 时必填）',
      },
      intervalMinutes: {
        type: 'number',
        description: '间隔分钟数（1-10080；kind=interval 时必填）',
        minimum: 1,
        maximum: 10080,
      },
      timeOfDay: {
        type: 'string',
        description: '本地时间 HH:mm，例如 09:00（kind=daily 或 weekly 时必填）',
      },
      weekdays: {
        type: 'array',
        items: { type: 'number', minimum: 0, maximum: 6 },
        description: '星期列表，0=周日 … 6=周六（kind=weekly 时必填，至少一天）',
      },
    },
    required: ['title', 'prompt', 'kind'],
    additionalProperties: false,
  },
  requiresConfirmation: true,
  confirmationTitle: '创建定时任务',
  confirmationMessage: '允许按此规则创建定时任务吗？创建后会在设定时间自动提醒或发起对话。',
};

const LIST_SCHEDULES_TOOL: ToolDefinition = {
  name: 'list_schedules',
  description: '列出当前所有本地定时任务及其规则、下次触发时间和上次执行结果',
  parameters: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
};

const CANCEL_SCHEDULE_TOOL: ToolDefinition = {
  name: 'cancel_schedule',
  description: '按任务 ID 取消（删除）一个本地定时任务',
  parameters: {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        description: '要取消的定时任务 ID（可先用 list_schedules 查询）',
        minLength: 1,
      },
    },
    required: ['id'],
    additionalProperties: false,
  },
};

export const schedulerManifest: PluginManifest = {
  id: 'scheduler',
  name: '定时任务',
  version: '0.1.0',
  description: '创建、查看与取消定时提醒和自动对话任务',
  permissions: [],
  tools: [CREATE_SCHEDULE_TOOL, LIST_SCHEDULES_TOOL, CANCEL_SCHEDULE_TOOL],
  settings: [],
  cards: ['schedule', 'schedule-list'],
  hooks: {},
  entry: './src/index.ts',
};

const TOOL_DEFINITION_MAP: ReadonlyMap<string, ToolDefinition> = new Map(
  [CREATE_SCHEDULE_TOOL, LIST_SCHEDULES_TOOL, CANCEL_SCHEDULE_TOOL].map((tool) => [
    tool.name,
    tool,
  ]),
);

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

const SCHEDULE_MODES: readonly ScheduleMode[] = ['reminder', 'agent'];
const SCHEDULE_KINDS: readonly ScheduleKind[] = ['once', 'interval', 'daily', 'weekly'];

function readScheduleMode(value: unknown): ScheduleMode | undefined {
  return typeof value === 'string' && (SCHEDULE_MODES as readonly string[]).includes(value)
    ? (value as ScheduleMode)
    : undefined;
}

function readScheduleKind(value: unknown): ScheduleKind | undefined {
  return typeof value === 'string' && (SCHEDULE_KINDS as readonly string[]).includes(value)
    ? (value as ScheduleKind)
    : undefined;
}

function buildScheduleInput(record: Record<string, unknown>): ScheduleInput | null {
  const kind = readScheduleKind(record.kind);
  if (!kind) return null;
  const input: ScheduleInput = {
    title: typeof record.title === 'string' ? record.title.trim() : '',
    prompt: typeof record.prompt === 'string' ? record.prompt.trim() : '',
    kind,
  };
  const mode = readScheduleMode(record.mode);
  if (mode) input.mode = mode;
  if (kind === 'once' && typeof record.at === 'number') input.at = record.at;
  if (kind === 'interval' && typeof record.intervalMinutes === 'number') {
    input.intervalMinutes = record.intervalMinutes;
  }
  if ((kind === 'daily' || kind === 'weekly') && typeof record.timeOfDay === 'string') {
    input.timeOfDay = record.timeOfDay.trim();
  }
  if (kind === 'weekly' && Array.isArray(record.weekdays)) {
    input.weekdays = record.weekdays.filter(
      (day): day is number => typeof day === 'number' && Number.isFinite(day),
    );
  }
  return input;
}

export async function executeSchedulerTool(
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
  const scheduler = context.services.scheduler;
  if (!scheduler) {
    return errorResult(toolName, 'PLUGIN_FAILED', '定时任务服务不可用，请重启应用后重试');
  }
  const record = isRecord(args) ? args : {};

  try {
    if (toolName === 'create_schedule') {
      const input = buildScheduleInput(record);
      if (!input) {
        return errorResult(toolName, 'PLUGIN_PARAM_INVALID', 'kind 仅支持 once / interval / daily / weekly');
      }
      const item = await scheduler.create(input);
      return {
        ok: true,
        tool: toolName,
        data: item,
        message: `已创建定时任务「${item.title}」：${describeSchedule(item)}`,
        cardType: 'schedule',
        state: { state: 'success', emotion: 'happy' },
      };
    }

    if (toolName === 'list_schedules') {
      const items: ScheduleItem[] = scheduler.list();
      return {
        ok: true,
        tool: toolName,
        data: { items, total: items.length },
        message: items.length > 0 ? `共有 ${items.length} 个定时任务` : '当前没有定时任务',
        cardType: 'schedule-list',
        state: { state: 'success', emotion: 'neutral' },
      };
    }

    if (toolName === 'cancel_schedule') {
      const id = typeof record.id === 'string' ? record.id.trim() : '';
      if (id.length === 0) {
        return errorResult(toolName, 'PLUGIN_PARAM_INVALID', '缺少定时任务 ID');
      }
      const removed = await scheduler.remove(id);
      if (!removed) {
        return errorResult(toolName, 'PLUGIN_PARAM_INVALID', '未找到该定时任务，可能已被删除');
      }
      return {
        ok: true,
        tool: toolName,
        data: { id, removed: true },
        message: '已取消定时任务',
        cardType: 'schedule-list',
        state: { state: 'success', emotion: 'neutral' },
      };
    }

    return errorResult(toolName, 'PLUGIN_PARAM_INVALID', `未知工具：${toolName}`);
  } catch (error) {
    const appError = toAppError(error, 'PLUGIN_FAILED');
    return errorResult(toolName, appError.code, appError.message, appError.retriable);
  }
}

export const schedulerPlugin: DeskBuddyPlugin = {
  manifest: schedulerManifest,
  execute: executeSchedulerTool,
};
