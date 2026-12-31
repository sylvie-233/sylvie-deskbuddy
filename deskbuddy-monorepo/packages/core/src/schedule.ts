import type {
  ScheduleInput,
  ScheduleItem,
  ScheduleKind,
  ScheduleMode,
  SchedulePatch,
} from '@deskbuddy/types';
import { BuddyError } from './errors';
import { isFiniteNumber, isRecord } from './guards';

/** 定时任务限制与文案常量（纯领域规则，桌面宿主与插件共用） */
export const SCHEDULE_LIMITS = {
  maxItems: 50,
  titleMaxChars: 80,
  promptMaxChars: 2000,
  intervalMinMinutes: 1,
  intervalMaxMinutes: 10080,
  oncePastToleranceMs: 24 * 60 * 60 * 1000,
} as const;

export const SCHEDULE_KIND_LABELS: Record<ScheduleKind, string> = {
  once: '一次性',
  interval: '间隔重复',
  daily: '每天',
  weekly: '每周',
};

export const SCHEDULE_MODE_LABELS: Record<ScheduleMode, string> = {
  reminder: '宠物提醒',
  agent: '自动对话',
};

export const SCHEDULE_WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export interface ScheduleTimeOfDay {
  hour: number;
  minute: number;
}

/** 解析 HH:mm（允许 H:mm），非法返回 null */
export function parseTimeOfDay(value: unknown): ScheduleTimeOfDay | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hour = Number.parseInt(match[1] ?? '', 10);
  const minute = Number.parseInt(match[2] ?? '', 10);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

export function formatTimeOfDay(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function formatScheduleTimestamp(ts: number | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return '—';
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function normalizeWeekdays(raw: unknown): number[] {
  if (!Array.isArray(raw)) {
    throw new BuddyError('PLUGIN_PARAM_INVALID', '每周任务需要提供 weekdays（0=周日…6=周六）');
  }
  const unique = new Set<number>();
  for (const value of raw) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 6) {
      throw new BuddyError('PLUGIN_PARAM_INVALID', 'weekdays 只能包含 0 到 6 的整数（0=周日）');
    }
    unique.add(value);
  }
  if (unique.size === 0) {
    throw new BuddyError('PLUGIN_PARAM_INVALID', '每周任务至少选择一天');
  }
  return [...unique].sort((a, b) => a - b);
}

function normalizeMode(value: unknown): ScheduleMode {
  if (value === undefined || value === null || value === '') return 'reminder';
  if (value === 'reminder' || value === 'agent') return value;
  throw new BuddyError('PLUGIN_PARAM_INVALID', 'mode 仅支持 reminder 或 agent');
}

function normalizeKind(value: unknown): ScheduleKind {
  if (value === 'once' || value === 'interval' || value === 'daily' || value === 'weekly') {
    return value;
  }
  throw new BuddyError('PLUGIN_PARAM_INVALID', 'kind 仅支持 once / interval / daily / weekly');
}

/** 归一化后的完整任务输入（mode/enabled 均有确定值） */
export type NormalizedScheduleInput = ScheduleInput & {
  mode: ScheduleMode;
  enabled: boolean;
};

export interface NormalizeScheduleOptions {
  /** 载入历史数据或即时触发允许 once.at 已过期 */
  allowPastOnce?: boolean;
}

/**
 * 校验并归一化定时任务输入（纯函数）：
 * - title 1-80、prompt 1-2000、mode/kind 枚举；
 * - once 需要未来时间戳 at；interval 需要 1-10080 分钟；
 * - daily 需要 HH:mm；weekly 需要 HH:mm 与非空 weekdays（0-6）。
 * 非法输入抛出 PLUGIN_PARAM_INVALID 的 BuddyError。
 */
