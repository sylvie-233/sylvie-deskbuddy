import { describe, expect, it } from 'vitest';
import type {
  AssetMappingConfig,
  LineTemplate,
  PerformanceCandidate,
  PerformanceTuningOverride,
} from '@deskbuddy/types';
import {
  DEFAULT_ASSET_FALLBACK_CHAIN,
  DEFAULT_FALLBACK_LINE,
} from '../src/lib/constants';
import {
  PERFORMANCE_EVENT_PRIORITY,
  compareLevelOpenness,
  mulberry32,
  performancePriority,
  resolveAssetKey,
  simulatePerformance,
  simulateSequence,
  type SimulationInput,
} from '../src/lib/simulation';
import { setMappingEntry, updateCandidate, updateTuningOverride, type EditorProject } from '../src/lib/project';
import {
  createValidProject,
  makeCandidate,
  makeTemplate,
  withCandidates,
  withTemplates,
} from './helpers';

function projectWith(
  candidates: PerformanceCandidate[],
  templates?: LineTemplate[],
  tuning?: PerformanceTuningOverride,
): EditorProject {
  let project = withCandidates(createValidProject(), candidates);
  if (templates) project = withTemplates(project, templates);
  if (tuning) project = updateTuningOverride(project, tuning);
  return project;
}

function baseInput(overrides: Partial<SimulationInput> = {}): SimulationInput {
  return { event: 'success', mood: 'neutral', level: 'stranger', seed: 1, ...overrides };
}

function emptyMapping(): AssetMappingConfig {
  return {
    actions: {},
    emotions: {},
    effects: {},
    fallbackChain: [...DEFAULT_ASSET_FALLBACK_CHAIN],
  };
}

function candidateById(
  result: ReturnType<typeof simulatePerformance>,
  id: string,
): ReturnType<typeof simulatePerformance>['candidates'][number] | undefined {
  return result.candidates.find((item) => item.candidate.id === id);
}

describe('simulation 优先级与 PRNG', () => {
  it('performancePriority 直接对齐 core PERFORMANCE_EVENT_PRIORITY 的真实数值', () => {
    expect(PERFORMANCE_EVENT_PRIORITY).toEqual({
      idle: 0,
      receive: 60,
      thinking: 50,
      search: 55,
      speaking: 58,
      success: 75,
      error: 100,
      waiting: 90,
    });
    for (const [event, value] of Object.entries(PERFORMANCE_EVENT_PRIORITY)) {
      expect(performancePriority(event as keyof typeof PERFORMANCE_EVENT_PRIORITY)).toBe(value);
    }
    expect(performancePriority('error')).toBeGreaterThan(performancePriority('waiting'));
    expect(performancePriority('waiting')).toBeGreaterThan(performancePriority('success'));
    expect(performancePriority('success')).toBeGreaterThan(performancePriority('receive'));
    expect(performancePriority('receive')).toBeGreaterThan(performancePriority('speaking'));
    expect(performancePriority('speaking')).toBeGreaterThan(performancePriority('search'));
    expect(performancePriority('search')).toBeGreaterThan(performancePriority('thinking'));
    expect(performancePriority('thinking')).toBeGreaterThan(performancePriority('idle'));
  });

  it('mulberry32 相同 seed 产生相同序列且落在 [0,1)', () => {
    const a = mulberry32(12345);
    const b = mulberry32(12345);
    const first = Array.from({ length: 8 }, () => a());
    const second = Array.from({ length: 8 }, () => b());
    expect(first).toEqual(second);
    for (const value of first) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
    expect(mulberry32(1)()).not.toBe(mulberry32(2)());
    expect(Number.isFinite(mulberry32(Number.NaN)())).toBe(true);
  });
});

describe('simulation 候选筛选、素材可用性与排除原因', () => {
  function filterProject(): EditorProject {
    return projectWith(
      [
        makeCandidate('c_any', { minLevel: 'stranger', weight: 3 }),
        makeCandidate('c_happy_familiar', {
          action: 'wave',
          minLevel: 'familiar',
          moods: ['happy'],
          weight: 5,
        }),
        makeCandidate('c_sad_close', {
          action: 'nod',
          minLevel: 'close',
          moods: ['happy', 'sad'],
          weight: 2,
        }),
        makeCandidate('c_error', { event: 'error', action: 'point', weight: 1 }),
      ],
      undefined,
      { candidateCooldownWindow: 3 },
    );
  }

  it('按事件过滤；等级不足优先记为 level，其次 mood；不达标候选有效权重为 0', () => {
    const project = filterProject();
    const result = simulatePerformance(
      project,
      baseInput({ event: 'success', mood: 'happy', level: 'stranger', seed: 7 }),
    );
    expect(result.candidates.map((item) => item.candidate.id)).toEqual([
      'c_any',
      'c_happy_familiar',
      'c_sad_close',
    ]);
    const byId = new Map(result.candidates.map((item) => [item.candidate.id, item]));
    expect(byId.get('c_any')).toMatchObject({
      eligible: true,
      weight: 3,
      effectiveWeight: 3,
      inCooldown: false,
      assetAvailable: true,
    });
    expect('excludedReason' in (byId.get('c_any') ?? {})).toBe(false);
    expect(byId.get('c_happy_familiar')).toMatchObject({
      eligible: false,
      excludedReason: 'level',
      weight: 5,
      effectiveWeight: 0,
      assetAvailable: true,
    });
    expect(byId.get('c_sad_close')).toMatchObject({
      eligible: false,
      excludedReason: 'level',
      effectiveWeight: 0,
    });
    expect(result.picked?.id).toBe('c_any');
    expect(result.priority).toBe(75);

    const familiarCalm = simulatePerformance(
      project,
      baseInput({ event: 'success', mood: 'calm', level: 'familiar', seed: 7 }),
    );
    const familiarById = new Map(familiarCalm.candidates.map((item) => [item.candidate.id, item]));
    expect(familiarById.get('c_any')).toMatchObject({ eligible: true });
    expect(familiarById.get('c_happy_familiar')).toMatchObject({
      eligible: false,
      excludedReason: 'mood',
      effectiveWeight: 0,
    });
    expect(familiarById.get('c_sad_close')).toMatchObject({
      eligible: false,
      excludedReason: 'level',
      effectiveWeight: 0,
    });
    expect(familiarCalm.picked?.id).toBe('c_any');

    const errorResult = simulatePerformance(
      project,
      baseInput({ event: 'error', mood: 'neutral', level: 'stranger', seed: 7 }),
    );
    expect(errorResult.candidates.map((item) => item.candidate.id)).toEqual(['c_error']);
    expect(errorResult.picked?.id).toBe('c_error');
    expect(errorResult.priority).toBe(100);
    expect(errorResult.interruptible).toBe(true);
  });

  it('等级与心情均满足时全部候选可抽取', () => {
    const project = filterProject();
    const result = simulatePerformance(
      project,
      baseInput({ event: 'success', mood: 'happy', level: 'close', seed: 1 }),
    );
    expect(result.candidates.every((item) => item.eligible)).toBe(true);
    expect(result.candidates.map((item) => item.effectiveWeight)).toEqual([3, 5, 2]);
  });

  it('动作/情绪素材无法解析的候选会被 core 过滤，记为 excludedReason=asset', () => {
    const project = createValidProject();
    const empty = emptyMapping();
    const mixed: EditorProject = {
      ...project,
      assetMapping: empty,
      candidates: [
        makeCandidate('c_missing', { action: 'wave', emotion: 'happy', lineTemplateId: '' }),
        makeCandidate('c_ok', {
          action: 'idle',
          emotion: 'neutral',
          effects: [],
          lineTemplateId: 'line_success',
        }),
      ],
    };
    // 所有映射为空：两个候选的动作/情绪都不可解析 → 全部跳过 → 回退脚本
    const allMissing = simulatePerformance(mixed, baseInput({ seed: 2 }));
    expect(allMissing.candidates.map((item) => item.excludedReason)).toEqual(['asset', 'asset']);
    expect(allMissing.fallbackScript).toBe(true);
    expect(allMissing.fallbackReason).toBe('asset_missing');
    expect(allMissing.picked?.id).toBe('fallback-success');
    expect(allMissing.notes.some((note) => note.includes('候选「c_missing」被跳过'))).toBe(true);
    expect(allMissing.notes.some((note) => note.includes('候选「c_ok」被跳过'))).toBe(true);

    // 仅补齐 c_ok 的动作/情绪映射：c_missing 被过滤，c_ok 正常抽中
    const partial: EditorProject = {
      ...mixed,
      assetMapping: {
        actions: { idle: 'idle' },
        emotions: { neutral: 'neutral' },
        effects: {},
        fallbackChain: [...DEFAULT_ASSET_FALLBACK_CHAIN],
      },
    };
    const chooseOk = simulatePerformance(partial, baseInput({ seed: 2 }));
    const missingRow = candidateById(chooseOk, 'c_missing');
    const okRow = candidateById(chooseOk, 'c_ok');
    expect(missingRow).toMatchObject({
      eligible: false,
      excludedReason: 'asset',
      assetAvailable: false,
      effectiveWeight: 0,
    });
    expect(missingRow?.actionKey).toBe('idle'); // action wave 可回退 idle，但 emotion happy 不可解析
    expect(missingRow?.emotionKey).toBeUndefined();
    expect(okRow).toMatchObject({ eligible: true, assetAvailable: true, effectiveWeight: 1 });
    expect(chooseOk.picked?.id).toBe('c_ok');
    expect(chooseOk.fallbackUsed).toBe(false);
    expect(chooseOk.fallbackReason).toBeUndefined();
    expect(chooseOk.notes.some((note) => note.includes('候选「c_missing」被跳过'))).toBe(true);
  });
});

