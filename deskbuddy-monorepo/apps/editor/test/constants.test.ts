import { describe, expect, it } from 'vitest';
import type { PerformanceTuningOverride } from '@deskbuddy/types';
import {
  ACTION_LABEL_TEXT,
  AFFINITY_LEVELS,
  AFFINITY_LEVEL_ORDER,
  ALLOWED_PLACEHOLDERS,
  ATLAS_IMAGE_NAME,
  DEFAULT_ASSET_FALLBACK_CHAIN,
  DEFAULT_FALLBACK_LINE,
  DEFAULT_TUNING,
  EDITOR_FORMAT_VERSION,
  EMOTION_LABEL_TEXT,
  EVENT_LABEL_TEXT,
  EXPORT_PATHS,
  KNOWN_EFFECT_NAMES,
  LEVEL_LABEL_TEXT,
  MOOD_LABELS,
  MOOD_LABEL_TEXT,
  PERFORMANCE_EVENTS,
  PET_ACTIONS,
  PET_EMOTIONS,
  PET_STATES,
  PLACEHOLDER_DESCRIPTIONS,
  PLACEHOLDER_PATTERN,
  STATE_LABEL_TEXT,
  affinityLevelIndex,
  clonePerformanceTuning,
  compareAffinityLevels,
  createDefaultTuning,
  meetsAffinityLevel,
  resolvePerformanceTuning,
} from '../src/lib/constants';

describe('constants 基础常量与导出路径', () => {
  it('格式版本与图集文件名符合导出契约', () => {
    expect(EDITOR_FORMAT_VERSION).toBe('1.0.0');
    expect(ATLAS_IMAGE_NAME).toBe('atlas.png');
  });

  it('EXPORT_PATHS 与主项目落地路径逐项一致', () => {
    expect(EXPORT_PATHS).toEqual({
      pool: 'config/performance-pool.json',
      lines: 'config/line-templates.json',
      tuning: 'config/performance/tuning.json',
      assetMapping: 'config/performance/asset-mapping.json',
      performanceContent: 'config/performance/content.json',
      atlasJson: 'src/renderer/phaser/assets/atlases/atlas.json',
      atlasImage: 'src/renderer/phaser/assets/atlases/atlas.png',
    });
  });

  it('枚举常量与 @deskbuddy/types 契约一致，中文标签齐全', () => {
    expect(MOOD_LABELS).toEqual([
      'neutral',
      'calm',
      'happy',
      'excited',
      'confused',
      'surprised',
      'shy',
      'annoyed',
      'sad',
    ]);
    expect(PERFORMANCE_EVENTS).toEqual([
      'receive',
      'thinking',
      'search',
      'success',
      'error',
      'waiting',
      'idle',
      'speaking',
    ]);
    expect(PET_ACTIONS).toEqual([
      'idle',
      'blink',
      'nod',
      'wave',
      'point',
      'search',
      'celebrate',
      'wait_confirm',
      'dance',
      'jump',
      'spin',
      'heart',
      'sleep',
      'stretch',
      'bow',
      'sing',
      'clap',
      'think',
      'shy',
      'angry',
      'cry',
      'eat',
      'salute',
      'sneeze',
      'pose',
      'backflip',
    ]);
    expect(PET_EMOTIONS).toEqual([
      'neutral',
      'calm',
      'happy',
      'excited',
      'thinking',
      'focused',
      'confused',
      'surprised',
      'shy',
      'annoyed',
      'sad',
    ]);
    expect(AFFINITY_LEVELS).toEqual(['stranger', 'familiar', 'trusted', 'close']);
    expect(PET_STATES).toEqual([
      'idle',
      'listening',
      'thinking',
      'searching',
      'success',
      'error',
      'waiting_confirm',
      'speaking',
    ]);

    for (const label of MOOD_LABELS) expect(MOOD_LABEL_TEXT[label].length).toBeGreaterThan(0);
    for (const label of PERFORMANCE_EVENTS) expect(EVENT_LABEL_TEXT[label].length).toBeGreaterThan(0);
    for (const label of AFFINITY_LEVELS) expect(LEVEL_LABEL_TEXT[label].length).toBeGreaterThan(0);
    for (const label of PET_ACTIONS) expect((ACTION_LABEL_TEXT[label] ?? '').length).toBeGreaterThan(0);
    for (const label of PET_EMOTIONS) expect(EMOTION_LABEL_TEXT[label].length).toBeGreaterThan(0);
    for (const label of PET_STATES) expect(STATE_LABEL_TEXT[label].length).toBeGreaterThan(0);
    expect(KNOWN_EFFECT_NAMES).toContain('sparkle');
    expect(new Set(KNOWN_EFFECT_NAMES).size).toBe(KNOWN_EFFECT_NAMES.length);
  });

  it('关系阶段顺序与比较辅助函数', () => {
    expect(AFFINITY_LEVEL_ORDER).toEqual({ stranger: 0, familiar: 1, trusted: 2, close: 3 });
    expect(affinityLevelIndex('stranger')).toBe(0);
    expect(affinityLevelIndex('close')).toBe(3);
    expect(affinityLevelIndex('unknown' as never)).toBe(0);
    expect(compareAffinityLevels('stranger', 'close')).toBeLessThan(0);
    expect(compareAffinityLevels('trusted', 'trusted')).toBe(0);
    expect(compareAffinityLevels('close', 'familiar')).toBeGreaterThan(0);
    expect(meetsAffinityLevel('trusted', 'familiar')).toBe(true);
    expect(meetsAffinityLevel('familiar', 'familiar')).toBe(true);
    expect(meetsAffinityLevel('stranger', 'familiar')).toBe(false);
  });

  it('占位符白名单与 core 一致（4 个）且说明齐全，正则匹配标识符形式', () => {
    expect(ALLOWED_PLACEHOLDERS).toEqual(['name', 'count', 'query', 'fileName']);
    for (const removed of ['reason', 'time', 'emotion', 'action']) {
      expect(ALLOWED_PLACEHOLDERS as readonly string[]).not.toContain(removed);
      expect(removed in PLACEHOLDER_DESCRIPTIONS).toBe(false);
    }
    for (const key of ALLOWED_PLACEHOLDERS) {
      expect(PLACEHOLDER_DESCRIPTIONS[key].length).toBeGreaterThan(0);
    }
    const pattern = new RegExp(PLACEHOLDER_PATTERN.source, 'g');
    expect([...'{name} {count}'.matchAll(pattern)].map((match) => match[1])).toEqual(['name', 'count']);
    const invalidPattern = new RegExp(PLACEHOLDER_PATTERN.source, 'g');
    expect([...'{1bad} {two-words} {} {_ok}'.matchAll(invalidPattern)].map((match) => match[1])).toEqual(['_ok']);
  });
});

