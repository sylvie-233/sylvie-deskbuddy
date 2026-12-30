import type { PerformanceCandidate } from '@deskbuddy/types';
import { describe, expect, it } from 'vitest';
import {
  PERFORMANCE_HISTORY_LIMIT,
  PerformancePool,
  clonePerformanceCandidate,
  isCandidateEligible,
} from '../src';

function cand(partial: Partial<PerformanceCandidate> & { id: string }): PerformanceCandidate {
  return {
    event: 'success',
    action: 'celebrate',
    emotion: 'happy',
    effects: ['sparkle'],
    durationMs: 1200,
    weight: 1,
    minLevel: 'stranger',
    cooldownKey: `key-${partial.id}`,
    interruptible: true,
    ...partial,
  };
}

describe('isCandidateEligible & clonePerformanceCandidate', () => {
  it('filters by event, mood and affinity level', () => {
    const base = cand({ id: 'a', moods: ['happy'] });
    expect(isCandidateEligible(base, { event: 'success', mood: 'happy', level: 'stranger' })).toBe(true);
    expect(isCandidateEligible(base, { event: 'success', mood: 'sad', level: 'stranger' })).toBe(false);
    expect(isCandidateEligible(base, { event: 'error', mood: 'happy', level: 'stranger' })).toBe(false);

    const anyMood = cand({ id: 'b', minLevel: 'trusted' });
    expect(isCandidateEligible(anyMood, { event: 'success', mood: 'sad', level: 'familiar' })).toBe(false);
    expect(isCandidateEligible(anyMood, { event: 'success', mood: 'sad', level: 'trusted' })).toBe(true);
    expect(isCandidateEligible(anyMood, { event: 'success', mood: 'sad', level: 'close' })).toBe(true);

    const emptyMoods = cand({ id: 'c', moods: [] });
    expect(isCandidateEligible(emptyMoods, { event: 'success', mood: 'annoyed', level: 'stranger' })).toBe(true);
  });

  it('clones candidates including mutable arrays', () => {
    const original = cand({ id: 'a', moods: ['happy'], tags: ['t'] });
    const copy = clonePerformanceCandidate(original);
    expect(copy).toEqual(original);
    expect(copy).not.toBe(original);
    copy.effects?.push('extra');
    copy.moods?.push('sad');
    copy.tags?.push('u');
    expect(original.effects).toEqual(['sparkle']);
    expect(original.moods).toEqual(['happy']);
    expect(original.tags).toEqual(['t']);
  });
});