describe('simulation 动态自定义动作', () => {
  it('自定义动作候选可被演出导演接受并解析动作资源', () => {
    let project = withCandidates(createValidProject(), [
      makeCandidate('cand_look', {
        event: 'success',
        action: 'look_around',
        emotion: 'neutral',
        effects: [],
      }),
    ]);
    project = setMappingEntry(project, 'actions', 'look_around', 'look_around_res');
    const result = simulatePerformance(project, baseInput({ seed: 3 }));
    expect(result.fallbackScript).toBe(false);
    expect(result.picked?.id).toBe('cand_look');
    expect(result.script?.action).toBe('look_around');
    expect(result.script?.actionKey).toBe('look_around');
  });
});

describe('simulation 整段回退脚本（core fallback）', () => {
  it('没有门槛内候选时生成 fallback-<event> 脚本，而不是返回空结果', () => {
    const project = projectWith([makeCandidate('only_close', { minLevel: 'close', moods: ['sad'] })]);
    const success = simulatePerformance(
      project,
      baseInput({ event: 'success', mood: 'happy', level: 'stranger', seed: 3 }),
    );
    expect(success.candidates[0]).toMatchObject({
      eligible: false,
      excludedReason: 'level',
      effectiveWeight: 0,
    });
    expect(success.fallbackScript).toBe(true);
    expect(success.fallbackUsed).toBe(true);
    expect(success.fallbackReason).toBe('no_candidate');
    expect(success.picked?.id).toBe('fallback-success');
    expect(success.picked).toMatchObject({
      event: 'success',
      action: 'idle',
      emotion: 'neutral',
      effects: [],
      weight: 0,
      cooldownKey: '',
      interruptible: true,
    });
    expect(success.script).toMatchObject({
      event: 'success',
      candidateId: 'fallback-success',
      action: 'idle',
      emotion: 'neutral',
      actionKey: 'idle',
      emotionKey: 'neutral',
      effectKeys: [],
      effects: [],
      durationMs: 1000,
      interruptible: true,
      fallback: true,
    });
    expect(success.script?.beat).toEqual({
      lineDelayMs: 0,
      actionStartMs: 160,
      effectStartMs: 0,
      holdMs: 1500,
    });
    expect(success.lineTemplate).toBeUndefined();
    expect(success.lineMissing).toBe(true);
    expect(success.lineText).toBe(DEFAULT_FALLBACK_LINE);
    expect(success.lineRendered).toBe(DEFAULT_FALLBACK_LINE);
    expect(success.durationMs).toBe(1000);
    expect(success.priority).toBe(75);
    expect(success.interruptible).toBe(true);
    expect(success.assetFallbackUsed).toBe(false);
    expect(success.segments.map((segment) => segment.key)).toEqual(['line', 'action', 'hold']);
    expect(success.segments.find((segment) => segment.key === 'hold')).toMatchObject({
      startMs: 0,
      endMs: 1000,
      detail: '收尾停留 1500ms',
    });
    expect(success.notes.some((note) => note.includes('fallback-success'))).toBe(true);
    expect(success.notes.some((note) => note.includes('fallbackLine'))).toBe(true);

    // error / waiting / idle 均走同一回退脚本，可打断性不因事件被强制锁定
    const error = simulatePerformance(
      projectWith([]),
      baseInput({ event: 'error', mood: 'neutral', level: 'stranger', seed: 3 }),
    );
    expect(error.fallbackScript).toBe(true);
    expect(error.fallbackReason).toBe('no_candidate');
    expect(error.picked?.id).toBe('fallback-error');
    expect(error.priority).toBe(100);
    expect(error.interruptible).toBe(true);
    expect(error.durationMs).toBe(1000);

    const waiting = simulatePerformance(
      projectWith([]),
      baseInput({ event: 'waiting', mood: 'neutral', level: 'stranger', seed: 3 }),
    );
    expect(waiting.picked?.id).toBe('fallback-waiting');
    expect(waiting.priority).toBe(90);
    expect(waiting.interruptible).toBe(true);

    const idle = simulatePerformance(
      projectWith([]),
      baseInput({ event: 'idle', mood: 'neutral', level: 'stranger', seed: 3 }),
    );
    expect(idle.picked?.id).toBe('fallback-idle');
    expect(idle.priority).toBe(0);
    expect(idle.interruptible).toBe(true);
    expect(idle.durationMs).toBe(1000);
  });

  it('回退脚本时长受单段上限约束；显式 interruptible=false 可锁定回退脚本', () => {
    const project = projectWith([]);
    const result = simulatePerformance(project, {
      ...baseInput({ event: 'error', seed: 3 }),
      maxSegmentMs: 500,
      interruptible: false,
    });
    expect(result.fallbackScript).toBe(true);
    expect(result.durationMs).toBe(500);
    expect(result.script?.fallback).toBe(true);
    expect(result.interruptible).toBe(false);
    expect(result.script?.interruptible).toBe(false);
    expect(result.notes.some((note) => note.includes('时长 500ms'))).toBe(true);
    // error 默认节拍 lineDelayMs=100，回退脚本沿用事件节拍；线段几何仍裁剪到总时长
    expect(result.segments.find((segment) => segment.key === 'line')).toMatchObject({
      startMs: 100,
      endMs: 500,
    });
  });
});

