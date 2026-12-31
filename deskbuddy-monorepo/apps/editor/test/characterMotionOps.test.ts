import { describe, expect, it } from 'vitest';
import { evaluateTrackKeys, validateCharacterModel } from '@deskbuddy/core';
import type {
  CharacterModelDocument,
  CharacterMotion,
  CharacterParameterDef,
  CharacterTrack,
} from '@deskbuddy/types';
import {
  MAX_KEYS_PER_TRACK,
  addMotionEvent,
  addMotionKey,
  addMotionTrack,
  alignMotionTrackEndpoints,
  collectMotionEventsBetween,
  createMotion,
  deleteMotion,
  deleteMotionKey,
  describeMotionEvent,
  duplicateMotion,
  evaluateMotionTrackAt,
  formatActionLabel,
  getActionUsage,
  getMotionReferences,
  listActionOptions,
  motionLocalTimeMs,
  motionToMetadataFields,
  motionToTagFields,
  moveMotionKey,
  removeMotionEvent,
  removeMotionTrack,
  resolveActionExpressionAt,
  setIdleMotion,
  setMotionTrackMode,
  snapTimelineTime,
  suggestMotionId,
  trimMotionToDuration,
  updateMotionEvent,
  updateMotionKey,
  updateMotionMetadata,
  updateMotionTags,
  validateMotionDraft,
  validateMotionMetadataFields,
} from '../src/lib';
import type { CharacterModelProject, MotionMetadataFields } from '../src/lib';

function param(id: string, label: string, min: number, max: number, def: number): CharacterParameterDef {
  return { id, label, min, max, default: def };
}

function fixtureDocument(): CharacterModelDocument {
  return {
    formatVersion: '1.0',
    modelId: 'motion_test',
    name: '动作测试',
    canvas: { width: 300, height: 340, originX: 150, originY: 177 },
    images: [{ name: 'face', file: 'textures/face.png', width: 256, height: 256 }],
    parameters: [
      param('eye', '开眼', 0, 1, 1),
      param('angleX', '左右转头', -30, 30, 0),
      param('mouth', '张嘴', 0, 1, 0),
      param('hairSway', '头发摆动', -1, 1, 0),
    ],
    deformers: [],
    artMeshes: [],
    expressions: [
      { id: 'smile', name: '微笑', parameters: { mouth: 1 } },
      { id: 'wink', name: '眨眼', parameters: { eye: 0 } },
    ],
    physics: [
      {
        id: 'sway',
        inputs: [{ parameter: 'angleX', weight: 1 }],
        output: 'hairSway',
        stiffness: 0.5,
        damping: 1,
      },
    ],
    motions: [
      {
        id: 'idle_main',
        name: '待机',
        action: 'idle',
        durationMs: 2000,
        loop: true,
        loopCount: 0,
        weight: 100,
        fadeInMs: 120,
        fadeOutMs: 200,
        tracks: [
          {
            parameter: 'angleX',
            keys: [
              { t: 0, value: 0, easing: 'easeInOut' },
              { t: 1000, value: 10 },
              { t: 2000, value: 0 },
            ],
          },
        ],
        events: [{ timeMs: 0, type: 'expression', expressionId: 'smile' }],
      },
      {
        id: 'wave',
        name: '挥手',
        action: 'wave',
        durationMs: 1000,
        loop: false,
        loopCount: 1,
        weight: 10,
        tracks: [
          {
            parameter: 'eye',
            keys: [
              { t: 0, value: 1 },
              { t: 1000, value: 0 },
            ],
          },
        ],
        events: [{ timeMs: 200, type: 'effect', effect: 'sparkle' }],
      },
    ],
    defaults: { idleMotionId: 'idle_main' },
  };
}

function fixtureProject(): CharacterModelProject {
  return { document: fixtureDocument(), images: [], meta: { layers: {} } };
}

function projectWith(document: CharacterModelDocument): CharacterModelProject {
  return { document, images: [], meta: { layers: {} } };
}

function fieldsOf(motion: CharacterMotion): MotionMetadataFields {
  return motionToMetadataFields(motion);
}

function coreErrors(document: CharacterModelDocument): string[] {
  return validateCharacterModel(document).errors.map((issue) => `${issue.path}: ${issue.message}`);
}

function motionById(project: CharacterModelProject, id: string): CharacterMotion {
  const motion = project.document.motions.find((item) => item.id === id);
  if (!motion) throw new Error(`missing motion ${id}`);
  return motion;
}

function trackOf(project: CharacterModelProject, motionId: string, trackIndex: number): CharacterTrack {
  const track = motionById(project, motionId).tracks[trackIndex];
  if (!track) throw new Error(`missing track ${motionId}#${trackIndex}`);
  return track;
}

