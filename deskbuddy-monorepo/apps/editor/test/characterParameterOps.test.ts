import { describe, expect, it } from 'vitest';
import { validateCharacterModel, CHARACTER_MODEL_LIMITS } from '@deskbuddy/core';
import type {
  CharacterArtMesh,
  CharacterModelDocument,
  CharacterParameterDef,
} from '@deskbuddy/types';
import {
  addAllStandardParameters,
  addCommonStandardParameters,
  addStandardParameters,
  analyzeParameterChangeImpact,
  canRenameParameterId,
  createCustomParameter,
  deleteParameter,
  getParameterReferences,
  isStandardParameter,
  normalizeBindingKeysForParameter,
  suggestCustomParameterId,
  updateParameter,
  validateParameterFields,
} from '../src/lib';
import type { CharacterModelProject } from '../src/lib';

function param(id: string, label: string, min: number, max: number, def: number): CharacterParameterDef {
  return { id, label, min, max, default: def };
}

function baseMesh(overrides: Partial<CharacterArtMesh> = {}): CharacterArtMesh {
  return {
    id: 'm1',
    image: 'face',
    zIndex: 0,
    opacity: 1,
    blendMode: 'normal',
    parent: null,
    vertices: [-10, 0, 10, 0, 10, 20, -10, 20],
    uv: [0, 0, 1, 0, 1, 1, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
    ...overrides,
  };
}

function fixtureDocument(): CharacterModelDocument {
  const mesh = baseMesh({
    bindings: [{ parameter: 'eye', keys: [0, 1] }],
    keyforms: [
      { values: { eye: 1 }, vertices: [-10, 0, 10, 0, 10, 20, -10, 20] },
      { values: { eye: 0 }, vertices: [-8, 0, 12, 0, 12, 16, -8, 16] },
    ],
  });
  return {
    formatVersion: '1.0',
    modelId: 'param_test',
    name: '参数测试',
    canvas: { width: 300, height: 340, originX: 150, originY: 177 },
    images: [{ name: 'face', file: 'textures/face.png', width: 256, height: 256 }],
    parameters: [param('eye', '开眼', 0, 1, 1), param('mouth', '张嘴', 0, 1, 0)],
    deformers: [],
    artMeshes: [mesh],
    expressions: [
      { id: 'wink', name: '眨眼', parameters: { eye: 0, mouth: 1 } },
      { id: 'blinkOnly', name: '仅眼', parameters: { eye: 0.1 } },
    ],
    motions: [
      {
        id: 'nod',
        action: 'idle',
        durationMs: 100,
        tracks: [
          {
            parameter: 'eye',
            keys: [
              { t: 0, value: 0 },
              { t: 100, value: 1 },
            ],
          },
        ],
      },
    ],
    physics: [
      {
        id: 'phys_eye',
        inputs: [{ parameter: 'eye', weight: 1 }],
        output: 'mouth',
        stiffness: 5,
        damping: 2,
      },
    ],
    defaults: { autoBlink: false },
  };
}

function projectWith(document: CharacterModelDocument): CharacterModelProject {
  return { document, images: [], meta: { layers: {} } };
}

function validationErrors(document: CharacterModelDocument): string[] {
  return validateCharacterModel(document).errors.map((issue) => `${issue.path}: ${issue.message}`);
}

describe('标准参数添加与自定义参数创建', () => {
  it('一键添加常用标准参数并去重，重复调用不改变工程', () => {
    const project = projectWith({ ...fixtureDocument(), parameters: [] });
    const first = addCommonStandardParameters(project);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.added.length).toBe(16);
    expect(first.skipped).toEqual([]);
    expect(first.project.document.parameters.every((def) => def.standard === true)).toBe(true);
    const eyeOpen = first.project.document.parameters.find((def) => def.id === 'eyeOpenLeft');
    expect(eyeOpen).toMatchObject({ min: 0, max: 1, default: 1, standard: true });
    const second = addCommonStandardParameters(first.project);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.added).toEqual([]);
    expect(second.skipped).toHaveLength(16);
    expect(second.project).toBe(first.project);
  });

  it('添加全量标准参数跳过已有项，未知标准参数报错', () => {
    const project = projectWith({
      ...fixtureDocument(),
      parameters: [],
      artMeshes: [],
      expressions: [],
      motions: [],
      physics: [],
    });
    const all = addAllStandardParameters(project);
    expect(all.ok).toBe(true);
    if (!all.ok) return;
    expect(all.added.length).toBe(18);
    const again = addAllStandardParameters(all.project);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.added).toEqual([]);
    expect(again.skipped).toHaveLength(18);
    expect(validationErrors(all.project.document)).toEqual([]);
    const unknown = addStandardParameters(project, ['notStandard']);
    expect(unknown.ok).toBe(false);
    if (unknown.ok) return;
    expect(unknown.error).toContain('未知的标准参数');
  });

  it('标准参数数量超过上限时拒绝添加', () => {
    const parameters: CharacterParameterDef[] = [];
    for (let index = 0; index < CHARACTER_MODEL_LIMITS.maxParameters; index += 1) {
      parameters.push(param(`p${index}`, `P${index}`, 0, 1, 0));
    }
    const failed = addStandardParameters(
      projectWith({ ...fixtureDocument(), parameters }),
      ['eyeOpenLeft', 'eyeOpenRight'],
    );
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.error).toContain('上限');
  });

  it('自定义参数校验覆盖 ID、保留 ID、重复、名称、范围与默认值', () => {
    const existing = [param('eye', '开眼', 0, 1, 1)];
    expect(validateParameterFields({ id: '1bad', label: 'x', min: 0, max: 1, default: 0 }, existing)[0]).toContain('参数 ID');
    expect(validateParameterFields({ id: 'eyeOpenLeft', label: 'x', min: 0, max: 1, default: 0 }, existing)[0]).toContain('保留 ID');
    expect(validateParameterFields({ id: 'eye', label: 'x', min: 0, max: 1, default: 0 }, existing)[0]).toContain('已存在');
    expect(validateParameterFields({ id: 'eye', label: 'x', min: 0, max: 1, default: 0 }, existing, { ignoreId: 'eye' })).toEqual([]);
    expect(validateParameterFields({ id: 'mouth', label: ' ', min: 0, max: 1, default: 0 }, existing)[0]).toContain('显示名称');
    expect(validateParameterFields({ id: 'mouth', label: 'a'.repeat(33), min: 0, max: 1, default: 0 }, existing)[0]).toContain('32');
    expect(validateParameterFields({ id: 'mouth', label: '嘴', min: 1, max: 1, default: 1 }, existing)[0]).toContain('min 必须小于 max');
    expect(validateParameterFields({ id: 'mouth', label: '嘴', min: 0, max: 1, default: 2 }, existing)[0]).toContain('范围内');
    expect(validateParameterFields({ id: 'mouth', label: '嘴', min: Number.NaN, max: 1, default: 0 }, existing)[0]).toContain('有限数字');
    expect(suggestCustomParameterId(existing)).toBe('param1');
    expect(suggestCustomParameterId([...existing, param('param1', 'p', 0, 1, 0)])).toBe('param2');
  });

  it('createCustomParameter 成功后追加自定义参数，非法输入不修改工程', () => {
    const project = projectWith(fixtureDocument());
    const created = createCustomParameter(project, { id: ' blink ', label: ' 眨眼 ', min: 0, max: 1, default: 1 });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.parameter).toEqual({ id: 'blink', label: '眨眼', min: 0, max: 1, default: 1 });
    expect(created.project.document.parameters).toHaveLength(3);
    expect(project.document.parameters).toHaveLength(2);
    const duplicate = createCustomParameter(project, { id: 'eye', label: '重复', min: 0, max: 1, default: 0 });
    expect(duplicate.ok).toBe(false);
    const reserved = createCustomParameter(project, { id: 'eyeOpenLeft', label: '保留', min: 0, max: 1, default: 0 });
    expect(reserved.ok).toBe(false);
  });

  it('createCustomParameter 达到参数上限时拒绝', () => {
    const parameters: CharacterParameterDef[] = [];
    for (let index = 0; index < CHARACTER_MODEL_LIMITS.maxParameters; index += 1) {
      parameters.push(param(`p${index}`, `P${index}`, 0, 1, 0));
    }
    const failed = createCustomParameter(projectWith({ ...fixtureDocument(), parameters }), {
      id: 'extra',
      label: '额外',
      min: 0,
      max: 1,
      default: 0,
    });
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.error).toContain('上限');
  });
});

