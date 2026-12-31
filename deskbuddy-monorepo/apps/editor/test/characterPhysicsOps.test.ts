import { describe, expect, it } from 'vitest';
import type { CharacterModelDocument, CharacterMotion } from '@deskbuddy/types';
import {
  CharacterParameterState,
  PhysicsSimulator,
  compileCharacterModel,
} from '@deskbuddy/core';
import modelJson from '../../../apps/desktop/config/demo-model/model.json';
import {
  MAX_PHYSICS,
  MAX_PHYSICS_INPUTS,
  PHYSICS_PRESETS,
  addPhysicsInput,
  buildPhysicsPresetFields,
  composeManualPreview,
  createEmptyCharacterModelProject,
  createPhysicsEntry,
  createPhysicsFromPreset,
  deletePhysicsEntry,
  duplicatePhysicsEntry,
  fieldsToPhysics,
  physicsStabilityWarnings,
  physicsToFields,
  removePhysicsInput,
  setPhysicsInput,
  suggestPhysicsInputParameter,
  updatePhysicsEntry,
  validatePhysicsFields,
} from '../src/lib';
import type { CharacterModelProject, PhysicsFields } from '../src/lib';

function cloneDemo(): CharacterModelDocument {
  return JSON.parse(JSON.stringify(modelJson)) as CharacterModelDocument;
}

function demoProject(document: CharacterModelDocument): CharacterModelProject {
  return { document, images: [], meta: { layers: {} } };
}

function demoFields(overrides: Partial<PhysicsFields> = {}): PhysicsFields {
  return {
    id: 'phys_test',
    name: '测试物理',
    inputs: [{ parameter: 'headAngleX', weight: 1 }],
    output: 'mouthForm',
    stiffness: 4,
    damping: 1.5,
    gravity: 0,
    wind: 0,
    maxSpeed: 4,
    ...overrides,
  };
}