describe('动作元数据校验', () => {
  it('合法字段无错误无警告，重复 action 给出加权选择 warning', () => {
    const document = fixtureDocument();
    const waveFields = fieldsOf(motionById(projectWith(document), 'wave'));
    const clean = validateMotionMetadataFields(waveFields, document.motions, { ignoreId: 'wave' });
    expect(clean.errors).toEqual([]);
    expect(clean.warnings).toEqual([]);

    const idleFields = fieldsOf(motionById(projectWith(document), 'idle_main'));
    const withSecondIdle = [
      ...document.motions,
      { id: 'idle_other', action: 'idle', durationMs: 500, loop: true, tracks: [] } as CharacterMotion,
    ];
    const dup = validateMotionMetadataFields(idleFields, withSecondIdle, { ignoreId: 'idle_main' });
    expect(dup.errors).toEqual([]);
    expect(dup.warnings.join('')).toContain('加权随机');
    expect(dup.warnings.join('')).toContain('总权重 110');
    // 忽略自身后不应再报重复
    const noIgnore = validateMotionMetadataFields(idleFields, document.motions, { ignoreId: 'wave' });
    expect(noIgnore.errors.join('')).toContain('已存在 id');
  });

  it('校验 id/action/duration/loopCount/weight/fade 范围', () => {
    const document = fixtureDocument();
    const bad: MotionMetadataFields = {
      id: '1bad',
      name: 'x'.repeat(65),
      action: '9no',
      durationMs: 50,
      loop: false,
      loopCount: 2,
      weight: 0,
      fadeInMs: -1,
      fadeOutMs: 9999,
    };
    const result = validateMotionMetadataFields(bad, document.motions);
    const text = result.errors.join('；');
    expect(text).toContain('id 必须匹配');
    expect(text).toContain('名称长度');
    expect(text).toContain('action 必须匹配');
    expect(text).toContain('durationMs');
    expect(text).toContain('非循环动作的 loopCount 必须为 1');
    expect(text).toContain('weight');
    expect(text).toContain('fadeInMs');
    expect(text).toContain('fadeOutMs');
  });

  it('motionToMetadataFields / motionToTagFields 处理缺省值', () => {
    const minimal: CharacterMotion = {
      id: 'm',
      action: 'wave',
      durationMs: 500,
      tracks: [],
    };
    expect(motionToMetadataFields(minimal)).toEqual({
      id: 'm',
      name: '',
      action: 'wave',
      durationMs: 500,
      loop: false,
      loopCount: 1,
      weight: 10,
      fadeInMs: 0,
      fadeOutMs: 0,
    });
    expect(motionToTagFields(minimal)).toEqual({ moods: [], events: [], minLevel: '' });
  });
});

describe('动作增删改与复制', () => {
  it('suggestMotionId 返回未被占用的 motion_N', () => {
    expect(suggestMotionId([])).toBe('motion_1');
    expect(suggestMotionId([{ id: 'motion_1', action: 'wave', durationMs: 500, tracks: [] }])).toBe('motion_2');
  });

  it('无待机动作时新建默认使用 idle 并写入 defaults.idleMotionId', () => {
    const project = projectWith({ ...fixtureDocument(), motions: [], defaults: {} });
    const result = createMotion(project);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.motion.action).toBe('idle');
    expect(result.motion.loop).toBe(true);
    expect(result.motion.loopCount).toBe(0);
    expect(result.motion.id).toBe('motion_1');
    expect(result.project.document.defaults?.idleMotionId).toBe('motion_1');
    expect(coreErrors(result.project.document)).toEqual([]);
  });

  it('已有 idle 动作时新建默认使用 custom，且不覆盖待机指定', () => {
    const project = fixtureProject();
    const result = createMotion(project);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.motion.action).toBe('custom');
    expect(result.motion.loop).toBe(false);
    expect(result.motion.loopCount).toBe(1);
    expect(result.project.document.defaults?.idleMotionId).toBe('idle_main');
    expect(result.project.document.motions).toHaveLength(3);
    expect(coreErrors(result.project.document)).toEqual([]);
  });

  it('新建时非法参数返回错误且不修改工程', () => {
    const project = fixtureProject();
    const result = createMotion(project, { durationMs: 20 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('durationMs');
    expect(project.document.motions).toHaveLength(2);
  });

  it('新建自定义 id 时自动去重', () => {
    const project = fixtureProject();
    const result = createMotion(project, { id: 'wave', name: '自定义', action: 'custom', durationMs: 800 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.motion.id).toBe('wave_2');
    expect(result.motion.durationMs).toBe(800);
    expect(result.motion.name).toBe('自定义');
  });

  it('duplicateMotion 深拷贝轨道与事件、生成唯一 id 并插入原动作之后', () => {
    const project = fixtureProject();
    const result = duplicateMotion(project, 'wave');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.motion.id).toBe('wave_copy');
    expect(result.motion.name).toBe('挥手 副本');
    expect(result.motionIndex).toBe(2);
    expect(result.project.document.motions.map((m) => m.id)).toEqual(['idle_main', 'wave', 'wave_copy']);
    result.motion.tracks[0]!.keys[0]!.value = 0;
    expect(motionById(result.project, 'wave').tracks[0]!.keys[0]!.value).toBe(1);
    expect(result.warnings.join('')).toContain('加权随机');
    expect(coreErrors(result.project.document)).toEqual([]);
  });

  it('duplicateMotion 连续复制与不存在动作', () => {
    const first = duplicateMotion(fixtureProject(), 'wave');
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = duplicateMotion(first.project, 'wave');
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.motion.id).toBe('wave_copy_2');
    expect(duplicateMotion(fixtureProject(), 'nope').ok).toBe(false);
  });

  it('deleteMotion 清除显式待机指定并回退到首个 idle 动作', () => {
    const project = fixtureProject();
    const result = deleteMotion(project, 'idle_main');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.removed.id).toBe('idle_main');
    expect(result.wasIdleMotion).toBe(true);
    expect(result.wasExplicitIdle).toBe(true);
    expect(result.project.document.defaults?.idleMotionId).toBeNull();
    expect(result.nextIdleMotionId).toBeNull();
    expect(coreErrors(result.project.document)).toEqual([]);
  });

  it('deleteMotion 存在其它 idle 动作时回退到它', () => {
    const project = fixtureProject();
    const doc = project.document;
    const extra: CharacterMotion = {
      id: 'idle_alt',
      action: 'idle',
      durationMs: 500,
      loop: true,
      loopCount: 0,
      tracks: [],
    };
    const withAlt = projectWith({ ...doc, motions: [...doc.motions, extra], defaults: { idleMotionId: 'idle_alt' } });
    const result = deleteMotion(withAlt, 'idle_alt');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.wasIdleMotion).toBe(true);
    expect(result.nextIdleMotionId).toBe('idle_main');
    expect(deleteMotion(fixtureProject(), 'nope').ok).toBe(false);
  });
});