describe('simulation 加权随机与 cooldownKey 冷却（审计 A）', () => {
  it('加权随机结果与 mulberry32(seed) 对权重区间的落点一致，可复现', () => {
    const project = projectWith([
      makeCandidate('a', { weight: 1, effects: [] }),
      makeCandidate('b', { weight: 3, effects: [], action: 'wave' }),
    ]);
    const seen = new Set<string>();
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 42, 99]) {
      const result = simulatePerformance(project, baseInput({ seed }));
      const r = mulberry32(seed)();
      const expected = r * 4 < 1 ? 'a' : 'b';
      expect(result.picked?.id).toBe(expected);
      expect(simulatePerformance(project, baseInput({ seed })).picked?.id).toBe(expected);
      seen.add(expected);
    }
    expect(seen).toEqual(new Set(['a', 'b']));
    const zeroProject = projectWith([
      makeCandidate('zero', { weight: 0, effects: [] }),
      makeCandidate('positive', { weight: 5, effects: [], action: 'wave' }),
    ]);
    for (const seed of [1, 2, 3, 4, 5]) {
      expect(simulatePerformance(zeroProject, baseInput({ seed })).picked?.id).toBe('positive');
    }
  });

  it('所有可抽取候选有效权重为 0 时改为等概率兜底并给出提示', () => {
    const project = projectWith([
      makeCandidate('a', { weight: 0, effects: [] }),
      makeCandidate('b', { weight: 0, effects: [], action: 'wave' }),
    ]);
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const result = simulatePerformance(project, baseInput({ seed }));
      const r = mulberry32(seed)();
      expect(result.picked?.id).toBe(r < 0.5 ? 'a' : 'b');
      expect(result.notes.some((note) => note.includes('权重为 0') && note.includes('等概率'))).toBe(true);
    }
  });

  it('冷却按 cooldownKey 生效：相同键共享冷却，非候选 ID；空 cooldownKey 不冷却', () => {
    const project = projectWith([
      makeCandidate('a', { weight: 10, cooldownKey: 'k1', effects: [] }),
      makeCandidate('b', { weight: 10, cooldownKey: 'k1', action: 'wave' }),
      makeCandidate('c', { weight: 10, cooldownKey: 'k2', action: 'wave' }),
      makeCandidate('d', { weight: 10, cooldownKey: '', action: 'wave' }),
    ]);
    // 默认窗口 3：最近 3 条记录均为 a（cooldownKey=k1）→ a/b 都冷却，c/d 不冷却
    const cooled = simulatePerformance(
      project,
      baseInput({ seed: 8, recentCandidateIds: ['a', 'a', 'a'] }),
    );
    expect(candidateById(cooled, 'a')).toMatchObject({
      inCooldown: true,
      cooldownKey: 'k1',
      weight: 10,
      effectiveWeight: 3,
    });
    expect(candidateById(cooled, 'b')).toMatchObject({
      inCooldown: true,
      cooldownKey: 'k1',
      effectiveWeight: 3,
    });
    expect(candidateById(cooled, 'c')).toMatchObject({
      inCooldown: false,
      cooldownKey: 'k2',
      effectiveWeight: 10,
    });
    expect(candidateById(cooled, 'd')).toMatchObject({
      inCooldown: false,
      cooldownKey: '',
      effectiveWeight: 10,
    });
    // rng 落在总权重 3+3+10+10 = 26 区间；仅验证与 core 加权一致（首抽为 a 或 b）
    const r = mulberry32(8)() * 26;
    expect(cooled.picked?.id).toBe(r < 3 ? 'a' : r < 6 ? 'b' : r < 16 ? 'c' : 'd');

    // 未知候选 ID 也可以作为 cooldownKey 记录（与 core 历史记录一致），不会误伤无关候选
    const unknownRecent = simulatePerformance(
      project,
      baseInput({ seed: 8, recentCandidateIds: ['a', 'unknown', 'other'] }),
    );
    expect(candidateById(unknownRecent, 'a')).toMatchObject({ inCooldown: true, effectiveWeight: 3 });
    expect(candidateById(unknownRecent, 'b')).toMatchObject({ inCooldown: true, effectiveWeight: 3 });
    expect(candidateById(unknownRecent, 'c')).toMatchObject({ inCooldown: false, effectiveWeight: 10 });

    // 空 cooldownKey 即使出现在近期历史中也不会被冷却
    const emptyKeyRecent = simulatePerformance(
      project,
      baseInput({ seed: 8, recentCandidateIds: ['d', 'd', 'd'] }),
    );
    expect(candidateById(emptyKeyRecent, 'd')).toMatchObject({ inCooldown: false, effectiveWeight: 10 });
    expect(candidateById(emptyKeyRecent, 'a')).toMatchObject({ inCooldown: false, effectiveWeight: 10 });

    // 窗口外记录过期
    const expired = simulatePerformance(
      project,
      baseInput({ seed: 8, recentCandidateIds: ['a', 'x', 'y', 'z'] }),
    );
    expect(candidateById(expired, 'a')).toMatchObject({ inCooldown: false, effectiveWeight: 10 });
    expect(candidateById(expired, 'b')).toMatchObject({ inCooldown: false, effectiveWeight: 10 });

    // 自定义窗口与系数
    const tuned = updateTuningOverride(project, {
      candidateCooldownWindow: 2,
      cooldownWeightFactor: 0.5,
    });
    const tunedResult = simulatePerformance(
      tuned,
      baseInput({ seed: 8, recentCandidateIds: ['a', 'x', 'c'] }),
    );
    expect(candidateById(tunedResult, 'a')).toMatchObject({ inCooldown: false, effectiveWeight: 10 });
    expect(candidateById(tunedResult, 'b')).toMatchObject({ inCooldown: false, effectiveWeight: 10 });
    expect(candidateById(tunedResult, 'c')).toMatchObject({ inCooldown: true, effectiveWeight: 5 });

    // 窗口为 0 时任何历史都不降权
    const noWindow = updateTuningOverride(project, { candidateCooldownWindow: 0 });
    const noWindowResult = simulatePerformance(
      noWindow,
      baseInput({ seed: 8, recentCandidateIds: ['a', 'b', 'c', 'd'] }),
    );
    expect(
      noWindowResult.candidates.every((item) => !item.inCooldown && item.effectiveWeight === 10),
    ).toBe(true);
  });

  it('连续试跑自动累积 cooldownKey 历史：同键候选一起降权', () => {
    const project = projectWith(
      [
        makeCandidate('a', { weight: 10, cooldownKey: 'shared', effects: [] }),
        makeCandidate('b', { weight: 10, cooldownKey: 'shared', action: 'wave' }),
        makeCandidate('c', { weight: 10, cooldownKey: 'other', action: 'wave' }),
      ],
      undefined,
      { candidateCooldownWindow: 1, cooldownWeightFactor: 0.3 },
    );
    const results = simulateSequence(project, [
      baseInput({ seed: 1 }),
      baseInput({ seed: 1 }),
    ]);
    // 第一步三个候选都未冷却；第二步最近 1 条记录的 cooldownKey 为第一步抽中者所用的键
    const firstPickedKey =
      results[0]?.picked?.cooldownKey === 'other' ? 'other' : 'shared';
    for (const row of results[1]?.candidates ?? []) {
      if (row.cooldownKey === firstPickedKey) {
        expect(row.inCooldown).toBe(true);
        expect(row.effectiveWeight).toBe(3);
      } else {
        expect(row.inCooldown).toBe(false);
        expect(row.effectiveWeight).toBe(10);
      }
    }
  });
});

