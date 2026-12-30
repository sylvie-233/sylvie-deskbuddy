import { describe, expect, it } from 'vitest';
import type { PerformanceTuningOverride } from '@deskbuddy/types';
import {
  DEFAULT_ASSET_FALLBACK_CHAIN,
  DEFAULT_TUNING,
  EDITOR_FORMAT_VERSION,
  resolvePerformanceTuning,
} from '../src/lib/constants';
import {
  addAnimation,
  addCandidate,
  addFrame,
  addFrameToAnimation,
  addLineTemplate,
  addSource,
  candidatesAvailableAtLevel,
  createEmptyProject,
  createId,
  duplicateCandidate,
  duplicateLineTemplate,
  groupCandidates,
  groupTemplates,
  moveFrameInAnimation,
  removeAnimation,
  removeCandidate,
  removeFrame,
  removeFrameFromAnimation,
  removeLineTemplate,
  removeMappingEntry,
  removeSource,
  renameAnimation,
  renameFrame,
  reorderAnimationFrames,
  reorderFrames,
  setFallbackChain,
  setFrameAnchor,
  setMappingEntry,
  templatesAvailableAtLevel,
  trimFrame,
  trimFrameToBounds,
  updateAnimation,
  updateCandidate,
  updateFrame,
  updateLineTemplate,
  updateTuningOverride,
} from '../src/lib/project';
import { createValidProject, makeCandidate, makeFrame, makeTemplate, TEST_SOURCE } from './helpers';

describe('project 创建与 ID', () => {
  it('createEmptyProject 返回空白工程并带默认回退链与预留变形配置', () => {
    const project = createEmptyProject();
    expect(project.formatVersion).toBe(EDITOR_FORMAT_VERSION);
    expect(project.name).toBe('未命名工程');
    expect(project.updatedAt).toBe(0);
    expect(project.sources).toEqual([]);
    expect(project.frames).toEqual([]);
    expect(project.animations).toEqual([]);
    expect(project.candidates).toEqual([]);
    expect(project.lineTemplates).toEqual([]);
    expect(project.tuningOverride).toEqual({});
    expect(project.assetMapping).toEqual({
      actions: {},
      emotions: {},
      effects: {},
      fallbackChain: [...DEFAULT_ASSET_FALLBACK_CHAIN],
    });
    expect(project.deform.enabled).toBe(false);
    expect(project.deform.layers).toEqual([]);
    expect(project.deform.keyframes).toEqual([]);
    expect(project.deform.params).toHaveLength(6);
    expect(project.deform.note.length).toBeGreaterThan(0);
  });

  it('createEmptyProject 支持自定义名称与时间且不共享嵌套对象', () => {
    const a = createEmptyProject('工程甲', 123);
    const b = createEmptyProject('工程乙', 456);
    expect(a.name).toBe('工程甲');
    expect(a.updatedAt).toBe(123);
    a.assetMapping.fallbackChain.push('custom');
    expect(b.assetMapping.fallbackChain).toEqual([...DEFAULT_ASSET_FALLBACK_CHAIN]);
    expect(DEFAULT_TUNING.assetFallbackChain).toEqual([...DEFAULT_ASSET_FALLBACK_CHAIN]);
  });

  it('createId 使用前缀 + 随机 + 计数器且可注入随机函数', () => {
    const first = createId('cand', () => 0.25);
    const second = createId('cand', () => 0.25);
    expect(first.startsWith('cand_')).toBe(true);
    expect(second.startsWith('cand_')).toBe(true);
    expect(first).not.toBe(second);
    expect(createId('x', () => Number.NaN).startsWith('x_')).toBe(true);
  });
});

