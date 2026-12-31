import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { BuddyError, validatePluginResult } from '@deskbuddy/core';
import type {
  PluginContext,
  PluginHostServices,
  PluginLogger,
  ScheduleHostPort,
  ScheduleInput,
  ScheduleItem,
} from '@deskbuddy/types';
import { describe, expect, it, vi } from 'vitest';
import schedulerDefault, {
  executeSchedulerTool,
  schedulerManifest,
  schedulerPlugin,
} from '../src';

const createdItem: ScheduleItem = {
  id: 'schedule-1',
  title: '喝水提醒',
  prompt: '该喝水了',
  mode: 'reminder',
  kind: 'interval',
  intervalMinutes: 30,
  enabled: true,
  createdAt: 1000,
  updatedAt: 1000,
  nextRunAt: 1000 + 30 * 60_000,
};

function createScheduler(overrides: Partial<ScheduleHostPort> = {}): ScheduleHostPort {
  return {
    create: vi.fn(async (input: ScheduleInput) => ({
      ...createdItem,
      ...input,
      mode: input.mode ?? 'reminder',
      enabled: input.enabled !== false,
    })),
    list: vi.fn(() => [createdItem]),
    remove: vi.fn(async (id: string) => id === createdItem.id),
    ...overrides,
  };
}

function createContext(options: {
  scheduler?: ScheduleHostPort | null;
  signal?: AbortSignal;
} = {}): PluginContext {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as PluginLogger;
  const servicesRecord: Record<string, unknown> = { now: () => 1000 };
  if (options.scheduler !== null) {
    servicesRecord.scheduler = options.scheduler ?? createScheduler();
  }
  const services = servicesRecord as unknown as PluginHostServices;
  const context: Record<string, unknown> = {
    pluginId: 'scheduler',
    pluginSettings: {},
    appSettings: { privacy: { privacyMode: false } },
    services,
    logger,
  };
  if (options.signal) context.signal = options.signal;
  return context as unknown as PluginContext;
}

