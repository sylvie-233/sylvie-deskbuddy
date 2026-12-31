import {
  BuddyError,
  computeNextRun,
  createId,
  mergeSchedulePatch,
  normalizeScheduleInput,
  normalizeStoredScheduleItem,
  SCHEDULE_LIMITS,
} from '@deskbuddy/core';
import type {
  ScheduleFiredPayload,
  ScheduleInput,
  ScheduleItem,
  SchedulePatch,
} from '@deskbuddy/types';

/** 调度器依赖的最小存储接口（LocalStorage 天然满足） */
export interface ScheduleStore {
  readSchedules(): Promise<ScheduleItem[]>;
  writeSchedules(items: ScheduleItem[]): Promise<void>;
}

export interface SchedulerHandlers {
  /** 宠物提醒模式：由渲染层在宠物窗弹出气泡并朗读 */
  onReminder?: (payload: ScheduleFiredPayload) => void;
  /** 自动对话模式：由主进程拉起对话窗并自动发送 prompt */
  onAgentPrompt?: (payload: ScheduleFiredPayload) => void;
  /** 列表变化广播（增删改、启用/停用、执行后状态更新） */
  onChanged?: (items: ScheduleItem[]) => void;
}

export interface SchedulerOptions {
  store: ScheduleStore;
  now?: () => number;
  createId?: (prefix?: string) => string;
  /** 轮询间隔毫秒；<= 0 时不启动内部定时器（测试可手动调用 tick） */
  pollIntervalMs?: number;
  /** 最多允许的定时任务数量 */
  maxItems?: number;
}

const DEFAULT_POLL_INTERVAL_MS = 15_000;
const MAX_DUE_PER_TICK = 10;
const MESSAGE_MAX_CHARS = 300;

function cloneItem(item: ScheduleItem): ScheduleItem {
  return { ...item, ...(item.weekdays ? { weekdays: [...item.weekdays] } : {}) };
}

function cloneItems(items: readonly ScheduleItem[]): ScheduleItem[] {
  return items.map(cloneItem);
}

function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '未知错误';
  const text = raw.trim() || '未知错误';
  return text.length > MESSAGE_MAX_CHARS ? `${text.slice(0, MESSAGE_MAX_CHARS)}…` : text;
}

function systemNow(): number {
  return Date.now();
}

/**
 * 定时任务调度服务（主进程持有，不依赖 Electron，便于单测）：
 * - 从存储加载任务并校正 nextRunAt；过期未触发的一次性任务自动停用并记录错误；
 * - 轮询到点任务，按触发方式回调 onReminder / onAgentPrompt，记录执行结果并重排下次运行；
 * - 所有写操作串行执行并原子落盘，完成后广播列表。
 */
export class SchedulerService {
  private readonly store: ScheduleStore;
  private readonly now: () => number;
  private readonly createIdFn: (prefix?: string) => string;
  private readonly pollIntervalMs: number;
  private readonly maxItems: number;
  private handlers: SchedulerHandlers = {};
  private items: ScheduleItem[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private started = false;
  private ticking = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: SchedulerOptions) {
    this.store = options.store;
    this.now = typeof options.now === 'function' ? options.now : systemNow;
    this.createIdFn = typeof options.createId === 'function' ? options.createId : createId;
    this.pollIntervalMs =
      typeof options.pollIntervalMs === 'number' && Number.isFinite(options.pollIntervalMs)
        ? options.pollIntervalMs
        : DEFAULT_POLL_INTERVAL_MS;
    this.maxItems =
      typeof options.maxItems === 'number' && Number.isInteger(options.maxItems) && options.maxItems > 0
        ? options.maxItems
        : SCHEDULE_LIMITS.maxItems;
  }

  setHandlers(handlers: SchedulerHandlers): void {
    this.handlers = { ...handlers };
  }