describe('project 原画与帧操作', () => {
  it('removeSource 同时移除原画、帧并清理动画引用与单帧时长', () => {
    let project = createEmptyProject('测试', 10);
    project = addSource(project, { ...TEST_SOURCE });
    project = addSource(project, { id: 'src_other', name: 'other', width: 64, height: 64, dataUrl: 'data:,' });
    project = addFrame(project, makeFrame('f1', 'f1'));
    project = addFrame(project, makeFrame('f2', 'f2'));
    project = addFrame(project, makeFrame('f3', 'f3', { sourceId: 'src_other', x: 0, y: 0, w: 16, h: 16 }));
    project = addAnimation(project, 'walk');
    const animId = project.animations[0]?.id ?? '';
    project = addFrameToAnimation(project, animId, 'f1');
    project = addFrameToAnimation(project, animId, 'f2');
    project = addFrameToAnimation(project, animId, 'f3');
    project = updateAnimation(project, animId, { frameDurations: [100, 200, 300] });

    const before = project;
    const after = removeSource(project, TEST_SOURCE.id);
    expect(after.sources.map((source) => source.id)).toEqual(['src_other']);
    expect(after.frames.map((frame) => frame.id)).toEqual(['f3']);
    expect(after.animations[0]?.frameIds).toEqual(['f3']);
    expect(after.animations[0]?.frameDurations).toEqual([300]);
    // 纯函数：原工程不变
    expect(before.sources).toHaveLength(2);
    expect(before.frames).toHaveLength(3);
    expect(before.animations[0]?.frameIds).toEqual(['f1', 'f2', 'f3']);
    expect(before.animations[0]?.frameDurations).toEqual([100, 200, 300]);

    const afterRemoveFrame = removeFrame(after, 'f3');
    expect(afterRemoveFrame.frames).toEqual([]);
    expect(afterRemoveFrame.animations[0]?.frameIds).toEqual([]);
    expect(afterRemoveFrame.animations[0]?.frameDurations).toEqual([]);
  });

  it('removeFrame 清理多个动画中的帧及 duration 对齐', () => {
    let project = createValidProject();
    const animId = project.animations[0]?.id ?? '';
    project = updateAnimation(project, animId, { frameDurations: [80, 120] });
    project = removeFrame(project, 'frame_idle_1');
    expect(project.frames.map((frame) => frame.id)).toEqual(['frame_idle_2']);
    expect(project.animations[0]?.frameIds).toEqual(['frame_idle_2']);
    expect(project.animations[0]?.frameDurations).toEqual([120]);
  });

  it('renameFrame 校验唯一性与非空；updateFrame 可更新字段与锚点', () => {
    let project = createValidProject();
    expect(() => renameFrame(project, 'frame_idle_1', 'idle_2')).toThrow(/已存在/);
    expect(() => renameFrame(project, 'frame_idle_1', '   ')).toThrow(/不能为空/);
    project = renameFrame(project, 'frame_idle_1', '  idle_renamed  ');
    expect(project.frames[0]?.name).toBe('idle_renamed');

    project = updateFrame(project, 'frame_idle_1', { x: 5, y: 6, w: 30, h: 20 });
    expect(project.frames[0]).toMatchObject({ x: 5, y: 6, w: 30, h: 20 });
    project = setFrameAnchor(project, 'frame_idle_1', { x: 0.25, y: 0.75 });
    expect(project.frames[0]?.anchor).toEqual({ x: 0.25, y: 0.75 });
    // 不存在的帧原样返回
    expect(renameFrame(project, 'missing', '新名字')).toBe(project);
  });

  it('reorderFrames 按给定顺序重排，未知与未列出的帧追加在后', () => {
    let project = createEmptyProject();
    project = addFrame(project, makeFrame('f1', 'f1'));
    project = addFrame(project, makeFrame('f2', 'f2'));
    project = addFrame(project, makeFrame('f3', 'f3'));
    expect(reorderFrames(project, ['f2', 'f1']).frames.map((frame) => frame.id)).toEqual([
      'f2',
      'f1',
      'f3',
    ]);
    expect(reorderFrames(project, ['f3', 'ghost', 'f3']).frames.map((frame) => frame.id)).toEqual([
      'f3',
      'f1',
      'f2',
    ]);
    expect(project.frames.map((frame) => frame.id)).toEqual(['f1', 'f2', 'f3']);
  });

  it('trimFrameToBounds 将帧收缩到边界并支持交集与越界保护', () => {
    let project = createValidProject();
    project = updateFrame(project, 'frame_idle_1', { x: 10, y: 10, w: 40, h: 40 });
    const trimmed = trimFrameToBounds(project, 'frame_idle_1', { x: 20, y: 25, w: 10, h: 10 });
    expect(trimmed.frames[0]).toMatchObject({ x: 20, y: 25, w: 10, h: 10 });

    const partial = trimFrameToBounds(project, 'frame_idle_1', { x: 45, y: 45, w: 30, h: 30 });
    expect(partial.frames[0]).toMatchObject({ x: 45, y: 45, w: 5, h: 5 });

    expect(trimFrameToBounds(project, 'frame_idle_1', { x: 200, y: 200, w: 10, h: 10 })).toBe(project);
    expect(trimFrameToBounds(project, 'frame_idle_1', { x: 20, y: 20, w: 0, h: 10 })).toBe(project);
    expect(trimFrameToBounds(project, 'frame_idle_1', { x: 20, y: 20, w: 10, h: 10 }).frames[0]).toMatchObject({
      x: 20,
      y: 20,
      w: 10,
      h: 10,
    });
  });

  it('trimFrame 支持帧局部像素与整图坐标像素，未传像素时不修改', () => {
    let project = createValidProject();
    project = updateFrame(project, 'frame_idle_1', { x: 2, y: 2, w: 4, h: 4 });
    expect(trimFrame(project, 'frame_idle_1', 1)).toBe(project);

    // 局部 4×4 像素：只在 (1,1)、(2,2) 不透明
    const local = new Uint8ClampedArray(4 * 4 * 4);
    for (const [x, y] of [
      [1, 1],
      [2, 2],
    ] as const) {
      local[(y * 4 + x) * 4 + 3] = 255;
    }
    const localResult = trimFrame(project, 'frame_idle_1', 1, { width: 4, height: 4, data: local });
    expect(localResult.frames[0]).toMatchObject({ x: 3, y: 3, w: 2, h: 2 });

    // 整图 8×8 像素：只在绝对坐标 (4,4)、(6,4) 不透明，限制在原帧 [2,6) 内 → (4,4)-(5,4)
    const global = new Uint8ClampedArray(8 * 8 * 4);
    for (const [x, y] of [
      [4, 4],
      [6, 4],
      [0, 0],
    ] as const) {
      global[(y * 8 + x) * 4 + 3] = 255;
    }
    const globalResult = trimFrame(project, 'frame_idle_1', 1, { width: 8, height: 8, data: global });
    expect(globalResult.frames[0]).toMatchObject({ x: 4, y: 4, w: 1, h: 1 });
  });
});

