import { describe, expect, it } from 'vitest';
import type { ScheduleFiredPayload, ScheduleItem } from '@deskbuddy/types';
import { SchedulerService } from '../src/main/scheduler';
import type { ScheduleStore } from '../src/main/scheduler';

const local = (y: number, m: number, d: number, h = 0, min = 0, s = 0) =>
  new Date(y, m - 1, d, h, min, s, 0).getTime();

class MemoryScheduleStore implements ScheduleStore {
  items: ScheduleItem[] = [];
  reads = 0;
  writes = 0;

  async readSchedules(): Promise<ScheduleItem[]> {
    this.reads += 1;
    return this.items.map((item) => ({ ...item, ...(item.weekdays ? { weekdays: [...item.weekdays] } : {}) }));
  }

  async writeSchedules(items: ScheduleItem[]): Promise<void> {
    this.writes += 1;
    this.items = items.map((item) => ({
      ...item,
      ...(item.weekdays ? { weekdays: [...item.weekdays] } : {}),
    }));
  }
}

function setup(initialNow: number, initialItems: ScheduleItem[] = [], maxItems?: number) {
  const store = new MemoryScheduleStore();
  store.items = initialItems;
  let now = initialNow;
  let seq = 0;
  const reminders: ScheduleFiredPayload[] = [];
  const prompts: ScheduleFiredPayload[] = [];
  const changes: ScheduleItem[][] = [];
  const scheduler = new SchedulerService({
    store,
    now: () => now,
    createId: (prefix) => `${prefix ?? 'id'}-${++seq}`,
    pollIntervalMs: 0,
    ...(maxItems === undefined ? {} : { maxItems }),
  });
  scheduler.setHandlers({
    onReminder: (payload) => reminders.push(payload),
    onAgentPrompt: (payload) => prompts.push(payload),
    onChanged: (items) => changes.push(items),
  });
  return {
    store,
    scheduler,
    reminders,
    prompts,
    changes,
    setNow: (value: number) => {
      now = value;
    },
    now: () => now,
  };
}

