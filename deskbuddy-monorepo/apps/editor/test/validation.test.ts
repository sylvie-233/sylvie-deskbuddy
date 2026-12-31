import { describe, expect, it } from 'vitest';
import type {
  AssetMappingConfig,
  LineTemplate,
  LineTemplateFile,
  PerformanceCandidate,
  PerformancePoolFile,
  PerformanceTuningFile,
  PerformanceTuningOverride,
} from '@deskbuddy/types';
import { buildAtlasDocument } from '../src/lib/atlas';
import {
  DEFAULT_ASSET_FALLBACK_CHAIN,
  DEFAULT_TUNING,
  EDITOR_FORMAT_VERSION,
  resolvePerformanceTuning,
} from '../src/lib/constants';
import {
  addFrame,
  addLineTemplate,
  addCandidate,
  removeMappingEntry,
  setMappingEntry,
  updateAnimation,
  updateCandidate,
  updateTuningOverride,
  type AnimationAsset,
  type EditorProject,
} from '../src/lib/project';
import {
  hasErrors,
  summarizeIssues,
  validateAtlasDocument,
  validateLineTemplatesFile,
  validatePerformancePoolFile,
  validateProject,
  validateTuningFile,
  type ValidationIssue,
} from '../src/lib/validation';
import {
  createValidProject,
  jsonClone,
  makeCandidate,
  makeFrame,
  withCandidates,
} from './helpers';

function errors(issues: readonly ValidationIssue[]): ValidationIssue[] {
  return issues.filter((issue) => issue.severity === 'error');
}

function warnings(issues: readonly ValidationIssue[]): ValidationIssue[] {
  return issues.filter((issue) => issue.severity === 'warn');
}

function errorCodes(issues: readonly ValidationIssue[]): string[] {
  return errors(issues).map((issue) => issue.code);
}

function warningCodes(issues: readonly ValidationIssue[]): string[] {
  return warnings(issues).map((issue) => issue.code);
}

function errorPaths(issues: readonly ValidationIssue[]): string[] {
  return errors(issues).map((issue) => issue.path ?? '');
}

function patchAt<T>(list: readonly T[], index: number, patch: Record<string, unknown>): T[] {
  return list.map((item, itemIndex) =>
    itemIndex === index ? ({ ...(item as unknown as Record<string, unknown>), ...patch } as unknown as T) : item,
  );
}

function withoutField<T>(list: readonly T[], index: number, field: string): T[] {
  return list.map((item, itemIndex) => {
    if (itemIndex !== index) return item;
    const copy = { ...(item as unknown as Record<string, unknown>) };
    delete copy[field];
    return copy as unknown as T;
  });
}

describe('validation validateProject 基准与工程级字段', () => {
  it('完全合法的工程返回零 error、零 warning', () => {
    expect(validateProject(createValidProject())).toEqual([]);
  });

  it('工程名为空、formatVersion 缺失或不匹配', () => {
    const base = createValidProject();
    expect(errorCodes(validateProject({ ...base, name: '   ' }))).toContain('PROJECT_NAME_EMPTY');
    expect(errorCodes(validateProject({ ...base, formatVersion: '2.0.0' }))).toContain('FORMAT_VERSION_MISMATCH');
    expect(errorCodes(validateProject({ ...base, formatVersion: '' }))).toContain('FORMAT_VERSION_MISMATCH');
    const noVersion = { ...base, formatVersion: undefined } as unknown as EditorProject;
    const issues = validateProject(noVersion);
    expect(errorCodes(issues)).toContain('FORMAT_VERSION_MISMATCH');
    expect(issues.find((issue) => issue.code === 'FORMAT_VERSION_MISMATCH')?.message).toContain('缺少');
  });

  it('deform.enabled 为 true 时给出 P2 预留 warning', () => {
    const base = createValidProject();
    const project = {
      ...base,
      deform: { ...base.deform, enabled: true as unknown as false },
    };
    const issues = validateProject(project);
    expect(errorCodes(issues)).toEqual([]);
    expect(warningCodes(issues)).toContain('DEFORM_RESERVED_DISABLED');
  });
});

describe('validation 帧校验', () => {
  it('无帧工程、id 重复/为空、名称为空/重复/非法字符、尺寸与锚点非法', () => {
    const base = createValidProject();
    expect(errorCodes(validateProject({ ...base, frames: [], animations: [] }))).toContain('NO_FRAMES');

    const duplicateId = addFrame(base, makeFrame('frame_idle_1', 'other_name'));
    expect(errorCodes(validateProject(duplicateId))).toContain('FRAME_ID_DUPLICATE');

    expect(errorCodes(validateProject({ ...base, frames: patchAt(base.frames, 0, { id: '' }) }))).toContain(
      'FRAME_ID_INVALID',
    );

    expect(errorCodes(validateProject({ ...base, frames: patchAt(base.frames, 0, { name: '   ' }) }))).toContain(
      'FRAME_NAME_EMPTY',
    );

    const duplicateName = validateProject({ ...base, frames: patchAt(base.frames, 1, { name: ' idle_1 ' }) });
    expect(errorCodes(duplicateName)).toContain('FRAME_NAME_DUPLICATE');
    expect(warningCodes(duplicateName)).toContain('FRAME_NAME_INVALID');

    const badName = validateProject({ ...base, frames: patchAt(base.frames, 1, { name: 'idle 2' }) });
    expect(errorCodes(badName)).toEqual([]);
    expect(warningCodes(badName)).toEqual(['FRAME_NAME_INVALID']);

    const badSize = validateProject({ ...base, frames: patchAt(base.frames, 0, { w: 0 }) });
    expect(errorCodes(badSize)).toContain('FRAME_SIZE_INVALID');
    const nanSize = validateProject({ ...base, frames: patchAt(base.frames, 0, { h: Number.NaN }) });
    expect(errorCodes(nanSize)).toContain('FRAME_SIZE_INVALID');

    const badAnchor = validateProject({
      ...base,
      frames: patchAt(base.frames, 0, { anchor: { x: 1.5, y: -0.1 } }),
    });
    expect(errorCodes(badAnchor)).toContain('FRAME_ANCHOR_INVALID');
    const missingAnchor = validateProject({
      ...base,
      frames: patchAt(base.frames, 0, { anchor: null }),
    });
    expect(errorCodes(missingAnchor)).toContain('FRAME_ANCHOR_INVALID');
  });

  it('未被任何动画引用的帧给出 FRAME_UNUSED warning', () => {
    const project = addFrame(createValidProject(), makeFrame('frame_idle_3', 'idle_3', { x: 128, y: 0 }));
    const issues = validateProject(project);
    expect(errorCodes(issues)).toEqual([]);
    expect(warningCodes(issues)).toContain('FRAME_UNUSED');
    expect(issues.find((issue) => issue.code === 'FRAME_UNUSED')?.path).toBe('frames[2]');
  });
});