describe('project 动画操作', () => {
  it('addAnimation 提供默认标签与帧率，名称唯一', () => {
    let project = createEmptyProject();
    project = addAnimation(project);
    expect(project.animations[0]).toMatchObject({
      name: '动画 1',
      frameIds: [],
      fps: 8,
      loop: true,
      tags: { event: 'idle', mood: 'calm', minLevel: 'stranger' },
    });
    expect(project.animations[0]?.id.startsWith('anim_')).toBe(true);
    project = addAnimation(project);
    expect(project.animations[1]?.name).toBe('动画 2');
    project = addAnimation(project, '挥手');
    expect(project.animations[2]?.name).toBe('挥手');
    expect(() => addAnimation(project, '挥手')).toThrow(/已存在/);
    // 空名称视为未命名，自动取唯一名称
    project = addAnimation(project, '   ');
    expect(project.animations[3]?.name).toBe('动画 3');
  });

  it('renameAnimation 校验唯一性与非空', () => {
    let project = addAnimation(createEmptyProject(), 'idle');
    project = addAnimation(project, 'walk');
    const walkId = project.animations[1]?.id ?? '';
    expect(() => renameAnimation(project, walkId, 'idle')).toThrow(/已存在/);
    expect(() => renameAnimation(project, walkId, '  ')).toThrow(/不能为空/);
    project = renameAnimation(project, walkId, ' run ');
    expect(project.animations[1]?.name).toBe('run');
    expect(renameAnimation(project, 'missing', 'x')).toBe(project);
  });

  it('add/remove/reorder/move 帧时同步维护 frameDurations', () => {
    let project = createValidProject();
    project = addAnimation(project, 'test');
    const animId = project.animations[1]?.id ?? '';
    project = addFrameToAnimation(project, animId, 'frame_idle_1');
    project = addFrameToAnimation(project, animId, 'frame_idle_2');
    project = updateAnimation(project, animId, { frameDurations: [100, 200] });
    project = addFrameToAnimation(project, animId, 'frame_idle_1', 1);
    expect(project.animations[1]?.frameIds).toEqual(['frame_idle_1', 'frame_idle_1', 'frame_idle_2']);
    expect(project.animations[1]?.frameDurations).toEqual([100, 125, 200]);

    project = removeFrameFromAnimation(project, animId, 1);
    expect(project.animations[1]?.frameIds).toEqual(['frame_idle_1', 'frame_idle_2']);
    expect(project.animations[1]?.frameDurations).toEqual([100, 200]);

    project = addFrameToAnimation(project, animId, 'frame_idle_1');
    project = updateAnimation(project, animId, { frameDurations: [100, 200, 300] });
    project = reorderAnimationFrames(project, animId, ['frame_idle_2', 'frame_idle_1']);
    expect(project.animations[1]?.frameIds).toEqual(['frame_idle_2', 'frame_idle_1', 'frame_idle_1']);
    expect(project.animations[1]?.frameDurations).toEqual([200, 100, 300]);

    project = moveFrameInAnimation(project, animId, 0, 2);
    expect(project.animations[1]?.frameIds).toEqual(['frame_idle_1', 'frame_idle_1', 'frame_idle_2']);
    expect(project.animations[1]?.frameDurations).toEqual([100, 300, 200]);

    project = removeFrameFromAnimation(project, animId, 'frame_idle_1');
    expect(project.animations[1]?.frameIds).toEqual(['frame_idle_1', 'frame_idle_2']);
    expect(project.animations[1]?.frameDurations).toEqual([300, 200]);

    // 不存在的帧不加入动画
    expect(addFrameToAnimation(project, animId, 'missing')).toBe(project);
    // 越界移动不修改
    expect(moveFrameInAnimation(project, animId, 9, 0)).toBe(project);
  });

  it('updateAnimation 支持合并 tags 与移除可选字段，removeAnimation 删除动画', () => {
    let project = createValidProject();
    const animId = project.animations[0]?.id ?? '';
    project = updateAnimation(project, animId, { fps: 12, loop: false, loopCount: 3 });
    project = updateAnimation(project, animId, { frameDurations: [90, 90] });
    project = updateAnimation(project, animId, { tags: { event: 'idle', mood: 'happy', minLevel: 'familiar' } });
    expect(project.animations[0]).toMatchObject({
      fps: 12,
      loop: false,
      loopCount: 3,
      frameDurations: [90, 90],
      tags: { event: 'idle', mood: 'happy', minLevel: 'familiar', action: 'idle', emotion: 'neutral' },
    });
    project = updateAnimation(project, animId, { loopCount: undefined, frameDurations: undefined });
    expect('loopCount' in (project.animations[0] ?? {})).toBe(false);
    expect('frameDurations' in (project.animations[0] ?? {})).toBe(false);
    const removed = removeAnimation(project, animId);
    expect(removed.animations).toEqual([]);
    expect(updateAnimation(project, 'missing', { fps: 5 })).toBe(project);
  });
});