describe('物理字段与校验（E-19）', () => {
  it('physicsToFields 补齐 core 缺省值，fieldsToPhysics 省略空名称并四舍五入', () => {
    const entry = {
      id: 'p1',
      inputs: [{ parameter: 'headAngleX', weight: 1 }],
      output: 'hairSwayFront',
      stiffness: 6,
      damping: 2.2,
    };
    expect(physicsToFields(entry)).toEqual({
      id: 'p1',
      name: '',
      inputs: [{ parameter: 'headAngleX', weight: 1 }],
      output: 'hairSwayFront',
      stiffness: 6,
      damping: 2.2,
      gravity: 0,
      wind: 0,
      maxSpeed: 4,
    });
    const fields = demoFields({
      name: '  ',
      inputs: [{ parameter: 'headAngleX', weight: 1.23456 }],
      stiffness: 6.12345,
      damping: 2.2,
      gravity: -0.12346,
    });
    const built = fieldsToPhysics(fields);
    expect(built.name).toBeUndefined();
    expect(built.inputs[0]?.weight).toBe(1.2346);
    expect(built.stiffness).toBe(6.1235);
    expect(built.gravity).toBe(-0.1235);
    expect(built.wind).toBe(0);
    expect(built.maxSpeed).toBe(4);
  });

  it('校验 id、输出唯一性、输入声明/重复/权重与数值范围', () => {
    const doc = cloneDemo();
    doc.physics = [];
    expect(validatePhysicsFields(demoFields(), doc).errors).toEqual([]);

    expect(validatePhysicsFields(demoFields({ id: '' }), doc).errors[0]).toContain('不能为空');
    expect(validatePhysicsFields(demoFields({ id: '1bad' }), doc).errors[0]).toContain(
      '必须以字母开头',
    );
    expect(
      validatePhysicsFields(demoFields({ id: 'hair_sway' }), demoProject(cloneDemo()).document)
        .errors[0],
    ).toContain('已存在相同 id');

    doc.physics = [
      {
        id: 'a',
        inputs: [{ parameter: 'headAngleX', weight: 1 }],
        output: 'hairSwayFront',
        stiffness: 4,
        damping: 2,
      },
    ];
    expect(validatePhysicsFields(demoFields({ output: 'missing' }), doc).errors[0]).toContain(
      '未声明的输出参数',
    );
    expect(validatePhysicsFields(demoFields({ output: 'hairSwayFront' }), doc).errors[0]).toContain(
      '被多个物理项使用',
    );
    // 编辑自身时忽略 id 冲突与输出重复
    expect(
      validatePhysicsFields(demoFields({ id: 'a', output: 'hairSwayFront' }), doc, { ignoreId: 'a' })
        .errors,
    ).toEqual([]);

    const badInputs = validatePhysicsFields(
      demoFields({
        inputs: [
          { parameter: 'unknownParam', weight: 1 },
          { parameter: 'headAngleX', weight: 0 },
          { parameter: 'headAngleX', weight: 3 },
        ],
      }),
      doc,
    );
    expect(badInputs.errors.some((item) => item.includes('未声明的参数「unknownParam」'))).toBe(
      true,
    );
    expect(badInputs.errors.some((item) => item.includes('输入参数「headAngleX」重复'))).toBe(true);
    expect(badInputs.errors.filter((item) => item.includes('weight 必须是')).length).toBe(2);

    expect(validatePhysicsFields(demoFields({ inputs: [] }), doc).errors[0]).toContain('1~4');
    expect(
      validatePhysicsFields(
        demoFields({
          inputs: Array.from({ length: MAX_PHYSICS_INPUTS + 1 }, (_, index) => ({
            parameter: index === 0 ? 'headAngleX' : `p${index}`,
            weight: 1,
          })),
        }),
        doc,
      ).errors[0],
    ).toContain('1~4');
    expect(
      validatePhysicsFields(
        demoFields({
          inputs: [{ parameter: 'mouthForm', weight: 1 }],
          output: 'mouthForm',
        }),
        doc,
      ).errors.some((item) => item.includes('输入参数不能与输出参数相同')),
    ).toBe(true);

    const rangeErrors = validatePhysicsFields(
      demoFields({ stiffness: 0, damping: 21, gravity: 2, wind: -2, maxSpeed: 0 }),
      doc,
    ).errors;
    expect(rangeErrors.some((item) => item.startsWith('stiffness 必须是 [0.1, 50]'))).toBe(true);
    expect(rangeErrors.some((item) => item.startsWith('damping 必须是 [0.5, 20]'))).toBe(true);
    expect(rangeErrors.some((item) => item.startsWith('gravity 必须是 [-1, 1]'))).toBe(true);
    expect(rangeErrors.some((item) => item.startsWith('wind 必须是 [-1, 1]'))).toBe(true);
    expect(rangeErrors.some((item) => item.startsWith('maxSpeed 必须是 [0.1, 20]'))).toBe(true);
    expect(rangeErrors.length).toBe(5);
  });

  it('输出作为其它物理输入被拦截；非对称区间、动作/表情驱动与稳定性给出警告', () => {
    const doc = cloneDemo();
    doc.physics = [
      {
        id: 'other',
        inputs: [{ parameter: 'headAngleX', weight: 1 }],
        output: 'hairSwayFront',
        stiffness: 4,
        damping: 2,
      },
    ];
    const chain = validatePhysicsFields(
      demoFields({ inputs: [{ parameter: 'hairSwayFront', weight: 1 }] }),
      doc,
    );
    expect(chain.errors.some((item) => item.includes('不能再作为任何物理项的输入'))).toBe(true);

    // 输出被其它物理项作为输入
    const outputAsInput = validatePhysicsFields(
      demoFields({ id: 'other2', inputs: [{ parameter: 'headAngleX', weight: 1 }], output: 'mouthForm' }),
      {
        ...doc,
        physics: [{ ...doc.physics[0]!, inputs: [{ parameter: 'mouthForm', weight: 1 }] }],
      },
    );
    expect(outputAsInput.errors.some((item) => item.includes('不能再作为任何物理项的输入'))).toBe(
      true,
    );

    const asymmetric = cloneDemo();
    asymmetric.physics = [];
    asymmetric.parameters = [
      { id: 'headAngleX', label: '头部', min: -30, max: 30, default: 0 },
      { id: 'tailSway', label: '尾巴', min: -1, max: 1, default: 0.5 },
    ];
    const warnings = validatePhysicsFields(
      demoFields({ inputs: [{ parameter: 'headAngleX', weight: 1 }], output: 'tailSway', stiffness: 30, damping: 0.6, maxSpeed: 15 }),
      asymmetric,
    ).warnings;
    expect(warnings.some((item) => item.includes('不在区间中点'))).toBe(true);
    expect(warnings.some((item) => item.includes('damping') && item.includes('偏低'))).toBe(true);
    expect(warnings.some((item) => item.includes('stiffness') && item.includes('偏高'))).toBe(true);
    expect(warnings.some((item) => item.includes('刚度/阻尼比'))).toBe(true);
    expect(warnings.some((item) => item.includes('maxSpeed') && item.includes('偏高'))).toBe(true);

    // 动作轨道与表情驱动输出
    const driven = cloneDemo();
    driven.physics = [];
    driven.motions.push({
      id: 'drive',
      name: '驱动动作',
      action: 'drive',
      durationMs: 1000,
      tracks: [{ parameter: 'hairSwayFront', keys: [{ t: 0, value: 0 }] }],
    });
    driven.expressions.push({
      id: 'expr_drive',
      name: '驱动表情',
      parameters: { hairSwayFront: 0.2 },
    });
    const drivenWarnings = validatePhysicsFields(
      demoFields({ output: 'hairSwayFront' }),
      driven,
    ).warnings;
    expect(drivenWarnings.some((item) => item.includes('动作「驱动动作」') && item.includes('物理输出'))).toBe(true);
    expect(drivenWarnings.some((item) => item.includes('表情「驱动表情」') && item.includes('物理输出'))).toBe(true);
  });

  it('稳定性警告阈值与极端值模拟不发散', () => {
    expect(physicsStabilityWarnings(demoFields({ stiffness: 6, damping: 2.2, maxSpeed: 4 }))).toEqual([]);
    const simulated = new PhysicsSimulator(cloneDemo().parameters, [
      {
        id: 'extreme',
        inputs: [{ parameter: 'headAngleX', weight: 2 }],
        output: 'hairSwayFront',
        stiffness: 50,
        damping: 0.5,
        gravity: 1,
        wind: 1,
        maxSpeed: 20,
      },
    ]);
    const out: Record<string, number> = {};
    for (let i = 0; i < 3000; i += 1) {
      simulated.step(16.6667, { headAngleX: i % 2 === 0 ? 30 : -30 }, out);
      expect(Number.isFinite(out.hairSwayFront)).toBe(true);
      expect(out.hairSwayFront).toBeGreaterThanOrEqual(-1);
      expect(out.hairSwayFront).toBeLessThanOrEqual(1);
    }
  });
});

