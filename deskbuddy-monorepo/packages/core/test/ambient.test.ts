import { describe, expect, it } from 'vitest';
import {
  AMBIENT_PERFORMANCES,
  CLICK_RESPONSES,
  PET_ACTIONS,
  PET_EMOTIONS,
  pickAmbientPerformance,
  pickClickResponse,
  timeOfDayFor,
} from '../src';

describe('ambient: 时段判断', () => {
  it('按本地小时划分时段', () => {
    const at = (hour: number): Date => new Date(2026, 0, 1, hour, 30, 0);
    expect(timeOfDayFor(at(6))).toBe('morning');
    expect(timeOfDayFor(at(10))).toBe('morning');
    expect(timeOfDayFor(at(12))).toBe('noon');
    expect(timeOfDayFor(at(15))).toBe('afternoon');
    expect(timeOfDayFor(at(20))).toBe('evening');
    expect(timeOfDayFor(at(23))).toBe('night');
    expect(timeOfDayFor(at(2))).toBe('night');
    expect(timeOfDayFor(new Date(Number.NaN))).toBe('afternoon');
  });
});

describe('ambient: 待机演出库', () => {
  it('所有条目使用合法动作/情绪/特效，id 唯一且台词非空', () => {
    const ids = new Set<string>();
    for (const item of AMBIENT_PERFORMANCES) {
      expect(ids.has(item.id)).toBe(false);
      ids.add(item.id);
      expect(PET_ACTIONS).toContain(item.action);
      expect(PET_EMOTIONS).toContain(item.emotion);
      expect(item.text.trim().length).toBeGreaterThan(0);
    }
    expect(AMBIENT_PERFORMANCES.length).toBeGreaterThanOrEqual(20);
  });

  it('按关系阶段过滤：陌生阶段不会出现高关系要求台词', () => {
    const strangerTexts = new Set<string>();
    for (let index = 0; index < 200; index += 1) {
      const item = pickAmbientPerformance({
        bondLevel: 'stranger',
        timeOfDay: 'afternoon',
        random: () => (index % 100) / 100,
      });
      expect(item).not.toBeNull();
      if (item) {
        expect(item.minLevel).toBeUndefined();
        strangerTexts.add(item.id);
      }
    }
    expect(strangerTexts.size).toBeGreaterThan(3);
    for (const id of strangerTexts) {
      const item = AMBIENT_PERFORMANCES.find((entry) => entry.id === id);
      expect(item?.minLevel).toBeUndefined();
    }
  });

  it('按心情筛选：难过时只会出现通用或安慰类台词，且安慰类可被抽到', () => {
    const pickedIds = new Set<string>();
    for (let index = 0; index < 50; index += 1) {
      const item = pickAmbientPerformance({
        bondLevel: 'familiar',
        mood: 'sad',
        timeOfDay: 'afternoon',
        random: () => (index % 50) / 50,
      });
      expect(item).not.toBeNull();
      if (item) {
        pickedIds.add(item.id);
        if (item.moods) {
          expect(item.moods).toContain('sad');
        }
      }
    }
    const comfortIds = AMBIENT_PERFORMANCES.filter((item) => item.moods?.includes('sad')).map((item) => item.id);
    expect(comfortIds.length).toBeGreaterThan(0);
    expect(comfortIds.some((id) => pickedIds.has(id))).toBe(true);
  });

  it('按时段筛选：夜晚只出现不限时段或夜间台词', () => {
    for (let index = 0; index < 50; index += 1) {
      const item = pickAmbientPerformance({
        bondLevel: 'close',
        timeOfDay: 'night',
        random: () => (index % 50) / 50,
      });
      expect(item).not.toBeNull();
      if (item?.times) {
        expect(item.times).toContain('night');
      }
    }
  });

  it('避开 recentIds，全部被标记时仍能兜底返回', () => {
    const allIds = AMBIENT_PERFORMANCES.map((item) => item.id);
    const fresh = pickAmbientPerformance({
      bondLevel: 'close',
      timeOfDay: 'afternoon',
      recentIds: allIds.slice(0, 5),
      random: () => 0,
    });
    expect(fresh).not.toBeNull();
    expect(allIds.slice(0, 5)).not.toContain(fresh?.id);

    const fallback = pickAmbientPerformance({
      bondLevel: 'close',
      timeOfDay: 'afternoon',
      recentIds: allIds,
      random: () => 0,
    });
    expect(fallback).not.toBeNull();
  });
});

describe('ambient: 点击回应库', () => {
  it('所有回应合法且 id 唯一', () => {
    const ids = new Set<string>();
    for (const item of CLICK_RESPONSES) {
      expect(ids.has(item.id)).toBe(false);
      ids.add(item.id);
      if (item.action) expect(PET_ACTIONS).toContain(item.action);
      if (item.emotion) expect(PET_EMOTIONS).toContain(item.emotion);
      expect(item.text.length).toBeGreaterThan(0);
    }
    expect(CLICK_RESPONSES.length).toBeGreaterThanOrEqual(10);
  });

  it('陌生阶段只返回无关系门槛的回应，高关系可解锁亲近台词', () => {
    const strangerIds = new Set<string>();
    for (let index = 0; index < 100; index += 1) {
      const item = pickClickResponse({ bondLevel: 'stranger', random: () => (index % 100) / 100 });
      expect(item).not.toBeNull();
      if (item) {
        expect(item.minLevel).toBeUndefined();
        strangerIds.add(item.id);
      }
    }
    expect(strangerIds.has('click_love')).toBe(false);
    expect(strangerIds.size).toBeGreaterThanOrEqual(5);

    const closeIds = new Set<string>();
    for (let index = 0; index < 100; index += 1) {
      const item = pickClickResponse({ bondLevel: 'close', random: () => (index % 100) / 100 });
      if (item) closeIds.add(item.id);
    }
    expect(closeIds.has('click_love')).toBe(true);
  });

  it('避开最近点击过的回应', () => {
    const recent = CLICK_RESPONSES.filter((item) => !item.minLevel).map((item) => item.id);
    const picked = pickClickResponse({ bondLevel: 'stranger', recentIds: recent.slice(0, -1), random: () => 0 });
    expect(picked?.id).toBe(recent[recent.length - 1]);
  });
});