describe('validation 动画校验', () => {
  function withAnimations(project: EditorProject, animations: AnimationAsset[]): EditorProject {
    return { ...project, animations };
  }

  it('id 重复/为空，名称为空/重复', () => {
    const base = createValidProject();
    const anim = base.animations[0] as AnimationAsset;

    const dupId = withAnimations(base, [anim, { ...anim, id: anim.id, name: 'idle_copy' }]);
    expect(errorCodes(validateProject(dupId))).toEqual(['ANIMATION_ID_DUPLICATE']);

    const emptyId = withAnimations(base, [{ ...anim, id: '' }]);
    expect(errorCodes(validateProject(emptyId))).toContain('ANIMATION_ID_INVALID');

    const emptyName = withAnimations(base, [{ ...anim, name: '   ' }]);
    expect(errorCodes(validateProject(emptyName))).toEqual(['ANIMATION_NAME_EMPTY']);

    const dupName = withAnimations(base, [anim, { ...anim, id: 'anim_other' }]);
    expect(errorCodes(validateProject(dupName))).toEqual(['ANIMATION_NAME_DUPLICATE']);
  });

  it('空动画、缺失帧引用、重复帧引用 warning', () => {
    const base = createValidProject();
    const anim = base.animations[0] as AnimationAsset;

    const empty = withAnimations(base, [{ ...anim, frameIds: [] }]);
    expect(errorCodes(validateProject(empty))).toContain('ANIMATION_EMPTY');

    const missing = withAnimations(base, [{ ...anim, frameIds: [...anim.frameIds, 'ghost_frame'] }]);
    expect(errorCodes(validateProject(missing))).toEqual(['ANIMATION_FRAME_MISSING']);

    const duplicate = withAnimations(base, [
      { ...anim, frameIds: ['frame_idle_1', 'frame_idle_1', 'frame_idle_2'] },
    ]);
    const duplicateIssues = validateProject(duplicate);
    expect(errorCodes(duplicateIssues)).toEqual([]);
    expect(warningCodes(duplicateIssues)).toEqual(['ANIMATION_FRAME_DUPLICATE']);
  });

  it('动画内帧尺寸不一致报 error 且抑制全局尺寸 warning；跨动画尺寸不一致报 warning', () => {
    const base = createValidProject();
    const anim = base.animations[0] as AnimationAsset;
    const small = makeFrame('frame_small', 'small', { w: 32, h: 32, x: 128, y: 0 });

    const inside = validateProject(
      withAnimations(addFrame(base, small), [{ ...anim, frameIds: [...anim.frameIds, small.id] }]),
    );
    expect(errorCodes(inside)).toEqual(['FRAME_SIZE_MISMATCH']);
    expect(warningCodes(inside)).not.toContain('FRAME_SIZE_MISMATCH');

    const cross = validateProject(addFrame(base, small));
    expect(errorCodes(cross)).toEqual([]);
    expect(warningCodes(cross)).toContain('FRAME_SIZE_MISMATCH');
    expect(warningCodes(cross)).toContain('FRAME_UNUSED');
  });

  it('fps、loop、loopCount、frameDurations 边界与非法值', () => {
    const base = createValidProject();
    const anim = base.animations[0] as AnimationAsset;
    const check = (patch: Record<string, unknown>): ValidationIssue[] =>
      validateProject({ ...base, animations: patchAt(base.animations, 0, patch) });

    expect(errorCodes(check({ fps: 0 }))).toContain('ANIMATION_FPS_INVALID');
    expect(errorCodes(check({ fps: 61 }))).toContain('ANIMATION_FPS_INVALID');
    expect(errorCodes(check({ fps: Number.NaN }))).toContain('ANIMATION_FPS_INVALID');

    expect(errorCodes(check({ loop: 'yes' }))).toContain('ANIMATION_LOOP_INVALID');

    expect(errorCodes(check({ loopCount: 0 }))).toContain('ANIMATION_LOOP_COUNT_INVALID');
    expect(errorCodes(check({ loopCount: 1.5 }))).toContain('ANIMATION_LOOP_COUNT_INVALID');
    expect(errorCodes(check({ loopCount: 2 }))).toEqual([]);

    const mismatch = check({ frameDurations: [100] });
    expect(errorCodes(mismatch)).toEqual(['FRAME_DURATIONS_MISMATCH']);
    const badDurations = check({ frameDurations: [0, -5] });
    expect(errorCodes(badDurations)).toEqual(['FRAME_DURATIONS_INVALID', 'FRAME_DURATIONS_INVALID']);
    const nonArrayDurations = check({ frameDurations: 'bad' });
    expect(errorCodes(nonArrayDurations)).toEqual(['FRAME_DURATIONS_MISMATCH']);
    const validExtended = validateProject(
      updateAnimation(base, anim.id, { fps: 12, loop: false, loopCount: 2, frameDurations: [90, 110] }),
    );
    expect(validExtended).toEqual([]);
  });

  it('动画 tags 枚举校验与动作/情绪未映射 warning', () => {
    const base = createValidProject();
    const badTags = validateProject({
      ...base,
      animations: patchAt(base.animations, 0, {
        tags: { event: 'bad', mood: 'bad', minLevel: 'bad', action: 'bad', emotion: 'bad' },
      }),
    });
    expect(errorCodes(badTags)).toEqual(new Array(5).fill('ENUM_INVALID'));
    const noTags = validateProject({ ...base, animations: patchAt(base.animations, 0, { tags: null }) });
    expect(errorCodes(noTags)).toEqual(['ENUM_INVALID']);

    let unmapped = withCandidates(base, []);
    unmapped = removeMappingEntry(unmapped, 'actions', 'idle');
    unmapped = removeMappingEntry(unmapped, 'emotions', 'neutral');
    const issues = validateProject(unmapped);
    expect(errorCodes(issues)).toEqual([]);
    expect(warningCodes(issues)).toContain('ANIMATION_ACTION_UNMAPPED');
    expect(warningCodes(issues)).toContain('ANIMATION_EMOTION_UNMAPPED');
  });
});