describe('project 候选与台词模板操作', () => {
  it('addCandidate 默认值符合约定并克隆传入数组', () => {
    let project = createEmptyProject();
    project = addCandidate(project);
    const candidate = project.candidates[0];
    expect(candidate).toMatchObject({
      event: 'success',
      action: 'idle',
      emotion: 'neutral',
      effects: [],
      lineTemplateId: '',
      durationMs: 2400,
      weight: 1,
      minLevel: 'stranger',
      cooldownKey: 'success',
      interruptible: true,
    });
    expect(candidate?.moods).toBeUndefined();
    expect(candidate?.tags).toBeUndefined();
    expect(candidate?.id.startsWith('cand_')).toBe(true);

    const moods = ['happy', 'calm'] as const;
    const effects = ['sparkle'];
    const preset = {
      event: 'error' as const,
      action: 'wave' as const,
      emotion: 'sad' as const,
      effects,
      moods: [...moods],
      tags: ['失败'],
      weight: 3,
      cooldownKey: 'err',
      interruptible: false,
    };
    project = addCandidate(project, preset);
    effects.push('heart');
    expect(project.candidates[1]?.effects).toEqual(['sparkle']);
    expect(project.candidates[1]?.moods).toEqual(['happy', 'calm']);
    expect(project.candidates[1]?.tags).toEqual(['失败']);
    expect(project.candidates[1]?.cooldownKey).toBe('err');
  });

  it('updateCandidate 支持局部更新与移除可选字段，duplicate/remove 正常', () => {
    let project = addCandidate(createEmptyProject(), {
      id: 'c1',
      moods: ['happy'],
      tags: ['a'],
    });
    project = updateCandidate(project, 'c1', {
      weight: 5,
      moods: ['sad'],
      effects: ['heart'],
      lineTemplateId: 'line_x',
    });
    expect(project.candidates[0]).toMatchObject({
      weight: 5,
      moods: ['sad'],
      effects: ['heart'],
      lineTemplateId: 'line_x',
    });
    project = updateCandidate(project, 'c1', { moods: undefined, tags: undefined });
    expect('moods' in (project.candidates[0] ?? {})).toBe(false);
    expect('tags' in (project.candidates[0] ?? {})).toBe(false);

    const duplicated = duplicateCandidate(project, 'c1');
    expect(duplicated.candidates).toHaveLength(2);
    expect(duplicated.candidates[1]?.id).not.toBe('c1');
    expect(duplicated.candidates[1]?.weight).toBe(5);
    expect(duplicated.candidates[1]?.effects).toEqual(['heart']);

    expect(removeCandidate(duplicated, 'c1').candidates).toHaveLength(1);
    expect(updateCandidate(project, 'missing', { weight: 9 })).toBe(project);
    expect(duplicateCandidate(project, 'missing')).toBe(project);
  });

  it('台词模板增删改查、复制；删除模板时保留候选悬空引用', () => {
    let project = addLineTemplate(createEmptyProject());
    const generated = project.lineTemplates[0];
    expect(generated).toMatchObject({
      eventType: 'success',
      mood: 'neutral',
      minLevel: 'stranger',
    });
    expect(generated?.id.startsWith('line_')).toBe(true);
    expect(generated?.text.length).toBeGreaterThan(0);

    project = addLineTemplate(project, {
      id: 'line_custom',
      eventType: 'error',
      mood: 'sad',
      minLevel: 'familiar',
      text: '{name} 出错了',
      tags: ['err'],
    });
    project = updateLineTemplate(project, 'line_custom', { text: '出错了：{name}', tags: ['x'] });
    expect(project.lineTemplates[1]).toMatchObject({ text: '出错了：{name}', tags: ['x'] });
    project = updateLineTemplate(project, 'line_custom', { tags: undefined });
    expect('tags' in (project.lineTemplates[1] ?? {})).toBe(false);

    const duplicated = duplicateLineTemplate(project, 'line_custom');
    expect(duplicated.lineTemplates).toHaveLength(3);
    expect(duplicated.lineTemplates[2]?.id).not.toBe('line_custom');
    expect(duplicated.lineTemplates[2]?.text).toBe('出错了：{name}');

    let withCandidate = addCandidate(duplicated, { id: 'c1', lineTemplateId: 'line_custom' });
    withCandidate = removeLineTemplate(withCandidate, 'line_custom');
    expect(withCandidate.lineTemplates.map((template) => template.id)).not.toContain('line_custom');
    // 悬空引用保留，由校验器报告 DANGLING_LINE_TEMPLATE
    expect(withCandidate.candidates[0]?.lineTemplateId).toBe('line_custom');
  });
});

