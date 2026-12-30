import type { BondState } from '@deskbuddy/types';
import { describe, expect, it, vi } from 'vitest';
import { BondModel, createInitialBond, levelFromScore } from '../src';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe('levelFromScore / createInitialBond', () => {
  it('computes affinity level from score thresholds', () => {
    expect(levelFromScore(0)).toBe('stranger');
    expect(levelFromScore(25)).toBe('stranger');
    expect(levelFromScore(26)).toBe('familiar');
    expect(levelFromScore(50)).toBe('familiar');
    expect(levelFromScore(51)).toBe('trusted');
    expect(levelFromScore(75)).toBe('trusted');
    expect(levelFromScore(76)).toBe('close');
    expect(levelFromScore(100)).toBe('close');
    expect(levelFromScore(999)).toBe('close');
    expect(levelFromScore(-5)).toBe('stranger');
    expect(levelFromScore(Number.NaN)).toBe('stranger');
    expect(levelFromScore(10, { familiar: 5, trusted: 8, close: 10 })).toBe('close');
  });

  it('creates initial bond state', () => {
    expect(createInitialBond(1000)).toEqual({
      score: 0,
      level: 'stranger',
      metAt: 1000,
      lastActiveAt: 1000,
      lastPromotedAt: 0,
      interactions: 0,
      romanceEnabled: false,
    });
    expect(createInitialBond(2000, true).romanceEnabled).toBe(true);
    expect(createInitialBond(Number.NaN).metAt).toBe(0);
  });
});