describe('物理项增删改与输入管理（E-19）', () => {
  it('创建物理项自动挑选未占用输出/输入并唯一化 id；至少需要两个参数', () => {
    const doc = cloneDemo();
    const project = demoProject(doc);
    const created = createPhysicsEntry(project);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.entry.id).toBe('phys_2');
    expect(created.entry.output).toBe('eyeOpenLeft');
    expect(created.entry.inputs).toEqual([{ parameter: 'headAngleX', weight: 1 }]);
    expect(created.entry.stiffness).toBe(4);
    expect(created.entry.damping).toBe(1.5);
    expect(created.project.document.physics.length).toBe(2);

    const custom = createPhysicsEntry(project, {
      id: 'custom',
      name: '自定义',
      output: 'eyeOpenRight',
      inputs: [{ parameter: 'breath', weight: 1 }],
      stiffness: 10,
      damping: 3,
    });
    expect(custom.ok).toBe(true);
    if (custom.ok) expect(custom.entry.name).toBe('自定义');

    const empty = createEmptyCharacterModelProject();
    empty.document.parameters = [{ id: 'p1', label: '一', min: 0, max: 1, default: 0 }];
    const tooFew = createPhysicsEntry(empty);
    expect(tooFew.ok).toBe(false);
    if (!tooFew.ok) expect(tooFew.error).toContain('至少需要声明两个参数');

    const full = cloneDemo();
    full.physics = Array.from({ length: MAX_PHYSICS }, (_, index) => ({
      id: `p${index}`,
      inputs: [{ parameter: 'headAngleX', weight: 1 }],
      output: `out${index}`,
      stiffness: 4,
      damping: 2,
    }));
    const atLimit = createPhysicsEntry(demoProject(full));
    expect(atLimit.ok).toBe(false);
    if (!atLimit.ok) expect(atLimit.error).toContain('上限');
  });

  it('更新、删除与复制物理项；复制自动改用未占用的输出参数', () => {
    const project = demoProject(cloneDemo());
    const updated = updatePhysicsEntry(project, 'hair_sway', {
      ...physicsToFields(project.document.physics[0]!),
      id: 'hair_sway_v2',
      name: '新头发',
      stiffness: 9,
      damping: 3,
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.project.document.physics[0]).toMatchObject({
      id: 'hair_sway_v2',
      name: '新头发',
      stiffness: 9,
      damping: 3,
    });

    const missing = updatePhysicsEntry(project, 'nope', physicsToFields(project.document.physics[0]!));
    expect(missing.ok).toBe(false);

    const duplicated = duplicatePhysicsEntry(project, 'hair_sway');
    expect(duplicated.ok).toBe(true);
    if (!duplicated.ok) return;
    expect(duplicated.entry.id).toBe('hair_sway_copy');
    expect(duplicated.entry.name).toBe('头发惯性 副本');
    // 原输出 hairSwayFront 已占用，且输入 headAngleX 不能再作为输出，自动改用 eyeOpenLeft
    expect(duplicated.entry.output).toBe('eyeOpenLeft');
    expect(duplicated.entry.inputs).toEqual([{ parameter: 'headAngleX', weight: 1 }]);

    const noAlt = cloneDemo();
    noAlt.parameters = [
      { id: 'headAngleX', label: '头部', min: -30, max: 30, default: 0 },
      { id: 'hairSwayFront', label: '头发', min: -1, max: 1, default: 0 },
    ];
    const noAltDup = duplicatePhysicsEntry(demoProject(noAlt), 'hair_sway');
    expect(noAltDup.ok).toBe(false);
    if (!noAltDup.ok) expect(noAltDup.error).toContain('没有可用的输出参数');

    const deleted = deletePhysicsEntry(project, 'hair_sway');
    expect(deleted.ok).toBe(true);
    if (deleted.ok) {
      expect(deleted.project.document.physics).toEqual([]);
      expect(deleted.removed.id).toBe('hair_sway');
    }
    expect(deletePhysicsEntry(project, 'missing').ok).toBe(false);
  });

  it('输入参数添加/移除/修改：最多 4 个、至少 1 个、参数与权重校验', () => {
    const project = demoProject(cloneDemo());
    const fields = physicsToFields(project.document.physics[0]!);
    expect(suggestPhysicsInputParameter(project.document, fields, 'hair_sway')).toBe(
      'eyeOpenLeft',
    );

    let current = project;
    for (let i = 0; i < MAX_PHYSICS_INPUTS - 1; i += 1) {
      const added = addPhysicsInput(current, 'hair_sway');
      expect(added.ok).toBe(true);
      if (!added.ok) return;
      current = added.project;
    }
    const entry = current.document.physics[0]!;
    expect(entry.inputs.length).toBe(MAX_PHYSICS_INPUTS);
    expect(new Set(entry.inputs.map((input) => input.parameter)).size).toBe(MAX_PHYSICS_INPUTS);
    const tooMany = addPhysicsInput(current, 'hair_sway');
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.error).toContain('最多');

    const changedParam = setPhysicsInput(current, 'hair_sway', 1, {
      parameter: 'mouthForm',
      weight: 0.5,
    });
    expect(changedParam.ok).toBe(true);
    if (changedParam.ok) {
      expect(changedParam.entry.inputs[1]).toEqual({ parameter: 'mouthForm', weight: 0.5 });
      current = changedParam.project;
    }
    expect(setPhysicsInput(current, 'hair_sway', 1, { parameter: 'headAngleX' }).ok).toBe(false);
    expect(setPhysicsInput(current, 'hair_sway', 1, { weight: 0 }).ok).toBe(false);
    expect(setPhysicsInput(current, 'hair_sway', 1, { parameter: 'hairSwayFront' }).ok).toBe(false);
    expect(setPhysicsInput(current, 'hair_sway', 9, { weight: 1 }).ok).toBe(false);

    const removed = removePhysicsInput(current, 'hair_sway', 1);
    expect(removed.ok).toBe(true);
    if (removed.ok) {
      expect(removed.entry.inputs.length).toBe(MAX_PHYSICS_INPUTS - 1);
      current = removed.project;
    }
    while (current.document.physics[0]!.inputs.length > 1) {
      const next = removePhysicsInput(current, 'hair_sway', 0);
      expect(next.ok).toBe(true);
      if (!next.ok) return;
      current = next.project;
    }
    const lastRemove = removePhysicsInput(current, 'hair_sway', 0);
    expect(lastRemove.ok).toBe(false);
    if (!lastRemove.ok) expect(lastRemove.error).toContain('至少保留一个输入');
  });
});