describe('simulation 台词模板门槛、事件校验与防重（审计 E / G / J）', () => {
  function templateProject(
    templates: LineTemplate[],
    candidateOverrides: Partial<PerformanceCandidate> = {},
  ): EditorProject {
    const candidate = makeCandidate('c_success', {
      effects: [],
      lineTemplateId: '',
      ...candidateOverrides,
    });
    return projectWith([candidate], templates);
  }

  it('显式绑定模板有效时优先使用并渲染固定试跑变量', () => {
    const project = createValidProject();
    const result = simulatePerformance(project, baseInput());
    expect(result.picked?.id).toBe('cand_success');
    expect(result.fallbackUsed).toBe(false);
    expect(result.fallbackScript).toBe(false);
    expect(result.fallbackReason).toBeUndefined();
    expect(result.lineMissing).toBeUndefined();
    expect(result.lineTemplate?.id).toBe('line_success');
    const expectedText = 'Sylvie 已完成：示例文档.pdf，共 3 项。';
    expect(result.lineText).toBe(expectedText);
    expect(result.lineRendered).toBe(expectedText);
    expect(result.script).toMatchObject({
      event: 'success',
      candidateId: 'cand_success',
      lineText: expectedText,
      lineTemplateId: 'line_success',
      interruptible: true,
      fallback: false,
    });
    expect(result.notes).toEqual([]);
  });

  it('台词变量支持数字与字符串转换，未知占位符由 core 替换为空串', () => {
    const project = templateProject(
      [
        makeTemplate('t_vars', {
          eventType: 'success',
          mood: 'neutral',
          text: '{name}/{count}/{fileName}/{missing}',
        }),
      ],
      { lineTemplateId: 't_vars' },
    );
    const result = simulatePerformance(
      project,
      baseInput({ vars: { name: 'Bot', count: 7, fileName: 'doc.md', extra: 'ignored' } }),
    );
    expect(result.lineText).toBe('Bot/7/doc.md/');
    expect(result.lineTemplate?.id).toBe('t_vars');

    const defaultProject = templateProject(
      [makeTemplate('t_fb', { text: '{name} 好了 {unknown}' })],
      { lineTemplateId: 't_fb' },
    );
    const rendered = simulatePerformance(defaultProject, baseInput());
    expect(rendered.lineText).toBe('Sylvie 好了 ');
  });

  it('显式模板不存在时回退到按事件/心情/阶段匹配并写明 notes', () => {
    const project = templateProject(
      [
        makeTemplate('t_neutral', { mood: 'neutral', text: 'neutral 模板' }),
        makeTemplate('t_happy', { mood: 'happy', text: 'happy 模板' }),
      ],
      { lineTemplateId: 'missing_template' },
    );
    const result = simulatePerformance(project, baseInput({ mood: 'calm' }));
    expect(result.lineTemplate?.id).toBe('t_neutral');
    expect(result.lineText).toBe('neutral 模板');
    expect(result.fallbackUsed).toBe(false);
    expect(result.lineMissing).toBeUndefined();
    expect(
      result.notes.some((note) => note.includes('绑定台词模板「missing_template」不存在')),
    ).toBe(true);
    expect(result.notes.some((note) => note.includes('未找到心情「calm」'))).toBe(true);
  });

  it('显式模板 eventType 不匹配时被忽略；没有可用模板则走 fallbackLine', () => {
    const project = templateProject(
      [makeTemplate('t_error', { eventType: 'error', mood: 'neutral', text: '出错了：{reason}' })],
      { lineTemplateId: 't_error' },
    );
    const result = simulatePerformance(project, baseInput({ event: 'success', mood: 'neutral' }));
    expect(result.lineTemplate).toBeUndefined();
    expect(result.lineMissing).toBe(true);
    expect(result.lineText).toBe(DEFAULT_FALLBACK_LINE);
    expect(result.fallbackUsed).toBe(true);
    expect(result.fallbackReason).toBe('no_line');
    expect(result.script?.fallback).toBe(true);
    expect(result.fallbackScript).toBe(false);
    expect(
      result.notes.some(
        (note) =>
          note.includes('绑定台词模板「t_error」的事件为「error」') &&
          note.includes('与当前事件「success」不一致'),
      ),
    ).toBe(true);

    // 事件匹配的同事件模板存在时，忽略不匹配的显式模板后正常回退到它
    const withSuccess = templateProject(
      [
        makeTemplate('t_error', { eventType: 'error', mood: 'neutral', text: '出错了：{reason}' }),
        makeTemplate('t_success', { eventType: 'success', mood: 'neutral', text: '成功：{name}' }),
      ],
      { lineTemplateId: 't_error' },
    );
    const fallbackToSuccess = simulatePerformance(
      withSuccess,
      baseInput({ event: 'success', mood: 'neutral' }),
    );
    expect(fallbackToSuccess.lineTemplate?.id).toBe('t_success');
    expect(fallbackToSuccess.lineText).toBe('成功：Sylvie');
    expect(fallbackToSuccess.fallbackUsed).toBe(false);
    expect(
      fallbackToSuccess.notes.some((note) => note.includes('绑定台词模板「t_error」的事件为「error」')),
    ).toBe(true);
  });

  it('显式模板 minLevel 高于当前阶段时被忽略；低于门槛的模板不参与抽取', () => {
    const project = templateProject(
      [
        makeTemplate('t_close', { minLevel: 'close', mood: 'neutral', text: 'close 专属' }),
        makeTemplate('t_open', { minLevel: 'stranger', mood: 'neutral', text: 'open 可用' }),
      ],
      { lineTemplateId: 't_close' },
    );
    const result = simulatePerformance(project, baseInput({ level: 'stranger' }));
    expect(result.lineTemplate?.id).toBe('t_open');
    expect(result.lineText).toBe('open 可用');
    expect(result.fallbackUsed).toBe(false);
    expect(
      result.notes.some(
        (note) =>
          note.includes('绑定台词模板「t_close」的阶段门槛为「close」') &&
          note.includes('高于当前阶段「stranger」'),
      ),
    ).toBe(true);

    const onlyClose = templateProject(
      [makeTemplate('t_close', { minLevel: 'close', mood: 'neutral', text: 'close 专属' })],
      { lineTemplateId: 't_close' },
    );
    const noEligible = simulatePerformance(onlyClose, baseInput({ level: 'familiar' }));
    expect(noEligible.lineTemplate).toBeUndefined();
    expect(noEligible.fallbackUsed).toBe(true);
    expect(noEligible.fallbackReason).toBe('no_line');
    expect(noEligible.lineText).toBe(DEFAULT_FALLBACK_LINE);
    expect(noEligible.notes.some((note) => note.includes('t_close'))).toBe(true);

    // 阶段达标后显式模板生效
    const closeResult = simulatePerformance(project, baseInput({ level: 'close' }));
    expect(closeResult.lineTemplate?.id).toBe('t_close');
    expect(closeResult.lineText).toBe('close 专属');
  });

  it('显式模板不校验 mood（与 core LineBank 一致）；非显式按 心情→neutral→任意心情 三级回退', () => {
    const explicitMood = templateProject(
      [makeTemplate('t_happy', { mood: 'happy', text: '开心模板' })],
      { lineTemplateId: 't_happy' },
    );
    const explicitResult = simulatePerformance(explicitMood, baseInput({ mood: 'neutral' }));
    expect(explicitResult.lineTemplate?.id).toBe('t_happy');
    expect(explicitResult.lineText).toBe('开心模板');
    expect(explicitResult.fallbackUsed).toBe(false);

    const staged = templateProject([
      makeTemplate('t_happy', { mood: 'happy', text: 'happy 模板' }),
      makeTemplate('t_neutral', { mood: 'neutral', text: 'neutral 模板' }),
      makeTemplate('t_sad', { mood: 'sad', text: 'sad 模板' }),
    ]);
    const calm = simulatePerformance(staged, baseInput({ mood: 'calm' }));
    expect(calm.lineTemplate?.id).toBe('t_neutral');
    expect(calm.notes.some((note) => note.includes('回退到 neutral 模板'))).toBe(true);

    const arbitraryOnly = templateProject([
      makeTemplate('t_happy', { mood: 'happy', text: 'happy 模板' }),
      makeTemplate('t_sad', { mood: 'sad', text: 'sad 模板' }),
    ]);
    const excited = simulatePerformance(arbitraryOnly, baseInput({ mood: 'excited', seed: 3 }));
    expect(['t_happy', 't_sad']).toContain(excited.lineTemplate?.id);
    expect(
      excited.notes.some((note) => note.includes('回退到事件「success」的任意心情模板')),
    ).toBe(true);
  });

  it('同一回退层级内优先当前阶段可达的最高 minLevel 档位', () => {
    const project = templateProject([
      makeTemplate('t_low', { minLevel: 'stranger', mood: 'neutral', text: 'low' }),
      makeTemplate('t_high', { minLevel: 'trusted', mood: 'neutral', text: 'high' }),
      makeTemplate('t_close', { minLevel: 'close', mood: 'neutral', text: 'close' }),
    ]);
    expect(simulatePerformance(project, baseInput({ level: 'stranger' })).lineTemplate?.id).toBe('t_low');
    expect(simulatePerformance(project, baseInput({ level: 'trusted' })).lineTemplate?.id).toBe('t_high');
    expect(simulatePerformance(project, baseInput({ level: 'close' })).lineTemplate?.id).toBe('t_close');
  });

  it('连续试跑中线池同档 fresh-first：不会连续两次选中同一模板', () => {
    const project = templateProject([
      makeTemplate('t1', { minLevel: 'stranger', mood: 'neutral', text: '一号模板' }),
      makeTemplate('t2', { minLevel: 'stranger', mood: 'neutral', text: '二号模板' }),
      makeTemplate('t3', { minLevel: 'stranger', mood: 'neutral', text: '三号模板' }),
    ]);
    const results = simulateSequence(project, [
      baseInput({ seed: 1 }),
      baseInput({ seed: 1 }),
      baseInput({ seed: 1 }),
    ]);
    const ids = results.map((result) => result.lineTemplate?.id);
    expect(ids.every((id) => id === 't1' || id === 't2' || id === 't3')).toBe(true);
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[1]).not.toBe(ids[2]);
    // 两次后三选一仍可重复第一步的模板，但不会与紧邻上一步相同
    expect(new Set(ids).size).toBeGreaterThanOrEqual(2);
  });

  it('无任何台词模板时走通用气泡回退：lineMissing / no_line / script.fallback', () => {
    const project = templateProject([]);
    const result = simulatePerformance(project, baseInput());
    expect(result.lineTemplate).toBeUndefined();
    expect(result.lineMissing).toBe(true);
    expect(result.lineText).toBe(DEFAULT_FALLBACK_LINE);
    expect(result.lineRendered).toBe(DEFAULT_FALLBACK_LINE);
    expect(result.fallbackUsed).toBe(true);
    expect(result.fallbackReason).toBe('no_line');
    expect(result.fallbackScript).toBe(false);
    expect(result.script?.fallback).toBe(true);
    expect(result.picked?.id).toBe('c_success');
    expect(result.notes.some((note) => note.includes('tuning.fallbackLine'))).toBe(true);

    const custom = updateTuningOverride(project, { fallbackLine: '自定义通用气泡：{name}' });
    const customResult = simulatePerformance(custom, baseInput());
    expect(customResult.lineText).toBe('自定义通用气泡：Sylvie');
  });
});