describe('@deskbuddy/plugin-scheduler', () => {
  it('manifest 与 plugin.json 完全一致，并声明确认与卡片', async () => {
    const manifestPath = fileURLToPath(new URL('../plugin.json', import.meta.url));
    const fromFile = JSON.parse(await readFile(manifestPath, 'utf8')) as unknown;
    expect(fromFile).toEqual(schedulerManifest);
    expect(schedulerManifest.id).toBe('scheduler');
    expect(schedulerManifest.permissions).toEqual([]);
    expect(schedulerManifest.cards).toEqual(['schedule', 'schedule-list']);
    const createTool = schedulerManifest.tools.find((tool) => tool.name === 'create_schedule');
    expect(createTool?.requiresConfirmation).toBe(true);
    expect(createTool?.confirmationTitle).toBe('创建定时任务');
    expect(createTool?.confirmationMessage).toContain('定时任务');
  });

  it('create_schedule 调用定时任务服务并返回 schedule 卡片', async () => {
    const scheduler = createScheduler();
    const context = createContext({ scheduler });
    const result = await executeSchedulerTool(
      'create_schedule',
      { title: ' 喝水提醒 ', prompt: ' 该喝水了 ', kind: 'interval', intervalMinutes: 30 },
      context,
    );
    expect(validatePluginResult(result)).toEqual([]);
    expect(scheduler.create).toHaveBeenCalledWith({
      title: '喝水提醒',
      prompt: '该喝水了',
      kind: 'interval',
      intervalMinutes: 30,
    });
    expect(result).toMatchObject({
      ok: true,
      tool: 'create_schedule',
      cardType: 'schedule',
      message: '已创建定时任务「喝水提醒」：每 30 分钟',
      state: { state: 'success', emotion: 'happy' },
    });
    const data = result.data as ScheduleItem;
    expect(data.id).toBe('schedule-1');

    // 其他规则字段
    await executeSchedulerTool(
      'create_schedule',
      { title: '早会', prompt: '准备早会', mode: 'agent', kind: 'daily', timeOfDay: '09:00' },
      createContext({ scheduler }),
    );
    expect(scheduler.create).toHaveBeenLastCalledWith({
      title: '早会',
      prompt: '准备早会',
      mode: 'agent',
      kind: 'daily',
      timeOfDay: '09:00',
    });

    await executeSchedulerTool(
      'create_schedule',
      {
        title: '周报',
        prompt: '整理周报',
        kind: 'weekly',
        timeOfDay: '18:00',
        weekdays: [1, 5],
      },
      createContext({ scheduler }),
    );
    expect(scheduler.create).toHaveBeenLastCalledWith({
      title: '周报',
      prompt: '整理周报',
      kind: 'weekly',
      timeOfDay: '18:00',
      weekdays: [1, 5],
    });
  });

  it('create_schedule 透传领域校验错误', async () => {
    const scheduler = createScheduler({
      create: vi.fn(async () => {
        throw new BuddyError('PLUGIN_PARAM_INVALID', '一次性任务的触发时间必须晚于当前时间');
      }),
    });
    const result = await executeSchedulerTool(
      'create_schedule',
      { title: '会议', prompt: '准备开会', kind: 'once', at: 100 },
      createContext({ scheduler }),
    );
    expect(result).toMatchObject({
      ok: false,
      tool: 'create_schedule',
      error: { code: 'PLUGIN_PARAM_INVALID', message: '一次性任务的触发时间必须晚于当前时间' },
    });
  });

  it('list_schedules 返回任务列表与数量', async () => {
    const scheduler = createScheduler();
    const context = createContext({ scheduler });
    const result = await executeSchedulerTool('list_schedules', {}, context);
    expect(validatePluginResult(result)).toEqual([]);
    expect(scheduler.list).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      ok: true,
      tool: 'list_schedules',
      cardType: 'schedule-list',
      message: '共有 1 个定时任务',
      data: { items: [createdItem], total: 1 },
    });

    const empty = await executeSchedulerTool(
      'list_schedules',
      {},
      createContext({ scheduler: createScheduler({ list: vi.fn(() => []) }) }),
    );
    expect(empty).toMatchObject({ ok: true, message: '当前没有定时任务', data: { items: [], total: 0 } });
  });

  it('cancel_schedule 取消成功与未找到', async () => {
    const scheduler = createScheduler();
    const okResult = await executeSchedulerTool('cancel_schedule', { id: 'schedule-1' }, createContext({ scheduler }));
    expect(okResult).toMatchObject({
      ok: true,
      cardType: 'schedule-list',
      message: '已取消定时任务',
      data: { id: 'schedule-1', removed: true },
    });
    expect(scheduler.remove).toHaveBeenCalledWith('schedule-1');

    const missing = await executeSchedulerTool('cancel_schedule', { id: 'other' }, createContext({ scheduler }));
    expect(missing).toMatchObject({
      ok: false,
      error: { code: 'PLUGIN_PARAM_INVALID', message: '未找到该定时任务，可能已被删除' },
    });
  });

  it('参数校验、未知工具、取消与服务缺失', async () => {
    const context = createContext();
    await expect(executeSchedulerTool('unknown_tool', {}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: 'PLUGIN_PARAM_INVALID' },
    });
    await expect(executeSchedulerTool('create_schedule', {}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: 'PLUGIN_PARAM_INVALID' },
    });
    await expect(
      executeSchedulerTool(
        'create_schedule',
        { title: 't', prompt: 'p', kind: 'interval', intervalMinutes: 0 },
        context,
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: 'PLUGIN_PARAM_INVALID' } });
    await expect(executeSchedulerTool('cancel_schedule', {}, context)).resolves.toMatchObject({
      ok: false,
      error: { code: 'PLUGIN_PARAM_INVALID' },
    });

    const abortController = new AbortController();
    abortController.abort();
    await expect(
      executeSchedulerTool('list_schedules', {}, createContext({ signal: abortController.signal })),
    ).resolves.toMatchObject({ ok: false, error: { code: 'CHAT_CANCELLED' } });

    await expect(
      executeSchedulerTool('list_schedules', {}, createContext({ scheduler: null })),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'PLUGIN_FAILED', message: '定时任务服务不可用，请重启应用后重试' },
    });

    const throwScheduler = createScheduler({
      list: vi.fn(() => {
        throw new Error('磁盘损坏');
      }),
    });
    await expect(
      executeSchedulerTool('list_schedules', {}, createContext({ scheduler: throwScheduler })),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'PLUGIN_FAILED', message: '磁盘损坏' },
    });
  });

  it('默认导出为插件对象', () => {
    expect(schedulerDefault).toBe(schedulerPlugin);
    expect(schedulerPlugin.manifest).toBe(schedulerManifest);
  });
});