describe('参数引用统计与修改', () => {
  it('getParameterReferences 汇总绑定、轨道、表情与物理引用', () => {
    const refs = getParameterReferences(fixtureDocument(), 'eye');
    expect(refs.bindings).toEqual([{ targetKind: 'mesh', targetId: 'm1' }]);
    expect(refs.motionTracks).toEqual(['nod']);
    expect(refs.expressions).toEqual(['wink', 'blinkOnly']);
    expect(refs.physicsInputs).toEqual(['phys_eye']);
    expect(refs.physicsOutputs).toEqual([]);
    expect(refs.total).toBe(5);
    const mouth = getParameterReferences(fixtureDocument(), 'mouth');
    expect(mouth.physicsOutputs).toEqual(['phys_eye']);
    expect(mouth.total).toBe(2);
    expect(getParameterReferences(fixtureDocument(), 'missing').total).toBe(0);
    expect(isStandardParameter({ id: 'eyeOpenLeft', label: 'x', min: 0, max: 1, default: 1 })).toBe(true);
    expect(isStandardParameter({ id: 'eyeOpenLeft', label: 'x', min: 0, max: 1, default: 1, standard: true })).toBe(true);
    expect(isStandardParameter({ id: 'eye', label: 'x', min: 0, max: 1, default: 1 })).toBe(false);
  });

  it('标准参数仅可改显示名称，id/范围/默认值不可篡改', () => {
    const doc = fixtureDocument();
    doc.parameters[0] = { ...(doc.parameters[0] as CharacterParameterDef), standard: true };
    const project = projectWith(doc);
    const renamed = updateParameter(project, 'eye', { label: '新开眼' });
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    expect(renamed.parameter).toMatchObject({ id: 'eye', label: '新开眼', min: 0, max: 1, default: 1 });
    expect(renamed.warnings).toEqual([]);
    for (const patch of [{ id: 'eye2' }, { min: -1 }, { max: 2 }, { default: 0.5 }]) {
      const failed = updateParameter(project, 'eye', patch);
      expect(failed.ok).toBe(false);
    }
    const emptyLabel = updateParameter(project, 'eye', { label: '  ' });
    expect(emptyLabel.ok).toBe(false);
  });

  it('自定义参数 id 重命名级联更新全部引用', () => {
    const project = projectWith(fixtureDocument());
    const updated = updateParameter(project, 'eye', { id: 'eyeOpen', label: '开眼' });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    const doc = updated.project.document;
    const mesh = doc.artMeshes[0] as CharacterArtMesh;
    expect(mesh.bindings).toEqual([{ parameter: 'eyeOpen', keys: [0, 1] }]);
    expect(mesh.keyforms?.map((item) => item.values)).toEqual([{ eyeOpen: 1 }, { eyeOpen: 0 }]);
    expect(doc.motions[0]?.tracks[0]?.parameter).toBe('eyeOpen');
    expect(doc.expressions[0]?.parameters).toEqual({ eyeOpen: 0, mouth: 1 });
    expect(doc.expressions[1]?.parameters).toEqual({ eyeOpen: 0.1 });
    expect(doc.physics[0]?.inputs[0]?.parameter).toBe('eyeOpen');
    expect(doc.parameters.some((def) => def.id === 'eye')).toBe(false);
    expect(updated.warnings[0]).toContain('级联更新');
    expect(validationErrors(doc)).toEqual([]);
    expect(canRenameParameterId(doc.parameters, 'eyeOpen', 'mouth').ok).toBe(false);
    expect(canRenameParameterId(doc.parameters, 'eyeOpen', 'eyeFinal')).toEqual({ ok: true });
  });

  it('修改范围/默认值会先检测影响并拒绝未清理的变更', () => {
    const doc = fixtureDocument();
    const current = doc.parameters[0] as CharacterParameterDef;
    const impact = analyzeParameterChangeImpact(doc, current, { min: 0.2, max: 0.8, default: 0.5 });
    expect(impact.needsCleanup).toBe(true);
    expect(impact.messages.join(' ')).toContain('超出新范围');
    expect(impact.messages.join(' ')).toContain('不包含新默认值');
    expect(impact.messages.join(' ')).toContain('动作关键帧');
    expect(impact.messages.join(' ')).toContain('表情参数值');
    expect(analyzeParameterChangeImpact(doc, current, { min: 0, max: 1, default: 1 }).needsCleanup).toBe(false);
    const project = projectWith(doc);
    const failed = updateParameter(project, 'eye', { min: 0.2, max: 0.8, default: 0.5 });
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.needsCleanup).toBe(true);
    expect(failed.error).toContain('联动清理');
  });

  it('勾选联动清理后夹持 key、轨道与表情并重建关键形', () => {
    const project = projectWith(fixtureDocument());
    const updated = updateParameter(project, 'eye', { min: 0.2, max: 0.8, default: 0.5 }, { cleanup: true });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    const doc = updated.project.document;
    const mesh = doc.artMeshes[0] as CharacterArtMesh;
    expect(mesh.bindings).toEqual([{ parameter: 'eye', keys: [0.2, 0.5, 0.8] }]);
    expect(mesh.keyforms).toHaveLength(3);
    const defaultKeyform = mesh.keyforms?.find((item) => item.values.eye === 0.5);
    // 默认关键形同步静态顶点
    expect(defaultKeyform?.vertices).toEqual(mesh.vertices);
    const lowKeyform = mesh.keyforms?.find((item) => item.values.eye === 0.2);
    expect(lowKeyform?.vertices).toEqual([-8, 0, 12, 0, 12, 16, -8, 16]);
    expect(doc.motions[0]?.tracks[0]?.keys.map((key) => key.value)).toEqual([0.2, 0.8]);
    expect(doc.expressions[0]?.parameters.eye).toBe(0.2);
    expect(doc.expressions[1]?.parameters.eye).toBe(0.2);
    expect(updated.warnings.join(' ')).toContain('联动调整');
    expect(updated.warnings.join(' ')).toContain('夹持');
    expect(validationErrors(doc)).toEqual([]);
  });

  it('仅默认值变化且新默认值已在 key 上时联动清理会同步默认关键形', () => {
    const doc = fixtureDocument();
    const mesh = doc.artMeshes[0] as CharacterArtMesh;
    mesh.bindings = [{ parameter: 'eye', keys: [0, 0.5, 1] }];
    mesh.keyforms = [
      { values: { eye: 1 }, vertices: [-10, 0, 10, 0, 10, 20, -10, 20] },
      { values: { eye: 0.5 }, vertices: [-10, 1, 10, 1, 10, 19, -10, 19] },
      { values: { eye: 0 }, vertices: [-8, 0, 12, 0, 12, 16, -8, 16] },
    ];
    doc.expressions = [];
    doc.motions = [];
    doc.physics = [];
    const project = projectWith(doc);
    const failed = updateParameter(project, 'eye', { default: 0 });
    expect(failed.ok).toBe(false);
    const updated = updateParameter(project, 'eye', { default: 0 }, { cleanup: true });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    const nextMesh = updated.project.document.artMeshes[0] as CharacterArtMesh;
    expect(nextMesh.bindings).toEqual([{ parameter: 'eye', keys: [0, 0.5, 1] }]);
    const defaultKeyform = nextMesh.keyforms?.find((item) => item.values.eye === 0);
    expect(defaultKeyform?.vertices).toEqual(nextMesh.vertices);
    const midKeyform = nextMesh.keyforms?.find((item) => item.values.eye === 0.5);
    expect(midKeyform?.vertices).toEqual([-10, 1, 10, 1, 10, 19, -10, 19]);
    expect(validationErrors(updated.project.document)).toEqual([]);
  });

  it('参数改名与范围修改同时进行时全部引用一致', () => {
    const project = projectWith(fixtureDocument());
    const updated = updateParameter(
      project,
      'eye',
      { id: 'eyeScale', min: 0, max: 1, default: 0.5 },
      { cleanup: true },
    );
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    const doc = updated.project.document;
    expect(doc.artMeshes[0]?.bindings?.[0]?.parameter).toBe('eyeScale');
    expect(doc.motions[0]?.tracks[0]?.parameter).toBe('eyeScale');
    expect(doc.expressions[0]?.parameters.eyeScale).toBe(0);
    expect(doc.physics[0]?.inputs[0]?.parameter).toBe('eyeScale');
  });

  it('normalizeBindingKeysForParameter 处理夹持、去重、补默认值与上限', () => {
    const def = param('p', 'P', 0, 1, 0.5);
    expect(normalizeBindingKeysForParameter([-1, 0.5, 2], def)).toEqual([0, 0.5, 1]);
    expect(normalizeBindingKeysForParameter([0, 1], def)).toEqual([0, 0.5, 1]);
    expect(normalizeBindingKeysForParameter([0.5], def)).toEqual([0, 0.5]);
    const edge = param('edge', 'E', 0, 1, 0);
    expect(normalizeBindingKeysForParameter([0], edge)).toEqual([0, 1]);
    const many = normalizeBindingKeysForParameter([0, 0.1, 0.2, 0.3, 0.4, 0.6, 1], def);
    // 保留默认值与首尾，再按原顺序补足剩余槽位
    expect(many).toEqual([0, 0.1, 0.2, 0.5, 1]);
  });
});

