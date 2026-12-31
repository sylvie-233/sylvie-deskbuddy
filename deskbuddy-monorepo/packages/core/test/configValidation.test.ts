import type {
  AtlasDocument,
  LineTemplate,
  PerformanceCandidate,
  PerformanceTuning,
} from '@deskbuddy/types';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BEATS,
  DEFAULT_LINE_TEMPLATES,
  DEFAULT_PERFORMANCE_POOL,
  DEFAULT_PERFORMANCE_TUNING,
  PerformancePool,
  createActionCatalog,
  filterValidCandidates,
  filterValidTemplates,
  loadPerformanceConfig,
  mergePerformanceTuning,
  validateAtlasAgainstConfig,
  validateAtlasDocument,
  validateLineTemplates,
  validatePerformancePool,
  validatePerformanceTuning,
  type AtlasPoolLike,
  type ValidationIssue,
} from '../src';

function first<T>(items: readonly T[]): T {
  const item = items[0];
  if (item === undefined) throw new Error('fixture list must not be empty');
  return item;
}

const TPL: LineTemplate = {
  id: 'tpl-1',
  eventType: 'receive',
  mood: 'neutral',
  minLevel: 'stranger',
  text: '收到 {name}',
  tags: ['receive'],
};

const CAND: PerformanceCandidate = {
  id: 'c-1',
  event: 'receive',
  action: 'nod',
  emotion: 'neutral',
  effects: ['sparkle'],
  lineTemplateId: 'tpl-1',
  durationMs: 2000,
  weight: 1,
  minLevel: 'stranger',
  cooldownKey: 'k-1',
  interruptible: true,
};

function errorPaths(issues: readonly ValidationIssue[]): string[] {
  return issues.map((item) => item.path);
}

function templateListOf(value: LineTemplate[] | { templates: LineTemplate[] } | undefined): LineTemplate[] {
  if (!value) return [];
  return Array.isArray(value) ? value : value.templates;
}

describe('validatePerformancePool / filterValidCandidates', () => {
  it('accepts wrapped and bare valid pools', () => {
    const wrapped = validatePerformancePool({ formatVersion: '1.0.0', candidates: [CAND] });
    expect(wrapped.ok).toBe(true);
    expect(wrapped.errors).toEqual([]);
    expect(wrapped.warnings).toEqual([]);
    expect(wrapped.value).toEqual({ formatVersion: '1.0.0', candidates: [CAND] });

    const minorVersion = validatePerformancePool({ formatVersion: '1.3.0', candidates: [CAND] });
    expect(minorVersion.ok).toBe(true);
    expect(minorVersion.value?.formatVersion).toBe('1.3.0');

    const bare = validatePerformancePool([CAND]);
    expect(bare.ok).toBe(true);
    expect(bare.value).toEqual({ candidates: [CAND] });
    expect(bare.value?.formatVersion).toBeUndefined();

    const noVersion = validatePerformancePool({ candidates: [CAND] });
    expect(noVersion.ok).toBe(true);
    expect(noVersion.value?.formatVersion).toBeUndefined();

    expect(validatePerformancePool([]).ok).toBe(true);
    expect(validatePerformancePool([]).value?.candidates).toEqual([]);
  });

  it('rejects null or malformed envelopes', () => {
    for (const raw of [null, undefined, 'pool', 123, {}, { candidates: 'nope' }, { formatVersion: '1.0.0' }]) {
      const result = validatePerformancePool(raw);
      expect(result.ok).toBe(false);
      expect(result.errors[0]?.path).toBe('');
      expect(result.value).toBeUndefined();
    }
  });

  it('rejects unsupported format versions while still returning candidates', () => {
    const result = validatePerformancePool({ formatVersion: '2.0.0', candidates: [CAND] });
    expect(result.ok).toBe(false);
    expect(errorPaths(result.errors)).toEqual(['formatVersion']);
    expect(result.value?.candidates).toEqual([CAND]);
    expect(validatePerformancePool({ formatVersion: 1, candidates: [CAND] }).ok).toBe(false);
  });

  it('drops malformed candidates and reports precise field paths', () => {
    const result = validatePerformancePool([
      CAND,
      null,
      {
        ...CAND,
        id: 'c-2',
        event: 'bogus',
        action: 'fly',
        emotion: 'nope',
        durationMs: 0,
        weight: -1,
        minLevel: 'boss',
        cooldownKey: '   ',
        interruptible: 'yes',
        effects: 'sparkle',
        lineTemplateId: 5,
        moods: ['happy', 'nope'],
        tags: [1],
      },
      { ...CAND, id: 'c-3', weight: 'heavy', minLevel: undefined },
    ]);
    expect(result.ok).toBe(false);
    expect(result.value?.candidates).toEqual([CAND]);
    const paths = errorPaths(result.errors);
    for (const expected of [
      'candidates[1]',
      'candidates[2].event',
      'candidates[2].action',
      'candidates[2].emotion',
      'candidates[2].durationMs',
      'candidates[2].weight',
      'candidates[2].minLevel',
      'candidates[2].cooldownKey',
      'candidates[2].interruptible',
      'candidates[2].effects',
      'candidates[2].lineTemplateId',
      'candidates[2].moods',
      'candidates[2].tags',
      'candidates[3].weight',
      'candidates[3].minLevel',
    ]) {
      expect(paths).toContain(expected);
    }
  });

  it('warns on very long durations without failing validation', () => {
    const long = { ...CAND, durationMs: 70000 };
    const result = validatePerformancePool([long]);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(errorPaths(result.warnings)).toEqual(['candidates[0].durationMs']);
    expect(result.warnings[0]?.message).toContain('60000');
    expect(result.value?.candidates[0]?.durationMs).toBe(70000);

    expect(validatePerformancePool([{ ...CAND, durationMs: 60000 }]).warnings).toEqual([]);
  });

  it('skips duplicate candidate ids and keeps the first', () => {
    const result = validatePerformancePool([CAND, { ...CAND, weight: 2 }]);
    expect(result.ok).toBe(false);
    expect(errorPaths(result.errors)).toEqual(['candidates[1].id']);
    expect(result.value?.candidates).toHaveLength(1);
    expect(result.value?.candidates[0]?.weight).toBe(1);
  });

  it('trims strings, dedupes moods and keeps optional fields', () => {
    const result = validatePerformancePool([
      {
        ...CAND,
        id: '  c-trim  ',
        cooldownKey: '  k  ',
        lineTemplateId: '  tpl-1  ',
        effects: ['  fx  '],
        tags: ['  tag  '],
        moods: ['happy', 'happy', 'sad'],
        interruptible: false,
      },
    ]);
    expect(result.ok).toBe(true);
    const candidate = result.value?.candidates[0];
    expect(candidate).toMatchObject({
      id: 'c-trim',
      cooldownKey: 'k',
      lineTemplateId: 'tpl-1',
      effects: ['fx'],
      tags: ['tag'],
      moods: ['happy', 'sad'],
      interruptible: false,
    });
    expect(candidate?.action).toBe('nod');
  });

  it('filterValidCandidates enforces lineTemplateId existence when templateIds are given', () => {
    const dangling = { ...CAND, id: 'c-dangle', lineTemplateId: 'missing' };
    const result = filterValidCandidates([CAND, dangling], new Set(['tpl-1']));
    expect(result.candidates).toEqual([CAND]);
    expect(errorPaths(result.issues)).toEqual(['candidates[1].lineTemplateId']);
    expect(result.issues[0]?.message).toContain('悬空引用');

    const withoutTemplates = filterValidCandidates([CAND, dangling]);
    expect(withoutTemplates.candidates).toHaveLength(2);
    expect(withoutTemplates.issues).toEqual([]);

    const noLineTemplate = { ...CAND, id: 'c-free', lineTemplateId: undefined };
    expect(filterValidCandidates([noLineTemplate], new Set(['tpl-1'])).candidates).toHaveLength(1);
    expect(filterValidCandidates(null as unknown as unknown[])).toEqual({ candidates: [], issues: [] });
  });

  it('支持动态动作集合：模型自定义动作默认被拒，传入 availableActions 后通过', () => {
    const custom = { ...CAND, id: 'c-look', action: 'look_around' };
    const rejected = validatePerformancePool([custom]);
    expect(rejected.ok).toBe(false);
    expect(rejected.value?.candidates).toEqual([]);
    expect(errorPaths(rejected.errors)).toEqual(['candidates[0].action']);
    expect(rejected.errors[0]?.message).toContain('候选「c-look」的动作「look_around」不在可用动作目录中');

    const accepted = validatePerformancePool([custom], { availableActions: ['look_around'] });
    expect(accepted.ok).toBe(true);
    expect(accepted.errors).toEqual([]);
    expect(accepted.value?.candidates[0]?.action).toBe('look_around');

    // 传入 ActionCatalog 时配置校验使用内置 + 模型动作并集
    const catalog = createActionCatalog({
      motions: [{ id: 'm-look', action: 'look_around' }],
    } as never);
    expect(
      validatePerformancePool([custom, { ...CAND, id: 'c-builtin', action: 'wave' }], {
        availableActions: catalog,
      }).ok,
    ).toBe(true);

    // filterValidCandidates 第三参数透传动态动作集合
    const filtered = filterValidCandidates([custom, { ...CAND, id: 'c-bad', action: 'bad action!' }], undefined, {
      availableActions: ['look_around'],
    });
    expect(filtered.candidates.map((item) => item.id)).toEqual(['c-look']);
    expect(errorPaths(filtered.issues)).toEqual(['candidates[1].action']);
  });
});

