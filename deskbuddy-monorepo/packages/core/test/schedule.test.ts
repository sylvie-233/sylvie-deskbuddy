import { describe, expect, it } from 'vitest';
import {
  computeNextRun,
  describeSchedule,
  formatScheduleTimestamp,
  formatTimeOfDay,
  mergeSchedulePatch,
  normalizeScheduleInput,
  normalizeStoredScheduleItem,
  parseTimeOfDay,
  SCHEDULE_LIMITS,
} from '../src/schedule';

const local = (y: number, m: number, d: number, h = 0, min = 0, s = 0) =>
  new Date(y, m - 1, d, h, min, s, 0).getTime();

describe('schedule 纯规则', () => {
  it('解析与格式化 HH:mm', () => {
    expect(parseTimeOfDay('09:30')).toEqual({ hour: 9, minute: 30 });
    expect(parseTimeOfDay('9:05')).toEqual({ hour: 9, minute: 5 });
    expect(parseTimeOfDay('23:59')).toEqual({ hour: 23, minute: 59 });
    expect(parseTimeOfDay('24:00')).toBeNull();
    expect(parseTimeOfDay('12:60')).toBeNull();
    expect(parseTimeOfDay('abc')).toBeNull();
    expect(parseTimeOfDay(930)).toBeNull();
    expect(formatTimeOfDay(9, 5)).toBe('09:05');
  });

  it('归一化各类输入并填充默认值', () => {
    const now = local(2026, 1, 5, 10, 0);
    const once = normalizeScheduleInput(
      { title: ' 喝水提醒 ', prompt: ' 提醒我喝水 ', kind: 'once', at: now + 3600_000 },
      now,
    );
    expect(once).toEqual({
      title: '喝水提醒',
      prompt: '提醒我喝水',
      mode: 'reminder',
      kind: 'once',
      enabled: true,
      at: now + 3600_000,
    });

    expect(normalizeScheduleInput({ title: 't', prompt: 'p', kind: 'interval', intervalMinutes: 15, mode: 'agent' }, now)).toMatchObject({
      mode: 'agent',
      intervalMinutes: 15,
      enabled: true,
    });
    expect(normalizeScheduleInput({ title: 't', prompt: 'p', kind: 'daily', timeOfDay: '9:05' }, now)).toMatchObject({
      timeOfDay: '09:05',
    });
    expect(
      normalizeScheduleInput({ title: 't', prompt: 'p', kind: 'weekly', timeOfDay: '08:00', weekdays: [5, 1, 5, 3], enabled: false }, now),
    ).toMatchObject({ weekdays: [1, 3, 5], enabled: false });
  });

  it('拒绝非法输入', () => {
    const now = local(2026, 1, 5, 10, 0);
    expect(() => normalizeScheduleInput(null, now)).toThrow('定时任务参数格式不正确');
    expect(() => normalizeScheduleInput({ title: ' ', prompt: 'p', kind: 'interval', intervalMinutes: 5 }, now)).toThrow('任务标题不能为空');
    expect(() => normalizeScheduleInput({ title: 'x'.repeat(SCHEDULE_LIMITS.titleMaxChars + 1), prompt: 'p', kind: 'interval', intervalMinutes: 5 }, now)).toThrow(/不能超过/);
    expect(() => normalizeScheduleInput({ title: 't', prompt: '', kind: 'interval', intervalMinutes: 5 }, now)).toThrow('任务内容不能为空');
    expect(() => normalizeScheduleInput({ title: 't', prompt: 'p', kind: 'bad' }, now)).toThrow('kind 仅支持');
    expect(() => normalizeScheduleInput({ title: 't', prompt: 'p', mode: 'other', kind: 'daily', timeOfDay: '09:00' }, now)).toThrow('mode 仅支持');
    expect(() => normalizeScheduleInput({ title: 't', prompt: 'p', kind: 'once', at: now }, now)).toThrow('必须晚于当前时间');
    expect(() => normalizeScheduleInput({ title: 't', prompt: 'p', kind: 'once' }, now)).toThrow('需要提供有效的触发时间');
    expect(() => normalizeScheduleInput({ title: 't', prompt: 'p', kind: 'interval', intervalMinutes: 0 }, now)).toThrow('intervalMinutes 需在');
    expect(() => normalizeScheduleInput({ title: 't', prompt: 'p', kind: 'interval', intervalMinutes: 60.5 }, now)).toThrow('整数分钟');
    expect(() => normalizeScheduleInput({ title: 't', prompt: 'p', kind: 'interval', intervalMinutes: 10081 }, now)).toThrow('intervalMinutes 需在');
    expect(() => normalizeScheduleInput({ title: 't', prompt: 'p', kind: 'daily' }, now)).toThrow('timeOfDay');
    expect(() => normalizeScheduleInput({ title: 't', prompt: 'p', kind: 'weekly', timeOfDay: '09:00', weekdays: [] }, now)).toThrow('至少选择一天');
    expect(() => normalizeScheduleInput({ title: 't', prompt: 'p', kind: 'weekly', timeOfDay: '09:00', weekdays: [7] }, now)).toThrow('0 到 6');
    expect(() => normalizeScheduleInput({ title: 't', prompt: 'p', kind: 'weekly', timeOfDay: '09:00' }, now)).toThrow('weekdays');
  });

  it('允许载入已过期的一次性任务', () => {
    const now = local(2026, 1, 5, 10, 0);
    const input = normalizeScheduleInput(
      { title: 't', prompt: 'p', kind: 'once', at: now - 1000 },
      now,
      { allowPastOnce: true },
    );
    expect(input.at).toBe(now - 1000);
  });

  it('computeNextRun：一次性与停用', () => {
    const base = { enabled: true, kind: 'once' as const, createdAt: 1, at: local(2026, 1, 6, 9, 0) };
    expect(computeNextRun(base, local(2026, 1, 5, 10, 0))).toBe(base.at);
    expect(computeNextRun(base, base.at)).toBeNull();
    expect(computeNextRun({ ...base, enabled: false }, local(2026, 1, 5, 10, 0))).toBeNull();
  });

  it('computeNextRun：间隔重复基于上次运行或创建时间推进', () => {
    const created = local(2026, 1, 5, 10, 0);
    const spec = { enabled: true, kind: 'interval' as const, createdAt: created, intervalMinutes: 15 };
    expect(computeNextRun(spec, created)).toBe(created + 15 * 60_000);
    expect(computeNextRun(spec, created + 14 * 60_000)).toBe(created + 15 * 60_000);
    expect(computeNextRun(spec, created + 15 * 60_000)).toBe(created + 30 * 60_000);
    expect(computeNextRun(spec, created + 47 * 60_000)).toBe(created + 60 * 60_000);
    // 上次运行时间优先于创建时间
    expect(computeNextRun({ ...spec, lastRunAt: created + 20 * 60_000 }, created + 21 * 60_000)).toBe(created + 35 * 60_000);
    // 非法间隔返回 null
    expect(computeNextRun({ ...spec, intervalMinutes: 0 }, created)).toBeNull();
  });

  it('computeNextRun：每天任务取下一未来时刻', () => {
    const spec = { enabled: true, kind: 'daily' as const, createdAt: 1, timeOfDay: '09:30' };
    const before = local(2026, 1, 5, 9, 0);
    expect(computeNextRun(spec, before)).toBe(local(2026, 1, 5, 9, 30));
    const exact = local(2026, 1, 5, 9, 30);
    expect(computeNextRun(spec, exact)).toBe(local(2026, 1, 6, 9, 30));
    const after = local(2026, 1, 5, 10, 0);
    expect(computeNextRun(spec, after)).toBe(local(2026, 1, 6, 9, 30));
    expect(computeNextRun({ ...spec, timeOfDay: 'bad' }, before)).toBeNull();
  });

  it('computeNextRun：每周任务匹配星期', () => {
    // 2026-01-05 是周一
    expect(new Date(local(2026, 1, 5, 8, 0)).getDay()).toBe(1);
    const spec = { enabled: true, kind: 'weekly' as const, createdAt: 1, timeOfDay: '09:00', weekdays: [1, 3] };
    const mondayBefore = local(2026, 1, 5, 8, 0);
    expect(computeNextRun(spec, mondayBefore)).toBe(local(2026, 1, 5, 9, 0));
    const mondayAfter = local(2026, 1, 5, 9, 0);
    expect(computeNextRun(spec, mondayAfter)).toBe(local(2026, 1, 7, 9, 0));
    const wednesdayAfter = local(2026, 1, 7, 9, 1);
    expect(computeNextRun(spec, wednesdayAfter)).toBe(local(2026, 1, 12, 9, 0));
    expect(computeNextRun({ ...spec, weekdays: [] }, mondayBefore)).toBeNull();
    expect(computeNextRun({ ...spec, weekdays: [0] }, mondayBefore)).toBe(local(2026, 1, 11, 9, 0));
  });

  it('describeSchedule 生成中文规则描述', () => {
    expect(describeSchedule({ kind: 'once', at: local(2026, 2, 3, 14, 5) })).toBe('一次性 · 2026-02-03 14:05');
    expect(describeSchedule({ kind: 'interval', intervalMinutes: 45 })).toBe('每 45 分钟');
    expect(describeSchedule({ kind: 'daily', timeOfDay: '08:15' })).toBe('每天 08:15');
    expect(describeSchedule({ kind: 'weekly', timeOfDay: '20:00', weekdays: [1, 3, 5] })).toBe('每周一、周三、周五 20:00');
    expect(formatScheduleTimestamp(Number.NaN)).toBe('—');
    expect(formatScheduleTimestamp(undefined)).toBe('—');
  });

  it('mergeSchedulePatch 合并字段并支持切换规则类型', () => {
    const now = local(2026, 1, 5, 10, 0);
    const current = {
      id: 's1',
      title: '原任务',
      prompt: '原内容',
      mode: 'reminder' as const,
      kind: 'daily' as const,
      enabled: true,
      timeOfDay: '09:00',
      createdAt: now - 1000,
      updatedAt: now - 1000,
    };
    expect(mergeSchedulePatch(current, { title: '新标题', enabled: false }, now)).toMatchObject({
      title: '新标题',
      prompt: '原内容',
      enabled: false,
      kind: 'daily',
      timeOfDay: '09:00',
    });
    expect(mergeSchedulePatch(current, { kind: 'interval', intervalMinutes: 30 }, now)).toMatchObject({
      kind: 'interval',
      intervalMinutes: 30,
    });
    expect(mergeSchedulePatch(current, { kind: 'weekly', timeOfDay: '18:00', weekdays: [2, 4] }, now)).toMatchObject({
      kind: 'weekly',
      timeOfDay: '18:00',
      weekdays: [2, 4],
    });
    expect(() => mergeSchedulePatch(current, { kind: 'once' }, now)).toThrow('需要提供有效的触发时间');
    expect(() => mergeSchedulePatch(current, { kind: 'interval' }, now)).toThrow('intervalMinutes');
    expect(() => mergeSchedulePatch(current, { title: '' }, now)).toThrow('任务标题不能为空');
  });

  it('normalizeStoredScheduleItem 容错反序列化', () => {
    const now = local(2026, 1, 5, 10, 0);
    expect(normalizeStoredScheduleItem(null, now)).toBeNull();
    expect(normalizeStoredScheduleItem({ title: 'x' }, now)).toBeNull();
    expect(normalizeStoredScheduleItem({ id: 'a', title: 'x', prompt: 'y', kind: 'unknown' }, now)).toBeNull();
    const item = normalizeStoredScheduleItem(
      {
        id: 'a',
        title: '喝水',
        prompt: '喝水提醒',
        kind: 'interval',
        intervalMinutes: 30,
        createdAt: now - 5000,
        updatedAt: now - 4000,
        lastRunAt: now - 3000,
        lastStatus: 'success',
        lastMessage: '已提醒',
        lastError: 123,
        nextRunAt: now + 1000,
      },
      now,
    );
    expect(item).toMatchObject({
      id: 'a',
      mode: 'reminder',
      enabled: true,
      createdAt: now - 5000,
      updatedAt: now - 4000,
      lastRunAt: now - 3000,
      lastStatus: 'success',
      lastMessage: '已提醒',
      nextRunAt: now + 1000,
    });
    expect(item?.lastError).toBeUndefined();
    // 过期的一次性任务仍能读回
    const expired = normalizeStoredScheduleItem(
      { id: 'b', title: 't', prompt: 'p', kind: 'once', at: now - 1000, enabled: true },
      now,
    );
    expect(expired?.at).toBe(now - 1000);
  });
});