describe('动作元数据更新与时长裁剪', () => {
  it('重命名动作 id 时联动更新 defaults.idleMotionId', () => {
    const project = fixtureProject();
    const fields = { ...fieldsOf(motionById(project, 'idle_main')), id: 'idle_renamed', name: '新待机' };
    const result = updateMotionMetadata(project, 'idle_main', fields);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.renamedFrom).toBe('idle_main');
    expect(result.motion.id).toBe('idle_renamed');
    expect(result.project.document.defaults?.idleMotionId).toBe('idle_renamed');
    expect(motionById(result.project, 'idle_renamed').name).toBe('新待机');
    expect(coreErrors(result.project.document)).toEqual([]);
  });

  it('非循环动作拒绝 loopCount≠1，空名称移除 name', () => {
    const project = fixtureProject();
    const base = fieldsOf(motionById(project, 'wave'));
    const badLoop = updateMotionMetadata(project, 'wave', { ...base, loopCount: 5 });
    expect(badLoop.ok).toBe(false);
    if (!badLoop.ok) expect(badLoop.error).toContain('非循环动作的 loopCount 必须为 1');

    const result = updateMotionMetadata(project, 'wave', { ...base, name: '', loopCount: 1 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.motion.loopCount).toBe(1);
    expect(result.motion.name).toBeUndefined();
    expect(coreErrors(result.project.document)).toEqual([]);
  });

  it('缩短时长导致越界时未确认返回 needsCleanup 且不改动工程', () => {
    const project = fixtureProject();
    const fields = { ...fieldsOf(motionById(project, 'idle_main')), durationMs: 500 };
    const result = updateMotionMetadata(project, 'idle_main', fields);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.needsCleanup).toBe(true);
    expect(project.document.motions[0]!.durationMs).toBe(2000);
  });

  it('确认 cleanup 后移除越界关键帧与事件，全部越界的轨道首帧夹持到新时长', () => {
    const project = fixtureProject();
    const doc = project.document;
    const late: CharacterMotion = {
      id: 'late_motion',
      action: 'wave',
      durationMs: 1000,
      loop: false,
      loopCount: 1,
      tracks: [
        {
          parameter: 'eye',
          keys: [
            { t: 800, value: 1 },
            { t: 900, value: 0.5 },
          ],
        },
      ],
      events: [
        { timeMs: 200, type: 'effect', effect: 'sparkle' },
        { timeMs: 850, type: 'effect', effect: 'heart' },
      ],
    };
    const withLate = projectWith({ ...doc, motions: [...doc.motions, late] });
    const fields = { ...fieldsOf(late), durationMs: 500 };
    const result = updateMotionMetadata(withLate, 'late_motion', fields, { cleanup: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const motion = motionById(result.project, 'late_motion');
    expect(motion.durationMs).toBe(500);
    // 800、900 两个关键帧均越界 → 首帧 800 夹持到新时长 500
    expect(motion.tracks[0]!.keys).toEqual([{ t: 500, value: 1 }]);
    expect(motion.events).toEqual([{ timeMs: 200, type: 'effect', effect: 'sparkle' }]);
    expect(result.warnings.join('')).toContain('首帧夹持');
    expect(coreErrors(result.project.document)).toEqual([]);
  });

  it('缩短时长保留范围内关键帧并移除越界项', () => {
    const project = fixtureProject();
    const fields = { ...fieldsOf(motionById(project, 'idle_main')), durationMs: 500 };
    const result = updateMotionMetadata(project, 'idle_main', fields, { cleanup: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const motion = motionById(result.project, 'idle_main');
    expect(motion.durationMs).toBe(500);
    expect(motion.tracks[0]!.keys).toEqual([{ t: 0, value: 0, easing: 'easeInOut' }]);
    expect(motion.events).toEqual([{ timeMs: 0, type: 'expression', expressionId: 'smile' }]);
    expect(coreErrors(result.project.document)).toEqual([]);
  });

  it('缩短时长仅移除部分越界关键帧与事件', () => {
    const project = fixtureProject();
    const doc = project.document;
    const extra: CharacterMotion = {
      id: 'long_motion',
      action: 'wave',
      durationMs: 1000,
      loop: false,
      loopCount: 1,
      tracks: [
        {
          parameter: 'eye',
          keys: [
            { t: 0, value: 1 },
            { t: 400, value: 0.5 },
            { t: 900, value: 0 },
          ],
        },
      ],
      events: [
        { timeMs: 100, type: 'effect', effect: 'sparkle' },
        { timeMs: 800, type: 'effect', effect: 'heart' },
      ],
    };
    const withExtra = projectWith({ ...doc, motions: [...doc.motions, extra] });
    const fields = { ...fieldsOf(extra), durationMs: 500 };
    const result = updateMotionMetadata(withExtra, 'long_motion', fields, { cleanup: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const motion = motionById(result.project, 'long_motion');
    expect(motion.tracks[0]!.keys.map((key) => key.t)).toEqual([0, 400]);
    expect(motion.events).toEqual([{ timeMs: 100, type: 'effect', effect: 'sparkle' }]);
    expect(result.warnings.join('')).toContain('移除 1 个关键帧');
    expect(result.warnings.join('')).toContain('1 个事件');
    expect(coreErrors(result.project.document)).toEqual([]);
  });

  it('显式待机动作改为非 idle action 时给出 warning', () => {
    const project = fixtureProject();
    const fields = { ...fieldsOf(motionById(project, 'idle_main')), action: 'custom' };
    const result = updateMotionMetadata(project, 'idle_main', fields);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings.join('')).toContain('action 不是 "idle"');
  });

  it('更新不存在的动作或非法字段返回错误', () => {
    const project = fixtureProject();
    expect(updateMotionMetadata(project, 'nope', fieldsOf(motionById(project, 'wave'))).ok).toBe(false);
    expect(
      updateMotionMetadata(project, 'wave', { ...fieldsOf(motionById(project, 'wave')), weight: 200 }).ok,
    ).toBe(false);
  });

  it('trimMotionToDuration 保留范围内内容并统计移除数量', () => {
    const motion: CharacterMotion = {
      id: 'trim',
      action: 'wave',
      durationMs: 1000,
      tracks: [
        {
          parameter: 'eye',
          keys: [
            { t: 100, value: 1 },
            { t: 800, value: 0 },
          ],
        },
      ],
      events: [
        { timeMs: 50, type: 'effect', effect: 'sparkle' },
        { timeMs: 900, type: 'effect', effect: 'heart' },
      ],
    };
    const trimmed = trimMotionToDuration(motion, 500);
    expect(trimmed.tracks[0]!.keys).toEqual([{ t: 100, value: 1 }]);
    expect(trimmed.removedKeys).toBe(1);
    expect(trimmed.removedEvents).toBe(1);
    expect(trimmed.clampedTracks).toBe(0);
    expect(trimmed.events).toEqual([{ timeMs: 50, type: 'effect', effect: 'sparkle' }]);
  });
});

describe('待机动作指定与标签', () => {
  it('setIdleMotion 指定非 idle 动作给出 warning，清除后回退并提示', () => {
    const project = fixtureProject();
    const setWave = setIdleMotion(project, 'wave');
    expect(setWave.ok).toBe(true);
    if (!setWave.ok) return;
    expect(setWave.effectiveIdleMotionId).toBe('wave');
    expect(setWave.warnings.join('')).toContain('action 不是 "idle"');

    const cleared = setIdleMotion(project, null);
    expect(cleared.ok).toBe(true);
    if (!cleared.ok) return;
    expect(cleared.project.document.defaults?.idleMotionId).toBeNull();
    expect(cleared.effectiveIdleMotionId).toBe('idle_main');
    expect(cleared.warnings.join('')).toContain('回退');
  });

  it('setIdleMotion 指定不存在动作返回错误', () => {
    const result = setIdleMotion(fixtureProject(), 'nope');
    expect(result.ok).toBe(false);
  });

  it('updateMotionTags 去重写入并按需移除 tags', () => {
    const project = fixtureProject();
    const updated = updateMotionTags(project, 'wave', {
      moods: ['happy', 'happy', 'sad'],
      events: ['success'],
      minLevel: 'familiar',
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.motion.tags).toEqual({
      moods: ['happy', 'sad'],
      events: ['success'],
      minLevel: 'familiar',
    });
    expect(coreErrors(updated.project.document)).toEqual([]);

    const cleared = updateMotionTags(updated.project, 'wave', { moods: [], events: [], minLevel: '' });
    expect(cleared.ok).toBe(true);
    if (!cleared.ok) return;
    expect(cleared.motion.tags).toBeUndefined();
    expect(coreErrors(cleared.project.document)).toEqual([]);
  });

  it('updateMotionTags 拒绝非法标签值', () => {
    const bad = updateMotionTags(fixtureProject(), 'wave', {
      moods: ['nope' as never],
      events: [],
      minLevel: '',
    });
    expect(bad.ok).toBe(false);
  });
});

describe('动作引用与 action 汇总', () => {
  it('getMotionReferences 汇总待机、同 action、事件与物理冲突', () => {
    const document = fixtureDocument();
    const doc: CharacterModelDocument = {
      ...document,
      motions: document.motions.map((motion) =>
        motion.id === 'wave'
          ? {
              ...motion,
              tracks: [
                ...motion.tracks,
                { parameter: 'hairSway', keys: [{ t: 0, value: 0 }] },
              ],
              events: [
                { timeMs: 100, type: 'effect', effect: 'rainbow' },
                { timeMs: 200, type: 'effect', effect: 'sparkle' },
                { timeMs: 300, type: 'expression', expressionId: 'wink' },
                { timeMs: 400, type: 'expression', expressionId: 'missing' },
              ],
            }
          : motion,
      ),
    };
    const refs = getMotionReferences(doc, 'wave');
    expect(refs.isExplicitIdle).toBe(false);
    expect(refs.isEffectiveIdle).toBe(false);
    expect(refs.eventExpressionIds).toEqual([
      { index: 2, expressionId: 'wink', exists: true },
      { index: 3, expressionId: 'missing', exists: false },
    ]);
    expect(refs.unknownEffectEvents).toEqual([{ index: 0, effect: 'rainbow' }]);
    expect(refs.physicsOutputTracks).toEqual(['hairSway']);

    const idleRefs = getMotionReferences(doc, 'idle_main');
    expect(idleRefs.isExplicitIdle).toBe(true);
    expect(idleRefs.isEffectiveIdle).toBe(true);
  });

  it('getMotionReferences 统计同 action 其它动作与权重', () => {
    const document = fixtureDocument();
    const doc: CharacterModelDocument = {
      ...document,
      motions: document.motions.map((motion) =>
        motion.id === 'idle_main' ? { ...motion, weight: 40 } : motion,
      ),
    };
    const waveRefs = getMotionReferences(doc, 'wave');
    expect(waveRefs.sameActionMotions).toEqual([]);
    const idleRefs = getMotionReferences(doc, 'idle_main');
    expect(idleRefs.sameActionMotions).toEqual([]);
    const withSecondIdle: CharacterModelDocument = {
      ...doc,
      motions: [
        ...doc.motions,
        { id: 'idle_other', name: '待机二', action: 'idle', durationMs: 500, loop: true, tracks: [] },
      ],
    };
    expect(getMotionReferences(withSecondIdle, 'idle_main').sameActionMotions).toEqual([
      { id: 'idle_other', name: '待机二', weight: 10 },
    ]);
  });

  it('getActionUsage / listActionOptions / formatActionLabel', () => {
    const document = fixtureDocument();
    const usage = getActionUsage(document);
    expect(usage).toEqual([
      { action: 'idle', motionIds: ['idle_main'], totalWeight: 100 },
      { action: 'wave', motionIds: ['wave'], totalWeight: 10 },
    ]);
    const options = listActionOptions(document);
    expect(options).toContain('idle');
    expect(options).toContain('wave');
    expect(new Set(options).size).toBe(options.length);
    expect(formatActionLabel('wave')).toContain('挥手');
    expect(formatActionLabel('myCustom')).toBe('myCustom');
  });
});

describe('轨道与关键帧操作', () => {
  it('addMotionTrack 创建首尾两帧默认值并写入轨道', () => {
    const project = fixtureProject();
    const result = addMotionTrack(project, 'wave', 'mouth');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.trackIndex).toBe(1);
    expect(trackOf(result.project, 'wave', 1)).toEqual({
      parameter: 'mouth',
      mode: 'override',
      keys: [
        { t: 0, value: 0, easing: 'linear' },
        { t: 1000, value: 0, easing: 'linear' },
      ],
    });
    expect(coreErrors(result.project.document)).toEqual([]);
  });

  it('addMotionTrack 拒绝重复参数/未声明参数，物理输出参数给出 warning', () => {
    const project = fixtureProject();
    expect(addMotionTrack(project, 'wave', 'eye').ok).toBe(false);
    expect(addMotionTrack(project, 'wave', 'missing').ok).toBe(false);
    const physics = addMotionTrack(project, 'wave', 'hairSway', { mode: 'add', initialValue: 99 });
    expect(physics.ok).toBe(true);
    if (!physics.ok) return;
    expect(physics.warnings.join('')).toContain('物理输出');
    const track = trackOf(physics.project, 'wave', 1);
    expect(track.mode).toBe('add');
    expect(track.keys[0]!.value).toBe(1);
    expect(track.keys[1]!.t).toBe(1000);
  });

  it('removeMotionTrack 与 setMotionTrackMode', () => {
    const project = fixtureProject();
    const removed = removeMotionTrack(project, 'wave', 0);
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(motionById(removed.project, 'wave').tracks).toEqual([]);
    expect(removeMotionTrack(project, 'wave', 5).ok).toBe(false);

    const added = addMotionTrack(project, 'wave', 'mouth');
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const toAdd = setMotionTrackMode(added.project, 'wave', 1, 'add');
    expect(toAdd.ok).toBe(true);
    if (!toAdd.ok) return;
    expect(trackOf(toAdd.project, 'wave', 1).mode).toBe('add');
  });

  it('addMotionKey 按时间排序插入并插值当前值，支持吸附', () => {
    const project = fixtureProject();
    const result = addMotionKey(project, 'wave', 0, 537, { snapMs: 100 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.keyIndex).toBe(1);
    expect(result.key).toEqual({ t: 500, value: 0.5, easing: 'linear' });
    const keys = trackOf(result.project, 'wave', 0).keys;
    expect(keys.map((key) => key.t)).toEqual([0, 500, 1000]);
    expect(coreErrors(result.project.document)).toEqual([]);
  });

  it('addMotionKey 拒绝重复时间、越界值与不存在轨道', () => {
    const project = fixtureProject();
    expect(addMotionKey(project, 'wave', 0, 0).ok).toBe(false);
    expect(addMotionKey(project, 'wave', 0, 500, { value: 5 }).ok).toBe(false);
    expect(addMotionKey(project, 'wave', 9, 500).ok).toBe(false);
    expect(addMotionKey(project, 'wave', 0, Number.NaN).ok).toBe(false);
  });

  it('addMotionKey 受单轨关键帧上限约束', () => {
    const project = fixtureProject();
    const many = Array.from({ length: MAX_KEYS_PER_TRACK }, (_, index) => ({
      t: index * 4,
      value: 0.5,
    }));
    const doc = project.document;
    const full = projectWith({
      ...doc,
      motions: doc.motions.map((motion) =>
        motion.id === 'wave' ? { ...motion, tracks: [{ parameter: 'eye', keys: many }] } : motion,
      ),
    });
    expect(addMotionKey(full, 'wave', 0, 1000).ok).toBe(false);
  });

  it('updateMotionKey 校验相邻时间顺序、数值范围与缓动', () => {
    const project = fixtureProject();
    const ok = updateMotionKey(project, 'wave', 0, 0, { timeMs: 200, value: 0.8, easing: 'easeIn' });
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.key).toEqual({ t: 200, value: 0.8, easing: 'easeIn' });

    const tooLate = updateMotionKey(project, 'wave', 0, 0, { timeMs: 1000 });
    expect(tooLate.ok).toBe(false);
    if (!tooLate.ok) expect(tooLate.error).toContain('小于后一个关键帧');
    const tooEarly = updateMotionKey(project, 'wave', 0, 1, { timeMs: 0 });
    expect(tooEarly.ok).toBe(false);
    if (!tooEarly.ok) expect(tooEarly.error).toContain('大于前一个关键帧');
    expect(updateMotionKey(project, 'wave', 0, 0, { value: 2 }).ok).toBe(false);
    expect(updateMotionKey(project, 'wave', 0, 0, { easing: 'bounce' as never }).ok).toBe(false);
  });

  it('updateMotionKey 支持吸附后更新', () => {
    const project = fixtureProject();
    const result = updateMotionKey(project, 'wave', 0, 0, { timeMs: 137 }, { snapMs: 100 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.key.t).toBe(100);
  });

  it('moveMotionKey 在相邻关键帧间夹持并支持吸附与无操作', () => {
    const project = fixtureProject();
    const added = addMotionKey(project, 'wave', 0, 500);
    expect(added.ok).toBe(true);
    if (!added.ok) return;

    const moved = moveMotionKey(added.project, 'wave', 0, 1, 137, { snapMs: 100 });
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.timeMs).toBe(100);
    expect(trackOf(moved.project, 'wave', 0).keys.map((key) => key.t)).toEqual([0, 100, 1000]);

    const clampedLow = moveMotionKey(added.project, 'wave', 0, 1, -20, { snapMs: 100 });
    expect(clampedLow.ok).toBe(true);
    if (!clampedLow.ok) return;
    expect(clampedLow.timeMs).toBe(1);
    const clampedHigh = moveMotionKey(added.project, 'wave', 0, 1, 5000, { snapMs: 100 });
    expect(clampedHigh.ok).toBe(true);
    if (!clampedHigh.ok) return;
    expect(clampedHigh.timeMs).toBe(999);

    const noop = moveMotionKey(added.project, 'wave', 0, 1, 500);
    expect(noop.ok).toBe(true);
    if (!noop.ok) return;
    expect(noop.project).toBe(added.project);
  });

  it('deleteMotionKey 保留至少一个关键帧', () => {
    const project = fixtureProject();
    const single = deleteMotionKey(project, 'wave', 0, 1);
    expect(single.ok).toBe(true);
    if (!single.ok) return;
    expect(trackOf(single.project, 'wave', 0).keys).toEqual([{ t: 0, value: 1 }]);
    const blocked = deleteMotionKey(single.project, 'wave', 0, 0);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error).toContain('至少保留 1 个关键帧');
    expect(deleteMotionKey(project, 'wave', 0, 9).ok).toBe(false);
  });

  it('alignMotionTrackEndpoints 对齐首尾关键帧并补全单帧轨道', () => {
    const project = fixtureProject();
    const doc = project.document;
    const mid: CharacterMotion = {
      id: 'mid',
      action: 'wave',
      durationMs: 1000,
      tracks: [
        {
          parameter: 'eye',
          keys: [
            { t: 100, value: 1 },
            { t: 400, value: 0.5 },
            { t: 600, value: 0 },
          ],
        },
        { parameter: 'mouth', keys: [{ t: 300, value: 0.5 }] },
      ],
    };
    const withMid = projectWith({ ...doc, motions: [...doc.motions, mid] });

    const first = alignMotionTrackEndpoints(withMid, 'mid', 0);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.changed).toBe(true);
    expect(trackOf(first.project, 'mid', 0).keys.map((key) => key.t)).toEqual([0, 400, 1000]);
    expect(coreErrors(first.project.document)).toEqual([]);

    const again = alignMotionTrackEndpoints(first.project, 'mid', 0);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.changed).toBe(false);
    expect(again.project).toBe(first.project);

    const single = alignMotionTrackEndpoints(withMid, 'mid', 1);
    expect(single.ok).toBe(true);
    if (!single.ok) return;
    expect(trackOf(single.project, 'mid', 1).keys).toEqual([
      { t: 0, value: 0.5 },
      { t: 1000, value: 0.5 },
    ]);
  });
});

describe('动作事件编辑', () => {
  it('addMotionEvent 按时间插入并返回下标，未知特效给出 warning', () => {
    const project = fixtureProject();
    const expr = addMotionEvent(project, 'wave', { timeMs: 100, type: 'expression', expressionId: 'wink' });
    expect(expr.ok).toBe(true);
    if (!expr.ok) return;
    expect(expr.eventIndex).toBe(0);
    expect(expr.warnings).toEqual([]);
    const events = motionById(expr.project, 'wave').events!;
    expect(events.map((event) => event.timeMs)).toEqual([100, 200]);

    const unknown = addMotionEvent(expr.project, 'wave', { timeMs: 300, type: 'effect', effect: 'rainbow' });
    expect(unknown.ok).toBe(true);
    if (!unknown.ok) return;
    expect(unknown.warnings.join('')).toContain('未知特效');
    expect(unknown.eventIndex).toBe(2);
    expect(coreErrors(unknown.project.document)).toEqual([]);
  });

  it('addMotionEvent 拒绝空特效、不存在表情与越界时间', () => {
    const project = fixtureProject();
    expect(addMotionEvent(project, 'wave', { timeMs: 100, type: 'effect', effect: '  ' }).ok).toBe(false);
    expect(addMotionEvent(project, 'wave', { timeMs: 100, type: 'expression', expressionId: 'nope' }).ok).toBe(false);
    expect(addMotionEvent(project, 'wave', { timeMs: 1500, type: 'effect', effect: 'heart' }).ok).toBe(false);
    expect(addMotionEvent(project, 'wave', { timeMs: -1, type: 'effect', effect: 'heart' }).ok).toBe(false);
  });

  it('updateMotionEvent 支持切换类型、改时间后重排并返回新下标', () => {
    const project = fixtureProject();
    const added = addMotionEvent(project, 'wave', { timeMs: 100, type: 'expression', expressionId: 'wink' });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    // 事件顺序: [expr@100, effect@200]，把 effect@200 改到 50 并切换为表情
    const switched = updateMotionEvent(added.project, 'wave', 1, {
      timeMs: 50,
      type: 'expression',
      expressionId: 'smile',
    });
    expect(switched.ok).toBe(true);
    if (!switched.ok) return;
    expect(switched.eventIndex).toBe(0);
    expect(switched.event).toEqual({ timeMs: 50, type: 'expression', expressionId: 'smile' });
    const events = motionById(switched.project, 'wave').events!;
    expect(events.map((event) => event.type)).toEqual(['expression', 'expression']);

    // 切换回特效
    const back = updateMotionEvent(switched.project, 'wave', 0, { type: 'effect', effect: 'heart' });
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.event).toEqual({ timeMs: 50, type: 'effect', effect: 'heart' });
    expect(coreErrors(back.project.document)).toEqual([]);
  });

  it('updateMotionEvent 校验切换缺少目标与非法时间', () => {
    const project = fixtureProject();
    expect(updateMotionEvent(project, 'wave', 0, { type: 'expression' }).ok).toBe(false);
    expect(updateMotionEvent(project, 'wave', 0, { type: 'effect', effect: '' }).ok).toBe(false);
    expect(updateMotionEvent(project, 'wave', 0, { timeMs: 5000 }).ok).toBe(false);
    expect(updateMotionEvent(project, 'wave', 9, { timeMs: 100 }).ok).toBe(false);

    const added = addMotionEvent(project, 'wave', { timeMs: 100, type: 'expression', expressionId: 'wink' });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(updateMotionEvent(added.project, 'wave', 0, { type: 'effect' }).ok).toBe(false);
  });

  it('removeMotionEvent 删除指定事件', () => {
    const project = fixtureProject();
    const removed = removeMotionEvent(project, 'wave', 0);
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(motionById(removed.project, 'wave').events).toEqual([]);
    expect(removeMotionEvent(project, 'wave', 3).ok).toBe(false);
  });

  it('describeMotionEvent 输出可读描述与缺失提示', () => {
    const document = fixtureDocument();
    expect(describeMotionEvent(document, { timeMs: 200, type: 'effect', effect: 'sparkle' })).toBe('0.20s · 特效 sparkle');
    expect(describeMotionEvent(document, { timeMs: 200, type: 'effect', effect: 'rainbow' })).toContain('未识别');
    expect(describeMotionEvent(document, { timeMs: 0, type: 'expression', expressionId: 'smile' })).toBe('0.00s · 表情 微笑');
    expect(describeMotionEvent(document, { timeMs: 0, type: 'expression', expressionId: 'gone' })).toContain('缺失');
  });
});