describe('validateLineTemplates / filterValidTemplates', () => {
  it('accepts arrays and wrapped files', () => {
    const arrayResult = validateLineTemplates([TPL]);
    expect(arrayResult.ok).toBe(true);
    expect(arrayResult.errors).toEqual([]);
    expect(arrayResult.value).toEqual([TPL]);

    const wrapped = validateLineTemplates({ formatVersion: '1.0.0', templates: [TPL] });
    expect(wrapped.ok).toBe(true);
    expect(wrapped.value).toEqual({ formatVersion: '1.0.0', templates: [TPL] });

    const noVersion = validateLineTemplates({ templates: [TPL] });
    expect(noVersion.ok).toBe(true);
    expect(noVersion.value).toEqual({ formatVersion: '1.0.0', templates: [TPL] });

    expect(validateLineTemplates({ formatVersion: '1.9.0', templates: [TPL] }).ok).toBe(true);
    expect(validateLineTemplates([]).ok).toBe(true);
  });

  it('rejects invalid envelopes and unsupported format versions', () => {
    expect(validateLineTemplates(null).ok).toBe(false);
    expect(errorPaths(validateLineTemplates(undefined).errors)).toEqual(['']);
    expect(validateLineTemplates('bad').ok).toBe(false);
    expect(errorPaths(validateLineTemplates('bad').errors)).toEqual(['']);

    const badVersion = validateLineTemplates({ formatVersion: '2.0.0', templates: [TPL] });
    expect(badVersion.ok).toBe(false);
    expect(errorPaths(badVersion.errors)).toEqual(['formatVersion']);
    expect(badVersion.value).toBeUndefined();

    const badTemplates = validateLineTemplates({ formatVersion: '1.0.0', templates: 'nope' });
    expect(badTemplates.ok).toBe(false);
    expect(errorPaths(badTemplates.errors)).toEqual(['templates']);
    expect(badTemplates.value).toBeUndefined();
  });

  it('drops invalid templates with field paths', () => {
    const result = validateLineTemplates([
      TPL,
      null,
      { ...TPL, id: ' ', eventType: 'bogus', mood: 'nope', minLevel: 'boss', text: '   ' },
      { ...TPL, id: 'tpl-2', tags: [1, 'ok'] },
      { ...TPL, id: 'tpl-3', tags: undefined, eventType: 'idle' },
    ]);
    expect(result.ok).toBe(false);
    const paths = errorPaths(result.errors);
    for (const expected of [
      'templates[1]',
      'templates[2].id',
      'templates[2].eventType',
      'templates[2].mood',
      'templates[2].minLevel',
      'templates[2].text',
      'templates[3].tags',
    ]) {
      expect(paths).toContain(expected);
    }
    expect(result.value).toEqual([
      TPL,
      { id: 'tpl-3', eventType: 'idle', mood: 'neutral', minLevel: 'stranger', text: '收到 {name}' },
    ]);
  });

  it('warns on unknown placeholders but keeps the template', () => {
    const text = '你好 {nickname}，{name} 和 {foo} 再来一次 {nickname}';
    const result = validateLineTemplates([{ ...TPL, text }]);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(errorPaths(result.warnings)).toEqual(['templates[0].text', 'templates[0].text']);
    expect(result.warnings.map((item) => item.message).join('|')).toContain('nickname');
    expect(result.warnings.map((item) => item.message).join('|')).toContain('foo');
    expect(templateListOf(result.value)[0]?.text).toBe(text);

    const known = validateLineTemplates([
      { ...TPL, text: '{name} {count} {query} {fileName}' },
      { ...TPL, id: 'tpl-2', text: '无占位符' },
    ]);
    expect(known.ok).toBe(true);
    expect(known.warnings).toEqual([]);
  });

  it('skips duplicate template ids and trims ids/tags', () => {
    const result = validateLineTemplates([
      { ...TPL, id: '  tpl-trim  ', tags: [' a ', 'b'] },
      { ...TPL, id: 'tpl-trim', text: '重复' },
    ]);
    expect(result.ok).toBe(false);
    expect(errorPaths(result.errors)).toEqual(['templates[1].id']);
    expect(templateListOf(result.value)).toHaveLength(1);
    expect(templateListOf(result.value)[0]).toMatchObject({ id: 'tpl-trim', tags: ['a', 'b'] });

    const filtered = filterValidTemplates([TPL, { ...TPL, id: '' }]);
    expect(filtered.templates).toEqual([TPL]);
    expect(errorPaths(filtered.issues)).toEqual(['templates[1].id']);
    expect(filterValidTemplates(null as unknown as unknown[])).toEqual({ templates: [], issues: [] });
  });

  it('default templates validate cleanly', () => {
    const result = validateLineTemplates(DEFAULT_LINE_TEMPLATES);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.value).toHaveLength(DEFAULT_LINE_TEMPLATES.length);
  });
});