describe('validation 台词模板校验', () => {
  it('id 非法/重复、枚举非法、tags 非法、空文本 error、非字符串文本与未知占位符', () => {
    const base = createValidProject();
    const valid = base.lineTemplates[0] as LineTemplate;

    const emptyId = validateProject({ ...base, lineTemplates: patchAt(base.lineTemplates, 0, { id: '  ' }) });
    expect(errorCodes(emptyId)).toContain('LINE_TEMPLATE_ID_INVALID');
    // 原候选引用 line_success 变为悬空
    expect(errorCodes(emptyId)).toContain('DANGLING_LINE_TEMPLATE');

    const duplicateId = validateProject({
      ...base,
      lineTemplates: [...base.lineTemplates, { ...valid }],
    });
    expect(errorCodes(duplicateId)).toContain('LINE_TEMPLATE_ID_DUPLICATE');

    const badEnums = validateProject({
      ...base,
      lineTemplates: patchAt(base.lineTemplates, 0, {
        eventType: 'bad',
        mood: 'bad',
        minLevel: 'bad',
        tags: ['ok', ''],
      }),
    });
    expect(errorCodes(badEnums).filter((code) => code === 'ENUM_INVALID')).toHaveLength(3);
    expect(errorCodes(badEnums)).toContain('LINE_TEMPLATE_TAGS_INVALID');
    expect(warningCodes(badEnums)).toContain('LINE_EVENT_MISMATCH');

    // 与 core 对齐：空文本 / 缺失 text 均为 error（core 会丢弃该模板）
    const emptyText = validateProject({ ...base, lineTemplates: patchAt(base.lineTemplates, 0, { text: '   ' }) });
    expect(errorCodes(emptyText)).toEqual(['LINE_TEMPLATE_EMPTY_TEXT']);
    expect(errorPaths(emptyText)).toEqual(['lineTemplates[0].text']);
    expect(warningCodes(emptyText)).toEqual([]);
    const missingText = validateProject({
      ...base,
      lineTemplates: withoutField(base.lineTemplates, 0, 'text'),
    });
    expect(errorCodes(missingText)).toEqual(['LINE_TEMPLATE_EMPTY_TEXT']);
    expect(warningCodes(missingText)).toEqual([]);

    const nonStringText = validateProject({ ...base, lineTemplates: patchAt(base.lineTemplates, 0, { text: 42 }) });
    expect(errorCodes(nonStringText)).toEqual(['LINE_TEMPLATE_TEXT_INVALID']);

    const badPlaceholders = validateProject({
      ...base,
      lineTemplates: patchAt(base.lineTemplates, 0, {
        text: '{name} {unknown} {bad_placeholder} {1bad} {bad-x} {time} {reason} {emotion} {action}',
      }),
    });
    const placeholderErrors = errors(badPlaceholders).filter((issue) => issue.code === 'PLACEHOLDER_UNKNOWN');
    expect(placeholderErrors).toHaveLength(6);
    expect(placeholderErrors.map((issue) => issue.path)).toEqual(new Array(6).fill('lineTemplates[0].text'));
    const placeholderMessages = placeholderErrors.map((issue) => issue.message).join('\n');
    for (const token of ['unknown', 'bad_placeholder', 'time', 'reason', 'emotion', 'action']) {
      expect(placeholderMessages).toContain(`{${token}}`);
    }

    const knownPlaceholders = validateProject({
      ...base,
      lineTemplates: patchAt(base.lineTemplates, 0, {
        text: '{name}{query}{fileName}{count}',
      }),
    });
    expect(knownPlaceholders).toEqual([]);
  });

  it('已有候选但事件没有任何台词模板时 warning', () => {
    let project = addCandidate(createValidProject(), {
      id: 'cand_thinking',
      event: 'thinking',
      action: 'idle',
      emotion: 'neutral',
      effects: [],
      lineTemplateId: '',
      durationMs: 1200,
      weight: 1,
      minLevel: 'stranger',
      cooldownKey: 'thinking',
      interruptible: true,
    });
    const issues = validateProject(project);
    expect(errorCodes(issues)).toEqual([]);
    expect(warningCodes(issues)).toContain('LINE_TEMPLATE_EVENT_MISSING');
    expect(warningCodes(issues)).toContain('CANDIDATE_NO_LINE');
    project = addLineTemplate(project, {
      id: 'line_thinking',
      eventType: 'thinking',
      mood: 'neutral',
      minLevel: 'stranger',
      text: '{name} 正在思考',
    });
    expect(warningCodes(validateProject(project))).not.toContain('LINE_TEMPLATE_EVENT_MISSING');
  });
});