describe('BondModel', () => {
  it('starts from an initial bond or persisted state', () => {
    const model = new BondModel(null, { now: () => 1000 });
    expect(model.state).toEqual(createInitialBond(1000));
    const restored: BondState = {
      score: 60,
      level: 'trusted',
      metAt: 100,
      lastActiveAt: 500,
      lastPromotedAt: 400,
      interactions: 30,
      romanceEnabled: true,
    };
    const persisted = new BondModel(restored, { now: () => 1000 });
    expect(persisted.state).toEqual(restored);
    expect(persisted.tuningState.interactionGain).toBe(2);
    expect(persisted.tuningState.thresholds).toEqual({ familiar: 26, trusted: 51, close: 76 });
    expect(persisted.tuningState.promoteCooldownMs).toBe(DAY);
  });

  it('accumulates positive interactions and never subtracts on negative ones', () => {
    const model = new BondModel(null, { now: () => 0 });
    const first = model.recordInteraction({ now: 2000 });
    expect(first.gained).toBe(2);
    expect(first.promoted).toBe(false);
    expect(first.previousLevel).toBe('stranger');
    expect(first.state.score).toBe(2);
    expect(first.state.interactions).toBe(1);
    expect(first.state.lastActiveAt).toBe(2000);

    const negative = model.recordInteraction({ positive: false, now: 3000 });
    expect(negative.gained).toBe(0);
    expect(negative.state.score).toBe(2);
    expect(negative.state.interactions).toBe(2);
    expect(negative.state.lastActiveAt).toBe(3000);
    expect(negative.promoted).toBe(false);

    const badAmount = model.recordInteraction({ amount: -50, now: 4000 });
    expect(badAmount.gained).toBe(0);
    expect(model.state.score).toBe(2);
    expect(model.recordInteraction({ amount: Number.NaN, now: 5000 }).gained).toBe(0);
  });

  it('promotes at most one level per interaction even with a huge gain', () => {
    const model = new BondModel(null, { now: () => 0 });
    const update = model.recordInteraction({ amount: 100, now: 1000 });
    expect(update.gained).toBe(100);
    expect(update.state.score).toBe(100);
    expect(update.state.level).toBe('familiar');
    expect(update.promoted).toBe(true);
    expect(update.previousLevel).toBe('stranger');
    expect(update.state.lastPromotedAt).toBe(1000);
    // 冷却期内继续互动不会连跳
    const next = model.recordInteraction({ amount: 0, now: 1000 + DAY - 1 });
    expect(next.state.score).toBe(100);
    expect(next.state.level).toBe('familiar');
    expect(next.promoted).toBe(false);
  });

  it('enforces the 24h promotion cooldown and promotes via tick', () => {
    const model = new BondModel(null, { now: () => 0 });
    model.recordInteraction({ amount: 26, now: 1000 });
    expect(model.state.level).toBe('familiar');
    expect(model.state.lastPromotedAt).toBe(1000);

    const crossed = model.recordInteraction({ amount: 25, now: 1000 + DAY - 1 });
    expect(crossed.state.score).toBe(51);
    expect(crossed.state.level).toBe('familiar');
    expect(crossed.promoted).toBe(false);
    expect(crossed.state.lastPromotedAt).toBe(1000);

    const notYet = model.tick(1000 + DAY - 1);
    expect(notYet.promoted).toBe(false);
    expect(notYet.state.level).toBe('familiar');
    expect(notYet.state.score).toBe(51);
    expect(notYet.state.lastActiveAt).toBe(1000 + DAY - 1);

    const ready = model.tick(1000 + DAY);
    expect(ready.promoted).toBe(true);
    expect(ready.previousLevel).toBe('familiar');
    expect(ready.state.level).toBe('trusted');
    expect(ready.state.lastPromotedAt).toBe(1000 + DAY);
    expect(ready.state.score).toBe(51);
    expect(ready.state.lastActiveAt).toBe(1000 + DAY - 1);

    const again = model.tick(1000 + DAY);
    expect(again.promoted).toBe(false);
  });

  it('does not jump multiple levels on repeated ticks', () => {
    const model = new BondModel(null, { now: () => 0 });
    model.recordInteraction({ amount: 100, now: 0 });
    expect(model.state.level).toBe('familiar');
    const t1 = model.tick(DAY);
    expect(t1.promoted).toBe(true);
    expect(model.state.level).toBe('trusted');
    const t1b = model.tick(DAY);
    expect(t1b.promoted).toBe(false);
    expect(model.state.level).toBe('trusted');
    const almost = model.tick(2 * DAY - 1);
    expect(almost.promoted).toBe(false);
    const t2 = model.tick(2 * DAY);
    expect(t2.promoted).toBe(true);
    expect(model.state.level).toBe('close');
    const t3 = model.tick(4 * DAY);
    expect(t3.promoted).toBe(false);
    expect(model.state.level).toBe('close');
  });

  it('does not decay or change activity on tick and ignores long inactivity', () => {
    const model = new BondModel(null, { now: () => 0 });
    model.recordInteraction({ amount: 20, now: 500 });
    const before = model.state;
    const tick = model.tick(500 + 365 * DAY);
    expect(tick.gained).toBe(0);
    expect(tick.promoted).toBe(false);
    expect(tick.state.score).toBe(20);
    expect(tick.state.level).toBe('stranger');
    expect(tick.state.lastActiveAt).toBe(500);
    expect(tick.state.lastPromotedAt).toBe(0);
    expect(model.state).toEqual(before);
  });

  it('supports custom thresholds and cooldown tuning', () => {
    const model = new BondModel(null, {
      now: () => 0,
      tuning: { interactionGain: 5, promoteCooldownMs: 100, thresholds: { familiar: 5, trusted: 10, close: 15 } },
    });
    const first = model.recordInteraction({ now: 1000 });
    expect(first.gained).toBe(5);
    expect(first.state.level).toBe('familiar');
    const second = model.recordInteraction({ now: 1100 });
    expect(second.promoted).toBe(true);
    expect(second.state.level).toBe('trusted');
    model.updateTuning({ interactionGain: 10 });
    expect(model.tuningState.interactionGain).toBe(10);
    const third = model.recordInteraction({ now: 1300 });
    expect(third.state.score).toBe(20);
    expect(third.state.level).toBe('close');
    expect(third.promoted).toBe(true);
  });

  it('toggles romance flag with notifications only on change', () => {
    const model = new BondModel(null, { now: () => 0 });
    const listener = vi.fn();
    const off = model.subscribe(listener);
    const enabled = model.setRomanceEnabled(true);
    expect(enabled.romanceEnabled).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    model.setRomanceEnabled(true);
    expect(listener).toHaveBeenCalledTimes(1);
    model.setRomanceEnabled(false);
    expect(listener).toHaveBeenCalledTimes(2);
    off();
    model.setRomanceEnabled(true);
    expect(listener).toHaveBeenCalledTimes(2);
    // recordInteraction 可携带 romanceEnabled
    const update = model.recordInteraction({ romanceEnabled: false, now: 10 });
    expect(update.state.romanceEnabled).toBe(false);
    expect(model.state.romanceEnabled).toBe(false);
  });

  it('emits updates with immutable snapshots', () => {
    const model = new BondModel(null, { now: () => 0 });
    const events: Array<{ gained: number; promoted: boolean; level: string }> = [];
    const unsubscribe = model.subscribe((next, prev, update) => {
      expect(next).not.toBe(prev);
      events.push({ gained: update.gained, promoted: update.promoted, level: update.state.level });
    });
    const update = model.recordInteraction({ amount: 26, now: 10 });
    expect(events).toEqual([{ gained: 26, promoted: true, level: 'familiar' }]);
    update.state.score = 999;
    expect(model.state.score).toBe(26);
    unsubscribe();
    model.recordInteraction({ amount: 5, now: 20 });
    expect(events).toHaveLength(1);
  });

  it('resets to initial or persisted state and normalizes invalid values', () => {
    const model = new BondModel(null, { now: () => 500 });
    model.recordInteraction({ amount: 30, now: 600 });
    const reset = model.reset();
    expect(reset).toEqual(createInitialBond(500));
    const restored = model.reset({
      score: 150,
      level: 'stranger',
      metAt: 10,
      lastActiveAt: 20,
      lastPromotedAt: 30,
      interactions: -3,
      romanceEnabled: true,
    });
    expect(restored.score).toBe(100);
    expect(restored.level).toBe('stranger');
    expect(restored.interactions).toBe(0);
    expect(restored.romanceEnabled).toBe(true);
    expect(restored.lastPromotedAt).toBe(30);
  });
});