describe('validatePerformanceTuning', () => {
  it('accepts a complete valid override including beat overrides', () => {
    const override = {
      mood: { step: 0.2, inertia: 0.5, decayPerMinute: 1, baselineIntensity: 0.4 },
      bond: { interactionGain: 3, promoteCooldownMs: 0, thresholds: { familiar: 10, trusted: 20, close: 30 } },
      candidateCooldownWindow: 5,
      cooldownWeightFactor: 0.5,
      maxSegmentDurationMs: 1000,
      progressIntervalMs: 500,
      idleLowFrequencyAfterMs: 30000,
      failureEscalation: ['neutral', 'sad', 'annoyed'],
      defaultBeats: { receive: { lineDelayMs: 100, actionStartMs: 50, effectStartMs: 0, holdMs: 900 } },
      assetFallbackChain: ['idle', 'fallback'],
      fallbackLine: '  我在  ',
      bubbleDurationMs: 3000,
    };
    const result = validatePerformanceTuning(override);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.value).toEqual({ ...override, fallbackLine: '我在' });
  });

  it('accepts wrapped PerformanceTuningFile and reports bad wrapper versions', () => {
    const wrapped = validatePerformanceTuning({ formatVersion: '1.0.0', tuning: { maxSegmentDurationMs: 2500 } });
    expect(wrapped.ok).toBe(true);
    expect(wrapped.value).toEqual({ maxSegmentDurationMs: 2500 });

    const badVersion = validatePerformanceTuning({ formatVersion: '2.0', tuning: { maxSegmentDurationMs: 2500 } });
    expect(badVersion.ok).toBe(false);
    expect(errorPaths(badVersion.errors)).toEqual(['formatVersion']);
    expect(badVersion.value).toEqual({ maxSegmentDurationMs: 2500 });

    const badTuning = validatePerformanceTuning({ formatVersion: '1.0.0', tuning: 'nope' });
    expect(badTuning.ok).toBe(false);
    expect(errorPaths(badTuning.errors)).toEqual(['tuning']);
    expect(badTuning.value).toBeUndefined();
  });

  it('rejects non-object input and unknown keys only warn', () => {
    for (const raw of [null, undefined, [], 'x', 42]) {
      const result = validatePerformanceTuning(raw);
      expect(result.ok).toBe(false);
      expect(result.errors[0]?.path).toBe('');
    }
    const result = validatePerformanceTuning({ mystery: 1, maxSegmentDurationMs: 2000 });
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(errorPaths(result.warnings)).toEqual(['mystery']);
    expect(result.value).toEqual({ maxSegmentDurationMs: 2000 });
  });

  it('warns on unknown beat fields and rejects unknown beat events', () => {
    const result = validatePerformanceTuning({
      defaultBeats: {
        receive: { holdMs: 500, weird: 1 },
        success: { holdMs: 700 },
        bogus: { holdMs: 1 },
        error: 'nope',
      },
    });
    expect(result.ok).toBe(false);
    expect(errorPaths(result.warnings)).toEqual(['defaultBeats.receive.weird']);
    expect(errorPaths(result.errors)).toEqual(
      expect.arrayContaining(['defaultBeats.bogus', 'defaultBeats.error']),
    );
    expect(result.value).toEqual({ defaultBeats: { receive: { holdMs: 500 }, success: { holdMs: 700 } } });

    const notObject = validatePerformanceTuning({ defaultBeats: [] });
    expect(notObject.ok).toBe(false);
    expect(errorPaths(notObject.errors)).toEqual(['defaultBeats']);
  });

  it('reports every out-of-range field and returns only valid fields', () => {
    const result = validatePerformanceTuning({
      mood: { step: 2, inertia: -0.1, decayPerMinute: 6, baselineIntensity: 'x' },
      bond: {
        interactionGain: 0,
        promoteCooldownMs: -1,
        thresholds: { familiar: 50, trusted: 50, close: 10 },
      },
      candidateCooldownWindow: 1.5,
      cooldownWeightFactor: 2,
      maxSegmentDurationMs: 0,
      progressIntervalMs: -1,
      idleLowFrequencyAfterMs: 0,
      bubbleDurationMs: Number.NaN,
      failureEscalation: ['neutral', 'sad'],
      defaultBeats: { receive: { holdMs: -1 } },
      assetFallbackChain: [],
      fallbackLine: '   ',
    });
    expect(result.ok).toBe(false);
    const paths = errorPaths(result.errors);
    for (const expected of [
      'mood.step',
      'mood.inertia',
      'mood.decayPerMinute',
      'mood.baselineIntensity',
      'bond.interactionGain',
      'bond.promoteCooldownMs',
      'bond.thresholds',
      'candidateCooldownWindow',
      'cooldownWeightFactor',
      'maxSegmentDurationMs',
      'progressIntervalMs',
      'idleLowFrequencyAfterMs',
      'bubbleDurationMs',
      'failureEscalation',
      'defaultBeats.receive.holdMs',
      'assetFallbackChain',
      'fallbackLine',
    ]) {
      expect(paths).toContain(expected);
    }
    expect(result.value).toEqual({});
  });

  it('validates thresholds ordering, partial thresholds and boundary values', () => {
    const partial = validatePerformanceTuning({ bond: { thresholds: { familiar: 10 } } });
    expect(partial.ok).toBe(false);
    expect(errorPaths(partial.errors)).toEqual(['bond.thresholds.trusted', 'bond.thresholds.close']);

    const unordered = validatePerformanceTuning({ bond: { thresholds: { familiar: 30, trusted: 20, close: 10 } } });
    expect(unordered.ok).toBe(false);
    expect(errorPaths(unordered.errors)).toEqual(['bond.thresholds']);

    const bounds = validatePerformanceTuning({
      mood: { step: 0, inertia: 1, decayPerMinute: 0, baselineIntensity: 1 },
      bond: { interactionGain: 50, promoteCooldownMs: Number.MAX_SAFE_INTEGER },
      candidateCooldownWindow: 200,
      cooldownWeightFactor: 0,
      maxSegmentDurationMs: 600000,
      progressIntervalMs: 1,
      idleLowFrequencyAfterMs: 1,
      bubbleDurationMs: 1,
      defaultBeats: { idle: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 0, holdMs: 0 } },
      assetFallbackChain: ['idle'],
    });
    expect(bounds.ok).toBe(true);
    expect(bounds.errors).toEqual([]);

    const overWindow = validatePerformanceTuning({ candidateCooldownWindow: 201 });
    expect(overWindow.ok).toBe(false);
    expect(errorPaths(overWindow.errors)).toEqual(['candidateCooldownWindow']);
    expect(validatePerformanceTuning({ maxSegmentDurationMs: 600001 }).ok).toBe(false);

    const badMood = validatePerformanceTuning({ mood: 'fast', bond: [1] });
    expect(errorPaths(badMood.errors)).toEqual(['mood', 'bond']);
    expect(badMood.value).toEqual({});

    const badEscalation = validatePerformanceTuning({ failureEscalation: ['neutral', 'sad', 'nope'] });
    expect(errorPaths(badEscalation.errors)).toEqual(['failureEscalation']);
    expect(validatePerformanceTuning({ failureEscalation: ['neutral', 'sad', 'shy', 'calm'] }).ok).toBe(false);

    const badChain = validatePerformanceTuning({ assetFallbackChain: [1, 'x'] });
    expect(errorPaths(badChain.errors)).toEqual(['assetFallbackChain']);
    expect(validatePerformanceTuning({ assetFallbackChain: ['  '] }).ok).toBe(false);
    expect(validatePerformanceTuning({ fallbackLine: 5 }).ok).toBe(false);
  });

  it('default tuning validates cleanly and round-trips through mergePerformanceTuning', () => {
    const result = validatePerformanceTuning(DEFAULT_PERFORMANCE_TUNING);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(mergePerformanceTuning(DEFAULT_PERFORMANCE_TUNING, result.value ?? {})).toEqual(
      DEFAULT_PERFORMANCE_TUNING,
    );
  });
});