describe('validation 候选校验', () => {
  function singleCandidate(candidate: unknown): EditorProject {
    return withCandidates(createValidProject(), [candidate as PerformanceCandidate]);
  }

  it('非对象、id 为空/重复、全部枚举非法、moods 非法/为空、effects 非法', () => {
    expect(errorCodes(validateProject(singleCandidate(null)))).toEqual(['CANDIDATE_INVALID']);

    expect(errorCodes(validateProject(singleCandidate(makeCandidate('   '))))).toEqual(['CANDIDATE_ID_INVALID']);
    const duplicate = withCandidates(createValidProject(), [
      makeCandidate('same', { effects: [] }),
      makeCandidate('same', { effects: [], action: 'wave' }),
    ]);
    expect(errorCodes(validateProject(duplicate))).toContain('CANDIDATE_ID_DUPLICATE');

    const badEnums = validateProject(
      singleCandidate({
        ...makeCandidate('c_bad'),
        effects: ['sparkle', ''],
        event: 'bad_event',
        action: 'bad action!',
        emotion: 'bad_emotion',
        minLevel: 'bad_level',
        moods: ['happy', 'bad_mood'],
      }),
    );
    expect(errorCodes(badEnums).filter((code) => code === 'ENUM_INVALID')).toHaveLength(5);
    expect(errorCodes(badEnums)).toContain('CANDIDATE_EFFECTS_INVALID');

    const nonArrayEffects = validateProject(singleCandidate({ ...makeCandidate('c_fx'), effects: 'sparkle' }));
    expect(errorCodes(nonArrayEffects)).toContain('CANDIDATE_EFFECTS_INVALID');

    const emptyMoods = validateProject(singleCandidate({ ...makeCandidate('c_mood'), moods: [] }));
    expect(errorCodes(emptyMoods)).toContain('CANDIDATE_MOODS_EMPTY');
    const nonArrayMoods = validateProject(singleCandidate({ ...makeCandidate('c_mood'), moods: 'happy' }));
    expect(errorCodes(nonArrayMoods)).toContain('CANDIDATE_MOODS_EMPTY');
  });

  it('数值/布尔/字符串/标签/台词字段校验与边界', () => {
    const base = makeCandidate('c_bounds', { effects: [] });
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ weight: 0 }, 'CANDIDATE_WEIGHT'],
      [{ weight: -2 }, 'CANDIDATE_WEIGHT'],
      [{ weight: Number.NaN }, 'CANDIDATE_WEIGHT'],
      [{ durationMs: 499 }, 'CANDIDATE_DURATION'],
      [{ durationMs: 6001 }, 'CANDIDATE_DURATION'],
      [{ durationMs: Number.POSITIVE_INFINITY }, 'CANDIDATE_DURATION'],
      [{ interruptible: 'yes' }, 'CANDIDATE_INTERRUPTIBLE_INVALID'],
      [{ cooldownKey: '' }, 'CANDIDATE_COOLDOWN_KEY_INVALID'],
      [{ cooldownKey: 'x'.repeat(65) }, 'CANDIDATE_COOLDOWN_KEY_INVALID'],
      [{ tags: ['ok', '  '] }, 'CANDIDATE_TAGS_INVALID'],
      [{ tags: 'tag' }, 'CANDIDATE_TAGS_INVALID'],
      [{ lineTemplateId: 123 }, 'CANDIDATE_LINE_INVALID'],
    ];
    for (const [patch, code] of cases) {
      const issues = validateProject(singleCandidate({ ...base, ...patch }));
      expect(errorCodes(issues)).toContain(code);
    }

    const boundaries = validateProject(
      singleCandidate({
        ...base,
        weight: 0.01,
        durationMs: 500,
        cooldownKey: 'k'.repeat(64),
      }),
    );
    expect(errorCodes(boundaries)).toEqual([]);
    const upper = validateProject(singleCandidate({ ...base, durationMs: 6000 }));
    expect(errorCodes(upper)).toEqual([]);

    const numericLine = validateProject(singleCandidate({ ...base, lineTemplateId: 123 }));
    // lineTemplateId 非字符串既报类型错误，也因无法绑定而给出“未绑定台词”warning
    expect(errorCodes(numericLine)).toContain('CANDIDATE_LINE_INVALID');
    expect(warningCodes(numericLine)).toContain('CANDIDATE_NO_LINE');
  });

  it('引用悬空：台词模板、动作、情绪、特效；未绑定台词 warning', () => {
    const noLine = validateProject(
      withCandidates(createValidProject(), [makeCandidate('c_noline', { lineTemplateId: '', effects: ['sparkle'] })]),
    );
    expect(errorCodes(noLine)).toEqual([]);
    expect(warningCodes(noLine)).toEqual(['CANDIDATE_NO_LINE']);

    const danglingLine = validateProject(
      withCandidates(createValidProject(), [makeCandidate('c_line', { effects: [], lineTemplateId: 'ghost' })]),
    );
    expect(errorCodes(danglingLine)).toEqual(['DANGLING_LINE_TEMPLATE']);

    const danglingAssets = validateProject(
      withCandidates(createValidProject(), [
        makeCandidate('c_assets', {
          action: 'wave',
          emotion: 'happy',
          effects: ['sparkle', 'heart'],
          lineTemplateId: 'line_success',
        }),
      ]),
    );
    expect(errorCodes(danglingAssets).sort()).toEqual(['DANGLING_ACTION', 'DANGLING_EFFECT', 'DANGLING_EMOTION']);
  });

  it('候选事件与绑定台词模板事件不一致 warning；event/action/emotion 相同候选 warning', () => {
    let project = addLineTemplate(createValidProject(), {
      id: 'line_receive',
      eventType: 'receive',
      mood: 'neutral',
      minLevel: 'stranger',
      text: '收到',
    });
    project = addCandidate(project, {
      id: 'cand_receive',
      event: 'receive',
      action: 'idle',
      emotion: 'neutral',
      effects: [],
      lineTemplateId: 'line_success',
      durationMs: 1000,
      weight: 1,
      minLevel: 'stranger',
      cooldownKey: 'receive',
      interruptible: true,
    });
    const mismatch = validateProject(project);
    expect(errorCodes(mismatch)).toEqual([]);
    expect(warningCodes(mismatch)).toEqual(['LINE_EVENT_MISMATCH']);

    const duplicateSignature = addCandidate(createValidProject(), {
      id: 'cand_duplicate_signature',
      event: 'success',
      action: 'idle',
      emotion: 'neutral',
      effects: [],
      lineTemplateId: 'line_success',
      durationMs: 1800,
      weight: 1,
      minLevel: 'familiar',
      cooldownKey: 'success_alt',
      interruptible: true,
    });
    const dupIssues = validateProject(duplicateSignature);
    expect(errorCodes(dupIssues)).toEqual([]);
    expect(warningCodes(dupIssues)).toEqual(['CANDIDATE_DUPLICATE_SIGNATURE']);
  });
});