describe('时间轴求值、吸附与事件预览', () => {
  it('snapTimelineTime 吸附并夹持到时长范围', () => {
    expect(snapTimelineTime(537, 1000, 100)).toBe(500);
    expect(snapTimelineTime(560, 1000, 100)).toBe(600);
    expect(snapTimelineTime(5000, 1000, 100)).toBe(1000);
    expect(snapTimelineTime(-20, 1000, 100)).toBe(0);
    expect(snapTimelineTime(537, 1000)).toBe(537);
    expect(snapTimelineTime(536.6, 1000, 0)).toBe(537);
    expect(snapTimelineTime(Number.NaN, 1000, 100)).toBe(0);
  });

  it('motionLocalTimeMs 循环取模、非循环夹持', () => {
    const idle = motionById(fixtureProject(), 'idle_main');
    expect(motionLocalTimeMs(idle, 2500)).toBe(500);
    expect(motionLocalTimeMs(idle, -500)).toBe(1500);
    expect(motionLocalTimeMs(idle, 2500, false)).toBe(2000);
    const wave = motionById(fixtureProject(), 'wave');
    expect(motionLocalTimeMs(wave, 1500)).toBe(1000);
    expect(motionLocalTimeMs(wave, 400, true)).toBe(400);
  });

  it('evaluateMotionTrackAt 与 core evaluateTrackKeys 同源', () => {
    const track = trackOf(fixtureProject(), 'idle_main', 0);
    for (const t of [0, 250, 1000, 1500, 2000]) {
      expect(evaluateMotionTrackAt(track, t)).toBe(evaluateTrackKeys(track.keys, t));
    }
    expect(evaluateMotionTrackAt(track, 1000)).toBe(10);
    expect(evaluateMotionTrackAt({ parameter: 'eye', keys: [] }, 100)).toBeNull();
  });

  it('collectMotionEventsBetween 收集 (from, to] 区间事件', () => {
    const events = [
      { timeMs: 0, type: 'effect' as const, effect: 'heart' },
      { timeMs: 100, type: 'effect' as const, effect: 'sparkle' },
      { timeMs: 100, type: 'expression' as const, expressionId: 'wink' },
      { timeMs: 200, type: 'effect' as const, effect: 'stars' },
      { timeMs: 300, type: 'expression' as const, expressionId: 'smile' },
    ];
    expect(collectMotionEventsBetween(events, 0, 100).map((event) => event.timeMs)).toEqual([100, 100]);
    expect(collectMotionEventsBetween(events, 100, 200).map((event) => event.timeMs)).toEqual([200]);
    expect(collectMotionEventsBetween(events, 200, 100)).toEqual([]);
    expect(collectMotionEventsBetween(events, 300, 300)).toEqual([]);
  });

  it('resolveActionExpressionAt 取当前时间之前最近的表情事件并支持循环', () => {
    const motion: CharacterMotion = {
      id: 'expr_motion',
      action: 'wave',
      durationMs: 1000,
      loop: true,
      loopCount: 0,
      tracks: [],
      events: [
        { timeMs: 0, type: 'expression', expressionId: 'smile' },
        { timeMs: 400, type: 'expression', expressionId: 'wink' },
      ],
    };
    expect(resolveActionExpressionAt(motion, 399)).toBe('smile');
    expect(resolveActionExpressionAt(motion, 400)).toBe('wink');
    expect(resolveActionExpressionAt(motion, 1050)).toBe('smile');
    expect(resolveActionExpressionAt(motion, 1500)).toBe('wink');
    expect(resolveActionExpressionAt(motion, 1500, false)).toBe('wink');
    expect(resolveActionExpressionAt({ ...motion, events: [] }, 100)).toBeNull();
  });
});