describe('物理预设模板（E-19）', () => {
  it('头发预设匹配示例模型的 headAngleX → hairSwayFront 与调参', () => {
    const doc = cloneDemo();
    doc.physics = [];
    const built = buildPhysicsPresetFields(doc, 'hair');
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.fields).toMatchObject({
      id: 'hair_sway',
      name: '头发摆动',
      inputs: [{ parameter: 'headAngleX', weight: 1 }],
      output: 'hairSwayFront',
      stiffness: 6,
      damping: 2.2,
      gravity: 0,
      wind: 0,
      maxSpeed: 4,
    });

    const created = createPhysicsFromPreset(demoProject(doc), 'hair');
    expect(created.ok).toBe(true);
    if (created.ok) {
      expect(created.project.document.physics.length).toBe(1);
      expect(created.entry.id).toBe('hair_sway');
    }
    expect(PHYSICS_PRESETS.map((preset) => preset.kind)).toEqual(['hair', 'tail', 'accessory']);
  });

  it('尾巴/配饰预设按参数名匹配；缺少参数时返回明确提示', () => {
    const doc = createEmptyCharacterModelProject().document;
    doc.parameters = [
      { id: 'bodyAngleZ', label: '身体旋转', min: -10, max: 10, default: 0 },
      { id: 'tailSway', label: '尾巴摆动', min: -1, max: 1, default: 0 },
      { id: 'ribbonSway', label: '丝带摆动', min: -1, max: 1, default: 0 },
    ];
    const tail = buildPhysicsPresetFields(doc, 'tail');
    expect(tail.ok).toBe(true);
    if (tail.ok) {
      expect(tail.fields.inputs).toEqual([{ parameter: 'bodyAngleZ', weight: 1 }]);
      expect(tail.fields.output).toBe('tailSway');
      expect(tail.fields.stiffness).toBe(5);
    }
    const accessory = buildPhysicsPresetFields(doc, 'accessory');
    expect(accessory.ok).toBe(true);
    if (accessory.ok) {
      expect(accessory.fields.output).toBe('ribbonSway');
      expect(accessory.fields.inputs).toEqual([{ parameter: 'bodyAngleZ', weight: 1 }]);
    }
    const missing = buildPhysicsPresetFields(createEmptyCharacterModelProject().document, 'hair');
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain('缺少头发对应的输出参数');

    const onlyOutput = createEmptyCharacterModelProject().document;
    onlyOutput.parameters = [{ id: 'hairSwayFront', label: '前发', min: -1, max: 1, default: 0 }];
    const missingInput = buildPhysicsPresetFields(onlyOutput, 'hair');
    expect(missingInput.ok).toBe(false);
    if (!missingInput.ok) expect(missingInput.error).toContain('缺少头发对应的输入参数');
  });
});