describe('constants 默认演出参数（与主项目 5.7 口径一致）', () => {
  it('默认调优数值逐项正确', () => {
    expect(DEFAULT_TUNING.mood).toEqual({
      step: 0.15,
      inertia: 0.6,
      decayPerMinute: 0.2,
      baselineIntensity: 0.3,
    });
    expect(DEFAULT_TUNING.bond).toEqual({
      interactionGain: 2,
      thresholds: { familiar: 26, trusted: 51, close: 76 },
      promoteCooldownMs: 86400000,
    });
    expect(DEFAULT_TUNING.candidateCooldownWindow).toBe(3);
    expect(DEFAULT_TUNING.cooldownWeightFactor).toBe(0.3);
    expect(DEFAULT_TUNING.maxSegmentDurationMs).toBe(6000);
    expect(DEFAULT_TUNING.progressIntervalMs).toBe(8000);
    expect(DEFAULT_TUNING.idleLowFrequencyAfterMs).toBe(30000);
    expect(DEFAULT_TUNING.bubbleDurationMs).toBe(4000);
    expect(DEFAULT_TUNING.failureEscalation).toEqual(['confused', 'sad', 'annoyed']);
    expect(DEFAULT_TUNING.assetFallbackChain).toEqual([
      '{kind}:{mood}:{name}',
      '{kind}:neutral:{name}',
      '{kind}:idle',
    ]);
    expect(DEFAULT_TUNING.fallbackLine).toBe('嗯…我在这里陪着你。');
    expect(DEFAULT_FALLBACK_LINE).toBe(DEFAULT_TUNING.fallbackLine);
    expect(DEFAULT_ASSET_FALLBACK_CHAIN).toEqual(DEFAULT_TUNING.assetFallbackChain);
  });

  it('defaultBeats 覆盖全部事件且数值正确', () => {
    expect(DEFAULT_TUNING.defaultBeats).toEqual({
      receive: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 120, holdMs: 1200 },
      thinking: { lineDelayMs: 250, actionStartMs: 0, effectStartMs: 500, holdMs: 1600 },
      search: { lineDelayMs: 250, actionStartMs: 0, effectStartMs: 500, holdMs: 1600 },
      speaking: { lineDelayMs: 0, actionStartMs: 80, effectStartMs: 150, holdMs: 1400 },
      success: { lineDelayMs: 0, actionStartMs: 160, effectStartMs: 0, holdMs: 1500 },
      error: { lineDelayMs: 100, actionStartMs: 0, effectStartMs: 160, holdMs: 1800 },
      waiting: { lineDelayMs: 100, actionStartMs: 180, effectStartMs: 300, holdMs: 3000 },
      idle: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 0, holdMs: 2000 },
    });
  });

  it('clonePerformanceTuning / createDefaultTuning 返回独立副本', () => {
    const created = createDefaultTuning();
    created.mood.step = 0.9;
    created.bond.thresholds.familiar = 10;
    created.defaultBeats.success.holdMs = 1;
    created.failureEscalation[0] = 'sad';
    created.assetFallbackChain.push('x');
    expect(DEFAULT_TUNING.mood.step).toBe(0.15);
    expect(DEFAULT_TUNING.bond.thresholds.familiar).toBe(26);
    expect(DEFAULT_TUNING.defaultBeats.success.holdMs).toBe(1500);
    expect(DEFAULT_TUNING.failureEscalation[0]).toBe('confused');
    expect(DEFAULT_TUNING.assetFallbackChain).toEqual([
      '{kind}:{mood}:{name}',
      '{kind}:neutral:{name}',
      '{kind}:idle',
    ]);

    const cloned = clonePerformanceTuning(DEFAULT_TUNING);
    expect(cloned).toEqual(DEFAULT_TUNING);
    expect(cloned).not.toBe(DEFAULT_TUNING);
    expect(cloned.mood).not.toBe(DEFAULT_TUNING.mood);
    expect(cloned.bond.thresholds).not.toBe(DEFAULT_TUNING.bond.thresholds);
    expect(cloned.defaultBeats.success).not.toBe(DEFAULT_TUNING.defaultBeats.success);
  });
});