function createAtlas(): AtlasDocument {
  return {
    meta: { image: 'pet.png', width: 512, height: 512, version: '1.0.0' },
    frames: [
      { name: 'f0', x: 0, y: 0, w: 128, h: 128 },
      { name: 'f1', x: 128, y: 0, w: 128, h: 128, anchor: { x: 0.5, y: 1 } },
      { name: 'f2', x: 256, y: 0, w: 128, h: 128, source: 'pet@2x' },
    ],
    animations: [
      {
        name: 'nod',
        frames: ['f0', 'f1'],
        fps: 12,
        loop: false,
        frameDurations: [100, 120],
        tags: { event: 'receive', mood: 'neutral', minLevel: 'stranger', action: 'nod', emotion: 'neutral' },
      },
      {
        name: 'sparkle',
        frames: ['f2'],
        fps: 24,
        loop: true,
        loopCount: 2,
        tags: { event: 'success', mood: 'happy', minLevel: 'stranger' },
      },
    ],
  };
}

describe('validateAtlasDocument', () => {
  it('accepts a valid atlas document', () => {
    const atlas = createAtlas();
    const result = validateAtlasDocument(atlas);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.value).toEqual(atlas);
    expect(result.value).not.toBe(atlas);
  });

  it('warns on meta versions not starting with 1.', () => {
    const atlas = createAtlas();
    atlas.meta.version = '2.0.0';
    const result = validateAtlasDocument(atlas);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(errorPaths(result.warnings)).toEqual(['meta.version']);
    expect(result.value?.meta.version).toBe('2.0.0');
  });

  it('rejects non-object documents and invalid meta', () => {
    for (const raw of [null, undefined, 'atlas', 123, []]) {
      const result = validateAtlasDocument(raw);
      expect(result.ok).toBe(false);
      expect(errorPaths(result.errors)).toEqual(['']);
      expect(result.value).toBeUndefined();
    }
    const atlas = createAtlas();
    atlas.meta = { image: ' ', width: 0, height: -1, version: '' };
    const result = validateAtlasDocument(atlas);
    expect(result.ok).toBe(false);
    expect(errorPaths(result.errors)).toEqual(
      expect.arrayContaining(['meta.image', 'meta.width', 'meta.height', 'meta.version']),
    );
    expect(result.value).toBeUndefined();

    const missingMeta = validateAtlasDocument({ frames: atlas.frames, animations: atlas.animations });
    expect(missingMeta.ok).toBe(false);
    expect(errorPaths(missingMeta.errors)).toContain('meta');
  });

  it('validates frame fields, bounds, anchors and duplicates', () => {
    const emptyFrames = validateAtlasDocument({ ...createAtlas(), frames: [] });
    expect(emptyFrames.ok).toBe(false);
    expect(errorPaths(emptyFrames.errors)).toContain('frames');

    const badFrames = validateAtlasDocument({
      ...createAtlas(),
      frames: [
        null,
        { name: '', x: -1, y: -1, w: 0, h: 0 },
        { name: 'f0', x: 500, y: 0, w: 128, h: 128 },
        { name: 'f0', x: 0, y: 0, w: 10, h: 10, anchor: { x: 'a', y: 0 }, source: 5 },
        { name: 'ok', x: 0, y: 0, w: 64, h: 64 },
      ],
    });
    expect(badFrames.ok).toBe(false);
    const paths = errorPaths(badFrames.errors);
    for (const expected of [
      'frames[0]',
      'frames[1].name',
      'frames[1].x',
      'frames[1].y',
      'frames[1].w',
      'frames[1].h',
      'frames[2]',
      'frames[3].anchor',
      'frames[3].source',
    ]) {
      expect(paths).toContain(expected);
    }
    expect(badFrames.value?.frames.map((frame) => frame.name)).toEqual(['ok']);
    expect(badFrames.errors.find((item) => item.path === 'frames[2]')?.message).toContain('超出图集尺寸');
  });

  it('validates animations, frame references, timing fields and required bounds', () => {
    const atlas = createAtlas();
    const result = validateAtlasDocument({
      ...atlas,
      animations: [
        {
          name: 'bad',
          frames: ['f0', 'missing'],
          fps: 0,
          loop: 'yes',
          loopCount: 1.5,
          frameDurations: [100],
          tags: { event: 'bogus', mood: 'nope', minLevel: 'boss', action: 'fly', emotion: 'nope' },
        },
        { name: '', frames: [], fps: 12, loop: false, tags: atlas.animations[0]?.tags },
        { name: 'nod', frames: ['f0'], fps: 12, loop: false, tags: atlas.animations[0]?.tags },
        { name: 'nod', frames: ['f1'], fps: 12, loop: false, tags: atlas.animations[0]?.tags },
        {
          name: 'good',
          frames: ['f2'],
          fps: 12,
          loop: true,
          loopCount: 0,
          frameDurations: [50],
          tags: atlas.animations[1]?.tags,
        },
      ],
    });
    expect(result.ok).toBe(false);
    const paths = errorPaths(result.errors);
    for (const expected of [
      'animations[0].frames[1]',
      'animations[0].fps',
      'animations[0].loop',
      'animations[0].loopCount',
      'animations[0].frameDurations',
      'animations[0].tags.event',
      'animations[0].tags.mood',
      'animations[0].tags.minLevel',
      'animations[0].tags.action',
      'animations[0].tags.emotion',
      'animations[1].name',
      'animations[1].frames',
      'animations[3].name',
    ]) {
      expect(paths).toContain(expected);
    }
    expect(result.value?.animations.map((animation) => animation.name)).toEqual(['nod', 'good']);
    expect(result.value?.animations[1]).toMatchObject({
      name: 'good',
      loop: true,
      loopCount: 0,
      frameDurations: [50],
    });
  });

  it('validates empty animation lists, invalid tags and negative loop counts', () => {
    const empty = validateAtlasDocument({ ...createAtlas(), animations: [] });
    expect(empty.ok).toBe(false);
    expect(errorPaths(empty.errors)).toContain('animations');

    const atlas = createAtlas();
    const noTags = validateAtlasDocument({
      ...atlas,
      animations: [{ name: 'nod', frames: ['f0'], fps: 12, loop: false }],
    });
    expect(noTags.ok).toBe(false);
    expect(errorPaths(noTags.errors)).toContain('animations[0].tags');

    const badLoop = validateAtlasDocument({
      ...atlas,
      animations: [
        {
          name: 'nod',
          frames: ['f0'],
          fps: 12,
          loop: false,
          loopCount: -1,
          tags: { event: 'receive', mood: 'neutral', minLevel: 'stranger' },
        },
      ],
    });
    expect(badLoop.ok).toBe(false);
    expect(errorPaths(badLoop.errors)).toEqual(['animations[0].loopCount']);
    expect(badLoop.warnings).toEqual([]);
  });
});