export function normalizeScheduleInput(
  raw: unknown,
  now: number,
  options: NormalizeScheduleOptions = {},
): NormalizedScheduleInput {
  if (!isRecord(raw)) {
    throw new BuddyError('PLUGIN_PARAM_INVALID', '定时任务参数格式不正确');
  }
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  if (title.length === 0) throw new BuddyError('PLUGIN_PARAM_INVALID', '任务标题不能为空');
  if (title.length > SCHEDULE_LIMITS.titleMaxChars) {
    throw new BuddyError('PLUGIN_PARAM_INVALID', `任务标题不能超过 ${SCHEDULE_LIMITS.titleMaxChars} 个字符`);
  }
  const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
  if (prompt.length === 0) throw new BuddyError('PLUGIN_PARAM_INVALID', '任务内容不能为空');
  if (prompt.length > SCHEDULE_LIMITS.promptMaxChars) {
    throw new BuddyError('PLUGIN_PARAM_INVALID', `任务内容不能超过 ${SCHEDULE_LIMITS.promptMaxChars} 个字符`);
  }
  const mode = normalizeMode(raw.mode);
  const kind = normalizeKind(raw.kind);
  const enabled = raw.enabled !== false;
  const base: NormalizedScheduleInput = { title, prompt, mode, kind, enabled };
  if (kind === 'once') {
    if (!isFiniteNumber(raw.at) || raw.at <= 0) {
      throw new BuddyError('PLUGIN_PARAM_INVALID', '一次性任务需要提供有效的触发时间 at（毫秒时间戳）');
    }
    const at = Math.floor(raw.at);
    if (!options.allowPastOnce && at <= now) {
      throw new BuddyError('PLUGIN_PARAM_INVALID', '一次性任务的触发时间必须晚于当前时间');
    }
    return { ...base, at };
  }
  if (kind === 'interval') {
    if (!isFiniteNumber(raw.intervalMinutes) || !Number.isInteger(raw.intervalMinutes)) {
      throw new BuddyError('PLUGIN_PARAM_INVALID', '间隔任务需要提供整数分钟 intervalMinutes');
    }
    if (
      raw.intervalMinutes < SCHEDULE_LIMITS.intervalMinMinutes ||
      raw.intervalMinutes > SCHEDULE_LIMITS.intervalMaxMinutes
    ) {
      throw new BuddyError(
        'PLUGIN_PARAM_INVALID',
        `intervalMinutes 需在 ${SCHEDULE_LIMITS.intervalMinMinutes}-${SCHEDULE_LIMITS.intervalMaxMinutes} 之间`,
      );
    }
    return { ...base, intervalMinutes: raw.intervalMinutes };
  }
  const time = parseTimeOfDay(raw.timeOfDay);
  if (!time) {
    throw new BuddyError('PLUGIN_PARAM_INVALID', '请提供有效的时间 timeOfDay（格式 HH:mm）');
  }
  const timeOfDay = formatTimeOfDay(time.hour, time.minute);
  if (kind === 'daily') {
    return { ...base, timeOfDay };
  }
  return { ...base, timeOfDay, weekdays: normalizeWeekdays(raw.weekdays) };
}

/**
 * 合并定时任务修改：仅覆盖 patch 中出现的字段，并重新校验完整输入。
 * 切换 kind 时丢弃旧规则字段（除非 patch 同时提供了新规则字段）。
 */
export function mergeSchedulePatch(
  current: ScheduleItem,
  patch: SchedulePatch,
  now: number,
): NormalizedScheduleInput {
  if (!isRecord(patch)) throw new BuddyError('PLUGIN_PARAM_INVALID', '定时任务更新内容格式不正确');
  const kind = patch.kind ?? current.kind;
  const raw: Record<string, unknown> = {
    title: patch.title ?? current.title,
    prompt: patch.prompt ?? current.prompt,
    mode: patch.mode ?? current.mode,
    enabled: patch.enabled ?? current.enabled,
    kind,
  };
  if (kind === 'once') {
    raw.at = patch.at ?? (current.kind === 'once' ? current.at : undefined);
  } else if (kind === 'interval') {
    raw.intervalMinutes =
      patch.intervalMinutes ?? (current.kind === 'interval' ? current.intervalMinutes : undefined);
  } else if (kind === 'daily') {
    raw.timeOfDay = patch.timeOfDay ?? (current.kind !== 'once' && current.kind !== 'interval' ? current.timeOfDay : undefined);
  } else if (kind === 'weekly') {
    raw.timeOfDay = patch.timeOfDay ?? (current.kind !== 'once' && current.kind !== 'interval' ? current.timeOfDay : undefined);
    raw.weekdays = patch.weekdays ?? (current.kind === 'weekly' ? current.weekdays : undefined);
  }
  const allowPastOnce = current.kind === 'once' && patch.at === undefined && kind === 'once';
  return normalizeScheduleInput(raw, now, { allowPastOnce });
}

