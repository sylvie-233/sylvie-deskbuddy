import type { PerformanceCandidate } from '@deskbuddy/types';
import { describe, expect, it } from 'vitest';
import { ASSET_FALLBACK_CHAIN, AssetFallback } from '../src';

const KEYS = [
  'action:happy:nod',
  'action:neutral:nod',
  'action:happy:wave',
  'action:neutral:wave',
  'action:idle',
  'emotion:happy:smile',
  'emotion:neutral:smile',
  'emotion:idle',
  'effect:happy:sparkle',
  'effect:idle',
];

function candidate(partial: Partial<PerformanceCandidate>): PerformanceCandidate {
  return {
    id: 'c1',
    event: 'success',
    action: 'nod',
    emotion: 'happy',
    effects: [],
    durationMs: 1000,
    weight: 1,
    minLevel: 'stranger',
    cooldownKey: 'k',
    interruptible: true,
    ...partial,
  };
}

describe('AssetFallback', () => {
  it('resolves actions through mood → neutral → idle chain', () => {
    const fb = AssetFallback.forKeys(KEYS);
    expect(fb.resolveAction('nod', 'happy')).toBe('action:happy:nod');
    expect(fb.resolveAction('nod', 'neutral')).toBe('action:neutral:nod');
    expect(fb.resolveAction('nod', 'sad')).toBe('action:neutral:nod');
    expect(fb.resolveAction('nod')).toBe('action:neutral:nod');
    expect(fb.resolveAction('wave', 'happy')).toBe('action:happy:wave');
    expect(fb.resolveAction('wave', 'annoyed')).toBe('action:neutral:wave');
    expect(fb.resolveAction('unknown', 'happy')).toBe('action:idle');
    expect(fb.fallbackChain).toEqual([...ASSET_FALLBACK_CHAIN]);
  });

  it('resolves emotions and effects similarly', () => {
    const fb = AssetFallback.forKeys(KEYS);
    expect(fb.resolveEmotion('smile', 'happy')).toBe('emotion:happy:smile');
    expect(fb.resolveEmotion('smile', 'sad')).toBe('emotion:neutral:smile');
    expect(fb.resolveEmotion('unknown', 'happy')).toBe('emotion:idle');
    expect(fb.resolve('effect', 'sparkle', 'happy')).toBe('effect:happy:sparkle');
    expect(fb.resolve('effect', 'sparkle', 'sad')).toBe('effect:idle');
    expect(fb.resolve('texture', 'bg', 'happy')).toBeNull();
  });

  it('returns null when nothing in the chain exists', () => {
    const empty = new AssetFallback(() => false);
    expect(empty.resolveAction('nod', 'happy')).toBeNull();
    expect(empty.resolveEmotion('smile', 'happy')).toBeNull();
    expect(empty.resolveEffect('sparkle', 'happy')).toBeNull();
    expect(empty.resolveEffects(['sparkle'], 'happy')).toEqual([]);
    expect(empty.isCandidateAvailable(candidate({}))).toBe(false);
  });

  it('supports custom fallback chains and trims/falls back on empty chain', () => {
    const keys = ['action:happy:nod', 'action:neutral:nod', 'action:nod'];
    const neutralFirst = new AssetFallback((key) => keys.includes(key), {
      chain: ['{kind}:neutral:{name}', '{kind}:{mood}:{name}', '{kind}:{name}'],
    });
    expect(neutralFirst.resolveAction('nod', 'happy')).toBe('action:neutral:nod');
    expect(neutralFirst.resolveAction('nod', 'sad')).toBe('action:neutral:nod');
    expect(neutralFirst.fallbackChain).toEqual(['{kind}:neutral:{name}', '{kind}:{mood}:{name}', '{kind}:{name}']);

    const moodFirst = new AssetFallback((key) => keys.includes(key), {
      chain: ['{kind}:{mood}:{name}', '{kind}:{name}'],
    });
    expect(moodFirst.resolveAction('nod', 'happy')).toBe('action:happy:nod');
    expect(moodFirst.resolveAction('nod', 'calm')).toBe('action:nod');

    const emptyChain = new AssetFallback((key) => keys.includes(key), { chain: ['   ', ''] });
    expect(emptyChain.fallbackChain).toEqual([...ASSET_FALLBACK_CHAIN]);

    const chainCopy = moodFirst.fallbackChain as string[];
    chainCopy.push('mutated');
    expect(moodFirst.fallbackChain).toHaveLength(2);
  });

  it('filters and dedupes effects', () => {
    const withIdle = AssetFallback.forKeys(['effect:happy:sparkle', 'effect:idle']);
    expect(withIdle.resolveEffects(['sparkle', 'unknown', 'sparkle'], 'happy')).toEqual([
      'effect:happy:sparkle',
      'effect:idle',
    ]);
    const withoutIdle = AssetFallback.forKeys(['effect:happy:sparkle']);
    expect(withoutIdle.resolveEffects(['sparkle', 'unknown', 'sparkle'], 'happy')).toEqual(['effect:happy:sparkle']);
    expect(withIdle.resolveEffects([], 'happy')).toEqual([]);
    expect(withIdle.resolveEffects('nope' as unknown as string[], 'happy')).toEqual([]);
  });

  it('determines candidate availability from action and emotion only', () => {
    const fb = AssetFallback.forKeys(KEYS);
    expect(fb.isCandidateAvailable(candidate({}))).toBe(true);
    expect(fb.isCandidateAvailable(candidate({ effects: ['missing'] }))).toBe(true);
    expect(fb.isCandidateAvailable(candidate({ action: 'celebrate' }))).toBe(true); // 可回退到 action:idle
    const strict = AssetFallback.forKeys(['action:happy:nod', 'emotion:happy:happy']);
    expect(strict.isCandidateAvailable(candidate({ action: 'nod', emotion: 'happy' }), 'happy')).toBe(true);
    expect(strict.isCandidateAvailable(candidate({ action: 'nod', emotion: 'happy' }), 'sad')).toBe(false);
    expect(strict.isCandidateAvailable(candidate({ action: 'celebrate', emotion: 'happy' }), 'happy')).toBe(false);
    expect(strict.isCandidateAvailable(candidate({ action: 'nod', emotion: 'annoyed' }), 'happy')).toBe(false);
  });

  it('forKeys snapshots the iterable and handles non-string lookups', () => {
    const keys = new Set(['action:happy:nod']);
    const fb = AssetFallback.forKeys(keys);
    keys.add('action:neutral:nod');
    expect(fb.resolveAction('nod', 'happy')).toBe('action:happy:nod');
    expect(fb.resolveAction('nod', 'sad')).toBeNull();
    expect(fb.resolve('action', 123 as unknown as string, 'happy')).toBeNull();
    expect(AssetFallback.forKeys([]).resolveAction('nod', 'happy')).toBeNull();
  });
});