describe('validation 素材映射与调优覆盖', () => {
  it('映射结构、空值、空键与回退链校验', () => {
    const base = createValidProject();
    const invalidMapping = validateProject({
      ...base,
      assetMapping: null as unknown as AssetMappingConfig,
    });
    expect(errorCodes(invalidMapping)).toContain('MAPPING_INVALID');

    const nonObjectTable = validateProject({
      ...base,
      assetMapping: { ...base.assetMapping, actions: null as unknown as Record<string, string> },
    });
    expect(errorCodes(nonObjectTable)).toContain('MAPPING_INVALID');

    const emptyValue = validateProject({
      ...base,
      assetMapping: {
        ...base.assetMapping,
        actions: { idle: '   ' },
      },
    });
    expect(errorCodes(emptyValue)).toEqual(['MAPPING_VALUE_EMPTY']);

    const emptyKey = validateProject({
      ...base,
      assetMapping: {
        ...base.assetMapping,
        actions: { ...base.assetMapping.actions, '': 'something' },
      },
    });
    expect(errorCodes(emptyKey)).toContain('MAPPING_INVALID');

    for (const chain of [[], ['bad'], ['{kind}:{mood}:{name}', 42], 'bad']) {
      const issues = validateProject({
        ...base,
        assetMapping: {
          ...base.assetMapping,
          fallbackChain: chain as unknown as string[],
        },
      });
      expect(errorCodes(issues)).toContain('FALLBACK_CHAIN_INVALID');
    }
    const reorderedChain = validateProject({
      ...base,
      assetMapping: {
        ...base.assetMapping,
        fallbackChain: ['{kind}:{mood}:{name}', '{kind}:neutral:{name}', '{kind}:idle', 'custom:{kind}:{name}'],
      },
    });
    expect(reorderedChain).toEqual([]);
  });

  it('未被使用的映射键给出 MAPPING_UNUSED warning；回退链展开键视为已使用', () => {
    let project = setMappingEntry(createValidProject(), 'actions', 'wave', 'wave_res');
    project = setMappingEntry(project, 'emotions', 'happy', 'happy_res');
    project = setMappingEntry(project, 'effects', 'heart', 'heart_res');
    const unused = validateProject(project);
    expect(errorCodes(unused)).toEqual([]);
    expect(warningCodes(unused).sort()).toEqual(['MAPPING_UNUSED', 'MAPPING_UNUSED', 'MAPPING_UNUSED']);

    // 候选使用 wave 时，回退链展开出的 action:neutral:wave 视为已使用
    let usedByChain = setMappingEntry(createValidProject(), 'actions', 'wave', 'wave_res');
    usedByChain = setMappingEntry(usedByChain, 'actions', 'action:neutral:wave', 'wave_neutral_res');
    usedByChain = updateCandidate(usedByChain, 'cand_success', { action: 'wave' });
    expect(validateProject(usedByChain)).toEqual([]);
  });

  it('合法 tuningOverride 不产生问题；非法 mood / bond / 顶层字段 / beats / 回退链逐项报 TUNING_INVALID', () => {
    const valid = updateTuningOverride(createValidProject(), {
      mood: { step: 0.2, inertia: 0.5, decayPerMinute: 0.3, baselineIntensity: 0.4 },
      bond: { interactionGain: 3, promoteCooldownMs: 1000, thresholds: { familiar: 20, trusted: 40, close: 80 } },
      candidateCooldownWindow: 3,
      cooldownWeightFactor: 0.3,
      maxSegmentDurationMs: 6000,
      progressIntervalMs: 8000,
      idleLowFrequencyAfterMs: 30000,
      bubbleDurationMs: 4000,
      failureEscalation: ['confused', 'sad', 'annoyed'],
      defaultBeats: { success: { lineDelayMs: 10, actionStartMs: 160, effectStartMs: 0, holdMs: 1500 } },
      assetFallbackChain: [...DEFAULT_ASSET_FALLBACK_CHAIN],
      fallbackLine: '备用',
    });
    expect(validateProject(valid)).toEqual([]);

    const badPatch = {
      mood: { step: 1.5, inertia: -0.1, decayPerMinute: 0.2, baselineIntensity: 2 },
      bond: { interactionGain: 0, promoteCooldownMs: -1, thresholds: { familiar: 60, trusted: 50, close: 80 } },
      candidateCooldownWindow: 2.5,
      cooldownWeightFactor: 1.5,
      maxSegmentDurationMs: 100,
      progressIntervalMs: 500,
      idleLowFrequencyAfterMs: 500,
      bubbleDurationMs: 0,
      failureEscalation: ['confused', 'sad'],
      defaultBeats: {
        success: { lineDelayMs: -1, actionStartMs: Number.NaN, effectStartMs: 0, holdMs: 0 },
        bogus: { lineDelayMs: 0 },
      },
      assetFallbackChain: ['{kind}:idle'],
      fallbackLine: '   ',
    } as unknown as PerformanceTuningOverride;
    const issues = validateProject(updateTuningOverride(createValidProject(), badPatch));
    expect(errors(issues).every((issue) => issue.code === 'TUNING_INVALID')).toBe(true);
    expect(warningCodes(issues)).toEqual([]);
    const paths = errorPaths(issues);
    for (const expectedPath of [
      'tuningOverride.mood.step',
      'tuningOverride.mood.inertia',
      'tuningOverride.mood.baselineIntensity',
      'tuningOverride.bond.interactionGain',
      'tuningOverride.bond.promoteCooldownMs',
      'tuningOverride.bond.thresholds',
      'tuningOverride.candidateCooldownWindow',
      'tuningOverride.cooldownWeightFactor',
      'tuningOverride.maxSegmentDurationMs',
      'tuningOverride.progressIntervalMs',
      'tuningOverride.idleLowFrequencyAfterMs',
      'tuningOverride.bubbleDurationMs',
      'tuningOverride.failureEscalation',
      'tuningOverride.defaultBeats.success.lineDelayMs',
      'tuningOverride.defaultBeats.success.actionStartMs',
      'tuningOverride.defaultBeats.bogus',
      'tuningOverride.assetFallbackChain',
      'tuningOverride.fallbackLine',
    ]) {
      expect(paths).toContain(expectedPath);
    }
    expect(paths).not.toContain('tuningOverride.mood.decayPerMinute');
    const messages = errors(issues).map((issue) => issue.message);
    expect(messages.some((message) => message.includes('defaultBeats 包含未知事件：bogus'))).toBe(true);
    expect(messages.some((message) => message.includes('mood.step 必须在 0~1 之间'))).toBe(true);
  });

  it('tuningOverride 容器类型错误、非对象与非数组字段', () => {
    const base = createValidProject();
    const topLevel = validateProject({ ...base, tuningOverride: [] as unknown as PerformanceTuningOverride });
    expect(errorCodes(topLevel)).toEqual(['TUNING_INVALID']);

    const containers = validateProject({
      ...base,
      tuningOverride: {
        mood: [],
        bond: 'bad',
        failureEscalation: 'bad',
        defaultBeats: [],
        assetFallbackChain: 'bad',
        fallbackLine: 42,
      } as unknown as PerformanceTuningOverride,
    });
    const issuePaths = errorPaths(containers);
    expect(issuePaths).toEqual(
      expect.arrayContaining([
        'tuningOverride.mood',
        'tuningOverride.bond',
        'tuningOverride.failureEscalation',
        'tuningOverride.defaultBeats',
        'tuningOverride.assetFallbackChain',
        'tuningOverride.fallbackLine',
      ]),
    );
    expect(errorCodes(containers).every((code) => code === 'TUNING_INVALID')).toBe(true);

    const badBeat = validateProject({
      ...base,
      tuningOverride: {
        defaultBeats: { success: 'bad' },
      } as unknown as PerformanceTuningOverride,
    });
    expect(errorPaths(badBeat)).toContain('tuningOverride.defaultBeats.success');

    const zeroValues = validateProject({
      ...base,
      tuningOverride: {
        mood: { step: 0, inertia: 1, decayPerMinute: 0, baselineIntensity: 0 },
        bond: { interactionGain: 0.5, promoteCooldownMs: 0, thresholds: { familiar: 0, trusted: 50, close: 100 } },
        candidateCooldownWindow: 0,
        cooldownWeightFactor: 0,
        maxSegmentDurationMs: 500,
        progressIntervalMs: 1000,
        idleLowFrequencyAfterMs: 1000,
        bubbleDurationMs: 1,
        failureEscalation: ['confused', 'sad', 'annoyed'],
        defaultBeats: { success: { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 0, holdMs: 0 } },
        assetFallbackChain: [...DEFAULT_ASSET_FALLBACK_CHAIN],
        fallbackLine: 'x',
      } as unknown as PerformanceTuningOverride,
    });
    expect(zeroValues).toEqual([]);
  });
});