describe('编辑器手动预览物理模拟与 core 一致（E-19）', () => {
  it('手动循环（滑杆/暂停动作）驱动 PhysicsSimulator 与 CharacterParameterState 输出一致', () => {
    const doc = cloneDemo();
    doc.defaults = { ...(doc.defaults ?? {}), autoBlink: false, idleMotionId: null };
    doc.motions = doc.motions.filter((motion) => motion.id !== 'idle');
    const swing: CharacterMotion = {
      id: 'swing',
      name: '摆动',
      action: 'swing',
      durationMs: 1200,
      loop: true,
      fadeInMs: 0,
      fadeOutMs: 0,
      tracks: [
        {
          parameter: 'headAngleX',
          keys: [
            { t: 0, value: 0 },
            { t: 600, value: 25 },
            { t: 1200, value: 0 },
          ],
        },
      ],
    };
    doc.motions.push(swing);
    const compiled = compileCharacterModel(doc);
    const state = new CharacterParameterState(doc, { random: () => 0 });
    expect(state.playMotion('swing')).toBe(true);
    const simulator = new PhysicsSimulator(doc.parameters, doc.physics);
    const out: Record<string, number> = {};
    let sawNonZero = false;
    for (let i = 0; i < 60; i += 1) {
      const dt = 16.6667;
      const runtime = state.update(dt);
      const elapsed = state.activeActionInfo?.elapsedMs ?? 0;
      const pre = composeManualPreview(doc, compiled, {}, {
        motionId: 'swing',
        motionTimeMs: elapsed,
      });
      simulator.step(dt, pre.parameters, out);
      const composed = composeManualPreview(doc, compiled, {}, {
        motionId: 'swing',
        motionTimeMs: elapsed,
        physicsOutput: out,
      });
      const expected = runtime.parameters.hairSwayFront ?? 0;
      expect(composed.parameters.hairSwayFront).toBeCloseTo(expected, 5);
      expect(composed.layers.physics.hairSwayFront).toBeCloseTo(
        runtime.layers.physics.hairSwayFront ?? NaN,
        5,
      );
      if (Math.abs(expected) > 0.05) sawNonZero = true;
    }
    expect(sawNonZero).toBe(true);

    // 滑杆基础值驱动：simulator 输出随 headAngleX 变化且处于参数范围内
    simulator.reset();
    for (let i = 0; i < 120; i += 1) {
      const pre = composeManualPreview(doc, compiled, { headAngleX: 30 }, {});
      simulator.step(16.6667, pre.parameters, out);
    }
    expect(out.hairSwayFront).toBeGreaterThan(0.5);
    const sw = composeManualPreview(doc, compiled, { headAngleX: 30 }, {
      physicsOutput: out,
    });
    expect(sw.layers.physics.hairSwayFront).toBe(sw.parameters.hairSwayFront);
  });
});
