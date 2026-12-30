import type { MoodState } from '@deskbuddy/types';
import { describe, expect, it, vi } from 'vitest';
import { MoodModel, moodForEvent } from '../src';

describe('moodForEvent', () => {
  it('maps mood events to target labels', () => {
    expect(moodForEvent('success')).toBe('happy');
    expect(moodForEvent('praise')).toBe('shy');
    expect(moodForEvent('blocked')).toBe('confused');
    expect(moodForEvent('interrupted')).toBe('annoyed');
    expect(moodForEvent('idle')).toBe('calm');
    expect(moodForEvent('chat')).toBe('neutral');
    expect(moodForEvent('confirm')).toBe('neutral');
    expect(moodForEvent('progress')).toBe('neutral');
    expect(moodForEvent('failure', 1)).toBe('confused');
    expect(moodForEvent('failure', 2)).toBe('sad');
    expect(moodForEvent('failure', 3)).toBe('annoyed');
    expect(moodForEvent('failure', 5, ['happy', 'calm', 'shy'])).toBe('shy');
  });
});

describe('MoodModel', () => {
  it('starts at baseline intensity and never mutates snapshots', () => {
    const model = new MoodModel({ now: () => 1000 });
    const state = model.state;
    expect(state).toEqual({ label: 'neutral', intensity: 0.3, baseline: 'neutral', updatedAt: 1000 });
    state.label = 'happy';
    state.intensity = 0.99;
    expect(model.state.label).toBe('neutral');
    expect(model.state.intensity).toBe(0.3);
    expect(model.tuningState).toEqual({ step: 0.15, inertia: 0.6, decayPerMinute: 0.2, baselineIntensity: 0.3 });
    expect(model.failureEscalation).toEqual(['confused', 'sad', 'annoyed']);
  });

  it('keeps current label under inertia until the new label clearly dominates', () => {
    const model = new MoodModel({ now: () => 0 });
    // chat: neutral +0.15*0.5 = 0.375
    const afterChat = model.applyEvent('chat', { now: 10 });
    expect(afterChat.label).toBe('neutral');
    expect(afterChat.intensity).toBeCloseTo(0.375, 6);

    const first = model.applyEvent('success', { now: 20 });
    expect(first.label).toBe('neutral');
    expect(first.intensity).toBeCloseTo(0.375, 6);

    const second = model.applyEvent('success', { now: 30 });
    expect(second.label).toBe('neutral');

    const third = model.applyEvent('success', { now: 40 });
    expect(third.label).toBe('happy');
    expect(third.intensity).toBeCloseTo(0.54, 6);
    expect(third.updatedAt).toBe(40);
  });

  it('converges to the event label with zero inertia', () => {
    const model = new MoodModel({ now: () => 0, tuning: { inertia: 0, step: 0.2 } });
    model.applyEvent('success', { now: 0 }); // happy 0.24 < neutral 0.3
    expect(model.state.label).toBe('neutral');
    const state = model.applyEvent('success', { now: 1 }); // happy 0.48 > 0.3
    expect(state.label).toBe('happy');
    expect(state.intensity).toBeCloseTo(0.48, 6);
    for (let i = 0; i < 10; i += 1) model.applyEvent('praise', { now: 2 + i });
    expect(model.state.label).toBe('shy');
  });

  it('respects strength overrides including zero/negative', () => {
    const model = new MoodModel({ now: () => 0, tuning: { inertia: 0, step: 0.2 } });
    const zero = model.applyEvent('success', { strength: 0, now: 1 });
    expect(zero.label).toBe('neutral');
    expect(zero.intensity).toBe(0.3);
    const neg = model.applyEvent('success', { strength: -5, now: 2 });
    expect(neg.intensity).toBe(0.3);
    const strong = model.applyEvent('success', { strength: 2, now: 3 }); // +0.4
    expect(strong.label).toBe('happy');
    expect(strong.intensity).toBeCloseTo(0.4, 6);
  });

  it('escalates failure moods according to consecutive failure count', () => {
    const mk = (): MoodModel => new MoodModel({ now: () => 0, tuning: { inertia: 0, step: 0.5 } });
    expect(mk().applyEvent('failure', { failureCount: 1 }).label).toBe('confused');
    expect(mk().applyEvent('failure', { failureCount: 2 }).label).toBe('sad');
    expect(mk().applyEvent('failure', { failureCount: 3 }).label).toBe('annoyed');
    expect(mk().applyEvent('failure', { failureCount: 9 }).label).toBe('annoyed');
    const custom = new MoodModel({
      now: () => 0,
      tuning: { inertia: 0, step: 0.5 },
      failureEscalation: ['shy', 'calm', 'excited'],
    });
    expect(custom.failureEscalation).toEqual(['shy', 'calm', 'excited']);
    expect(custom.applyEvent('failure', { failureCount: 2 }).label).toBe('calm');
  });

  it('decays toward baseline over time and stays bounded', () => {
    const model = new MoodModel({ now: () => 0 });
    model.applyEvent('chat', { now: 0 }); // neutral 0.375
    model.applyEvent('success', { now: 0 });
    model.applyEvent('success', { now: 0 });
    model.applyEvent('success', { now: 0 }); // happy 0.54
    expect(model.state.label).toBe('happy');

    const oneMinute = model.tick(60_000);
    expect(oneMinute.label).toBe('happy');
    expect(oneMinute.intensity).toBeCloseTo(0.432, 6);

    const twoMinutes = model.tick(120_000);
    expect(twoMinutes.label).toBe('neutral');
    expect(twoMinutes.intensity).toBeCloseTo(0.348, 6);

    const later = model.tick(120_000 + 60 * 60 * 1000);
    expect(later.label).toBe('neutral');
    expect(later.intensity).toBeCloseTo(0.3, 5);
    expect(later.intensity).toBeGreaterThanOrEqual(0);
    expect(later.intensity).toBeLessThanOrEqual(1);

    // 同一时刻重复 tick 不衰减、不触发通知
    const again = model.tick(120_000 + 60 * 60 * 1000);
    expect(again.intensity).toBe(later.intensity);
  });

  it('supports baseline changes and reports relative baselineIntensity', () => {
    const now = 500;
    const model = new MoodModel({ baseline: 'calm', baselineIntensity: 0.4, now: () => now });
    expect(model.state).toEqual({ label: 'calm', intensity: 0.4, baseline: 'calm', updatedAt: now });
    const seen: MoodState[] = [];
    model.subscribe((next) => seen.push(next));
    const next = model.setBaseline('happy', 600);
    expect(next.baseline).toBe('happy');
    expect(next.label).toBe('happy');
    expect(next.intensity).toBeCloseTo(0.4, 6);
    expect(next.updatedAt).toBe(600);
    expect(seen).toHaveLength(1);
    // 非法标签被忽略且不通知
    const unchanged = model.setBaseline('nope' as never, 700);
    expect(unchanged.baseline).toBe('happy');
    expect(seen).toHaveLength(1);
  });

  it('updates tuning with clamping and raises baseline score floor', () => {
    const model = new MoodModel({ now: () => 0 });
    model.setTuning({ step: 99, decayPerMinute: 10, baselineIntensity: 0.5, inertia: -1 });
    expect(model.tuningState.step).toBe(1);
    expect(model.tuningState.decayPerMinute).toBe(5);
    expect(model.tuningState.inertia).toBe(0);
    expect(model.tuningState.baselineIntensity).toBe(0.5);
    // 基线分数下限被抬高，下次 tick 时体现在强度上
    const ticked = model.tick(60_000);
    expect(ticked.label).toBe('neutral');
    expect(ticked.intensity).toBeCloseTo(0.5, 6);
    // 再次部分更新应保留之前设置的非默认值
    model.setTuning({ step: 0.25 });
    expect(model.tuningState.step).toBe(0.25);
    expect(model.tuningState.decayPerMinute).toBe(5);
    expect(model.tuningState.inertia).toBe(0);
  });

  it('notifies only on label/intensity/baseline changes and supports unsubscribe', () => {
    const model = new MoodModel({ now: () => 0 });
    const listener = vi.fn();
    const unsub = model.subscribe(listener);
    model.applyEvent('chat', { now: 1 });
    expect(listener).toHaveBeenCalledTimes(1);
    listener.mockClear();
    model.tick(1);
    expect(listener).not.toHaveBeenCalled();
    model.applyEvent('chat', { now: 2 });
    expect(listener).toHaveBeenCalledTimes(1);
    unsub();
    model.applyEvent('chat', { now: 3 });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('resets to initial or provided persisted state', () => {
    const model = new MoodModel({ now: () => 100 });
    model.applyEvent('success', { now: 100 });
    const persisted: MoodState = { label: 'happy', intensity: 0.8, baseline: 'calm', updatedAt: 777 };
    const restored = model.reset(persisted);
    expect(restored).toEqual(persisted);
    expect(model.state).toEqual(persisted);

    const fresh = model.reset();
    expect(fresh.baseline).toBe('calm');
    expect(fresh.label).toBe('calm');
    expect(fresh.intensity).toBe(0.3);
    expect(fresh.updatedAt).toBe(100);
  });

  it('clamps extreme baseline intensity options', () => {
    const high = new MoodModel({ baselineIntensity: 5, now: () => 0 });
    expect(high.state.intensity).toBe(1);
    const low = new MoodModel({ baselineIntensity: -2, now: () => 0 });
    expect(low.state.intensity).toBe(0);
    expect(low.state.label).toBe('neutral');
  });
});