describe('validateAtlasAgainstConfig', () => {
  const talentCandidate = (overrides: Partial<PerformanceCandidate> = {}): PerformanceCandidate => ({
    id: 'c-1',
    event: 'receive',
    action: 'nod',
    emotion: 'neutral',
    effects: ['sparkle'],
    lineTemplateId: 'tpl-1',
    durationMs: 2000,
    weight: 1,
    minLevel: 'stranger',
    cooldownKey: 'k-1',
    interruptible: true,
    ...overrides,
  });

  it('returns no issues when everything resolves', () => {
    const atlas = createAtlas();
    const pool: AtlasPoolLike = { candidates: [talentCandidate()] };
    const issues = validateAtlasAgainstConfig(atlas, pool, [TPL]);
    expect(issues).toEqual([]);

    const wrappedTemplates = validateAtlasAgainstConfig(
      atlas,
      { candidates: [talentCandidate({ effects: [] })] },
      { formatVersion: '1.0.0', templates: [TPL] },
    );
    expect(wrappedTemplates).toEqual([]);

    expect(validateAtlasAgainstConfig(atlas)).toEqual([]);
  });

  it('warns on missing actions, emotions and effects and errors on dangling templates', () => {
    const atlas = createAtlas();
    const pool: AtlasPoolLike = {
      candidates: [
        talentCandidate({
          id: 'c-2',
          action: 'wave',
          emotion: 'happy',
          effects: ['missing-fx', 'sparkle'],
          lineTemplateId: 'missing-tpl',
        }),
      ],
    };
    const issues = validateAtlasAgainstConfig(atlas, pool, [TPL]);
    expect(issues.map((item) => `${item.severity}:${item.path}`)).toEqual([
      'warning:pool.candidates[0].action',
      'warning:pool.candidates[0].emotion',
      'warning:pool.candidates[0].effects[0]',
      'error:pool.candidates[0].lineTemplateId',
    ]);
    expect(issues.find((item) => item.path.endsWith('.action'))?.message).toContain('wave');
    expect(issues.find((item) => item.path.endsWith('.lineTemplateId'))?.message).toContain('missing-tpl');

    const withoutTemplates = validateAtlasAgainstConfig(atlas, pool);
    expect(withoutTemplates.every((item) => item.severity === 'warning')).toBe(true);
    expect(withoutTemplates).toHaveLength(3);
  });

  it('resolves actions and emotions from animation tags and accepts PerformancePool instances', () => {
    const atlas: AtlasDocument = {
      meta: { image: 'pet.png', width: 256, height: 256, version: '1.0.0' },
      frames: [{ name: 'f0', x: 0, y: 0, w: 64, h: 64 }],
      animations: [
        {
          name: 'receive_anim',
          frames: ['f0'],
          fps: 8,
          loop: false,
          tags: { event: 'receive', mood: 'neutral', minLevel: 'stranger', action: 'nod', emotion: 'happy' },
        },
      ],
    };
    const candidate = talentCandidate({ effects: [], action: 'nod', emotion: 'happy' });
    const pool = new PerformancePool([candidate]);
    expect(validateAtlasAgainstConfig(atlas, pool, [TPL])).toEqual([]);

    const mismatch = validateAtlasAgainstConfig(
      atlas,
      new PerformancePool([talentCandidate({ effects: [], action: 'wave', emotion: 'sad' })]),
    );
    expect(mismatch.map((item) => `${item.severity}:${item.path}`)).toEqual([
      'warning:pool.candidates[0].action',
      'warning:pool.candidates[0].emotion',
    ]);
  });

  it('returns atlas issues directly when the atlas itself is invalid', () => {
    const bad = createAtlas();
    bad.meta.width = 0;
    bad.meta.version = '2.0.0';
    const expected = validateAtlasDocument(bad);
    const issues = validateAtlasAgainstConfig(bad, { candidates: [talentCandidate({ lineTemplateId: 'missing' })] }, [TPL]);
    expect(issues).toEqual([...expected.errors, ...expected.warnings]);
    expect(issues.some((item) => item.path === 'meta.width' && item.severity === 'error')).toBe(true);
    expect(issues.some((item) => item.path === 'meta.version' && item.severity === 'warning')).toBe(true);
    expect(issues.some((item) => item.path.startsWith('pool.'))).toBe(false);
  });
});