describe('project 素材映射与调优覆盖', () => {
  it('setMappingEntry / removeMappingEntry / setFallbackChain 纯函数更新', () => {
    let project = createEmptyProject();
    project = setMappingEntry(project, 'actions', ' wave ', ' wave_res ');
    project = setMappingEntry(project, 'emotions', 'happy', 'happy');
    project = setMappingEntry(project, 'effects', 'sparkle', 'sparkle');
    expect(project.assetMapping.actions).toEqual({ wave: 'wave_res' });
    expect(project.assetMapping.emotions).toEqual({ happy: 'happy' });
    expect(project.assetMapping.effects).toEqual({ sparkle: 'sparkle' });

    project = removeMappingEntry(project, 'actions', 'wave');
    expect(project.assetMapping.actions).toEqual({});
    expect(removeMappingEntry(project, 'actions', 'missing')).toBe(project);

    const chain = [...DEFAULT_ASSET_FALLBACK_CHAIN, 'custom:{kind}:{name}'];
    const next = setFallbackChain(project, chain);
    chain.push('mutated');
    expect(next.assetMapping.fallbackChain).toEqual([
      ...DEFAULT_ASSET_FALLBACK_CHAIN,
      'custom:{kind}:{name}',
    ]);
    // 空 key 忽略
    expect(setMappingEntry(project, 'actions', '  ', 'x')).toBe(project);
  });

  it('updateTuningOverride 深合并 mood / bond / defaultBeats，且不影响默认值', () => {
    let project = createEmptyProject();
    project = updateTuningOverride(project, { mood: { step: 0.3 } });
    project = updateTuningOverride(project, { mood: { inertia: 0.5 }, bond: { interactionGain: 3 } });
    project = updateTuningOverride(project, {
      bond: { thresholds: { familiar: 30, trusted: 60, close: 80 } },
    });
    project = updateTuningOverride(project, {
      defaultBeats: { success: { actionStartMs: 260 } },
    });
    project = updateTuningOverride(project, { defaultBeats: { success: { holdMs: 1800 } } });
    project = updateTuningOverride(project, {
      failureEscalation: ['confused', 'sad', 'annoyed'],
      assetFallbackChain: ['{kind}:{mood}:{name}', '{kind}:neutral:{name}', '{kind}:idle'],
      cooldownWeightFactor: 0.4,
    });

    const override: PerformanceTuningOverride = project.tuningOverride;
    expect(override.mood).toEqual({ step: 0.3, inertia: 0.5 });
    expect(override.bond?.interactionGain).toBe(3);
    expect(override.bond?.thresholds).toEqual({ familiar: 30, trusted: 60, close: 80 });
    expect(override.defaultBeats?.success).toEqual({ actionStartMs: 260, holdMs: 1800 });

    const resolved = resolvePerformanceTuning(override);
    expect(resolved.mood).toEqual({
      step: 0.3,
      inertia: 0.5,
      decayPerMinute: 0.2,
      baselineIntensity: 0.3,
    });
    expect(resolved.bond.interactionGain).toBe(3);
    expect(resolved.bond.thresholds).toEqual({ familiar: 30, trusted: 60, close: 80 });
    expect(resolved.defaultBeats.success).toEqual({
      lineDelayMs: 0,
      actionStartMs: 260,
      effectStartMs: 0,
      holdMs: 1800,
    });
    expect(resolved.cooldownWeightFactor).toBe(0.4);
    // 默认参数不被污染
    expect(DEFAULT_TUNING.mood.step).toBe(0.15);
    expect(DEFAULT_TUNING.defaultBeats.success.actionStartMs).toBe(160);
  });
});