describe('simulation 素材回退链与全缺回退（审计 F）', () => {
  it('legacy resolveAssetKey 仍保持编辑器旧口径（供 performanceHelpers 使用）', () => {
    const mapping = emptyMapping();
    mapping.actions = {
      'action:happy:wave': 'wave_happy_res',
      'action:neutral:wave': 'wave_neutral_res',
      'action:idle': 'idle_base_res',
    };
    expect(resolveAssetKey('action', 'wave', 'happy', mapping)).toBe('action:happy:wave');
    expect(resolveAssetKey('action', 'wave', 'sad', mapping)).toBe('action:neutral:wave');

    const directAndBase = emptyMapping();
    directAndBase.actions = { wave: 'wave_direct_res', 'action:idle': 'idle_base_res' };
    expect(resolveAssetKey('action', 'wave', 'happy', directAndBase)).toBe('wave');

    const ordered = emptyMapping();
    ordered.actions = { 'action:neutral:wave': 'neutral_res', 'action:happy:wave': 'happy_res' };
    ordered.fallbackChain = ['{kind}:neutral:{name}', '{kind}:{mood}:{name}', '{kind}:idle'];
    expect(resolveAssetKey('action', 'wave', 'happy', ordered)).toBe('action:neutral:wave');

    const emptyChain = emptyMapping();
    emptyChain.actions = { 'action:neutral:wave': 'neutral_res' };
    emptyChain.fallbackChain = [];
    expect(resolveAssetKey('action', 'wave', 'happy', emptyChain)).toBe('action:neutral:wave');

    const valueMatch = emptyMapping();
    valueMatch.actions = { wave_variant: 'action:happy:wave' };
    expect(resolveAssetKey('action', 'wave', 'happy', valueMatch)).toBe('action:happy:wave');

    const noChain = {
      actions: { 'action:neutral:wave': 'neutral_res' },
      emotions: {},
      effects: {},
    } as unknown as AssetMappingConfig;
    expect(resolveAssetKey('action', 'wave', 'happy', noChain)).toBe('action:neutral:wave');
  });

  it('模拟按 core AssetFallback 链解析：心情键 → neutral → idle，特效未解析会被过滤', () => {
    const project = createValidProject();
    const mapping: AssetMappingConfig = {
      actions: {
        'action:happy:wave': 'wave_happy',
        'action:neutral:wave': 'wave_neutral',
        'action:idle': 'idle_anim',
      },
      emotions: {
        'emotion:happy:happy': 'happy_happy',
        'emotion:neutral:happy': 'happy_neutral',
        'emotion:idle': 'emotion_idle',
      },
      effects: { 'effect:neutral:sparkle': 'fx_neutral_sparkle' },
      fallbackChain: [...DEFAULT_ASSET_FALLBACK_CHAIN],
    };
    const project2: EditorProject = {
      ...project,
      assetMapping: mapping,
      candidates: [
        makeCandidate('c_wave', {
          action: 'wave',
          emotion: 'happy',
          effects: ['sparkle', 'missing_fx'],
          moods: ['happy'],
          lineTemplateId: 'line_success',
        }),
      ],
    };
    const result = simulatePerformance(project2, baseInput({ mood: 'happy', seed: 4 }));
    expect(result.picked?.id).toBe('c_wave');
    expect(result.fallbackUsed).toBe(false);
    expect(result.fallbackReason).toBeUndefined();
    expect(result.assetFallbackUsed).toBe(true);
    expect(result.script).toMatchObject({
      actionKey: 'action:happy:wave',
      emotionKey: 'emotion:happy:happy',
      effectKeys: ['effect:neutral:sparkle'],
    });
    expect(result.script?.effects).toEqual(['sparkle', 'missing_fx']);
    const row = candidateById(result, 'c_wave');
    expect(row).toMatchObject({
      eligible: true,
      assetAvailable: true,
      actionKey: 'action:happy:wave',
      emotionKey: 'emotion:happy:happy',
      effectKeys: ['effect:neutral:sparkle'],
      droppedEffects: ['missing_fx'],
    });
    const effectSparkle = result.assets.find((item) => item.kind === 'effect' && item.name === 'sparkle');
    expect(effectSparkle).toMatchObject({
      resolvedKey: 'effect:neutral:sparkle',
      directMapped: false,
      usedFallback: true,
      resolved: true,
    });
    const effectMissing = result.assets.find((item) => item.kind === 'effect' && item.name === 'missing_fx');
    expect(effectMissing).toMatchObject({ resolved: false, usedFallback: true });
    expect(result.notes.some((note) => note.includes('特效「missing_fx」无法解析'))).toBe(true);
    expect(
      result.notes.some(
        (note) => note.includes('特效「sparkle」') && note.includes('effect:neutral:sparkle'),
      ),
    ).toBe(true);
    // 素材回退不改变 core script.fallback 语义（审计 J）
    expect(result.script?.fallback).toBe(false);
  });

  it('编辑器直接键映射（idle / neutral / sparkle）经兼容链命中且不触发回退提示', () => {
    const project = createValidProject();
    const result = simulatePerformance(project, baseInput());
    expect(result.assetFallbackUsed).toBe(false);
    expect(result.script).toMatchObject({ actionKey: 'idle', emotionKey: 'neutral' });
    const action = result.assets.find((item) => item.kind === 'action');
    expect(action).toMatchObject({ resolvedKey: 'idle', directMapped: true, usedFallback: false });
    expect(result.notes).toEqual([]);
  });

  it('action 仅映射 action:idle 时按回退链解析；仅特效回退不触发整段回退', () => {
    const project = createValidProject();
    const mapping: AssetMappingConfig = {
      actions: { 'action:idle': 'idle_base_res' },
      emotions: { neutral: 'neutral_direct' },
      effects: { sparkle: 'sparkle_direct' },
      fallbackChain: [...DEFAULT_ASSET_FALLBACK_CHAIN],
    };
    const project2: EditorProject = {
      ...project,
      assetMapping: mapping,
      candidates: [
        makeCandidate('c_wave', {
          action: 'wave',
          emotion: 'neutral',
          effects: ['sparkle'],
          lineTemplateId: 'line_success',
        }),
      ],
    };
    const result = simulatePerformance(project2, baseInput({ mood: 'happy' }));
    expect(result.picked?.id).toBe('c_wave');
    expect(result.fallbackUsed).toBe(false);
    expect(result.fallbackScript).toBe(false);
    expect(result.fallbackReason).toBeUndefined();
    expect(result.assetFallbackUsed).toBe(true);
    expect(result.script?.actionKey).toBe('action:idle');
    expect(result.script?.emotionKey).toBe('neutral');
    expect(result.script?.effectKeys).toEqual(['sparkle']);
    expect(result.notes.some((note) => note.includes('动作「wave」') && note.includes('action:idle'))).toBe(true);
  });

  it('动作/情绪全缺时整段回退为 fallback 脚本（fallbackReason=asset_missing），优先于 no_line', () => {
    const project = createValidProject();
    const mapping = emptyMapping();
    mapping.actions = { 'action:neutral:wave': 'wave_neutral_fallback' };
    const project2: EditorProject = {
      ...project,
      assetMapping: mapping,
      lineTemplates: [],
      candidates: [
        makeCandidate('c_asset', {
          action: 'wave',
          emotion: 'happy',
          effects: ['sparkle', 'heart'],
          lineTemplateId: '',
        }),
      ],
    };
    const result = simulatePerformance(project2, baseInput({ mood: 'sad', level: 'stranger' }));
    expect(result.fallbackScript).toBe(true);
    expect(result.fallbackUsed).toBe(true);
    expect(result.fallbackReason).toBe('asset_missing');
    expect(result.picked?.id).toBe('fallback-success');
    expect(result.lineMissing).toBe(true);
    expect(result.lineText).toBe(DEFAULT_FALLBACK_LINE);
    expect(result.durationMs).toBe(1000);
    expect(result.script?.fallback).toBe(true);
    expect(result.script?.effectKeys).toEqual([]);
    const row = candidateById(result, 'c_asset');
    expect(row).toMatchObject({
      eligible: false,
      excludedReason: 'asset',
      assetAvailable: false,
      actionKey: 'action:neutral:wave',
    });
    expect(row?.emotionKey).toBeUndefined();
    expect(result.assets.map((item) => `${item.kind}:${item.name}`)).toEqual(['action:idle', 'emotion:neutral']);
    expect(result.notes.some((note) => note.includes('候选「c_asset」被跳过'))).toBe(true);
    expect(result.notes.some((note) => note.includes('素材'))).toBe(true);
  });

  it('资产回退链优先取 tuningOverride.assetFallbackChain，空链回落 core 默认链', () => {
    const project = createValidProject();
    const baseMapping: AssetMappingConfig = {
      actions: { 'action:neutral:wave': 'wave_neutral', 'action:happy:wave': 'wave_happy' },
      emotions: { neutral: 'neutral_direct' },
      effects: {},
      fallbackChain: ['{kind}:neutral:{name}', '{kind}:{mood}:{name}', '{kind}:idle'],
    };
    const candidate = makeCandidate('c_wave', {
      action: 'wave',
      emotion: 'neutral',
      lineTemplateId: '',
    });
    const mappingOrdered: EditorProject = {
      ...project,
      assetMapping: baseMapping,
      candidates: [candidate],
    };
    const ordered = simulatePerformance(mappingOrdered, baseInput({ mood: 'happy' }));
    expect(ordered.script?.actionKey).toBe('action:neutral:wave');

    const overrideOrdered = updateTuningOverride(mappingOrdered, {
      assetFallbackChain: ['{kind}:{mood}:{name}', '{kind}:neutral:{name}', '{kind}:idle'],
    });
    const overridden = simulatePerformance(overrideOrdered, baseInput({ mood: 'happy' }));
    expect(overridden.script?.actionKey).toBe('action:happy:wave');

    const emptyOverride = updateTuningOverride(mappingOrdered, { assetFallbackChain: [] });
    const fallbackDefault = simulatePerformance(emptyOverride, baseInput({ mood: 'happy' }));
    // 空覆盖链被 core 忽略，回落默认 {kind}:{mood}:{name} 顺序
    expect(fallbackDefault.script?.actionKey).toBe('action:happy:wave');
  });
});