describe('validateMotionDraft 与 core 校验口径', () => {
  it('合法动作草稿无错误且文档通过 core 校验', () => {
    const document = fixtureDocument();
    expect(coreErrors(document)).toEqual([]);
    for (const motion of document.motions) {
      const result = validateMotionDraft(motion, document);
      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([]);
    }
  });

  it('返回未声明参数、重复参数、越界关键帧、非法事件与标签错误', () => {
    const document = fixtureDocument();
    const bad: CharacterMotion = {
      id: 'idle_main',
      action: 'idle',
      durationMs: 1000,
      loop: true,
      loopCount: 0,
      weight: 10,
      tracks: [
        { parameter: 'ghost', keys: [{ t: 0, value: 0 }] },
        {
          parameter: 'eye',
          keys: [
            { t: 0, value: 1 },
            { t: 400, value: 0.5 },
            { t: 300, value: 0 },
            { t: 800, value: 8 },
            { t: 1100, value: 0 },
          ],
        },
        { parameter: 'eye', keys: [{ t: 0, value: 1 }] },
      ],
      events: [
        { timeMs: 200, type: 'expression', expressionId: 'missing' },
        { timeMs: 100, type: 'effect', effect: '' },
        { timeMs: 50, type: 'effect', effect: 'rainbow' },
        { timeMs: 50, type: 'unknown' as never, effect: 'x' } as never,
      ],
      tags: { moods: ['nope' as never], events: ['success'], minLevel: 'nope' as never },
    };
    const result = validateMotionDraft(bad, document);
    const text = result.errors.join('；');
    expect(text).toContain('重复');
    expect(text).toContain('未声明的参数');
    expect(text).toContain('超出参数');
    expect(text).toContain('严格递增');
    expect(text).toContain('不存在的表情');
    expect(text).toContain('特效名不能为空');
    expect(text).toContain('tags.moods');
    expect(text).toContain('tags.minLevel');
    expect(result.warnings.join('')).toContain('未识别的特效');
  });

  it('警告物理输出轨道与重复 action', () => {
    const document = fixtureDocument();
    const withPhysics = {
      ...document,
      motions: document.motions.map((motion) =>
        motion.id === 'wave'
          ? { ...motion, tracks: [{ parameter: 'hairSway', keys: [{ t: 0, value: 0 }] }] }
          : motion,
      ),
    };
    const wave = withPhysics.motions.find((motion) => motion.id === 'wave')!;
    expect(validateMotionDraft(wave, withPhysics).warnings.join('')).toContain('物理输出');
    const dup = { ...wave, id: 'wave2', action: 'wave' };
    const dupDoc = { ...withPhysics, motions: [...withPhysics.motions, dup] };
    expect(validateMotionDraft(dup, dupDoc).warnings.join('')).toContain('加权随机');
  });
});