describe('project 分组与可用性', () => {
  function groupingProject() {
    const project = createValidProject();
    const c1 = makeCandidate('c1', { minLevel: 'stranger', moods: undefined, tags: ['基础'] });
    const c2 = makeCandidate('c2', {
      minLevel: 'familiar',
      moods: ['happy'],
      action: 'wave',
      tags: ['高级', 'special'],
    });
    const c3 = makeCandidate('c3', {
      minLevel: 'close',
      moods: ['calm', 'happy'],
      emotion: 'happy',
      action: 'wave',
    });
    const c4 = makeCandidate('c4', { event: 'error', minLevel: 'stranger', moods: ['sad'] });
    const t1 = makeTemplate('t1', { eventType: 'success', mood: 'neutral', minLevel: 'stranger' });
    const t2 = makeTemplate('t2', {
      eventType: 'success',
      mood: 'happy',
      minLevel: 'familiar',
      text: '开心',
      tags: ['special'],
    });
    const t3 = makeTemplate('t3', { eventType: 'error', mood: 'sad', minLevel: 'close', text: '难过' });
    return { ...project, candidates: [c1, c2, c3, c4], lineTemplates: [t1, t2, t3] };
  }

  it('groupCandidates 按 Event → Mood（含 any）→ minLevel 分桶，每桶含全部阶段', () => {
    const project = groupingProject();
    const tree = groupCandidates(project.candidates);
    expect(tree.success?.['any']?.stranger.map((c) => c.id)).toEqual(['c1']);
    expect(tree.success?.['any']?.familiar).toEqual([]);
    expect(tree.success?.['happy']?.familiar.map((c) => c.id)).toEqual(['c2']);
    expect(tree.success?.['happy']?.close).toEqual([]);
    // moods 有多个时按第一个心情分组
    expect(tree.success?.['calm']?.close.map((c) => c.id)).toEqual(['c3']);
    expect(tree.success?.['happy']?.close).toEqual([]);
    expect(tree.error?.['sad']?.stranger.map((c) => c.id)).toEqual(['c4']);

    expect(groupCandidates(project.candidates, { event: 'success', mood: 'happy' }).success?.['happy']?.familiar[0]?.id).toBe(
      'c2',
    );
    expect(groupCandidates(project.candidates, { level: 'close' }).success?.['calm']?.close[0]?.id).toBe('c3');
    expect(groupCandidates(project.candidates, { tag: 'special' }).success?.['happy']?.familiar[0]?.id).toBe('c2');
    expect(groupCandidates(project.candidates, { search: 'WAVE' }).success?.['happy']?.familiar[0]?.id).toBe('c2');
    expect(groupCandidates(project.candidates, { search: 'WAVE' }).error?.['sad']).toBeUndefined();
    expect(groupCandidates(project.candidates, { search: 'c4' }).error?.['sad']?.stranger[0]?.id).toBe('c4');
  });

  it('groupTemplates 按 Event → Mood → minLevel 分桶并支持过滤', () => {
    const project = groupingProject();
    const tree = groupTemplates(project.lineTemplates);
    expect(tree.success?.['neutral']?.stranger.map((t) => t.id)).toEqual(['t1']);
    expect(tree.success?.['happy']?.familiar.map((t) => t.id)).toEqual(['t2']);
    expect(tree.success?.['happy']?.close).toEqual([]);
    expect(tree.error?.['sad']?.close.map((t) => t.id)).toEqual(['t3']);
    expect(groupTemplates(project.lineTemplates, { event: 'success', mood: 'neutral' }).success?.['neutral']?.stranger).toHaveLength(1);
    expect(groupTemplates(project.lineTemplates, { tag: 'special' }).success?.['happy']?.familiar[0]?.id).toBe('t2');
    expect(groupTemplates(project.lineTemplates, { search: '难过' }).error?.['sad']?.close[0]?.id).toBe('t3');
  });

  it('candidatesAvailableAtLevel / templatesAvailableAtLevel 遵守阶段与心情门槛', () => {
    const project = groupingProject();
    expect(candidatesAvailableAtLevel(project.candidates, 'stranger', 'success').map((c) => c.id)).toEqual([
      'c1',
    ]);
    expect(candidatesAvailableAtLevel(project.candidates, 'familiar', 'success').map((c) => c.id)).toEqual([
      'c1',
      'c2',
    ]);
    expect(candidatesAvailableAtLevel(project.candidates, 'close', 'success').map((c) => c.id)).toEqual([
      'c1',
      'c2',
      'c3',
    ]);
    expect(candidatesAvailableAtLevel(project.candidates, 'familiar', 'success', 'happy').map((c) => c.id)).toEqual([
      'c1',
      'c2',
    ]);
    expect(candidatesAvailableAtLevel(project.candidates, 'close', 'success', 'calm').map((c) => c.id)).toEqual([
      'c1',
      'c3',
    ]);

    expect(templatesAvailableAtLevel(project.lineTemplates, 'stranger', 'success').map((t) => t.id)).toEqual([
      't1',
    ]);
    expect(templatesAvailableAtLevel(project.lineTemplates, 'familiar', 'success').map((t) => t.id)).toEqual([
      't1',
      't2',
    ]);
    expect(
      templatesAvailableAtLevel(project.lineTemplates, 'familiar', 'success', 'happy').map((t) => t.id),
    ).toEqual(['t2']);
    expect(templatesAvailableAtLevel(project.lineTemplates, 'stranger', 'error')).toEqual([]);
  });
});
