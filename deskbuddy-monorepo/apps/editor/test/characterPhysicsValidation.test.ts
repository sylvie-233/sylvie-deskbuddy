import { describe, expect, it } from 'vitest';
import type { CharacterModelDocument, CharacterPhysicsEntry } from '@deskbuddy/types';
import { PhysicsSimulator } from '@deskbuddy/core';
import modelJson from '../../../apps/desktop/config/demo-model/model.json';
import {
  analyzePhysicsConflicts,
  collectEditorPhysicsPanelIssues,
  createPreviewPlayer,
  validateCharacterModelProject,
} from '../src/lib';
import type { CharacterModelProject, PhysicsConflictCode } from '../src/lib';

function cloneDemo(): CharacterModelDocument {
  return JSON.parse(JSON.stringify(modelJson)) as CharacterModelDocument;
}

function demoProject(document: CharacterModelDocument): CharacterModelProject {
  return { document, images: [], meta: { layers: {} } };
}

function physicsEntry(overrides: Partial<CharacterPhysicsEntry> = {}): CharacterPhysicsEntry {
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

function codesOf(document: CharacterModelDocument): PhysicsConflictCode[] {
  return analyzePhysicsConflicts(document).map((issue) => issue.code);
}

const MODEL_EXPORT_LOCATE = /^(artMeshes|deformers|parameters|motions|expressions|physics)\[(\d+)\]/;

describe('物理冲突与稳定性分析（E-20）', () => {
  it('示例模型无物理冲突与稳定性警告', () => {
    const issues = analyzePhysicsConflicts(cloneDemo());
    expect(issues).toEqual([]);
    const project = demoProject(cloneDemo());
    expect(validateCharacterModelProject(project).filter((issue) => issue.path.includes('.physics['))).toEqual([]);
  });

  it('输出未声明/重复与输入基础校验按路径定位', () => {
    const doc = cloneDemo();
    doc.physics = [physicsEntry({ output: 'missingParam' })];
    const undeclared = analyzePhysicsConflicts(doc);
    expect(undeclared).toContainEqual(
      expect.objectContaining({
        severity: 'error',
        code: 'PHYSICS_OUTPUT_UNDECLARED',
        path: 'physics[0].output',
      }),
    );

    const duplicate = cloneDemo();
    duplicate.physics = [
      physicsEntry({ id: 'p1', name: '一', output: 'hairSwayFront', inputs: [{ parameter: 'headAngleX', weight: 1 }] }),
      physicsEntry({ id: 'p2', name: '二', output: 'hairSwayFront', inputs: [{ parameter: 'breath', weight: 1 }] }),
    ];
    const duplicateIssue = analyzePhysicsConflicts(duplicate).find(
      (issue) => issue.code === 'PHYSICS_OUTPUT_DUPLICATE',
    );
    expect(duplicateIssue?.path).toBe('physics[1].output');
    expect(duplicateIssue?.severity).toBe('error');

    const noInputs = cloneDemo();
    noInputs.physics = [physicsEntry({ inputs: [] })];
    expect(analyzePhysicsConflicts(noInputs)).toContainEqual(
      expect.objectContaining({ code: 'PHYSICS_NO_INPUTS', path: 'physics[0].inputs' }),
    );

    const tooMany = cloneDemo();
    tooMany.physics = [
      physicsEntry({
        inputs: [
          { parameter: 'headAngleX', weight: 1 },
          { parameter: 'breath', weight: 1 },
          { parameter: 'mouthOpen', weight: 1 },
          { parameter: 'mouthForm', weight: 1 },
          { parameter: 'eyeOpenLeft', weight: 1 },
        ],
      }),
    ];
    expect(codesOf(tooMany)).toContain('PHYSICS_TOO_MANY_INPUTS');

    const inputUndeclared = cloneDemo();
    inputUndeclared.physics = [physicsEntry({ inputs: [{ parameter: 'nope', weight: 1 }] })];
    expect(analyzePhysicsConflicts(inputUndeclared)).toContainEqual(
      expect.objectContaining({
        code: 'PHYSICS_INPUT_UNDECLARED',
        path: 'physics[0].inputs[0].parameter',
      }),
    );

    const inputDuplicate = cloneDemo();
    inputDuplicate.physics = [
      physicsEntry({
        inputs: [
          { parameter: 'headAngleX', weight: 1 },
          { parameter: 'headAngleX', weight: 2 },
        ],
      }),
    ];
    expect(analyzePhysicsConflicts(inputDuplicate)).toContainEqual(
      expect.objectContaining({
        code: 'PHYSICS_INPUT_DUPLICATE',
        path: 'physics[0].inputs[1].parameter',
      }),
    );
  });

  it('权重为 0/越界/非有限与自输入被拦截', () => {
    const zero = cloneDemo();
    zero.physics = [physicsEntry({ inputs: [{ parameter: 'headAngleX', weight: 0 }] })];
    expect(analyzePhysicsConflicts(zero)).toContainEqual(
      expect.objectContaining({
        severity: 'error',
        code: 'PHYSICS_INPUT_WEIGHT_ZERO',
        path: 'physics[0].inputs[0].weight',
      }),
    );

    const outOfRange = cloneDemo();
    outOfRange.physics = [physicsEntry({ inputs: [{ parameter: 'headAngleX', weight: 9 }] })];
    expect(codesOf(outOfRange)).toContain('PHYSICS_INPUT_WEIGHT_INVALID');

    const nanWeight = cloneDemo();
    nanWeight.physics = [
      physicsEntry({ inputs: [{ parameter: 'headAngleX', weight: Number.NaN }] }),
    ];
    expect(codesOf(nanWeight)).toContain('PHYSICS_INPUT_WEIGHT_INVALID');

    const selfInput = cloneDemo();
    selfInput.physics = [physicsEntry({ inputs: [{ parameter: 'mouthForm', weight: 1 }] })];
    expect(analyzePhysicsConflicts(selfInput)).toContainEqual(
      expect.objectContaining({
        code: 'PHYSICS_SELF_INPUT',
        path: 'physics[0].inputs[0].parameter',
      }),
    );
  });

  it('Motion 轨道与 Expression 驱动物理输出给出提示', () => {
    const motionDriven = cloneDemo();
    motionDriven.physics = [
      physicsEntry({ inputs: [{ parameter: 'breath', weight: 1 }], output: 'headAngleX' }),
    ];
    expect(analyzePhysicsConflicts(motionDriven)).toContainEqual(
      expect.objectContaining({
        severity: 'warn',
        code: 'PHYSICS_OUTPUT_DRIVEN_BY_MOTION',
        path: 'physics[0].output',
      }),
    );

    const expressionDriven = cloneDemo();
    expressionDriven.physics = [physicsEntry()];
    const expressionIssues = analyzePhysicsConflicts(expressionDriven).filter(
      (issue) => issue.code === 'PHYSICS_OUTPUT_DRIVEN_BY_EXPRESSION',
    );
    expect(expressionIssues.length).toBeGreaterThan(0);
    expect(expressionIssues[0]).toEqual(
      expect.objectContaining({
        severity: 'warn',
        path: 'physics[0].output',
      }),
    );
    expect(expressionIssues[0]?.message).toContain('微笑');
  });

  it('非对称区间提示平衡点与稳定性提示', () => {
    const asymmetric = cloneDemo();
    asymmetric.physics = [
      physicsEntry({ inputs: [{ parameter: 'headAngleX', weight: 1 }], output: 'mouthOpen' }),
    ];
    const asymmetricIssue = analyzePhysicsConflicts(asymmetric).find(
      (issue) => issue.code === 'PHYSICS_ASYMMETRIC_OUTPUT',
    );
    expect(asymmetricIssue?.path).toBe('physics[0].output');
    expect(asymmetricIssue?.message).toContain('中点');

    const unstable = cloneDemo();
    unstable.physics = [
      physicsEntry({ stiffness: 50, damping: 0.5, maxSpeed: 20 }),
    ];
    const stabilityIssues = analyzePhysicsConflicts(unstable).filter(
      (issue) => issue.code === 'PHYSICS_STABILITY',
    );
    expect(stabilityIssues.length).toBeGreaterThanOrEqual(3);
    for (const issue of stabilityIssues) {
      expect(issue.severity).toBe('warn');
      expect(issue.path).toBe('physics[0]');
      expect(issue.message).toContain('物理项「测试物理」：');
    }
  });

  it('物理链与物理环分别报告', () => {
    const chain = cloneDemo();
    chain.physics = [
      physicsEntry({ id: 'p1', name: '头发', inputs: [{ parameter: 'headAngleX', weight: 1 }], output: 'hairSwayFront' }),
      physicsEntry({ id: 'p2', name: '二级', inputs: [{ parameter: 'hairSwayFront', weight: 1 }], output: 'mouthForm' }),
    ];
    const chainIssues = analyzePhysicsConflicts(chain).filter((issue) => issue.code === 'PHYSICS_CHAIN');
    expect(chainIssues).toHaveLength(1);
    expect(chainIssues[0]).toEqual(
      expect.objectContaining({
        severity: 'error',
        physicsId: 'p2',
        path: 'physics[1].inputs[0].parameter',
      }),
    );
    expect(chainIssues[0]?.message).toContain('物理链');

    const cycle = cloneDemo();
    cycle.physics = [
      physicsEntry({ id: 'p1', name: '甲', inputs: [{ parameter: 'hairSwayFront', weight: 1 }], output: 'mouthForm' }),
      physicsEntry({ id: 'p2', name: '乙', inputs: [{ parameter: 'mouthForm', weight: 1 }], output: 'hairSwayFront' }),
    ];
    const cycleIssues = analyzePhysicsConflicts(cycle).filter((issue) => issue.code === 'PHYSICS_CYCLE');
    expect(cycleIssues.length).toBeGreaterThanOrEqual(2);
    expect(cycleIssues.every((issue) => issue.severity === 'error')).toBe(true);
    expect(cycleIssues.map((issue) => issue.path).sort()).toEqual([
      'physics[0].inputs[0].parameter',
      'physics[1].inputs[0].parameter',
    ]);
  });

  it('问题面板集成：core 覆盖错误 + 编辑器 Expression 驱动与稳定性警告可定位', () => {
    const doc = cloneDemo();
    doc.physics = [
      physicsEntry({
        inputs: [{ parameter: 'headAngleX', weight: 1 }],
        output: 'mouthForm',
        stiffness: 50,
        damping: 0.5,
        maxSpeed: 20,
      }),
    ];
    const project = demoProject(doc);
    const issues = validateCharacterModelProject(project);
    const panelIssues = collectEditorPhysicsPanelIssues(doc);
    expect(panelIssues.every((issue) =>
      issue.code === 'PHYSICS_OUTPUT_DRIVEN_BY_EXPRESSION' || issue.code === 'PHYSICS_STABILITY',
    )).toBe(true);

    const expressionIssue = issues.find((issue) => issue.code === 'PHYSICS_OUTPUT_DRIVEN_BY_EXPRESSION');
    expect(expressionIssue).toEqual(
      expect.objectContaining({
        severity: 'warn',
        path: 'characterModel.document.physics[0].output',
      }),
    );
    expect(expressionIssue?.path.replace(/^characterModel\.document\./, '')).toMatch(MODEL_EXPORT_LOCATE);

    const stabilityIssue = issues.find((issue) => issue.code === 'PHYSICS_STABILITY');
    expect(stabilityIssue?.severity).toBe('warn');
    expect(stabilityIssue?.path).toBe('characterModel.document.physics[0]');
    expect(stabilityIssue?.path.replace(/^characterModel\.document\./, '')).toMatch(MODEL_EXPORT_LOCATE);

    // core 覆盖的权重为 0 仍需经问题面板输出，并可定位到 inputs[0].weight
    doc.physics = [physicsEntry({ inputs: [{ parameter: 'headAngleX', weight: 0 }] })];
    const invalidIssue = validateCharacterModelProject(demoProject(doc)).find((issue) =>
      issue.path.includes('physics[0].inputs[0].weight'),
    );
    expect(invalidIssue).toEqual(
      expect.objectContaining({ severity: 'error', path: 'characterModel.document.physics[0].inputs[0].weight' }),
    );
  });

  it('极端参数与非法输入下模拟保持有限且夹持在输出范围内', () => {
    const doc = cloneDemo();
    doc.physics = [
      physicsEntry({
        inputs: [{ parameter: 'headAngleX', weight: 2 }],
        output: 'mouthForm',
        stiffness: 50,
        damping: 0.5,
        gravity: 1,
        wind: 1,
        maxSpeed: 20,
      }),
    ];
    const simulator = new PhysicsSimulator(doc.parameters, doc.physics);
    const outputDef = doc.parameters.find((def) => def.id === 'mouthForm');
    expect(outputDef).toBeDefined();
    const inputs: Array<Record<string, number>> = [
      { headAngleX: 30 },
      { headAngleX: Number.NaN },
      { headAngleX: Number.POSITIVE_INFINITY },
      { headAngleX: Number.NEGATIVE_INFINITY },
      { headAngleX: 1e12 },
      { headAngleX: -1e12 },
    ];
    for (let frame = 0; frame < 240; frame += 1) {
      const parameters = inputs[frame % inputs.length]!;
      const out = simulator.step(16.67, parameters);
      const value = out.mouthForm;
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(outputDef!.min);
      expect(value).toBeLessThanOrEqual(outputDef!.max);
    }
    for (const badDelta of [Number.NaN, -100, 0, 1_000_000]) {
      const out = simulator.step(badDelta, { headAngleX: 30 });
      expect(Number.isFinite(out.mouthForm)).toBe(true);
    }
    const snapshot = simulator.snapshot();
    expect(snapshot).toHaveLength(1);
    expect(snapshot[0]).toEqual(
      expect.objectContaining({ id: 'phys_test', output: 'mouthForm' }),
    );
    expect(Number.isFinite(snapshot[0]!.x)).toBe(true);
    expect(Number.isFinite(snapshot[0]!.v)).toBe(true);
  });

  it('预览播放器暴露与 core 一致的 physicsStates 调试快照', () => {
    const doc = cloneDemo();
    const player = createPreviewPlayer(doc);
    for (let i = 0; i < 30; i += 1) player.update(16.67);
    expect(player.physicsStates).toHaveLength(1);
    const state = player.physicsStates[0]!;
    expect(state.id).toBe('hair_sway');
    expect(state.output).toBe('hairSwayFront');
    expect(Number.isFinite(state.x)).toBe(true);
    expect(Number.isFinite(state.v)).toBe(true);
    expect(state).toEqual(player.state.physicsStates[0]);
    expect(state).not.toBe(player.state.physicsStates[0]);
  });
});