describe('simulation 节拍、分段与时长截断（审计 H）', () => {
  it('成功事件默认分段：保留原始节拍；台词按 lineDelay/bubble 裁剪到总时长', () => {
    const result = simulatePerformance(createValidProject(), baseInput());
    expect(result.durationMs).toBe(2400);
    expect(result.priority).toBe(75);
    expect(result.interruptible).toBe(true);
    expect(result.script?.beat).toEqual({
      lineDelayMs: 0,
      actionStartMs: 160,
      effectStartMs: 0,
      holdMs: 1500,
    });
    expect(result.segments.map((segment) => segment.key)).toEqual(['line', 'effect', 'action', 'hold']);
    expect(result.segments.find((segment) => segment.key === 'line')).toMatchObject({
      startMs: 0,
      endMs: 2400,
      detail: result.lineText,
    });
    expect(result.segments.find((segment) => segment.key === 'effect')).toMatchObject({
      startMs: 0,
      endMs: 2400,
    });
    expect(result.segments.find((segment) => segment.key === 'action')).toMatchObject({
      startMs: 160,
      endMs: 2400,
      detail: 'idle（待机）',
    });
    expect(result.segments.find((segment) => segment.key === 'hold')).toMatchObject({
      startMs: 900,
      endMs: 2400,
      detail: '收尾停留 1500ms',
    });
  });

  it('自定义节拍不截断 script.beat；分段几何裁剪，台词段起点遵守 lineDelayMs', () => {
    const project = updateTuningOverride(createValidProject(), {
      bubbleDurationMs: 1000,
      defaultBeats: {
        success: {
          lineDelayMs: 80,
          actionStartMs: 3000,
          effectStartMs: 200,
          holdMs: 5000,
        },
      },
    });
    const result = simulatePerformance(project, baseInput());
    expect(result.script?.beat).toEqual({
      lineDelayMs: 80,
      actionStartMs: 3000,
      effectStartMs: 200,
      holdMs: 5000,
    });
    const byKey = new Map(result.segments.map((segment) => [segment.key, segment]));
    expect(byKey.get('line')).toMatchObject({ startMs: 80, endMs: 1080 });
    expect(byKey.get('action')).toMatchObject({ startMs: 2400, endMs: 2400 });
    expect(byKey.get('effect')).toMatchObject({ startMs: 200, endMs: 2400 });
    expect(byKey.get('hold')).toMatchObject({
      startMs: 0,
      endMs: 2400,
      detail: '收尾停留 5000ms',
    });
    expect(result.segments.find((segment) => segment.key === 'hold')?.detail).toBe('收尾停留 5000ms');

    // lineDelayMs 超出总时长时线段夹到时长内
    const lateLine = updateTuningOverride(createValidProject(), {
      defaultBeats: { success: { lineDelayMs: 3000 } },
    });
    const lateResult = simulatePerformance(lateLine, baseInput());
    expect(lateResult.script?.beat.lineDelayMs).toBe(3000);
    expect(lateResult.segments.find((segment) => segment.key === 'line')).toMatchObject({
      startMs: 2400,
      endMs: 2400,
    });
  });

  it('无特效的候选不生成特效段；动作标签使用中文展示名', () => {
    const project = projectWith([
      makeCandidate('c_nofx', {
        action: 'wave',
        effects: [],
        lineTemplateId: 'line_success',
      }),
    ]);
    const result = simulatePerformance(project, baseInput());
    expect(result.segments.map((segment) => segment.key)).toEqual(['line', 'action', 'hold']);
    expect(result.segments.find((segment) => segment.key === 'action')?.detail).toBe('wave（挥手）');
    expect(result.segments.find((segment) => segment.key === 'hold')?.detail).toBe('收尾停留 1500ms');
  });

  it('输入 maxSegmentMs 覆盖上限并触发截断提示；节拍仍是原始值', () => {
    const result = simulatePerformance(createValidProject(), baseInput({ maxSegmentMs: 2000 }));
    expect(result.durationMs).toBe(2000);
    expect(result.notes).toContain('候选时长 2400ms 超过单段上限 2000ms，已截断为 2000ms');
    expect(result.script?.beat).toEqual({
      lineDelayMs: 0,
      actionStartMs: 160,
      effectStartMs: 0,
      holdMs: 1500,
    });
    expect(result.segments.find((segment) => segment.key === 'hold')).toMatchObject({
      startMs: 500,
      endMs: 2000,
    });

    const project = updateTuningOverride(createValidProject(), { maxSegmentDurationMs: 1500 });
    const fromTuning = simulatePerformance(project, baseInput());
    expect(fromTuning.durationMs).toBe(1500);
    expect(fromTuning.notes).toContain('候选时长 2400ms 超过单段上限 1500ms，已截断为 1500ms');

    const noTruncate = simulatePerformance(createValidProject(), baseInput({ maxSegmentMs: 5000 }));
    expect(noTruncate.durationMs).toBe(2400);
    expect(noTruncate.notes.some((note) => note.includes('超过单段上限'))).toBe(false);
  });

  it('error / waiting 不强制不可打断；可打断性来自候选与显式请求覆盖（审计 C）', () => {
    const errorProject = projectWith(
      [
        makeCandidate('c_error', {
          event: 'error',
          action: 'idle',
          emotion: 'neutral',
          effects: [],
          lineTemplateId: 't_error',
          interruptible: true,
        }),
      ],
      [makeTemplate('t_error', { eventType: 'error', mood: 'neutral', text: '出错了：{reason}' })],
    );
    const errorResult = simulatePerformance(errorProject, baseInput({ event: 'error' }));
    expect(errorResult.interruptible).toBe(true);
    expect(errorResult.script?.interruptible).toBe(true);
    expect(errorResult.priority).toBe(100);
    expect(errorResult.lineText).toBe('出错了：网络波动');

    const waitingProject = projectWith(
      [
        makeCandidate('c_wait', {
          event: 'waiting',
          action: 'wait_confirm',
          emotion: 'neutral',
          effects: [],
          lineTemplateId: 't_wait',
          interruptible: true,
        }),
      ],
      [makeTemplate('t_wait', { eventType: 'waiting', mood: 'neutral', text: '等待确认' })],
    );
    // wait_confirm 动作走回退链解析为 idle（动作可回退，不视为素材缺失）；仍保持候选可打断性
    const waitingResult = simulatePerformance(waitingProject, baseInput({ event: 'waiting' }));
    expect(waitingResult.interruptible).toBe(true);
    expect(waitingResult.script?.interruptible).toBe(true);
    expect(waitingResult.priority).toBe(90);
    expect(waitingResult.picked?.id).toBe('c_wait');
    expect(waitingResult.script?.actionKey).toBe('idle');
    expect(waitingResult.assetFallbackUsed).toBe(true);
    expect(waitingResult.fallbackUsed).toBe(false);
    expect(waitingResult.notes.some((note) => note.includes('wait_confirm') && note.includes('idle'))).toBe(true);

    // 动作/情绪全缺时 waiting 走回退脚本，也不被强制锁定
    const waitingNoAssets: EditorProject = {
      ...waitingProject,
      assetMapping: emptyMapping(),
    };
    const waitingFallback = simulatePerformance(waitingNoAssets, baseInput({ event: 'waiting' }));
    expect(waitingFallback.fallbackScript).toBe(true);
    expect(waitingFallback.fallbackReason).toBe('asset_missing');
    expect(waitingFallback.interruptible).toBe(true);
    expect(waitingFallback.priority).toBe(90);

    const normalFalse = updateCandidate(createValidProject(), 'cand_success', { interruptible: false });
    const normalResult = simulatePerformance(normalFalse, baseInput());
    expect(normalResult.interruptible).toBe(false);
    expect(normalResult.script?.interruptible).toBe(false);
    expect(normalResult.priority).toBe(75);

    const normalTrue = simulatePerformance(createValidProject(), baseInput());
    expect(normalTrue.interruptible).toBe(true);

    // 显式请求 interruptible=false 会锁定脚本；error 也可被显式锁定
    const explicitLock = simulatePerformance(errorProject, {
      ...baseInput({ event: 'error', seed: 2 }),
      interruptible: false,
    });
    expect(explicitLock.interruptible).toBe(false);
    expect(explicitLock.script?.interruptible).toBe(false);

    // 显式 interruptible=true 不能解除候选自身的 interruptible=false（与 core Director 一致）
    const explicitTrue = simulatePerformance(normalFalse, {
      ...baseInput({ seed: 2 }),
      interruptible: true,
    });
    expect(explicitTrue.interruptible).toBe(false);
    expect(explicitTrue.script?.interruptible).toBe(false);
  });
});