describe('PerformancePool selection', () => {
  it('selects eligible candidates and reports counts', () => {
    const pool = new PerformancePool(
      [
        cand({ id: 's1', event: 'success', weight: 1 }),
        cand({ id: 's2', event: 'success', moods: ['happy'], minLevel: 'familiar', weight: 1 }),
        cand({ id: 'e1', event: 'error', weight: 1 }),
      ],
      { random: () => 0 },
    );
    expect(pool.size).toBe(3);
    const strangerResult = pool.select({ event: 'success', mood: 'happy', level: 'stranger' });
    expect(strangerResult.candidate?.id).toBe('s1');
    expect(strangerResult.eligibleCount).toBe(1);
    expect(strangerResult.fallback).toBe(false);
    expect(strangerResult.usedCooldownPenalty).toBe(false);

    const second = pool.select({ event: 'success', mood: 'happy', level: 'familiar' });
    expect(second.eligibleCount).toBe(2);
    expect(['s1', 's2']).toContain(second.candidate?.id);

    const sadResult = pool.select({ event: 'success', mood: 'sad', level: 'familiar' });
    expect(sadResult.eligibleCount).toBe(1);
    expect(sadResult.candidate?.id).toBe('s1');

    const none = pool.select({ event: 'waiting', mood: 'happy', level: 'close' });
    expect(none.candidate).toBeNull();
    expect(none.eligibleCount).toBe(0);
    expect(none.fallback).toBe(false);
  });

  it('supports deterministic weighted random selection', () => {
    const candidates = [
      cand({ id: 'heavy', weight: 3, cooldownKey: 'a' }),
      cand({ id: 'light', weight: 1, cooldownKey: 'b' }),
    ];
    const low = new PerformancePool(candidates, { random: () => 0 });
    expect(low.select({ event: 'success', mood: 'happy', level: 'stranger', record: false }).candidate?.id).toBe('heavy');
    const mid = new PerformancePool(candidates, { random: () => 0.5 });
    expect(mid.select({ event: 'success', mood: 'happy', level: 'stranger', record: false }).candidate?.id).toBe('heavy');
    const high = new PerformancePool(candidates, { random: () => 0.8 });
    expect(high.select({ event: 'success', mood: 'happy', level: 'stranger', record: false }).candidate?.id).toBe('light');
    const max = new PerformancePool(candidates, { random: () => 0.999 });
    expect(max.select({ event: 'success', mood: 'happy', level: 'stranger', record: false }).candidate?.id).toBe('light');
    // 非法 random 退回 0
    const broken = new PerformancePool(candidates, { random: () => Number.NaN });
    expect(broken.select({ event: 'success', mood: 'happy', level: 'stranger', record: false }).candidate?.id).toBe('heavy');
  });

  it('penalizes cooldown keys seen in the recent window', () => {
    const candidates = [
      cand({ id: 'first', weight: 10, cooldownKey: 'shared' }),
      cand({ id: 'second', weight: 10, cooldownKey: 'other' }),
    ];
    const pool = new PerformancePool(candidates, {
      cooldownWindow: 3,
      cooldownWeightFactor: 0.1,
      random: () => 0.45,
    });
    const r1 = pool.select({ event: 'success', mood: 'happy', level: 'stranger', now: 100 });
    expect(r1.candidate?.id).toBe('first');
    expect(r1.usedCooldownPenalty).toBe(false);
    expect(r1.cooldownSkipped).toBe(0);

    // 权重变为 first=1, second=10，total=11，target=0.45*11=4.95 -> second
    const r2 = pool.select({ event: 'success', mood: 'happy', level: 'stranger', now: 200 });
    expect(r2.candidate?.id).toBe('second');
    expect(r2.usedCooldownPenalty).toBe(false);
    expect(r2.cooldownSkipped).toBe(1);

    // 两者都在窗口内：权重均 1，target=0.45*2=0.9 -> first
    const r3 = pool.select({ event: 'success', mood: 'happy', level: 'stranger', now: 300 });
    expect(r3.candidate?.id).toBe('first');
    expect(r3.usedCooldownPenalty).toBe(true);
    expect(r3.cooldownSkipped).toBe(2);
  });

  it('honors the sliding cooldown window size', () => {
    const candidates = [
      cand({ id: 'a', weight: 10, cooldownKey: 'ka' }),
      cand({ id: 'b', weight: 10, cooldownKey: 'kb' }),
    ];
    const pool = new PerformancePool(candidates, {
      cooldownWindow: 1,
      cooldownWeightFactor: 0.1,
      random: () => 0.45,
    });
    expect(pool.select({ event: 'success', mood: 'happy', level: 'stranger', now: 1 }).candidate?.id).toBe('a');
    // 窗口只看最近 1 条：a 被降权 → b
    const second = pool.select({ event: 'success', mood: 'happy', level: 'stranger', now: 2 });
    expect(second.candidate?.id).toBe('b');
    expect(second.cooldownSkipped).toBe(1);
    // 最近 1 条变为 b：b 被降权 → a，且本次选中未受罚
    const third = pool.select({ event: 'success', mood: 'happy', level: 'stranger', now: 3 });
    expect(third.candidate?.id).toBe('a');
    expect(third.usedCooldownPenalty).toBe(false);
    expect(third.cooldownSkipped).toBe(1);

    const noWindow = new PerformancePool(candidates, { cooldownWindow: 0, cooldownWeightFactor: 0, random: () => 0.45 });
    expect(noWindow.select({ event: 'success', mood: 'happy', level: 'stranger' }).candidate?.id).toBe('a');
    expect(noWindow.select({ event: 'success', mood: 'happy', level: 'stranger' }).cooldownSkipped).toBe(0);
  });

  it('falls back to uniform choice when cooldown factor zeroes every weight', () => {
    const pool = new PerformancePool([cand({ id: 'only', weight: 5, cooldownKey: 'k' })], {
      cooldownWindow: 5,
      cooldownWeightFactor: 0,
      random: () => 0.9,
    });
    const first = pool.select({ event: 'success', mood: 'happy', level: 'stranger' });
    expect(first.candidate?.id).toBe('only');
    expect(first.usedCooldownPenalty).toBe(false);
    const second = pool.select({ event: 'success', mood: 'happy', level: 'stranger' });
    expect(second.candidate?.id).toBe('only');
    expect(second.usedCooldownPenalty).toBe(true);
    expect(second.cooldownSkipped).toBe(1);
  });

  it('supports excludeIds, isAvailable and record:false', () => {
    const pool = new PerformancePool(
      [
        cand({ id: 'a', weight: 1 }),
        cand({ id: 'b', weight: 1 }),
        cand({ id: 'c', weight: 1 }),
      ],
      { random: () => 0 },
    );
    const excluded = pool.select({
      event: 'success',
      mood: 'happy',
      level: 'stranger',
      excludeIds: ['a'],
      record: false,
    });
    expect(excluded.candidate?.id).toBe('b');
    expect(excluded.eligibleCount).toBe(2);

    const available = pool.select({
      event: 'success',
      mood: 'happy',
      level: 'stranger',
      isAvailable: (item) => item.id !== 'b',
      record: false,
    });
    expect(available.candidate?.id).toBe('a');

    const unavailable = pool.select({
      event: 'success',
      mood: 'happy',
      level: 'stranger',
      isAvailable: () => false,
      record: false,
    });
    expect(unavailable.candidate).toBeNull();
    expect(unavailable.eligibleCount).toBe(0);

    // record:false 的调用不写入历史
    expect(pool.history).toHaveLength(0);
    const recorded = pool.select({
      event: 'success',
      mood: 'happy',
      level: 'stranger',
      excludeIds: ['b', 'c'],
    });
    expect(recorded.candidate?.id).toBe('a');
    expect(pool.history).toHaveLength(1);
    expect(pool.history[0]?.candidateId).toBe('a');
  });

  it('records history with timestamps, trims to limit and isolates copies', () => {
    const pool = new PerformancePool([cand({ id: 'a', lineTemplateId: 'tpl-success' })], {
      random: () => 0,
      now: () => 999,
    });
    const r = pool.select({ event: 'success', mood: 'happy', level: 'stranger' });
    expect(r.candidate?.id).toBe('a');
    expect(pool.history).toHaveLength(1);
    expect(pool.history[0]).toMatchObject({
      candidateId: 'a',
      cooldownKey: 'key-a',
      event: 'success',
      lineTemplateId: 'tpl-success',
      playedAt: 999,
    });

    const historyCopy = pool.history as unknown as Array<{ candidateId: string }>;
    historyCopy[0] = { candidateId: 'hacked' };
    expect(pool.history[0]?.candidateId).toBe('a');

    const candidates = pool.getCandidates();
    expect(candidates).toHaveLength(1);
    expect(() => {
      (candidates as Array<PerformanceCandidate>).push(cand({ id: 'x' }));
    }).not.toThrow();
    expect(pool.size).toBe(1);

    for (let i = 0; i < PERFORMANCE_HISTORY_LIMIT + 10; i += 1) {
      pool.select({ event: 'success', mood: 'happy', level: 'stranger', now: i });
    }
    expect(pool.history).toHaveLength(PERFORMANCE_HISTORY_LIMIT);
    expect(pool.history[0]?.playedAt).toBe(10);
    expect(pool.history[PERFORMANCE_HISTORY_LIMIT - 1]?.playedAt).toBe(PERFORMANCE_HISTORY_LIMIT + 9);
  });

  it('replaces candidates via setCandidates and deep-isolates arrays', () => {
    const source = cand({ id: 'src', effects: ['fx'] });
    const pool = new PerformancePool([source]);
    source.effects?.push('mutated');
    expect(pool.getCandidates()[0]?.effects).toEqual(['fx']);
    const replacing = new PerformancePool([], { random: () => 0 });
    replacing.setCandidates([cand({ id: 'new1', weight: 2 }), cand({ id: 'new2', weight: 2 })]);
    expect(replacing.size).toBe(2);
    expect(replacing.select({ event: 'success', mood: 'happy', level: 'stranger', record: false }).candidate?.id).toBe(
      'new1',
    );
    pool.setCandidates([]);
    expect(pool.size).toBe(0);
    expect(pool.select({ event: 'success', mood: 'happy', level: 'stranger' }).candidate).toBeNull();
  });
});
