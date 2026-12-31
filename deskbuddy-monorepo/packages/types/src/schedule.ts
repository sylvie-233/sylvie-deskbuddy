/** 定时任务：触发方式（宠物提醒 / 自动对话）与重复规则 */

export type ScheduleMode = 'reminder' | 'agent';

export type ScheduleKind = 'once' | 'interval' | 'daily' | 'weekly';

export interface ScheduleItem {
  id: string;
  title: string;
  prompt: string;
  mode: ScheduleMode;
  kind: ScheduleKind;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  /** once：绝对触发时间戳（毫秒） */
  at?: number;
  /** interval：间隔分钟数（1-10080） */
  intervalMinutes?: number;
  /** daily / weekly：本地时间 HH:mm */
  timeOfDay?: string;
  /** weekly：星期列表（0=周日 … 6=周六） */
  weekdays?: number[];
  /** 下次触发时间戳；停用或一次性已触发时缺省 */
  nextRunAt?: number;
  lastRunAt?: number;
  lastStatus?: 'success' | 'error';
  lastMessage?: string;
  lastError?: string;
}

export interface ScheduleInput {
  title: string;
  prompt: string;
  mode?: ScheduleMode;
  kind: ScheduleKind;
  at?: number;
  intervalMinutes?: number;
  timeOfDay?: string;
  weekdays?: number[];
  enabled?: boolean;
}

export interface SchedulePatch {
  title?: string;
  prompt?: string;
  mode?: ScheduleMode;
  kind?: ScheduleKind;
  at?: number;
  intervalMinutes?: number;
  timeOfDay?: string;
  weekdays?: number[];
  enabled?: boolean;
}

/** 定时任务触发载荷（广播给宠物窗提醒或对话窗自动发送） */
export interface ScheduleFiredPayload {
  id: string;
  title: string;
  prompt: string;
  mode: ScheduleMode;
  firedAt: number;
  /** 是否为用户手动触发的「立即运行」 */
  manual?: boolean;
}

/** 插件可用的定时任务宿主能力 */
export interface ScheduleHostPort {
  create(input: ScheduleInput): Promise<ScheduleItem>;
  list(): ScheduleItem[];
  remove(id: string): Promise<boolean>;
}

/** Preload 暴露给渲染层的定时任务 API */
export interface ScheduleApi {
  list(): Promise<ScheduleItem[]>;
  create(input: ScheduleInput): Promise<ScheduleItem>;
  update(id: string, patch: SchedulePatch): Promise<ScheduleItem | null>;
  remove(id: string): Promise<boolean>;
  runNow(id: string): Promise<boolean>;
  /** 订阅定时任务列表变化广播（增删改、启用/停用、执行后状态更新） */
  onChanged(listener: (items: ScheduleItem[]) => void): () => void;
}