function buildLocalDate(base: Date, dayOffset: number, time: ScheduleTimeOfDay): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, time.hour, time.minute, 0, 0);
}

export type ScheduleSpec = Pick<
  ScheduleItem,
  'enabled' | 'kind' | 'createdAt' | 'at' | 'intervalMinutes' | 'timeOfDay' | 'weekdays' | 'lastRunAt'
>;

/** 计算下一次触发时间（严格晚于 fromTs；停用、已过期一次性任务返回 null） */
export function computeNextRun(item: ScheduleSpec, fromTs: number): number | null {
  if (item.enabled !== true) return null;
  if (item.kind === 'once') {
    return isFiniteNumber(item.at) && item.at > fromTs ? item.at : null;
  }
  if (item.kind === 'interval') {
    if (!isFiniteNumber(item.intervalMinutes) || item.intervalMinutes <= 0) return null;
    const step = Math.round(item.intervalMinutes) * 60_000;
    if (step <= 0) return null;
    const anchor = isFiniteNumber(item.createdAt) ? item.createdAt : fromTs;
    const last = isFiniteNumber(item.lastRunAt) && item.lastRunAt >= anchor ? item.lastRunAt : anchor;
    if (last + step > fromTs) return last + step;
    const steps = Math.floor((fromTs - last) / step) + 1;
    return last + steps * step;
  }
  const time = parseTimeOfDay(item.timeOfDay);
  if (!time) return null;
  if (item.kind === 'daily') {
    const base = new Date(fromTs);
    let candidate = buildLocalDate(base, 0, time).getTime();
    if (candidate <= fromTs) candidate = buildLocalDate(base, 1, time).getTime();
    return candidate;
  }
  const weekdays = Array.isArray(item.weekdays)
    ? [...new Set(item.weekdays.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))]
    : [];
  if (weekdays.length === 0) return null;
  const base = new Date(fromTs);
  for (let offset = 0; offset <= 7; offset += 1) {
    const candidate = buildLocalDate(base, offset, time);
    if (candidate.getTime() > fromTs && weekdays.includes(candidate.getDay())) {
      return candidate.getTime();
    }
  }
  return null;
}

/** 生成人类可读的重复规则描述，例如「每天 09:00」「每周一、三 08:30」 */
export function describeSchedule(item: Pick<ScheduleItem, 'kind' | 'at' | 'intervalMinutes' | 'timeOfDay' | 'weekdays'>): string {
  switch (item.kind) {
    case 'once':
      return `一次性 · ${formatScheduleTimestamp(item.at)}`;
    case 'interval':
      return `每 ${item.intervalMinutes ?? '?'} 分钟`;
    case 'daily':
      return `每天 ${item.timeOfDay ?? '--:--'}`;
    case 'weekly': {
      const days = Array.isArray(item.weekdays)
        ? item.weekdays
            .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
            .map((day) => SCHEDULE_WEEKDAY_LABELS[day] ?? '')
            .filter((label) => label.length > 0)
        : [];
      return `每${days.join('、') || '周'} ${item.timeOfDay ?? '--:--'}`;
    }
    default:
      return '未知规则';
  }
}

/** 校验从磁盘读取的定时任务条目；非法条目返回 null（容错丢弃） */
export function normalizeStoredScheduleItem(raw: unknown, now: number): ScheduleItem | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (id.length === 0) return null;
  let input: NormalizedScheduleInput;
  try {
    input = normalizeScheduleInput(raw, now, { allowPastOnce: true });
  } catch {
    return null;
  }
  const createdAt = isFiniteNumber(raw.createdAt) ? raw.createdAt : now;
  const updatedAt = isFiniteNumber(raw.updatedAt) ? raw.updatedAt : createdAt;
  const item: ScheduleItem = {
    id,
    ...input,
    createdAt,
    updatedAt,
  };
  if (isFiniteNumber(raw.lastRunAt)) item.lastRunAt = raw.lastRunAt;
  if (raw.lastStatus === 'success' || raw.lastStatus === 'error') item.lastStatus = raw.lastStatus;
  if (typeof raw.lastMessage === 'string' && raw.lastMessage.length > 0) item.lastMessage = raw.lastMessage;
  if (typeof raw.lastError === 'string' && raw.lastError.length > 0) item.lastError = raw.lastError;
  if (isFiniteNumber(raw.nextRunAt)) item.nextRunAt = raw.nextRunAt;
  return item;
}