describe('validation 导出文件校验器', () => {
  it('validatePerformancePoolFile 支持传入可用动作集合校验自定义动作', () => {
    const file: PerformancePoolFile = {
      formatVersion: EDITOR_FORMAT_VERSION,
      candidates: [makeCandidate('pool_look', { action: 'look_around' })],
    };
    // 缺省仅内置动作集合：自定义动作报错并带候选 id
    const defaultIssues = validatePerformancePoolFile(file);
    const unavailable = errors(defaultIssues).find((issue) => issue.code === 'CANDIDATE_ACTION_UNAVAILABLE');
    expect(unavailable).toBeDefined();
    expect(unavailable?.message).toContain('pool_look');
    expect(unavailable?.message).toContain('look_around');
    expect(unavailable?.path).toBe('candidates[0].action');

    // 传入模型可用动作集合后通过
    expect(validatePerformancePoolFile(file, { availableActions: ['look_around'] })).toEqual([]);
    expect(validatePerformancePoolFile(file, { availableActions: new Set(['idle', 'look_around']) })).toEqual([]);

    // 非法动作名仍按 ENUM_INVALID 报错
    const malformed = validatePerformancePoolFile(
      { formatVersion: EDITOR_FORMAT_VERSION, candidates: [makeCandidate('pool_bad', { action: 'bad action!' })] },
      { availableActions: ['look_around'] },
    );
    expect(errorCodes(malformed)).toContain('ENUM_INVALID');
  });

  it('validateProject 接受已配置映射的自定义动作候选', () => {
    let project = withCandidates(createValidProject(), [
      makeCandidate('cand_look', { action: 'look_around' }),
    ]);
    project = {
      ...project,
      assetMapping: {
        actions: { ...project.assetMapping.actions, look_around: 'look_around' },
        emotions: project.assetMapping.emotions,
        effects: project.assetMapping.effects,
        fallbackChain: project.assetMapping.fallbackChain,
      },
    };
    expect(errorCodes(validateProject(project))).toEqual([]);

    // 未配置映射时按 DANGLING_ACTION 报错，而不是 ENUM_INVALID
    const unmapped = withCandidates(createValidProject(), [
      makeCandidate('cand_look', { action: 'look_around' }),
    ]);
    const codes = errorCodes(validateProject(unmapped));
    expect(codes).toContain('DANGLING_ACTION');
    expect(codes).not.toContain('ENUM_INVALID');
  });

  it('validatePerformancePoolFile：合法文件、格式版本、结构错误与不检查引用', () => {
    const project = createValidProject();
    expect(
      validatePerformancePoolFile({ formatVersion: EDITOR_FORMAT_VERSION, candidates: project.candidates }),
    ).toEqual([]);

    expect(
      errorCodes(validatePerformancePoolFile(null as unknown as PerformancePoolFile)),
    ).toEqual(['POOL_INVALID']);
    expect(
      errorCodes(
        validatePerformancePoolFile({
          formatVersion: '9.9.9',
          candidates: [],
        }),
      ),
    ).toEqual(['FORMAT_VERSION_MISMATCH']);
    expect(
      errorCodes(
        validatePerformancePoolFile({
          formatVersion: EDITOR_FORMAT_VERSION,
          candidates: null,
        } as unknown as PerformancePoolFile),
      ),
    ).toEqual(['POOL_CANDIDATES_INVALID']);

    const candidate = {
      ...makeCandidate('pool_bad', {
        action: 'wave',
        effects: ['unknown_effect'],
        lineTemplateId: '',
        weight: 0,
        durationMs: 100,
      }),
    };
    const poolIssues = validatePerformancePoolFile({
      formatVersion: EDITOR_FORMAT_VERSION,
      candidates: [candidate, null as unknown as PerformanceCandidate],
    });
    expect(errorCodes(poolIssues)).toEqual(
      expect.arrayContaining(['CANDIDATE_WEIGHT', 'CANDIDATE_DURATION', 'CANDIDATE_INVALID']),
    );
    // 池文件不检查映射/模板引用，也不输出未绑定台词的 warning
    expect(errorCodes(poolIssues)).not.toContain('DANGLING_ACTION');
    expect(errorCodes(poolIssues)).not.toContain('DANGLING_EFFECT');
    expect(warningCodes(poolIssues)).toEqual([]);
  });

  it('validateLineTemplatesFile：合法文件、格式版本、数组缺失与模板字段错误', () => {
    const project = createValidProject();
    expect(
      validateLineTemplatesFile({ formatVersion: EDITOR_FORMAT_VERSION, templates: project.lineTemplates }),
    ).toEqual([]);
    expect(errorCodes(validateLineTemplatesFile(null as unknown as LineTemplateFile))).toEqual([
      'LINE_TEMPLATES_INVALID',
    ]);
    expect(
      errorCodes(validateLineTemplatesFile({ formatVersion: '0.1.0', templates: [] })),
    ).toEqual(['FORMAT_VERSION_MISMATCH']);
    expect(
      errorCodes(
        validateLineTemplatesFile({
          formatVersion: EDITOR_FORMAT_VERSION,
          templates: null,
        } as unknown as LineTemplateFile),
      ),
    ).toEqual(['LINE_TEMPLATES_ARRAY_INVALID']);

    const badIssues = validateLineTemplatesFile({
      formatVersion: EDITOR_FORMAT_VERSION,
      templates: [
        {
          id: '',
          eventType: 'bad',
          mood: 'bad',
          minLevel: 'bad',
          tags: [''],
          text: '{unknown}',
        } as unknown as LineTemplate,
        {
          id: 'line_empty',
          eventType: 'success',
          mood: 'neutral',
          minLevel: 'stranger',
          text: '   ',
        },
      ],
    });
    expect(errorCodes(badIssues)).toEqual(
      expect.arrayContaining([
        'LINE_TEMPLATE_ID_INVALID',
        'ENUM_INVALID',
        'LINE_TEMPLATE_TAGS_INVALID',
        'PLACEHOLDER_UNKNOWN',
        'LINE_TEMPLATE_EMPTY_TEXT',
      ]),
    );
    expect(errorPaths(badIssues)).toContain('templates[1].text');
    expect(warningCodes(badIssues)).toEqual([]);
  });

  it('validateTuningFile：完整合法 tuning、格式版本、缺失顶层字段与缺失事件节拍', () => {
    const fullTuning = resolvePerformanceTuning();
    expect(
      validateTuningFile({
        formatVersion: EDITOR_FORMAT_VERSION,
        tuning: fullTuning,
      } as PerformanceTuningFile),
    ).toEqual([]);

    expect(errorCodes(validateTuningFile(null as unknown as PerformanceTuningFile))).toEqual(['TUNING_INVALID']);
    expect(
      errorCodes(
        validateTuningFile({
          formatVersion: '2.0.0',
          tuning: fullTuning,
        } as PerformanceTuningFile),
      ),
    ).toEqual(['FORMAT_VERSION_MISMATCH']);
    expect(
      errorCodes(
        validateTuningFile({
          formatVersion: EDITOR_FORMAT_VERSION,
          tuning: null,
        } as unknown as PerformanceTuningFile),
      ),
    ).toEqual(['TUNING_INVALID']);

    const missing = validateTuningFile({
      formatVersion: EDITOR_FORMAT_VERSION,
      tuning: {
        candidateCooldownWindow: 3,
        cooldownWeightFactor: 0.3,
        maxSegmentDurationMs: 6000,
        progressIntervalMs: 8000,
        idleLowFrequencyAfterMs: 30000,
        failureEscalation: ['confused', 'sad', 'annoyed'],
        defaultBeats: { success: { lineDelayMs: 0 } },
        assetFallbackChain: [...DEFAULT_ASSET_FALLBACK_CHAIN],
        fallbackLine: '备用',
        bubbleDurationMs: 4000,
      },
    } as unknown as PerformanceTuningFile);
    expect(errorCodes(missing).every((code) => code === 'TUNING_INVALID')).toBe(true);
    const messages = errors(missing).map((issue) => issue.message);
    expect(messages.some((message) => message.includes('调优参数缺少 bubbleDurationMs'))).toBe(false);
    expect(messages.some((message) => message.includes('missing_field'))).toBe(false);
    expect(messages.some((message) => message.includes('defaultBeats 缺少事件 error'))).toBe(true);
    expect(messages.some((message) => message.includes('defaultBeats.success.actionStartMs 缺失'))).toBe(true);

    // tuning 文件允许 mood/bond 为部分覆盖，但显式提供的字段仍需合法
    const partial = validateTuningFile({
      formatVersion: EDITOR_FORMAT_VERSION,
      tuning: {
        ...fullTuning,
        mood: { step: 0.2 },
        bond: { thresholds: { familiar: 40, trusted: 30, close: 80 } },
      },
    } as unknown as PerformanceTuningFile);
    expect(errorPaths(partial)).toEqual(['tuning.bond.thresholds']);
  });
});