describe('simulation 连续试跑、导演队列/抢占与状态迁移（审计 B / G / I）', () => {
  function sequenceProject(): EditorProject {
    let project = createValidProject();
    project = withCandidates(project, [
      makeCandidate('x', {
        event: 'success',
        action: 'idle',
        emotion: 'neutral',
        effects: [],
        lineTemplateId: 'line_success',
        weight: 10,
      }),
      makeCandidate('e', {
        event: 'error',
        action: 'idle',
        emotion: 'neutral',
        effects: [],
        lineTemplateId: '',
        weight: 10,
      }),
    ]);
    project = updateTuningOverride(project, { candidateCooldownWindow: 1 });
    return project;
  }

  it('simulateSequence 自动累积 cooldownKey 历史，跨事件切换后过期', () => {
    const project = sequenceProject();
    const results = simulateSequence(project, [
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 1 },
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 1 },
      { event: 'error', mood: 'neutral', level: 'stranger', seed: 1 },
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 1 },
    ]);
    expect(results).toHaveLength(4);
    expect(results[0]?.picked?.id).toBe('x');
    expect(results[0]?.candidates[0]).toMatchObject({ inCooldown: false, effectiveWeight: 10 });
    expect(results[0]?.decision.reason).toBe('accepted');
    expect(results[1]?.picked?.id).toBe('x');
    expect(results[1]?.candidates[0]).toMatchObject({ inCooldown: true, effectiveWeight: 3 });
    // 默认连续试跑每步开始前自动收尾上一段，不产生抢占；抢占由 atMs 重叠请求覆盖
    expect(results[1]?.decision.preempted).toBeUndefined();
    expect(results[2]?.picked?.id).toBe('e');
    expect(results[2]?.candidates.map((item) => item.candidate.id)).toEqual(['e']);
    expect(results[2]?.candidates[0]?.inCooldown).toBe(false);
    // e 无 error 台词模板 → 台词池回退但仍是真实候选，写入候选历史
    expect(results[2]?.fallbackUsed).toBe(true);
    expect(results[2]?.fallbackReason).toBe('no_line');
    expect(results[2]?.fallbackScript).toBe(false);
    expect(results[3]?.picked?.id).toBe('x');
    expect(results[3]?.candidates[0]).toMatchObject({ inCooldown: false, effectiveWeight: 10 });
  });

  it('显式 recentCandidateIds 覆盖历史起点，并在该步之后并入历史', () => {
    const project = sequenceProject();
    const results = simulateSequence(project, [
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 1, recentCandidateIds: ['x'] },
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 1, recentCandidateIds: [] },
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 1 },
    ]);
    expect(results[0]?.candidates[0]).toMatchObject({ inCooldown: true, effectiveWeight: 3 });
    expect(results[1]?.candidates[0]).toMatchObject({ inCooldown: false, effectiveWeight: 10 });
    expect(results[2]?.candidates[0]).toMatchObject({ inCooldown: true, effectiveWeight: 3 });
  });

  it('窗口为 0 时连续试跑不记录冷却', () => {
    const project = updateTuningOverride(sequenceProject(), { candidateCooldownWindow: 0 });
    const results = simulateSequence(project, [
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 1 },
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 1 },
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 1 },
    ]);
    expect(results.every((result) => result.candidates[0]?.inCooldown === false)).toBe(true);
  });

  it('重叠请求由 core Director 处理抢占、优先级拒绝与锁定入队', () => {
    const project = projectWith(
      [
        makeCandidate('x', {
          event: 'success',
          action: 'idle',
          emotion: 'neutral',
          effects: [],
          lineTemplateId: 'line_success',
          interruptible: false,
        }),
        makeCandidate('e', {
          event: 'error',
          action: 'idle',
          emotion: 'neutral',
          effects: [],
          lineTemplateId: '',
          interruptible: true,
        }),
        makeCandidate('w', {
          event: 'waiting',
          action: 'idle',
          emotion: 'neutral',
          effects: [],
          lineTemplateId: '',
          interruptible: true,
        }),
      ],
      [makeTemplate('line_success', { eventType: 'success', mood: 'neutral', text: '成功' })],
    );
    const results = simulateSequence(project, [
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 5, atMs: 0 },
      // 当前 x 不可打断且无 force → error 入队，队列保留最高优先级
      { event: 'error', mood: 'neutral', level: 'stranger', seed: 5, atMs: 500 },
      { event: 'waiting', mood: 'neutral', level: 'stranger', seed: 5, atMs: 600 },
      // force 跳过锁定与优先级比较，并清空旧队列
      { event: 'waiting', mood: 'neutral', level: 'stranger', seed: 5, atMs: 700, force: true },
    ]);
    expect(results[0]?.decision.accepted).toBe(true);
    expect(results[0]?.picked?.id).toBe('x');
    expect(results[0]?.interruptible).toBe(false);

    expect(results[1]?.decision).toMatchObject({
      accepted: false,
      reason: 'rejected_locked',
      queued: 'error',
    });
    expect(results[1]?.picked).toBeUndefined();
    expect(results[1]?.script).toBeUndefined();
    expect(results[1]?.segments).toEqual([]);
    expect(results[1]?.durationMs).toBe(0);
    expect(results[1]?.notes.some((note) => note.includes('入队') && note.includes('error'))).toBe(true);

    // waiting 优先级 90 < 队列中的 error 100：队列保留 error
    expect(results[2]?.decision).toMatchObject({
      accepted: false,
      reason: 'rejected_locked',
      queued: 'error',
    });

    expect(results[3]?.decision.accepted).toBe(true);
    expect(results[3]?.decision.preempted?.candidateId).toBe('x');
    expect(results[3]?.picked?.id).toBe('w');
    expect(results[3]?.interruptible).toBe(true);
    expect(results[3]?.notes.some((note) => note.includes('抢占'))).toBe(true);
    expect(results[3]?.notes.some((note) => note.includes('force=true'))).toBe(true);
  });

  it('普通可打断演出：error 可抢占 success；低优先级请求被拒绝；同优先级可打断时后到抢占', () => {
    const project = projectWith(
      [
        makeCandidate('x', {
          event: 'success',
          action: 'idle',
          emotion: 'neutral',
          effects: [],
          lineTemplateId: 'line_success',
          interruptible: true,
        }),
        makeCandidate('e', {
          event: 'error',
          action: 'idle',
          emotion: 'neutral',
          effects: [],
          lineTemplateId: '',
          interruptible: true,
        }),
      ],
      [makeTemplate('line_success', { eventType: 'success', mood: 'neutral', text: '成功' })],
    );
    const results = simulateSequence(project, [
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 9, atMs: 0 },
      { event: 'error', mood: 'neutral', level: 'stranger', seed: 9, atMs: 400 },
      { event: 'idle', mood: 'neutral', level: 'stranger', seed: 9, atMs: 800 },
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 9, atMs: 900 },
    ]);
    expect(results[0]?.picked?.id).toBe('x');
    expect(results[0]?.interruptible).toBe(true);
    expect(results[1]?.decision).toMatchObject({ accepted: true, reason: 'accepted' });
    expect(results[1]?.decision.preempted?.candidateId).toBe('x');
    expect(results[1]?.picked?.id).toBe('e');
    expect(results[1]?.interruptible).toBe(true);

    expect(results[2]?.decision).toMatchObject({
      accepted: false,
      reason: 'rejected_lower_priority',
    });
    expect(results[2]?.picked).toBeUndefined();
    expect(results[2]?.durationMs).toBe(0);

    expect(results[3]?.decision).toMatchObject({ accepted: false, reason: 'rejected_lower_priority' });

    // 同优先级下双方可打断：后到 success 抢占 success
    const samePriority = simulateSequence(project, [
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 9, atMs: 0 },
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 9, atMs: 400 },
    ]);
    expect(samePriority[1]?.decision).toMatchObject({ accepted: true, reason: 'accepted' });
    expect(samePriority[1]?.decision.preempted?.candidateId).toBe('x');
    expect(samePriority[1]?.picked?.id).toBe('x');

    // 同优先级但请求显式 interruptible=false：不抢占 → 拒绝
    const samePriorityLockedRequest = simulateSequence(project, [
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 9, atMs: 0 },
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 9, atMs: 400, interruptible: false },
    ]);
    expect(samePriorityLockedRequest[1]?.decision).toMatchObject({
      accepted: false,
      reason: 'rejected_lower_priority',
    });
  });

  it('锁定演出期间 idle 请求不入队，直接 rejected_locked', () => {
    const project = projectWith([
      makeCandidate('x', {
        event: 'success',
        action: 'idle',
        emotion: 'neutral',
        effects: [],
        lineTemplateId: 'line_success',
        interruptible: false,
      }),
    ]);
    const results = simulateSequence(project, [
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 2, atMs: 0 },
      { event: 'idle', mood: 'neutral', level: 'stranger', seed: 2, atMs: 300 },
    ]);
    expect(results[0]?.interruptible).toBe(false);
    expect(results[1]?.decision).toMatchObject({ accepted: false, reason: 'rejected_locked' });
    expect(results[1]?.decision.queued).toBeUndefined();
    expect(results[1]?.notes.some((note) => note.includes('idle 请求被拒绝'))).toBe(true);
  });

  it('成功演出累计关系；被拒绝/入队请求不累计关系但 MoodModel 仍更新', () => {
    const project = updateTuningOverride(
      withCandidates(createValidProject(), [
        makeCandidate('cand_success', {
          event: 'success',
          action: 'idle',
          emotion: 'neutral',
          effects: [],
          lineTemplateId: 'line_success',
          interruptible: false,
        }),
      ]),
      { mood: { step: 0.4, inertia: 0, baselineIntensity: 0.1 }, bond: { interactionGain: 2 } },
    );
    const results = simulateSequence(project, [
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 3, atMs: 0 },
      { event: 'success', mood: 'neutral', level: 'stranger', seed: 3, atMs: 500 },
    ]);
    expect(results[0]?.decision.accepted).toBe(true);
    expect(results[0]?.bond.before).toMatchObject({ score: 0, level: 'stranger', interactions: 0 });
    expect(results[0]?.bond.after).toMatchObject({ score: 2, level: 'stranger', interactions: 1 });
    expect(results[0]?.bond.update).toMatchObject({ gained: 2, promoted: false, previousLevel: 'stranger' });
    expect(results[0]?.mood.after.label).toBe('happy');
    expect(results[0]?.mood.changed).toBe(true);

    // 第二步被锁定入队：不产生脚本、不累计关系；MoodModel 仍按 success 更新
    expect(results[1]?.decision).toMatchObject({
      accepted: false,
      reason: 'rejected_locked',
      queued: 'success',
    });
    expect(results[1]?.bond.before).toEqual(results[0]?.bond.after);
    expect(results[1]?.bond.after).toEqual(results[0]?.bond.after);
    expect(results[1]?.bond.update).toBeUndefined();
    expect(results[1]?.mood.before).toEqual(results[0]?.mood.after);
    expect(results[1]?.mood.after.label).toBe('happy');
    expect(results[1]?.mood.after.intensity).not.toBe(results[1]?.mood.before.intensity);
  });

  it('单次试跑包含 mood/bond 迁移；连续成功三次触发 neutral → happy 切换', () => {
    const happyInput = simulatePerformance(createValidProject(), baseInput({ mood: 'happy' }));
    expect(happyInput.mood.event).toBe('success');
    expect(happyInput.mood.before.label).toBe('happy');
    expect(happyInput.mood.before.intensity).toBe(0.3);
    expect(happyInput.mood.after.label).toBe('happy');
    expect(happyInput.mood.after.intensity).toBeCloseTo(0.48, 10);
    expect(happyInput.mood.changed).toBe(true);
    expect(happyInput.bond.before).toMatchObject({ score: 0, level: 'stranger', interactions: 0 });
    expect(happyInput.bond.after).toMatchObject({ score: 2, level: 'stranger', interactions: 1 });
    expect(happyInput.bond.update).toMatchObject({ gained: 2, promoted: false });

    const neutralInput = simulatePerformance(createValidProject(), baseInput({ mood: 'neutral' }));
    expect(neutralInput.mood.before.label).toBe('neutral');
    // 首次 success 的 +0.18 未跨过 neutral 的惯性门槛 0.3 × (1 + 0.2 × 0.35)
    expect(neutralInput.mood.after.label).toBe('neutral');
    expect(neutralInput.mood.changed).toBe(false);
    expect(neutralInput.bond.after).toMatchObject({ score: 2, interactions: 1 });

    const results = simulateSequence(createValidProject(), [
      baseInput({ mood: 'neutral', seed: 1 }),
      baseInput({ mood: 'neutral', seed: 1 }),
      baseInput({ mood: 'neutral', seed: 1 }),
    ]);
    expect(results[0]?.mood.after.label).toBe('neutral');
    expect(results[1]?.mood.after.label).toBe('neutral');
    expect(results[2]?.mood.before.label).toBe('neutral');
    expect(results[2]?.mood.after.label).toBe('happy');
    expect(results[2]?.mood.after.intensity).toBeCloseTo(0.54, 10);
    expect(results[2]?.mood.changed).toBe(true);
    expect(results[2]?.bond.after).toMatchObject({ score: 6, interactions: 3 });
  });

  it('关系晋升遵循阈值与 24h 晋升冷却；失败事件只影响 mood 不扣关系分', () => {
    const project = withCandidates(createValidProject(), [
      makeCandidate('cand_success', {
        event: 'success',
        action: 'idle',
        emotion: 'neutral',
        effects: [],
        lineTemplateId: 'line_success',
      }),
    ]);
    const steps = Array.from({ length: 26 }, () =>
      baseInput({ mood: 'neutral', level: 'familiar', seed: 1 }),
    );
    const results = simulateSequence(project, steps);
    // familiar 起始 26 分，13 次 +2 达到 trusted 阈值 51 → 晋升一次
    expect(results[11]?.bond.after.level).toBe('familiar');
    expect(results[12]?.bond.update).toMatchObject({
      gained: 2,
      promoted: true,
      previousLevel: 'familiar',
    });
    expect(results[12]?.bond.after).toMatchObject({ score: 52, level: 'trusted', interactions: 13 });
    // 后续继续 +2 到 close 阈值 76，但晋升冷却 24h 未到，阶段保持 trusted
    expect(results[25]?.bond.after).toMatchObject({ score: 78, level: 'trusted', interactions: 26 });
    expect(results[25]?.bond.update?.promoted).toBe(false);

    // 失败事件不累计关系
    const errorProject = withCandidates(project, [
      makeCandidate('cand_error', {
        event: 'error',
        action: 'idle',
        emotion: 'neutral',
        effects: [],
        lineTemplateId: '',
      }),
    ]);
    const errorResult = simulatePerformance(errorProject, baseInput({ event: 'error', mood: 'confused' }));
    expect(errorResult.mood.event).toBe('failure');
    expect(errorResult.mood.before.label).toBe('confused');
    expect(errorResult.mood.after.label).toBe('confused');
    expect(errorResult.mood.changed).toBe(true);
    expect(errorResult.mood.after.intensity).toBeCloseTo(0.45, 10);
    expect(errorResult.bond.before).toEqual(errorResult.bond.after);
    expect(errorResult.bond.update).toBeUndefined();
  });

  it('compareLevelOpenness 按阶段列出可见与隐藏候选，并过滤不兼容心情', () => {
    const project = projectWith([
      makeCandidate('s_any', { event: 'success', minLevel: 'stranger', moods: undefined }),
      makeCandidate('s_happy_familiar', { event: 'success', minLevel: 'familiar', moods: ['happy'] }),
      makeCandidate('s_happy_calm_close', { event: 'success', minLevel: 'close', moods: ['happy', 'calm'] }),
      makeCandidate('s_close_no_mood', { event: 'success', minLevel: 'close', moods: undefined }),
      makeCandidate('s_error', { event: 'error', minLevel: 'stranger', moods: undefined }),
    ]);
    const openness = compareLevelOpenness(project, 'success', 'happy', [
      'stranger',
      'familiar',
      'trusted',
      'close',
    ]);
    expect(openness).toEqual([
      {
        level: 'stranger',
        visibleIds: ['s_any'],
        hiddenIds: ['s_happy_familiar', 's_happy_calm_close', 's_close_no_mood'],
      },
      {
        level: 'familiar',
        visibleIds: ['s_any', 's_happy_familiar'],
        hiddenIds: ['s_happy_calm_close', 's_close_no_mood'],
      },
      {
        level: 'trusted',
        visibleIds: ['s_any', 's_happy_familiar'],
        hiddenIds: ['s_happy_calm_close', 's_close_no_mood'],
      },
      {
        level: 'close',
        visibleIds: ['s_any', 's_happy_familiar', 's_happy_calm_close', 's_close_no_mood'],
        hiddenIds: [],
      },
    ]);

    const sad = compareLevelOpenness(project, 'success', 'sad', ['stranger', 'close']);
    expect(sad).toEqual([
      { level: 'stranger', visibleIds: ['s_any'], hiddenIds: ['s_close_no_mood'] },
      { level: 'close', visibleIds: ['s_any', 's_close_no_mood'], hiddenIds: [] },
    ]);
    const subset = compareLevelOpenness(project, 'error', 'neutral', ['close', 'stranger']);
    expect(subset).toEqual([
      { level: 'close', visibleIds: ['s_error'], hiddenIds: [] },
      { level: 'stranger', visibleIds: ['s_error'], hiddenIds: [] },
    ]);
  });
});
