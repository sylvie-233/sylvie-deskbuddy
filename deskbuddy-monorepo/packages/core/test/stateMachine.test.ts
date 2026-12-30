import { describe, expect, it } from 'vitest';
import { PET_STATE_PRIORITY, PetStateMachine } from '../src';

describe('PetStateMachine', () => {
  it('starts idle and accepts higher-priority transitions immediately', () => {
    const now = 1000;
    const sm = new PetStateMachine({ now: () => now });
    expect(sm.state).toBe('idle');
    expect(sm.isLocked()).toBe(false);
    expect(sm.priority).toMatchObject(PET_STATE_PRIORITY);

    const r1 = sm.request('listening');
    expect(r1).toEqual({ accepted: true, state: 'listening', previous: 'idle', reason: 'accepted' });

    const r2 = sm.request('thinking', { at: 1000 });
    expect(r2.accepted).toBe(true);
    expect(r2.state).toBe('thinking');

    const r3 = sm.request('searching', { at: 1005 });
    expect(r3.accepted).toBe(true);
    expect(r3.previous).toBe('thinking');

    // 低优先级请求被拒绝
    const r4 = sm.request('listening', { at: 1006 });
    expect(r4).toMatchObject({ accepted: false, state: 'searching', reason: 'lower-priority' });

    // 同状态请求
    const same = sm.request('searching', { at: 1007 });
    expect(same).toMatchObject({ accepted: false, state: 'searching', previous: 'searching', reason: 'same' });

    // 更高优先级可打断
    const r5 = sm.request('success', { at: 1010 });
    expect(r5.accepted).toBe(true);
    expect(sm.state).toBe('success');

    // 非 force 无法直接回 idle
    const idle = sm.request('idle', { at: 1020 });
    expect(idle.accepted).toBe(false);
    expect(idle.reason).toBe('lower-priority');
    expect(sm.state).toBe('success');

    const forcedIdle = sm.request('idle', { force: true, at: 1030 });
    expect(forcedIdle).toMatchObject({ accepted: true, state: 'idle', previous: 'success', reason: 'accepted' });
  });

  it('debounces equal-priority switching within the window', () => {
    const now = 0;
    const sm = new PetStateMachine({
      now: () => now,
      debounceMs: 150,
      priority: { listening: 50, thinking: 50 },
    });
    expect(sm.request('listening', { at: 1000 }).accepted).toBe(true);
    const early = sm.request('thinking', { at: 1100 });
    expect(early).toMatchObject({ accepted: false, state: 'listening', reason: 'debounced' });
    const atBoundary = sm.request('thinking', { at: 1150 });
    expect(atBoundary.accepted).toBe(true);
    expect(sm.state).toBe('thinking');
    const noDebounce = sm.request('listening', { at: 1160, debounce: false });
    expect(noDebounce.accepted).toBe(true);
    // 高优先级不受防抖影响
    const higher = sm.request('searching', { at: 1165 });
    expect(higher.accepted).toBe(true);
    expect(sm.state).toBe('searching');
  });

  it('locks uninterruptible states, queues highest-priority requests and applies them on finishSegment', () => {
    const now = 0;
    const sm = new PetStateMachine({ now: () => now, priority: { listening: 40, success: 40 } });
    expect(sm.request('waiting_confirm', { uninterruptible: true, at: 100 }).accepted).toBe(true);
    expect(sm.isLocked(100)).toBe(true);
    expect(sm.isLocked(999999)).toBe(true);

    const queued1 = sm.request('thinking', { at: 110 });
    expect(queued1).toMatchObject({ accepted: false, state: 'waiting_confirm', queued: 'thinking', reason: 'locked' });
    const queued2 = sm.request('searching', { at: 120 });
    expect(queued2.queued).toBe('searching');
    // 更低优先级不会覆盖队列
    const queued3 = sm.request('listening', { at: 130 });
    expect(queued3.queued).toBe('searching');
    // 同优先级：后到者覆盖
    const queued4 = sm.request('success', { at: 140 });
    expect(queued4.queued).toBe('searching'); // 40 低于队列中的 searching(55)，不覆盖
    expect(queued4.reason).toBe('locked');

    // idle 不入队
    const idle = sm.request('idle', { at: 150 });
    expect(idle).toMatchObject({ accepted: false, state: 'waiting_confirm', reason: 'lower-priority' });

    // 结束段落：应用队列中优先级最高的 searching
    const next = sm.finishSegment(200);
    expect(next).toBe('searching');
    expect(sm.state).toBe('searching');
    expect(sm.isLocked(200)).toBe(false);
    expect(sm.releaseLock(250)).toBe('idle');
    expect(sm.releaseLock(260)).toBe('idle');
  });

  it('keeps the latest request among equal highest priorities in the queue', () => {
    const sm = new PetStateMachine({ now: () => 0, priority: { listening: 40, success: 40 } });
    sm.request('waiting_confirm', { uninterruptible: true, at: 0 });
    sm.request('listening', { at: 10 });
    const second = sm.request('success', { at: 20 });
    expect(second.queued).toBe('success');
    const third = sm.request('listening', { at: 30 });
    expect(third.queued).toBe('listening');
    expect(sm.releaseLock(40)).toBe('listening');
  });

  it('force bypasses lock and clears pending queue', () => {
    const sm = new PetStateMachine({ now: () => 0 });
    sm.request('waiting_confirm', { uninterruptible: true, at: 100 });
    sm.request('error', { at: 110 });
    const forced = sm.request('error', { force: true, at: 120 });
    expect(forced).toMatchObject({ accepted: true, state: 'error', previous: 'waiting_confirm', reason: 'accepted' });
    expect(sm.isLocked(120)).toBe(false);
    expect(sm.finishSegment(130)).toBe('idle');
  });

  it('releases timed locks via tick and when an expired lock is observed in request', () => {
    const sm = new PetStateMachine({ now: () => 0 });
    sm.request('thinking', { at: 1000 });
    const until = sm.lockFor(500, 1000);
    expect(until).toBe(1500);
    expect(sm.isLocked(1499)).toBe(true);
    const whileLocked = sm.request('searching', { at: 1200 });
    expect(whileLocked).toMatchObject({ accepted: false, reason: 'locked', queued: 'searching' });
    expect(sm.tick(1300)).toBe('thinking');
    expect(sm.tick(1500)).toBe('searching');
    expect(sm.isLocked(1500)).toBe(false);

    // 锁在 request 时已过期：先释放（触发队列/回落），再评估新请求
    sm.request('idle', { force: true, at: 1900 });
    sm.request('thinking', { at: 2000 });
    sm.lockUntil(2500);
    sm.request('speaking', { at: 2100 });
    expect(sm.state).toBe('thinking');
    const r = sm.request('error', { at: 2600 });
    // 释放锁时先应用队列中的 speaking，然后 error(90) 高于 speaking(60) 立即打断
    expect(r.accepted).toBe(true);
    expect(r.previous).toBe('speaking');
    expect(sm.state).toBe('error');
  });

  it('auto-restores idle after idleRestoreMs when unlocked', () => {
    const sm = new PetStateMachine({ now: () => 0, idleRestoreMs: 1000 });
    sm.request('listening', { at: 100 });
    expect(sm.tick(1099)).toBe('listening');
    expect(sm.tick(1100)).toBe('idle');
    sm.request('thinking', { at: 2000 });
    sm.lockFor(500, 2000);
    // 锁定期间不会自动回落
    expect(sm.tick(2100)).toBe('thinking');
    expect(sm.tick(2500)).toBe('idle');
  });

  it('notifies subscribers, supports unsubscribe and reset', () => {
    const now = 0;
    const sm = new PetStateMachine({ now: () => now });
    const events: Array<[string, string]> = [];
    const unsubscribe = sm.subscribe((next, prev) => {
      events.push([prev, next]);
    });
    sm.request('listening', { at: 10 });
    sm.request('thinking', { at: 20 });
    expect(events).toEqual([
      ['idle', 'listening'],
      ['listening', 'thinking'],
    ]);
    unsubscribe();
    sm.request('success', { at: 30 });
    expect(events).toHaveLength(2);

    const sm2 = new PetStateMachine({ now: () => 0 });
    const seen: string[] = [];
    sm2.subscribe((next) => seen.push(next));
    sm2.request('waiting_confirm', { uninterruptible: true, at: 0 });
    sm2.request('error', { at: 1 });
    sm2.reset();
    expect(sm2.state).toBe('idle');
    expect(seen).toEqual(['waiting_confirm', 'idle']);
    sm2.reset();
    expect(seen).toEqual(['waiting_confirm', 'idle']);
  });

  it('ignores invalid lockUntil values and clamps negative lockFor', () => {
    const sm = new PetStateMachine({ now: () => 100 });
    sm.request('thinking', { at: 100 });
    sm.lockUntil(Number.NaN);
    expect(sm.isLocked(100)).toBe(false);
    const until = sm.lockFor(-50, 100);
    expect(until).toBe(100);
    expect(sm.isLocked(100)).toBe(false);
  });
});