describe('validation validateAtlasDocument 图集文档校验', () => {
  type MutableAtlas = {
    meta: Record<string, unknown>;
    frames: Array<Record<string, unknown>>;
    animations: Array<Record<string, unknown>>;
  };

  function atlas(): MutableAtlas {
    return jsonClone(buildAtlasDocument(createValidProject()).document) as unknown as MutableAtlas;
  }

  it('合法图集文档返回零问题；非对象与 meta 校验', () => {
    expect(validateAtlasDocument(buildAtlasDocument(createValidProject()).document)).toEqual([]);
    expect(errorCodes(validateAtlasDocument(null))).toEqual(['ATLAS_INVALID']);
    expect(errorCodes(validateAtlasDocument([]))).toEqual(['ATLAS_INVALID']);

    const noMeta = atlas();
    delete (noMeta as Record<string, unknown>).meta;
    expect(errorCodes(validateAtlasDocument(noMeta))).toEqual(['ATLAS_META_INVALID']);

    const badMeta = atlas();
    badMeta.meta = { image: '', width: 0, height: -1, version: '2.0.0' };
    const metaIssues = validateAtlasDocument(badMeta);
    expect(errorCodes(metaIssues).filter((code) => code === 'ATLAS_META_INVALID')).toHaveLength(3);
    expect(errorCodes(metaIssues)).toContain('FORMAT_VERSION_MISMATCH');

    const minorVersion = atlas();
    minorVersion.meta.version = '1.4.9';
    expect(validateAtlasDocument(minorVersion)).toEqual([]);

    const framesNotArray = atlas();
    framesNotArray.frames = {} as unknown as MutableAtlas['frames'];
    expect(errorCodes(validateAtlasDocument(framesNotArray))).toContain('ATLAS_FRAMES_INVALID');

    const animationsNotArray = atlas();
    animationsNotArray.animations = null as unknown as MutableAtlas['animations'];
    expect(errorCodes(validateAtlasDocument(animationsNotArray))).toContain('ATLAS_ANIMATIONS_INVALID');
  });

  it('帧字段、越界、重叠 warning 与动画引用缺失', () => {
    const emptyFrames = atlas();
    emptyFrames.frames = [];
    expect(errorCodes(validateAtlasDocument(emptyFrames))).toContain('NO_FRAMES');

    const badFrame = atlas();
    badFrame.frames.push(null as unknown as Record<string, unknown>);
    expect(errorCodes(validateAtlasDocument(badFrame))).toContain('ATLAS_FRAME_INVALID');

    const emptyName = atlas();
    emptyName.frames[0] = { ...emptyName.frames[0], name: '' };
    expect(errorCodes(validateAtlasDocument(emptyName))).toContain('ATLAS_FRAME_INVALID');

    const dupName = atlas();
    dupName.frames[1] = { ...dupName.frames[1], name: dupName.frames[0]?.name };
    expect(errorCodes(validateAtlasDocument(dupName))).toContain('FRAME_NAME_DUPLICATE');

    const zeroSize = atlas();
    zeroSize.frames[0] = { ...zeroSize.frames[0], w: 0 };
    expect(errorCodes(validateAtlasDocument(zeroSize))).toContain('ATLAS_FRAME_INVALID');

    const outOfBounds = atlas();
    outOfBounds.frames[0] = { ...outOfBounds.frames[0], x: 1000 };
    expect(errorCodes(validateAtlasDocument(outOfBounds))).toContain('ATLAS_FRAME_OUT_OF_BOUNDS');

    const negative = atlas();
    negative.frames[0] = { ...negative.frames[0], y: -2 };
    expect(errorCodes(validateAtlasDocument(negative))).toContain('ATLAS_FRAME_OUT_OF_BOUNDS');

    const badAnchor = atlas();
    badAnchor.frames[0] = { ...badAnchor.frames[0], anchor: { x: 1.2, y: 0.5 } };
    expect(errorCodes(validateAtlasDocument(badAnchor))).toEqual(['FRAME_ANCHOR_INVALID']);

    const badSource = atlas();
    badSource.frames[0] = { ...badSource.frames[0], source: '   ' };
    expect(errorCodes(validateAtlasDocument(badSource))).toEqual(['ATLAS_FRAME_INVALID']);

    const overlap = atlas();
    overlap.frames[1] = { ...overlap.frames[1], x: overlap.frames[0]?.x };
    const overlapIssues = validateAtlasDocument(overlap);
    expect(errorCodes(overlapIssues)).toEqual([]);
    expect(warningCodes(overlapIssues)).toEqual(['ATLAS_FRAME_OVERLAP']);

    const missingFrameRef = atlas();
    missingFrameRef.animations[0] = { ...missingFrameRef.animations[0], frames: ['idle_1', 'ghost'] };
    expect(errorCodes(validateAtlasDocument(missingFrameRef))).toEqual(['ANIMATION_FRAME_MISSING']);
  });

  it('动画名称、空帧、重复帧 warning、fps/loop/loopCount/frameDurations 与 tags', () => {
    const check = (patch: Record<string, unknown>): ValidationIssue[] => {
      const doc = atlas();
      doc.animations[0] = { ...doc.animations[0], ...patch };
      return validateAtlasDocument(doc);
    };

    expect(errorCodes(check({ name: '' }))).toEqual(['ANIMATION_NAME_EMPTY']);
    const duplicateName = atlas();
    duplicateName.animations[1] = { ...duplicateName.animations[0] };
    expect(errorCodes(validateAtlasDocument(duplicateName))).toEqual(['ANIMATION_NAME_DUPLICATE']);
    const nonObjectAnim = atlas();
    nonObjectAnim.animations.push(null as unknown as Record<string, unknown>);
    expect(errorCodes(validateAtlasDocument(nonObjectAnim))).toEqual(['ATLAS_ANIMATION_INVALID']);

    expect(errorCodes(check({ frames: [] }))).toContain('ANIMATION_EMPTY');
    expect(errorCodes(check({ frames: 'idle_1' }))).toContain('ANIMATION_EMPTY');
    expect(errorCodes(check({ frames: ['idle_1', 'missing'] }))).toEqual(['ANIMATION_FRAME_MISSING']);
    expect(errorCodes(check({ frames: ['idle_1', 42] }))).toContain('ATLAS_FRAME_INVALID');
    const dupFrame = check({ frames: ['idle_1', 'idle_1'] });
    expect(errorCodes(dupFrame)).toEqual([]);
    expect(warningCodes(dupFrame)).toEqual(['ANIMATION_FRAME_DUPLICATE']);

    expect(errorCodes(check({ fps: 0 }))).toEqual(['ANIMATION_FPS_INVALID']);
    expect(errorCodes(check({ fps: 61 }))).toEqual(['ANIMATION_FPS_INVALID']);
    expect(errorCodes(check({ loop: 'true' }))).toEqual(['ANIMATION_LOOP_INVALID']);
    expect(errorCodes(check({ loopCount: 0 }))).toEqual(['ANIMATION_LOOP_COUNT_INVALID']);
    expect(errorCodes(check({ loopCount: 1.5 }))).toEqual(['ANIMATION_LOOP_COUNT_INVALID']);
    expect(errorCodes(check({ frameDurations: [100] }))).toEqual(['FRAME_DURATIONS_MISMATCH']);
    expect(errorCodes(check({ frameDurations: [0, -1] }))).toEqual([
      'FRAME_DURATIONS_INVALID',
      'FRAME_DURATIONS_INVALID',
    ]);
    expect(errorCodes(check({ frameDurations: 'bad' }))).toEqual(['FRAME_DURATIONS_MISMATCH']);
    expect(check({ loopCount: 2, frameDurations: [100, 120] })).toEqual([]);

    const badTags = check({ tags: { event: 'bad', mood: 'bad', minLevel: 'bad', action: 'bad', emotion: 'bad' } });
    expect(errorCodes(badTags)).toEqual(new Array(5).fill('ENUM_INVALID'));
    expect(errorCodes(check({ tags: undefined }))).toEqual(['ENUM_INVALID']);
  });
});

describe('validation 汇总辅助函数', () => {
  it('hasErrors 与 summarizeIssues 统计 error/warning', () => {
    const issues: ValidationIssue[] = [
      { severity: 'warn', code: 'W1', message: 'w1' },
      { severity: 'error', code: 'E1', message: 'e1', path: 'x' },
      { severity: 'warn', code: 'W2', message: 'w2' },
    ];
    expect(hasErrors([])).toBe(false);
    expect(hasErrors([{ severity: 'warn', code: 'W', message: 'w' }])).toBe(false);
    expect(hasErrors(issues)).toBe(true);
    expect(summarizeIssues([])).toEqual({ errors: 0, warnings: 0 });
    expect(summarizeIssues(issues)).toEqual({ errors: 1, warnings: 2 });
  });

  it('默认构建的合法工程与默认 tuning 文件相互一致', () => {
    const project = createValidProject();
    const tuningFile = {
      formatVersion: EDITOR_FORMAT_VERSION,
      tuning: resolvePerformanceTuning(project.tuningOverride),
    } as PerformanceTuningFile;
    expect(validateTuningFile(tuningFile)).toEqual([]);
    expect(tuningFile.tuning).toEqual(DEFAULT_TUNING);
  });
});