describe('删除参数与联动清理', () => {
  it('被引用参数未确认清理时拒绝删除', () => {
    const failed = deleteParameter(projectWith(fixtureDocument()), 'eye');
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.needsCleanup).toBe(true);
    expect(failed.error).toContain('绑定目标');
    expect(failed.error).toContain('动作轨道');
    expect(failed.error).toContain('表情');
    expect(failed.error).toContain('物理项');
    const missing = deleteParameter(projectWith(fixtureDocument()), 'nope');
    expect(missing.ok).toBe(false);
  });

  it('无引用参数可直接删除', () => {
    const doc = fixtureDocument();
    doc.parameters.push(param('extra', '额外', 0, 1, 0));
    const removed = deleteParameter(projectWith(doc), 'extra');
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    expect(removed.warnings).toEqual([]);
    expect(removed.project.document.parameters.some((def) => def.id === 'extra')).toBe(false);
  });

  it('确认清理后移除绑定与关键形、轨道、空表情和失效物理项', () => {
    const removed = deleteParameter(projectWith(fixtureDocument()), 'eye', { cleanup: true });
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    const doc = removed.project.document;
    const mesh = doc.artMeshes[0] as CharacterArtMesh;
    expect(mesh.bindings).toBeUndefined();
    expect(mesh.keyforms).toBeUndefined();
    expect(doc.motions[0]?.tracks).toEqual([]);
    expect(doc.expressions.map((item) => item.id)).toEqual(['wink']);
    expect(doc.expressions[0]?.parameters).toEqual({ mouth: 1 });
    // 物理项仅输入被删且输出为另一参数 → 输入清空后整体移除
    expect(doc.physics).toEqual([]);
    expect(removed.warnings.join(' ')).toContain('移除参数绑定');
    expect(removed.warnings.join(' ')).toContain('移除 1 个动作中的参数轨道');
    expect(removed.warnings.join(' ')).toContain('空表情');
    expect(removed.warnings.join(' ')).toContain('失效物理项');
    expect(validationErrors(doc)).toEqual([]);
  });

  it('删除多绑定目标中的一个参数时保留其余绑定并重建关键形', () => {
    const doc = fixtureDocument();
    const mesh = doc.artMeshes[0] as CharacterArtMesh;
    mesh.bindings = [
      { parameter: 'eye', keys: [0, 1] },
      { parameter: 'mouth', keys: [0, 1] },
    ];
    mesh.keyforms = [
      { values: { eye: 1, mouth: 0 }, vertices: [-10, 0, 10, 0, 10, 20, -10, 20] },
      { values: { eye: 0, mouth: 0 }, vertices: [-8, 0, 12, 0, 12, 16, -8, 16] },
      { values: { eye: 1, mouth: 1 }, vertices: [-10, 2, 10, 2, 10, 22, -10, 22] },
      { values: { eye: 0, mouth: 1 }, vertices: [-8, 2, 12, 2, 12, 18, -8, 18] },
    ];
    doc.expressions = [];
    doc.motions = [];
    doc.physics = [];
    const removed = deleteParameter(projectWith(doc), 'eye', { cleanup: true });
    expect(removed.ok).toBe(true);
    if (!removed.ok) return;
    const nextMesh = removed.project.document.artMeshes[0] as CharacterArtMesh;
    expect(nextMesh.bindings).toEqual([{ parameter: 'mouth', keys: [0, 1] }]);
    expect(nextMesh.keyforms).toHaveLength(2);
    const defaultKeyform = nextMesh.keyforms?.find((item) => item.values.mouth === 0);
    expect(defaultKeyform?.vertices).toEqual(nextMesh.vertices);
    expect(nextMesh.keyforms?.every((item) => Object.keys(item.values).join(',') === 'mouth')).toBe(true);
    expect(validationErrors(removed.project.document)).toEqual([]);
  });
});