describe('loadPerformanceConfig', () => {
  it('returns clean defaults when called with no input', () => {
    const loaded = loadPerformanceConfig({});
    expect(loaded.errors).toEqual([]);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.usedDefaults).toEqual({ pool: true, templates: true, tuning: true });
    expect(loaded.pool.formatVersion).toBe('1.0.0');
    expect(loaded.pool.candidates).toEqual(DEFAULT_PERFORMANCE_POOL.candidates);
    expect(loaded.templates).toEqual(DEFAULT_LINE_TEMPLATES);
    expect(loaded.tuning).toEqual(DEFAULT_PERFORMANCE_TUNING);

    // 默认候选池与默认台词模板均有效
    expect(validatePerformancePool(DEFAULT_PERFORMANCE_POOL).ok).toBe(true);
    expect(validatePerformancePool(DEFAULT_PERFORMANCE_POOL).warnings).toEqual([]);
    expect(validateLineTemplates(DEFAULT_LINE_TEMPLATES).ok).toBe(true);
    expect(validateLineTemplates(DEFAULT_LINE_TEMPLATES).warnings).toEqual([]);

    // 所有候选引用的台词模板都必须存在
    const templateIds = new Set(loaded.templates.map((template) => template.id));
    expect(templateIds.size).toBe(loaded.templates.length);
    const candidateIds = new Set(loaded.pool.candidates.map((candidate) => candidate.id));
    expect(candidateIds.size).toBe(loaded.pool.candidates.length);
    for (const candidate of loaded.pool.candidates) {
      if (candidate.lineTemplateId !== undefined) {
        expect(templateIds.has(candidate.lineTemplateId), `missing template for ${candidate.id}`).toBe(true);
      }
    }
    // 事件覆盖与台词模板事件覆盖检查
    const candidateEvents = new Set(loaded.pool.candidates.map((candidate) => candidate.event));
    const templateEvents = new Set(loaded.templates.map((template) => template.eventType));
    expect(candidateEvents.size).toBe(8);
    expect(templateEvents.size).toBe(8);
    // 默认池与默认台词可整体通过一致性校验（除无图集外不应有悬空引用）
    expect(validateAtlasAgainstConfig(createAtlas(), loaded.pool, loaded.templates).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('passes availableActions through to candidate validation in loadPerformanceConfig', () => {
    const customPool = {
      formatVersion: '1.0.0',
      candidates: [{ ...CAND, id: 'c-look', action: 'look_around', lineTemplateId: undefined }],
    };
    const withoutOptions = loadPerformanceConfig({ pool: customPool });
    expect(withoutOptions.errors.map((item) => item.path)).toContain('pool.candidates[0].action');
    expect(withoutOptions.pool.candidates.some((item) => item.id === 'c-look')).toBe(false);

    const withOptions = loadPerformanceConfig(
      { pool: customPool },
      { availableActions: ['look_around'] },
    );
    expect(withOptions.errors).toEqual([]);
    expect(withOptions.pool.candidates.some((item) => item.id === 'c-look')).toBe(true);
  });

  it('treats explicitly passed defaults as exported config without errors', () => {
    const loaded = loadPerformanceConfig({
      pool: DEFAULT_PERFORMANCE_POOL,
      templates: DEFAULT_LINE_TEMPLATES,
      tuning: DEFAULT_PERFORMANCE_TUNING,
    });
    expect(loaded.errors).toEqual([]);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.usedDefaults).toEqual({ pool: false, templates: false, tuning: false });
    expect(loaded.pool.candidates).toHaveLength(DEFAULT_PERFORMANCE_POOL.candidates.length);
    expect(loaded.templates).toHaveLength(DEFAULT_LINE_TEMPLATES.length);
    expect(loaded.tuning).toEqual(DEFAULT_PERFORMANCE_TUNING);
  });

  it('merges exported templates and candidates by id and appends new entries', () => {
    const baseTemplate = first(DEFAULT_LINE_TEMPLATES);
    const baseCandidate = first(DEFAULT_PERFORMANCE_POOL.candidates);
    const customTemplate: LineTemplate = {
      id: 'custom-tpl',
      eventType: 'receive',
      mood: 'neutral',
      minLevel: 'stranger',
      text: '自定义台词 {name}',
    };
    const customCandidate: PerformanceCandidate = {
      ...baseCandidate,
      id: 'custom-cand',
      lineTemplateId: 'custom-tpl',
      durationMs: 1234,
    };
    const overrideTemplate = { ...baseTemplate, text: '覆盖后的台词 {name}' };
    const overrideCandidate = { ...baseCandidate, weight: 9.5 };

    const loaded = loadPerformanceConfig({
      templates: [customTemplate, overrideTemplate],
      pool: [customCandidate, overrideCandidate],
    });
    expect(loaded.errors).toEqual([]);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.usedDefaults).toEqual({ pool: false, templates: false, tuning: true });
    expect(loaded.templates).toHaveLength(DEFAULT_LINE_TEMPLATES.length + 1);
    expect(loaded.pool.candidates).toHaveLength(DEFAULT_PERFORMANCE_POOL.candidates.length + 1);

    expect(loaded.templates.find((item) => item.id === 'custom-tpl')).toEqual(customTemplate);
    expect(loaded.templates.find((item) => item.id === baseTemplate.id)?.text).toBe('覆盖后的台词 {name}');
    expect(loaded.pool.candidates.find((item) => item.id === 'custom-cand')).toEqual(customCandidate);
    expect(loaded.pool.candidates.find((item) => item.id === baseCandidate.id)?.weight).toBe(9.5);

    // 不修改内置默认配置
    expect(first(DEFAULT_LINE_TEMPLATES).text).toBe(baseTemplate.text);
    expect(first(DEFAULT_PERFORMANCE_POOL.candidates).weight).toBe(baseCandidate.weight);
  });

  it('drops dangling candidates and falls back to default pool when nothing valid remains', () => {
    const dangling = { ...CAND, id: 'dangling', lineTemplateId: 'does-not-exist' };
    const loaded = loadPerformanceConfig({ pool: [dangling] });
    expect(loaded.errors).toHaveLength(1);
    expect(loaded.errors[0]?.path).toBe('pool.candidates[0].lineTemplateId');
    expect(loaded.usedDefaults.pool).toBe(true);
    expect(loaded.pool.candidates).toHaveLength(DEFAULT_PERFORMANCE_POOL.candidates.length);

    const partial = loadPerformanceConfig({ templates: [TPL], pool: [{ ...CAND, id: 'bad', event: 'bogus' }, CAND] });
    expect(partial.errors.map((item) => item.path)).toEqual(['pool.candidates[0].event']);
    expect(partial.usedDefaults.pool).toBe(false);
    expect(partial.usedDefaults.templates).toBe(false);
    expect(partial.pool.candidates.some((item) => item.id === 'bad')).toBe(false);
    expect(partial.pool.candidates.some((item) => item.id === CAND.id)).toBe(true);
    expect(partial.pool.candidates.length).toBe(DEFAULT_PERFORMANCE_POOL.candidates.length + 1);

    const empty = loadPerformanceConfig({ pool: [] });
    expect(empty.errors).toEqual([]);
    expect(empty.usedDefaults.pool).toBe(true);
    expect(empty.pool.candidates).toHaveLength(DEFAULT_PERFORMANCE_POOL.candidates.length);
  });

  it('falls back on malformed pool envelopes and bad format versions', () => {
    const badVersion = loadPerformanceConfig({ pool: { formatVersion: '2.0.0', candidates: [CAND] } });
    expect(badVersion.errors.map((item) => item.path)).toEqual(['pool.formatVersion']);
    expect(badVersion.usedDefaults.pool).toBe(true);
    expect(badVersion.pool.candidates).toHaveLength(DEFAULT_PERFORMANCE_POOL.candidates.length);

    for (const rawPool of ['nope', 123, { candidates: 'x' }, { foo: 1 }]) {
      const loaded = loadPerformanceConfig({ pool: rawPool });
      expect(loaded.errors.map((item) => item.path)).toEqual(['pool']);
      expect(loaded.usedDefaults.pool).toBe(true);
      expect(loaded.pool.candidates).toHaveLength(DEFAULT_PERFORMANCE_POOL.candidates.length);
    }

    const wrapped = loadPerformanceConfig({ templates: [TPL], pool: { formatVersion: '1.0.0', candidates: [CAND] } });
    expect(wrapped.errors).toEqual([]);
    expect(wrapped.usedDefaults.pool).toBe(false);
    expect(wrapped.usedDefaults.templates).toBe(false);
    expect(wrapped.pool.candidates.some((item) => item.id === CAND.id)).toBe(true);
  });

  it('merges partial exported templates and drops invalid ones', () => {
    const baseTemplate = first(DEFAULT_LINE_TEMPLATES);
    const customTemplate: LineTemplate = {
      id: 'custom-tpl',
      eventType: 'receive',
      mood: 'neutral',
      minLevel: 'stranger',
      text: '自定义',
    };
    const loaded = loadPerformanceConfig({
      templates: [{ ...TPL, id: 'bad-tpl', eventType: 'bogus' }, customTemplate, { ...baseTemplate, text: '覆盖' }],
    });
    expect(loaded.usedDefaults.templates).toBe(false);
    expect(loaded.errors.map((item) => item.path)).toEqual(['templates.templates[0].eventType']);
    expect(loaded.templates.some((item) => item.id === 'bad-tpl')).toBe(false);
    expect(loaded.templates.find((item) => item.id === 'custom-tpl')).toEqual(customTemplate);
    expect(loaded.templates.find((item) => item.id === baseTemplate.id)?.text).toBe('覆盖');

    const wrapped = loadPerformanceConfig({ templates: { formatVersion: '1.0.0', templates: [customTemplate] } });
    expect(wrapped.errors).toEqual([]);
    expect(wrapped.usedDefaults.templates).toBe(false);
    expect(wrapped.templates.some((item) => item.id === 'custom-tpl')).toBe(true);

    const empty = loadPerformanceConfig({ templates: [] });
    expect(empty.errors).toEqual([]);
    expect(empty.usedDefaults.templates).toBe(true);
    expect(empty.templates).toHaveLength(DEFAULT_LINE_TEMPLATES.length);
  });

  it('falls back on invalid template envelopes and unresolvable references', () => {
    for (const rawTemplates of ['nope', 123, { templates: 'x' }]) {
      const loaded = loadPerformanceConfig({ templates: rawTemplates });
      expect(loaded.errors.length).toBeGreaterThan(0);
      expect(loaded.errors[0]?.path.startsWith('templates')).toBe(true);
      expect(loaded.usedDefaults.templates).toBe(true);
      expect(loaded.templates).toHaveLength(DEFAULT_LINE_TEMPLATES.length);
    }

    const badVersion = loadPerformanceConfig({ templates: { formatVersion: '2.0.0', templates: [TPL] } });
    expect(badVersion.errors.map((item) => item.path)).toEqual(['templates.formatVersion']);
    expect(badVersion.usedDefaults.templates).toBe(true);

    // 导出模板非法被丢弃 → 引用它的候选也因悬空被丢弃
    const brokenRef = loadPerformanceConfig({
      templates: [{ ...TPL, id: 'broken-tpl', mood: 'nope' }],
      pool: [{ ...CAND, id: 'needs-broken', lineTemplateId: 'broken-tpl' }],
    });
    expect(brokenRef.usedDefaults.templates).toBe(true);
    expect(brokenRef.usedDefaults.pool).toBe(true);
    expect(brokenRef.errors.map((item) => item.path)).toEqual(
      expect.arrayContaining(['templates.templates[0].mood', 'pool.candidates[0].lineTemplateId']),
    );
    expect(brokenRef.pool.candidates.some((item) => item.id === 'needs-broken')).toBe(false);
  });

  it('resolves candidate references against templates exported in the same load', () => {
    const loaded = loadPerformanceConfig({
      templates: [TPL],
      pool: [{ ...CAND, id: 'uses-exported-tpl', lineTemplateId: 'tpl-1' }],
    });
    expect(loaded.errors).toEqual([]);
    expect(loaded.usedDefaults).toEqual({ pool: false, templates: false, tuning: true });
    expect(loaded.templates.some((item) => item.id === 'tpl-1')).toBe(true);
    expect(loaded.pool.candidates.find((item) => item.id === 'uses-exported-tpl')?.lineTemplateId).toBe('tpl-1');
  });

  it('merges and clamps tuning overrides while keeping untouched defaults', () => {
    const loaded = loadPerformanceConfig({ tuning: { maxSegmentDurationMs: 3000, mood: { step: 0.2 } } });
    expect(loaded.errors).toEqual([]);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.usedDefaults.tuning).toBe(false);
    expect(loaded.tuning.maxSegmentDurationMs).toBe(3000);
    expect(loaded.tuning.mood.step).toBe(0.2);
    expect(loaded.tuning.mood.inertia).toBe(DEFAULT_PERFORMANCE_TUNING.mood.inertia);
    expect(loaded.tuning.mood.baselineIntensity).toBe(DEFAULT_PERFORMANCE_TUNING.mood.baselineIntensity);
    expect(loaded.tuning.bond).toEqual(DEFAULT_PERFORMANCE_TUNING.bond);
    expect(loaded.tuning.progressIntervalMs).toBe(DEFAULT_PERFORMANCE_TUNING.progressIntervalMs);
    expect(loaded.tuning.defaultBeats).toEqual(DEFAULT_PERFORMANCE_TUNING.defaultBeats);
    expect(loaded.tuning.assetFallbackChain).toEqual(DEFAULT_PERFORMANCE_TUNING.assetFallbackChain);
    expect(loaded.tuning.fallbackLine).toBe(DEFAULT_PERFORMANCE_TUNING.fallbackLine);

    const outOfRange = loadPerformanceConfig({ tuning: { maxSegmentDurationMs: 999999 } });
    expect(outOfRange.errors.map((item) => item.path)).toEqual(['tuning.maxSegmentDurationMs']);
    expect(outOfRange.usedDefaults.tuning).toBe(false);
    expect(outOfRange.tuning.maxSegmentDurationMs).toBe(DEFAULT_PERFORMANCE_TUNING.maxSegmentDurationMs);

    const unknown = loadPerformanceConfig({ tuning: { mystery: 1, progressIntervalMs: 1234 } });
    expect(unknown.errors).toEqual([]);
    expect(unknown.warnings.map((item) => item.path)).toEqual(['tuning.mystery']);
    expect(unknown.tuning.progressIntervalMs).toBe(1234);
  });

  it('supports wrapped tuning files and reports invalid nested tuning', () => {
    const wrapped = loadPerformanceConfig({
      tuning: { formatVersion: '1.0.0', tuning: { bubbleDurationMs: 2500, failureEscalation: ['neutral', 'sad', 'shy'] } },
    });
    expect(wrapped.errors).toEqual([]);
    expect(wrapped.usedDefaults.tuning).toBe(false);
    expect(wrapped.tuning.bubbleDurationMs).toBe(2500);
    expect(wrapped.tuning.failureEscalation).toEqual(['neutral', 'sad', 'shy']);

    const badVersion = loadPerformanceConfig({
      tuning: { formatVersion: '9.9', tuning: { bubbleDurationMs: 2500 } },
    });
    expect(badVersion.errors.map((item) => item.path)).toEqual(['tuning.formatVersion']);
    expect(badVersion.tuning.bubbleDurationMs).toBe(2500);

    for (const rawTuning of ['nope', 123, []]) {
      const loaded = loadPerformanceConfig({ tuning: rawTuning });
      expect(loaded.errors.map((item) => item.path)).toEqual(['tuning']);
      expect(loaded.usedDefaults.tuning).toBe(true);
      expect(loaded.tuning).toEqual(DEFAULT_PERFORMANCE_TUNING);
    }

    const badBeats = loadPerformanceConfig({
      tuning: { defaultBeats: { receive: { holdMs: -5 }, bogus: { holdMs: 1 } } },
    });
    expect(badBeats.errors.map((item) => item.path)).toEqual([
      'tuning.defaultBeats.receive.holdMs',
      'tuning.defaultBeats.bogus',
    ]);
    expect(badBeats.tuning.defaultBeats).toEqual(DEFAULT_PERFORMANCE_TUNING.defaultBeats);
    expect(badBeats.tuning.defaultBeats.receive).toEqual(DEFAULT_BEATS.receive);
  });

  it('honors custom defaults through options.defaults', () => {
    const defaults = {
      templates: [TPL],
      pool: { candidates: [CAND] },
      tuning: { maxSegmentDurationMs: 1111, mood: { step: 0.25 } } as unknown as Partial<PerformanceTuning>,
    };
    const loaded = loadPerformanceConfig({}, { defaults });
    expect(loaded.errors).toEqual([]);
    expect(loaded.usedDefaults).toEqual({ pool: true, templates: true, tuning: true });
    expect(loaded.templates).toEqual([TPL]);
    expect(loaded.pool.candidates).toEqual([CAND]);
    expect(loaded.tuning.maxSegmentDurationMs).toBe(1111);
    expect(loaded.tuning.mood.step).toBe(0.25);

    const overridden = loadPerformanceConfig({ tuning: { progressIntervalMs: 2222 } }, { defaults });
    expect(overridden.tuning.maxSegmentDurationMs).toBe(1111);
    expect(overridden.tuning.progressIntervalMs).toBe(2222);
    expect(overridden.tuning.mood.step).toBe(0.25);
    expect(overridden.usedDefaults.tuning).toBe(false);
  });

  it('never throws for hostile or non-object inputs', () => {
    const hostilePool: Record<string, unknown> = {};
    Object.defineProperty(hostilePool, 'candidates', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    const loaded = loadPerformanceConfig({ pool: hostilePool, templates: 'x', tuning: 5 });
    expect(loaded.errors.map((item) => item.path)).toEqual(['templates', 'pool', 'tuning']);
    expect(loaded.usedDefaults).toEqual({ pool: true, templates: true, tuning: true });
    expect(loaded.pool.candidates).toHaveLength(DEFAULT_PERFORMANCE_POOL.candidates.length);

    for (const weird of [null, 'nope', 42, [1, 2]]) {
      const result = loadPerformanceConfig(weird as never, null as never);
      expect(result.errors).toEqual([]);
      expect(result.usedDefaults).toEqual({ pool: true, templates: true, tuning: true });
      expect(result.templates).toHaveLength(DEFAULT_LINE_TEMPLATES.length);
    }

    const tuningWithHostileGetter = Object.defineProperty({}, 'mood', {
      enumerable: true,
      get() {
        throw new Error('mood boom');
      },
    });
    const result = loadPerformanceConfig({ tuning: tuningWithHostileGetter });
    expect(result.errors.map((item) => item.path)).toEqual(['tuning']);
    expect(result.errors[0]?.message).toContain('mood boom');
    expect(result.usedDefaults.tuning).toBe(true);
    expect(result.tuning.mood).toEqual(DEFAULT_PERFORMANCE_TUNING.mood);
  });
});