describe('constants resolvePerformanceTuning 合并与容错', () => {
  it('未传覆盖或传入非法结构时返回默认副本', () => {
    expect(resolvePerformanceTuning()).toEqual(DEFAULT_TUNING);
    expect(resolvePerformanceTuning(null)).toEqual(DEFAULT_TUNING);
    expect(resolvePerformanceTuning(undefined)).toEqual(DEFAULT_TUNING);
    expect(resolvePerformanceTuning({} as PerformanceTuningOverride)).toEqual(DEFAULT_TUNING);
    const result = resolvePerformanceTuning({ mood: { step: 'bad' } } as unknown as PerformanceTuningOverride);
    expect(result.mood.step).toBe(0.15);
    expect(result).not.toBe(DEFAULT_TUNING);
  });

  it('合并合法的 mood / bond / 顶层字段 / beats / 回退链', () => {
    const override: PerformanceTuningOverride = {
      mood: { step: 0.2, inertia: 0.7 },
      bond: {
        interactionGain: 4,
        promoteCooldownMs: 3600000,
        thresholds: { familiar: 20, trusted: 40, close: 80 },
      },
      candidateCooldownWindow: 5,
      cooldownWeightFactor: 0.5,
      maxSegmentDurationMs: 9000,
      progressIntervalMs: 10000,
      idleLowFrequencyAfterMs: 45000,
      bubbleDurationMs: 5000,
      failureEscalation: ['sad', 'confused', 'annoyed'],
      defaultBeats: {
        success: { lineDelayMs: 50, actionStartMs: 200 },
        error: { holdMs: 2200 },
      },
      assetFallbackChain: ['{kind}:{mood}:{name}', '  ', 42 as unknown as string],
      fallbackLine: '  备用台词  ',
    };
    const result = resolvePerformanceTuning(override);
    expect(result.mood).toEqual({
      step: 0.2,
      inertia: 0.7,
      decayPerMinute: 0.2,
      baselineIntensity: 0.3,
    });
    expect(result.bond).toEqual({
      interactionGain: 4,
      thresholds: { familiar: 20, trusted: 40, close: 80 },
      promoteCooldownMs: 3600000,
    });
    expect(result.candidateCooldownWindow).toBe(5);
    expect(result.cooldownWeightFactor).toBe(0.5);
    expect(result.maxSegmentDurationMs).toBe(9000);
    expect(result.progressIntervalMs).toBe(10000);
    expect(result.idleLowFrequencyAfterMs).toBe(45000);
    expect(result.bubbleDurationMs).toBe(5000);
    expect(result.failureEscalation).toEqual(['sad', 'confused', 'annoyed']);
    expect(result.defaultBeats.success).toEqual({
      lineDelayMs: 50,
      actionStartMs: 200,
      effectStartMs: 0,
      holdMs: 1500,
    });
    expect(result.defaultBeats.error).toEqual({
      lineDelayMs: 100,
      actionStartMs: 0,
      effectStartMs: 160,
      holdMs: 2200,
    });
    expect(result.defaultBeats.idle).toEqual(DEFAULT_TUNING.defaultBeats.idle);
    expect(result.assetFallbackChain).toEqual(['{kind}:{mood}:{name}']);
    expect(result.fallbackLine).toBe('备用台词');
    // 原覆盖对象与默认值均不被改动
    expect(override.mood).toEqual({ step: 0.2, inertia: 0.7 });
    expect(DEFAULT_TUNING.mood.step).toBe(0.15);
  });

  it('越界数值被夹取到合法区间，而非负值/非法枚举/乱序阈值被忽略', () => {
    const result = resolvePerformanceTuning({
      mood: { step: 9, inertia: -3, decayPerMinute: 9, baselineIntensity: 2 },
      bond: { interactionGain: -1, promoteCooldownMs: -5, thresholds: { familiar: 60, trusted: 40, close: 80 } },
      candidateCooldownWindow: 999.9,
      cooldownWeightFactor: 2,
      maxSegmentDurationMs: 0,
      progressIntervalMs: 0,
      idleLowFrequencyAfterMs: 1,
      bubbleDurationMs: 0,
      failureEscalation: ['confused', 'sad', 'not-a-mood' as never],
      defaultBeats: {
        success: { lineDelayMs: -10, actionStartMs: 700000, effectStartMs: Number.NaN },
        bogus: { lineDelayMs: 1 } as never,
      },
      assetFallbackChain: ['   ', ''],
      fallbackLine: '   ',
    } as PerformanceTuningOverride);

    expect(result.mood).toEqual({
      step: 1,
      inertia: 0,
      decayPerMinute: 5,
      baselineIntensity: 1,
    });
    // interactionGain 负数被忽略；promoteCooldownMs 负值被夹到 0；乱序阈值保留默认
    expect(result.bond).toEqual({
      interactionGain: 2,
      thresholds: { familiar: 26, trusted: 51, close: 76 },
      promoteCooldownMs: 0,
    });
    expect(result.candidateCooldownWindow).toBe(200);
    expect(result.cooldownWeightFactor).toBe(1);
    expect(result.maxSegmentDurationMs).toBe(1);
    expect(result.progressIntervalMs).toBe(1);
    expect(result.idleLowFrequencyAfterMs).toBe(1000);
    expect(result.bubbleDurationMs).toBe(1);
    expect(result.failureEscalation).toEqual(['confused', 'sad', 'annoyed']);
    expect(result.defaultBeats.success).toEqual({
      lineDelayMs: 0,
      actionStartMs: 600000,
      effectStartMs: 0,
      holdMs: 1500,
    });
    expect(result.assetFallbackChain).toEqual(DEFAULT_TUNING.assetFallbackChain);
    expect(result.fallbackLine).toBe(DEFAULT_FALLBACK_LINE);
  });

  it('部分 bond 阈值或单字段覆盖不破坏默认值', () => {
    const result = resolvePerformanceTuning({
      bond: { thresholds: { familiar: 30 } as never },
      defaultBeats: { success: {} },
      failureEscalation: ['confused', 'sad'] as never,
    });
    expect(result.bond.thresholds).toEqual(DEFAULT_TUNING.bond.thresholds);
    expect(result.defaultBeats.success).toEqual(DEFAULT_TUNING.defaultBeats.success);
    expect(result.failureEscalation).toEqual(DEFAULT_TUNING.failureEscalation);

    const partial = resolvePerformanceTuning({ bond: { interactionGain: 0 } });
    // 0 不满足 >0，忽略
    expect(partial.bond.interactionGain).toBe(2);
    const zeroWindow = resolvePerformanceTuning({ candidateCooldownWindow: 0 });
    expect(zeroWindow.candidateCooldownWindow).toBe(0);
    const fractionWindow = resolvePerformanceTuning({ candidateCooldownWindow: 2.9 });
    expect(fractionWindow.candidateCooldownWindow).toBe(2);
  });
});