  /** 加载任务并启动轮询（幂等） */
  async init(): Promise<void> {
    if (this.started) return;
    const rawList = await this.store.readSchedules();
    const now = this.now();
    let dirty = false;
    const next: ScheduleItem[] = [];
    const seen = new Set<string>();
    for (const raw of rawList) {
      const item = normalizeStoredScheduleItem(raw, now);
      if (!item || seen.has(item.id)) {
        dirty = true;
        continue;
      }
      seen.add(item.id);
      next.push(item);
    }
    if (next.length > this.maxItems) {
      next.length = this.maxItems;
      dirty = true;
    }
    for (const item of next) {
      if (this.reconcileLoadedItem(item, now)) dirty = true;
    }
    this.items = next;
    if (dirty) {
      try {
        await this.store.writeSchedules(cloneItems(this.items));
      } catch {
        // 校正结果无法落盘时仍继续运行，下次变更会再次尝试写入
      }
    }
    this.started = true;
    if (this.pollIntervalMs > 0) {
      this.timer = setInterval(() => {
        void this.tick().catch(() => undefined);
      }, this.pollIntervalMs);
      this.timer.unref?.();
    }
  }

  /** 停止轮询（应用退出时调用） */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.started = false;
  }

  /** 返回当前任务列表的深拷贝 */
  list(): ScheduleItem[] {
    return cloneItems(this.items);
  }

  async create(input: ScheduleInput): Promise<ScheduleItem> {
    const now = this.now();
    const normalized = normalizeScheduleInput(input, now);
    return this.enqueue(async () => {
      if (this.items.length >= this.maxItems) {
        throw new BuddyError('PLUGIN_PARAM_INVALID', `最多只能创建 ${this.maxItems} 个定时任务`);
      }
      const item: ScheduleItem = {
        id: this.createIdFn('schedule'),
        ...normalized,
        createdAt: now,
        updatedAt: now,
      };
      const nextRunAt = computeNextRun(item, now);
      if (nextRunAt !== null) item.nextRunAt = nextRunAt;
      this.items.push(item);
      await this.persist();
      this.emitChanged();
      return cloneItem(item);
    });
  }

  async update(id: string, patch: SchedulePatch): Promise<ScheduleItem | null> {
    const now = this.now();
    return this.enqueue(async () => {
      const index = this.items.findIndex((item) => item.id === id);
      if (index < 0) return null;
      const current = this.items[index];
      if (!current) return null;
      const normalized = mergeSchedulePatch(current, patch, now);
      if (normalized.enabled && normalized.kind === 'once' && (normalized.at ?? 0) <= now) {
        throw new BuddyError('PLUGIN_PARAM_INVALID', '一次性任务的触发时间必须晚于当前时间');
      }
      const updated: ScheduleItem = {
        id: current.id,
        ...normalized,
        createdAt: current.createdAt,
        updatedAt: now,
      };
      if (current.lastRunAt !== undefined) updated.lastRunAt = current.lastRunAt;
      if (current.lastStatus !== undefined) updated.lastStatus = current.lastStatus;
      if (current.lastMessage !== undefined) updated.lastMessage = current.lastMessage;
      if (current.lastError !== undefined) updated.lastError = current.lastError;
      const nextRunAt = computeNextRun(updated, now);
      if (nextRunAt !== null) updated.nextRunAt = nextRunAt;
      this.items[index] = updated;
      await this.persist();
      this.emitChanged();
      return cloneItem(updated);
    });
  }

  async remove(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const index = this.items.findIndex((item) => item.id === id);
      if (index < 0) return false;
      this.items.splice(index, 1);
      await this.persist();
      this.emitChanged();
      return true;
    });
  }

  async runNow(id: string): Promise<boolean> {
    const now = this.now();
    return this.enqueue(async () => {
      const item = this.items.find((entry) => entry.id === id);
      if (!item) return false;
      this.executeItem(item, now, true);
      await this.persist();
      this.emitChanged();
      return true;
    });
  }

  /**
   * 检查并触发所有到点任务（实现上防重入；供内部轮询与测试调用）。
   * 返回本次触发的任务数量。
   */
  async tick(now = this.now()): Promise<number> {
    if (this.ticking) return 0;
    this.ticking = true;
    try {
      return await this.enqueue(async () => {
        const due = this.items
          .filter(
            (item) =>
              item.enabled && typeof item.nextRunAt === 'number' && item.nextRunAt <= now,
          )
          .sort((a, b) => (a.nextRunAt ?? 0) - (b.nextRunAt ?? 0))
          .slice(0, MAX_DUE_PER_TICK);
        if (due.length === 0) return 0;
        for (const item of due) {
          this.executeItem(item, now, false);
        }
        await this.persist();
        this.emitChanged();
        return due.length;
      });
    } finally {
      this.ticking = false;
    }
  }

  /** 载入时校正：停用项清除 nextRunAt；重复任务重算下次时间；过期一次性任务停用并报错 */
  private reconcileLoadedItem(item: ScheduleItem, now: number): boolean {
    let dirty = false;
    if (item.kind === 'once') {
      if (!item.enabled) {
        if (item.nextRunAt !== undefined) {
          delete item.nextRunAt;
          dirty = true;
        }
        return dirty;
      }
      if (typeof item.at !== 'number' || item.at <= now) {
        item.enabled = false;
        item.updatedAt = now;
        item.nextRunAt = undefined;
        item.lastStatus = 'error';
        item.lastError = '应用未运行期间已错过触发时间，任务已停用';
        item.lastMessage = undefined;
        dirty = true;
      } else if (item.nextRunAt !== item.at) {
        item.nextRunAt = item.at;
        dirty = true;
      }
      return dirty;
    }
    if (!item.enabled) {
      if (item.nextRunAt !== undefined) {
        delete item.nextRunAt;
        dirty = true;
      }
      return dirty;
    }
    const next = computeNextRun(item, now);
    if (next === null) {
      item.enabled = false;
      item.updatedAt = now;
      item.nextRunAt = undefined;
      item.lastStatus = 'error';
      item.lastError = '任务规则无效，已自动停用';
      dirty = true;
    } else if (item.nextRunAt !== next) {
      item.nextRunAt = next;
      dirty = true;
    }
    return dirty;
  }

  /** 执行单条任务：回调处理器、记录结果、重排下次运行（一次性任务执行后停用） */
  private executeItem(item: ScheduleItem, now: number, manual: boolean): void {
    const payload: ScheduleFiredPayload = {
      id: item.id,
      title: item.title,
      prompt: item.prompt,
      mode: item.mode,
      firedAt: now,
      ...(manual ? { manual: true } : {}),
    };
    try {
      if (item.mode === 'reminder') {
        if (!this.handlers.onReminder) throw new Error('提醒处理器未就绪');
        this.handlers.onReminder(payload);
        item.lastMessage = '已发送宠物提醒';
      } else {
        if (!this.handlers.onAgentPrompt) throw new Error('对话处理器未就绪');
        this.handlers.onAgentPrompt(payload);
        item.lastMessage = '已发送到对话窗口';
      }
      item.lastStatus = 'success';
      item.lastError = undefined;
    } catch (error) {
      item.lastStatus = 'error';
      item.lastError = errorMessage(error);
      item.lastMessage = undefined;
    }
    item.lastRunAt = now;
    item.updatedAt = now;
    if (item.kind === 'once') {
      item.enabled = false;
      item.nextRunAt = undefined;
    } else {
      const next = computeNextRun(item, now);
      if (next === null) item.nextRunAt = undefined;
      else item.nextRunAt = next;
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async persist(): Promise<void> {
    await this.store.writeSchedules(cloneItems(this.items));
  }

  private emitChanged(): void {
    if (!this.handlers.onChanged) return;
    try {
      this.handlers.onChanged(cloneItems(this.items));
    } catch {
      // 广播失败不影响任务状态
    }
  }
}