describe('SchedulerService', () => {
  it('init 校正停用项、重复任务与过期一次性任务并落盘', async () => {
    const now = local(2026, 1, 5, 10, 0);
    const store = new MemoryScheduleStore();
    store.items = [
      // 过期未触发的一次性任务
      {
        id: 'expired-once',
        title: '过期',
        prompt: 'p',
        mode: 'reminder',
        kind: 'once',
        enabled: true,
        at: now - 60_000,
        createdAt: now - 120_000,
        updatedAt: now - 120_000,
      },
      // 已停用但残留 nextRunAt
      {
        id: 'disabled',
        title: '停用',
        prompt: 'p',
        mode: 'reminder',
        kind: 'daily',
        enabled: false,
        timeOfDay: '09:00',
        nextRunAt: now + 1000,
        createdAt: now - 1000,
        updatedAt: now - 1000,
      },
      // 有效的一次性任务：nextRunAt 被校正为 at
      {
        id: 'future-once',
        title: '未来',
        prompt: 'p',
        mode: 'reminder',
        kind: 'once',
        enabled: true,
        at: now + 60_000,
        nextRunAt: now + 1,
        createdAt: now - 1000,
        updatedAt: now - 1000,
      },
      // 每天任务：重算 nextRunAt
      {
        id: 'daily',
        title: '每天',
        prompt: 'p',
        mode: 'reminder',
        kind: 'daily',
        enabled: true,
        timeOfDay: '11:00',
        nextRunAt: now + 5,
        createdAt: now - 1000,
        updatedAt: now - 1000,
      },
      // 非法条目应被丢弃
      { id: 'bad', title: '', prompt: '', kind: 'whatever' } as unknown as ScheduleItem,
    ];
    const { scheduler } = setup(now);
    // 复用同一个 store：直接替换内部 store
    Object.assign(scheduler, { store });
    await scheduler.init();

    const byId = new Map(scheduler.list().map((item) => [item.id, item]));
    expect(byId.has('bad')).toBe(false);
    expect(byId.get('expired-once')).toMatchObject({
      enabled: false,
      lastStatus: 'error',
    });
    expect(byId.get('expired-once')?.nextRunAt).toBeUndefined();
    expect(byId.get('disabled')).toMatchObject({ enabled: false });
    expect(byId.get('disabled')?.nextRunAt).toBeUndefined();
    expect(byId.get('future-once')?.nextRunAt).toBe(now + 60_000);
    expect(byId.get('daily')?.nextRunAt).toBe(local(2026, 1, 5, 11, 0));
    // 校正结果写回存储
    expect(store.writes).toBe(1);
    expect(store.items.find((item) => item.id === 'expired-once')?.enabled).toBe(false);
  });

  it('create 校验输入、计算 nextRunAt、持久化并广播', async () => {
    const now = local(2026, 1, 5, 10, 0);
    const { scheduler, store, changes } = setup(now);
    await scheduler.init();

    const item = await scheduler.create({
      title: '喝水提醒',
      prompt: '该喝水了',
      mode: 'reminder',
      kind: 'interval',
      intervalMinutes: 30,
    });
    expect(item).toMatchObject({
      id: 'schedule-1',
      title: '喝水提醒',
      prompt: '该喝水了',
      mode: 'reminder',
      kind: 'interval',
      intervalMinutes: 30,
      enabled: true,
      createdAt: now,
      updatedAt: now,
      nextRunAt: now + 30 * 60_000,
    });
    expect(store.items).toHaveLength(1);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toHaveLength(1);

    // 返回副本，外部修改不影响内部状态
    item.title = '被改了';
    expect(scheduler.list()[0]?.title).toBe('喝水提醒');

    await expect(
      scheduler.create({ title: '', prompt: 'p', kind: 'daily', timeOfDay: '09:00' }),
    ).rejects.toThrow('任务标题不能为空');
    await expect(
      scheduler.create({ title: 't', prompt: 'p', kind: 'once', at: now - 1 }),
    ).rejects.toThrow('必须晚于当前时间');
    expect(store.items).toHaveLength(1);
  });

  it('超过数量上限时拒绝创建', async () => {
    const now = local(2026, 1, 5, 10, 0);
    const { scheduler } = setup(now, [], 1);
    await scheduler.init();
    await scheduler.create({ title: 'a', prompt: 'p', kind: 'interval', intervalMinutes: 10 });
    await expect(
      scheduler.create({ title: 'b', prompt: 'p', kind: 'interval', intervalMinutes: 10 }),
    ).rejects.toThrow('最多只能创建 1 个定时任务');
  });

  it('tick 触发到点任务：提醒与自动对话分别回调，并重排重复任务', async () => {
    const now = local(2026, 1, 5, 10, 0);
    const { scheduler, store, reminders, prompts, changes, setNow } = setup(now);
    await scheduler.init();
    const remind = await scheduler.create({
      title: '喝水',
      prompt: '该喝水了',
      mode: 'reminder',
      kind: 'interval',
      intervalMinutes: 45,
    });
    const agent = await scheduler.create({
      title: '日报',
      prompt: '帮我整理今天的待办',
      mode: 'agent',
      kind: 'daily',
      timeOfDay: '11:00',
    });
    changes.length = 0;

    // 未到点不触发
    await expect(scheduler.tick(now + 44 * 60_000)).resolves.toBe(0);
    expect(reminders).toHaveLength(0);

    // 到点触发
    const fireAt = now + 45 * 60_000;
    setNow(fireAt);
    await expect(scheduler.tick(fireAt)).resolves.toBe(1);
    expect(reminders).toEqual([
      { id: remind.id, title: '喝水', prompt: '该喝水了', mode: 'reminder', firedAt: fireAt },
    ]);
    const afterRemind = scheduler.list().find((item) => item.id === remind.id);
    expect(afterRemind).toMatchObject({
      lastRunAt: fireAt,
      lastStatus: 'success',
      lastMessage: '已发送宠物提醒',
      nextRunAt: fireAt + 45 * 60_000,
    });
    expect(afterRemind?.lastError).toBeUndefined();

    // 每天任务在 11:00 触发
    const dailyAt = local(2026, 1, 5, 11, 0);
    setNow(dailyAt);
    await expect(scheduler.tick(dailyAt)).resolves.toBe(1);
    expect(prompts).toEqual([
      { id: agent.id, title: '日报', prompt: '帮我整理今天的待办', mode: 'agent', firedAt: dailyAt },
    ]);
    const afterAgent = scheduler.list().find((item) => item.id === agent.id);
    expect(afterAgent).toMatchObject({
      lastRunAt: dailyAt,
      lastStatus: 'success',
      lastMessage: '已发送到对话窗口',
      nextRunAt: local(2026, 1, 6, 11, 0),
    });
    expect(store.items.find((item) => item.id === agent.id)?.nextRunAt).toBe(local(2026, 1, 6, 11, 0));
    expect(changes.length).toBeGreaterThanOrEqual(2);
  });

  it('一次性任务触发后自动停用；重复 tick 不重复触发', async () => {
    const now = local(2026, 1, 5, 10, 0);
    const { scheduler, prompts } = setup(now);
    await scheduler.init();
    const at = now + 60_000;
    const once = await scheduler.create({
      title: '会议',
      prompt: '准备开会',
      mode: 'agent',
      kind: 'once',
      at,
    });
    expect(once.nextRunAt).toBe(at);

    await expect(scheduler.tick(at)).resolves.toBe(1);
    await expect(scheduler.tick(at + 1000)).resolves.toBe(0);
    expect(prompts).toHaveLength(1);
    const updated = scheduler.list()[0];
    expect(updated).toMatchObject({ enabled: false, lastStatus: 'success', lastRunAt: at });
    expect(updated?.nextRunAt).toBeUndefined();
  });

  it('处理器缺失或抛出异常时记录错误但不中断其他到点任务', async () => {
    const now = local(2026, 1, 5, 10, 0);
    const store = new MemoryScheduleStore();
    const scheduler = new SchedulerService({
      store,
      now: () => now,
      createId: (prefix) => `${prefix}-x`,
      pollIntervalMs: 0,
    });
    // 不设置任何处理器
    await scheduler.init();
    const at = now + 1000;
    await scheduler.create({ title: '提醒', prompt: 'p', mode: 'reminder', kind: 'once', at });
    await scheduler.create({ title: '对话', prompt: 'p', mode: 'agent', kind: 'once', at });

    await expect(scheduler.tick(at)).resolves.toBe(2);
    const items = scheduler.list();
    expect(items.every((item) => item.lastStatus === 'error')).toBe(true);
    expect(items[0]?.lastError).toBe('提醒处理器未就绪');
    expect(items[1]?.lastError).toBe('对话处理器未就绪');
    expect(items.every((item) => item.enabled === false)).toBe(true);

    // 处理器抛错同样记录
    const fired: ScheduleFiredPayload[] = [];
    scheduler.setHandlers({
      onReminder: () => {
        throw new Error('窗口不可用');
      },
      onAgentPrompt: (payload) => fired.push(payload),
    });
    const at2 = now + 2000;
    await scheduler.create({ title: '提醒2', prompt: 'p', mode: 'reminder', kind: 'once', at: at2 });
    await scheduler.create({ title: '对话2', prompt: 'p', mode: 'agent', kind: 'once', at: at2 });
    await expect(scheduler.tick(at2)).resolves.toBe(2);
    const latest = scheduler.list().slice(-2);
    expect(latest[0]).toMatchObject({ lastStatus: 'error', lastError: '窗口不可用', enabled: false });
    expect(latest[1]).toMatchObject({ lastStatus: 'success', enabled: false });
    expect(fired).toHaveLength(1);
  });

  it('update 合并字段、重算下次运行并校验启用过期一次性任务', async () => {
    const now = local(2026, 1, 5, 10, 0);
    const { scheduler, changes } = setup(now);
    await scheduler.init();
    const created = await scheduler.create({
      title: '喝水',
      prompt: '该喝水了',
      kind: 'interval',
      intervalMinutes: 30,
    });
    changes.length = 0;

    const paused = await scheduler.update(created.id, { enabled: false });
    expect(paused).toMatchObject({ enabled: false, title: '喝水' });
    expect(paused?.nextRunAt).toBeUndefined();

    const resumed = await scheduler.update(created.id, { enabled: true, intervalMinutes: 60 });
    expect(resumed).toMatchObject({ enabled: true, intervalMinutes: 60, nextRunAt: now + 60 * 60_000 });

    const switched = await scheduler.update(created.id, {
      kind: 'weekly',
      timeOfDay: '18:00',
      weekdays: [1, 5],
    });
    expect(switched).toMatchObject({
      kind: 'weekly',
      timeOfDay: '18:00',
      weekdays: [1, 5],
      nextRunAt: local(2026, 1, 5, 18, 0),
    });
    expect(switched?.intervalMinutes).toBeUndefined();

    await expect(scheduler.update('missing', { title: 'x' })).resolves.toBeNull();
    await expect(scheduler.update(created.id, { kind: 'once', at: now - 1000, enabled: true })).rejects.toThrow(
      '必须晚于当前时间',
    );
    expect(changes.length).toBeGreaterThanOrEqual(3);
  });

  it('runNow 立即执行并保留手动标记，重复任务重排、一次性任务停用', async () => {
    const now = local(2026, 1, 5, 10, 0);
    const { scheduler, reminders, prompts, setNow } = setup(now);
    await scheduler.init();
    const interval = await scheduler.create({
      title: '休息',
      prompt: '起来活动一下',
      mode: 'reminder',
      kind: 'interval',
      intervalMinutes: 60,
    });
    const once = await scheduler.create({
      title: '提交周报',
      prompt: '整理周报',
      mode: 'agent',
      kind: 'once',
      at: now + 3600_000,
    });

    const later = now + 5 * 60_000;
    setNow(later);
    await expect(scheduler.runNow(interval.id)).resolves.toBe(true);
    expect(reminders).toEqual([
      { id: interval.id, title: '休息', prompt: '起来活动一下', mode: 'reminder', firedAt: later, manual: true },
    ]);
    const intervalAfter = scheduler.list().find((item) => item.id === interval.id);
    expect(intervalAfter).toMatchObject({ enabled: true, lastRunAt: later, nextRunAt: later + 3600_000 });

    await expect(scheduler.runNow(once.id)).resolves.toBe(true);
    expect(prompts).toEqual([
      { id: once.id, title: '提交周报', prompt: '整理周报', mode: 'agent', firedAt: later, manual: true },
    ]);
    expect(scheduler.list().find((item) => item.id === once.id)).toMatchObject({
      enabled: false,
      lastStatus: 'success',
    });

    await expect(scheduler.runNow('missing')).resolves.toBe(false);
  });

  it('remove 删除并广播，不存在返回 false', async () => {
    const now = local(2026, 1, 5, 10, 0);
    const { scheduler, store, changes } = setup(now);
    await scheduler.init();
    const item = await scheduler.create({ title: 'a', prompt: 'p', kind: 'interval', intervalMinutes: 10 });
    changes.length = 0;

    await expect(scheduler.remove(item.id)).resolves.toBe(true);
    expect(scheduler.list()).toEqual([]);
    expect(store.items).toEqual([]);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toEqual([]);

    await expect(scheduler.remove(item.id)).resolves.toBe(false);
    expect(changes).toHaveLength(1);
  });

  it('init 幂等，stop 清理定时器', async () => {
    const now = local(2026, 1, 5, 10, 0);
    const { scheduler, store } = setup(now);
    await scheduler.init();
    await scheduler.init();
    expect(store.reads).toBe(1);
    scheduler.stop();
    scheduler.stop();
  });
});
