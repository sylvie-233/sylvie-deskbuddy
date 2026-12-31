import { describe, expect, it } from 'vitest';
import { validateCharacterModel } from '@deskbuddy/core';
import type {
  CharacterArtMesh,
  CharacterModelDocument,
  CharacterParameterDef,
  CharacterRotationDeformer,
  CharacterWarpDeformer,
} from '@deskbuddy/types';
import {
  buildBindingCombos,
  buildNewBinding,
  copyKeyformShape,
  countBindingCombos,
  findDefaultKeyformIndexForTarget,
  findKeyformIndexForParameters,
  formatBindingKeys,
  parseBindingKeysInput,
  pasteKeyformShape,
  rebuildKeyformsForTarget,
  recordCurrentParametersAsKeyform,
  removeBindingAt,
  repairTargetKeyforms,
  resetKeyformShape,
  setTargetBindings,
  suggestBindingKeys,
  validateBindings,
  warpGridPoints,
} from '../src/lib';
import type { CharacterModelProject, KeyformShape } from '../src/lib';

function param(id: string, min: number, max: number, def: number): CharacterParameterDef {
  return { id, label: id, min, max, default: def };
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

function warp(overrides: Partial<CharacterWarpDeformer> = {}): CharacterWarpDeformer {
  return {
    id: 'warp_head',
    type: 'warp',
    parent: null,
    bounds: { x: -50, y: 0, width: 100, height: 80 },
    cols: 2,
    rows: 2,
    ...overrides,
  };
}

function rotation(overrides: Partial<CharacterRotationDeformer> = {}): CharacterRotationDeformer {
  return {
    id: 'rot_hair',
    type: 'rotation',
    parent: null,
    pivot: { x: 0, y: 100 },
    restTransform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
    ...overrides,
  };
}

function makeDocument(overrides: Partial<CharacterModelDocument> = {}): CharacterModelDocument {
  return {
    formatVersion: '1.0',
    modelId: 'keyform_test',
    name: '关键形测试',
    canvas: { width: 300, height: 340, originX: 150, originY: 177 },
    images: [{ name: 'face', file: 'textures/face.png', width: 256, height: 256 }],
    parameters: [
      param('eye', 0, 1, 1),
      param('mouth', 0, 1, 0),
      param('headX', -30, 30, 0),
    ],
    deformers: [],
    artMeshes: [],
    expressions: [],
    motions: [],
    physics: [],
    defaults: { autoBlink: false },
    ...overrides,
  };
}

function projectWith(document: CharacterModelDocument): CharacterModelProject {
  return { document, images: [], meta: { layers: {} } };
}

function meshIssues(document: CharacterModelDocument): string[] {
  const result = validateCharacterModel(document);
  return [...result.errors, ...result.warnings].map((issue) => `${issue.path}: ${issue.message}`);
}

describe('绑定校验与工具', () => {
  const parameters = [
    param('eye', 0, 1, 1),
    param('mouth', 0, 1, 0),
    param('headX', -30, 30, 0),
    param('extra', 0, 1, 0),
  ];

  it('合法绑定通过校验，笛卡尔积与建议 key 正确', () => {
    const bindings = [
      { parameter: 'eye', keys: [0, 1] },
      { parameter: 'mouth', keys: [0, 0.5, 1] },
    ];
    expect(validateBindings(bindings, parameters)).toEqual({ ok: true, errors: [] });
    expect(countBindingCombos(bindings)).toBe(6);
    const combos = buildBindingCombos(bindings);
    expect(combos).toHaveLength(6);
    expect(combos[0]).toEqual({ eye: 0, mouth: 0 });
    expect(combos[5]).toEqual({ eye: 1, mouth: 1 });
    expect(suggestBindingKeys(parameters[2] as CharacterParameterDef)).toEqual([-30, 0, 30]);
    // 默认值在端点时去重为 2 个 key
    expect(suggestBindingKeys(parameters[0] as CharacterParameterDef)).toEqual([0, 1]);
  });

  it('拒绝未知/重复参数、key 数量越界、越界/非递增/缺默认值', () => {
    expect(
      validateBindings([{ parameter: 'missing', keys: [0, 1] }], parameters).errors[0],
    ).toContain('未声明');
    expect(
      validateBindings(
        [
          { parameter: 'eye', keys: [0, 1] },
          { parameter: 'eye', keys: [0, 1] },
        ],
        parameters,
      ).errors[0],
    ).toContain('重复绑定');
    expect(
      validateBindings([{ parameter: 'eye', keys: [0, 1] }], parameters).ok,
    ).toBe(true);
    expect(
      validateBindings([{ parameter: 'eye', keys: [0, 0.2, 0.4, 0.6, 0.8, 1] }], parameters).errors[0],
    ).toContain('2~5');
    expect(
      validateBindings([{ parameter: 'mouth', keys: [0] }], parameters).errors[0],
    ).toContain('2~5');
    expect(
      validateBindings([{ parameter: 'headX', keys: [-40, 0, 30] }], parameters).errors[0],
    ).toContain('超出范围');
    expect(
      validateBindings([{ parameter: 'headX', keys: [0, 10, 5] }], parameters).errors[0],
    ).toContain('严格递增');
    expect(
      validateBindings([{ parameter: 'mouth', keys: [0.2, 1] }], parameters).errors[0],
    ).toContain('默认值');
    expect(
      validateBindings(
        [
          { parameter: 'eye', keys: [0, 0.25, 0.5, 0.75, 1] },
          { parameter: 'mouth', keys: [0, 0.5, 1] },
          { parameter: 'headX', keys: [-30, -15, 0, 15, 30] },
        ],
        parameters,
      ).errors.join(' '),
    ).toContain('超过上限 64');
    expect(
      validateBindings(
        [
          { parameter: 'eye', keys: [0, 1] },
          { parameter: 'mouth', keys: [0, 1] },
          { parameter: 'headX', keys: [-30, 0, 30] },
          { parameter: 'extra', keys: [0, 1] },
        ],
        parameters,
      ).errors[0],
    ).toContain('最多绑定 3');
  });

  it('解析与格式化 key 文本，buildNewBinding / removeBindingAt 行为正确', () => {
    expect(parseBindingKeysInput('0, 0.5，1')).toEqual({ ok: true, keys: [0, 0.5, 1] });
    expect(parseBindingKeysInput('0 1').ok).toBe(true);
    expect(parseBindingKeysInput('').ok).toBe(false);
    expect(parseBindingKeysInput('0, abc').ok).toBe(false);
    expect(formatBindingKeys([0, 0.5, 1])).toBe('0, 0.5, 1');
    const first = buildNewBinding(parameters[2] as CharacterParameterDef, []);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.bindings).toEqual([{ parameter: 'headX', keys: [-30, 0, 30] }]);
    expect(buildNewBinding(parameters[2] as CharacterParameterDef, first.bindings).ok).toBe(false);
    const three = [
      { parameter: 'eye', keys: [0, 0.25, 0.5, 0.75, 1] },
      { parameter: 'mouth', keys: [0, 0.5, 1] },
      { parameter: 'headX', keys: [-30, -15, 0, 15, 30] },
    ];
    const overflow = buildNewBinding(parameters[3] as CharacterParameterDef, three);
    expect(overflow.ok).toBe(false);
    expect(removeBindingAt(first.bindings, 0)).toEqual([]);
  });
});

describe('自动生成与补全关键形网格', () => {
  it('ArtMesh 绑定后生成完整关键形，默认关键形同步静止顶点，其余克隆默认形状', () => {
    const mesh = baseMesh();
    const doc = makeDocument({ artMeshes: [mesh] });
    const result = setTargetBindings(projectWith(doc), 'mesh', 'm1', [
      { parameter: 'eye', keys: [0, 1] },
      { parameter: 'mouth', keys: [0, 1] },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const nextMesh = result.target as CharacterArtMesh;
    expect(nextMesh.keyforms).toHaveLength(4);
    expect(result.created).toBe(4);
    for (const keyform of nextMesh.keyforms ?? []) {
      expect(keyform.vertices).toEqual(mesh.vertices);
      expect(keyform.vertices).not.toBe(mesh.vertices);
    }
    const defaultIndex = findDefaultKeyformIndexForTarget(nextMesh, doc.parameters);
    expect(defaultIndex).toBeGreaterThanOrEqual(0);
    expect(nextMesh.keyforms?.[defaultIndex]?.values).toEqual({ eye: 1, mouth: 0 });
    expect(meshIssues(result.project.document)).toEqual([]);
  });

  it('新增 key 时保留已有非默认关键形并补全缺失组合', () => {
    const mesh = baseMesh({
      bindings: [{ parameter: 'eye', keys: [0, 1] }],
      keyforms: [
        { values: { eye: 1 }, vertices: [-10, 0, 10, 0, 10, 20, -10, 20] },
        { values: { eye: 0 }, vertices: [-8, 0, 12, 0, 12, 16, -8, 16] },
      ],
    });
    const doc = makeDocument({ artMeshes: [mesh] });
    const result = setTargetBindings(projectWith(doc), 'mesh', 'm1', [
      { parameter: 'eye', keys: [0, 0.25, 1] },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const nextMesh = result.target as CharacterArtMesh;
    expect(nextMesh.keyforms).toHaveLength(3);
    expect(result.created).toBe(1);
    const at0 = nextMesh.keyforms?.find((item) => item.values.eye === 0);
    expect(at0?.vertices).toEqual([-8, 0, 12, 0, 12, 16, -8, 16]);
    const atQuarter = nextMesh.keyforms?.find((item) => item.values.eye === 0.25);
    // 新组合从距离最近的已有关键形（eye=0）克隆
    expect(atQuarter?.vertices).toEqual(at0?.vertices);
    expect(meshIssues(result.project.document)).toEqual([]);
  });

  it('移除最后一个绑定会清理 bindings 与 keyforms；解除绑定后可重新生成', () => {
    const mesh = baseMesh({
      bindings: [{ parameter: 'eye', keys: [0, 1] }],
      keyforms: [
        { values: { eye: 1 }, vertices: [-10, 0, 10, 0, 10, 20, -10, 20] },
        { values: { eye: 0 }, vertices: [-8, 0, 12, 0, 12, 16, -8, 16] },
      ],
    });
    const doc = makeDocument({ artMeshes: [mesh] });
    const result = setTargetBindings(projectWith(doc), 'mesh', 'm1', []);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const nextMesh = result.target as CharacterArtMesh;
    expect(nextMesh.bindings).toBeUndefined();
    expect(nextMesh.keyforms).toBeUndefined();
    expect(result.removed).toBe(2);
    expect(meshIssues(result.project.document)).toEqual([]);
  });

  it('非法绑定被拦截且不修改工程', () => {
    const mesh = baseMesh();
    const doc = makeDocument({ artMeshes: [mesh] });
    const failed = setTargetBindings(projectWith(doc), 'mesh', 'm1', [
      { parameter: 'eye', keys: [0.5] },
    ]);
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.error).toContain('2~5');
    const missingTarget = setTargetBindings(projectWith(doc), 'mesh', 'nope', []);
    expect(missingTarget.ok).toBe(false);
  });

  it('Warp 默认关键形严格等于规则网格，非默认组合克隆网格', () => {
    const deformer = warp();
    const doc = makeDocument({ deformers: [deformer] });
    const result = setTargetBindings(projectWith(doc), 'deformer', 'warp_head', [
      { parameter: 'headX', keys: [-30, 0, 30] },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.target as CharacterWarpDeformer;
    const grid = warpGridPoints(deformer.bounds, deformer.cols, deformer.rows);
    expect(next.keyforms).toHaveLength(3);
    for (const keyform of next.keyforms ?? []) {
      expect(keyform.points).toEqual(grid);
    }
    const defaultIndex = findDefaultKeyformIndexForTarget(next, doc.parameters);
    expect(next.keyforms?.[defaultIndex]?.values).toEqual({ headX: 0 });
    expect(meshIssues(result.project.document)).toEqual([]);
  });

  it('Rotation 默认关键形写入完整 restTransform 五元组', () => {
    const deformer = rotation({
      restTransform: { rotation: 15, scaleX: 1.2 },
      pivot: { x: 5, y: 20 },
    });
    const doc = makeDocument({ deformers: [deformer] });
    const result = setTargetBindings(projectWith(doc), 'deformer', 'rot_hair', [
      { parameter: 'headX', keys: [-30, 0, 30] },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.target as CharacterRotationDeformer;
    const defaultIndex = findDefaultKeyformIndexForTarget(next, doc.parameters);
    expect(next.keyforms?.[defaultIndex]?.transform).toEqual({
      x: 0,
      y: 0,
      rotation: 15,
      scaleX: 1.2,
      scaleY: 1,
    });
    expect(meshIssues(result.project.document)).toEqual([]);
  });

  it('repairTargetKeyforms 补全缺失关键形并使文档通过校验', () => {
    const mesh = baseMesh({
      bindings: [{ parameter: 'eye', keys: [0, 1] }],
      keyforms: [{ values: { eye: 1 }, vertices: [-10, 0, 10, 0, 10, 20, -10, 20] }],
    });
    const doc = makeDocument({ artMeshes: [mesh] });
    expect(meshIssues(doc).length).toBeGreaterThan(0);
    const repaired = repairTargetKeyforms(projectWith(doc), 'mesh', 'm1');
    expect(repaired.ok).toBe(true);
    if (!repaired.ok) return;
    expect((repaired.target as CharacterArtMesh).keyforms).toHaveLength(2);
    expect(meshIssues(repaired.project.document)).toEqual([]);
    const noBindings = repairTargetKeyforms(projectWith(doc), 'mesh', 'none');
    expect(noBindings.ok).toBe(false);
  });

  it('rebuildKeyformsForTarget 会忽略过期绑定外的 values 并重建', () => {
    const mesh = baseMesh({
      bindings: [{ parameter: 'eye', keys: [0, 1] }],
      keyforms: [
        { values: { eye: 1, mouth: 0 }, vertices: [1, 2, 3, 4] },
      ],
    });
    const next = rebuildKeyformsForTarget(
      mesh,
      [{ parameter: 'eye', keys: [0, 1] }],
      makeDocument().parameters,
    );
    expect(next.keyforms).toHaveLength(2);
    const defaultIndex = findDefaultKeyformIndexForTarget(next, makeDocument().parameters);
    expect(next.keyforms?.[defaultIndex]?.values).toEqual({ eye: 1 });
    expect(next.keyforms?.[defaultIndex]?.vertices).toEqual(mesh.vertices);
  });
});

describe('记录当前姿态为关键形', () => {
  it('当前参数已在 key 上时定位到已有组合；新值会插入 key 并生成关键形', () => {
    const mesh = baseMesh();
    const doc = makeDocument({ artMeshes: [mesh] });
    const bound = setTargetBindings(projectWith(doc), 'mesh', 'm1', [
      { parameter: 'eye', keys: [0, 1] },
    ]);
    expect(bound.ok).toBe(true);
    if (!bound.ok) return;
    const atZero = recordCurrentParametersAsKeyform(bound.project, 'mesh', 'm1', { eye: 0 });
    expect(atZero.ok).toBe(true);
    if (!atZero.ok) return;
    expect(atZero.addedKeys).toEqual([]);
    expect(atZero.keyformIndex).toBe(findKeyformIndexForParameters(atZero.target, { eye: 0 }, doc.parameters));
    expect(atZero.values).toEqual({ eye: 0 });

    const half = recordCurrentParametersAsKeyform(atZero.project, 'mesh', 'm1', { eye: 0.5 });
    expect(half.ok).toBe(true);
    if (!half.ok) return;
    expect(half.addedKeys).toEqual(['eye=0.5']);
    expect(half.keyformCount).toBe(3);
    const nextMesh = half.target as CharacterArtMesh;
    expect(nextMesh.bindings?.[0]?.keys).toEqual([0, 0.5, 1]);
    expect(findKeyformIndexForParameters(nextMesh, { eye: 0.5 }, doc.parameters)).toBe(half.keyformIndex);
    expect(meshIssues(half.project.document)).toEqual([]);
  });

  it('key 已满 5 个时拒绝新增；未绑定或越界参数处理正确', () => {
    const mesh = baseMesh({
      bindings: [{ parameter: 'eye', keys: [0, 0.25, 0.5, 0.75, 1] }],
      keyforms: [],
    });
    const doc = makeDocument({ artMeshes: [mesh] });
    const failed = recordCurrentParametersAsKeyform(projectWith(doc), 'mesh', 'm1', { eye: 0.3 });
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.error).toContain('5 个 key');
    const unbound = baseMesh({ id: 'm2' });
    const doc2 = makeDocument({ artMeshes: [unbound] });
    const noBinding = recordCurrentParametersAsKeyform(projectWith(doc2), 'mesh', 'm2', { eye: 0 });
    expect(noBinding.ok).toBe(false);
    const mesh2 = baseMesh();
    const doc3 = makeDocument({ artMeshes: [mesh2] });
    const bound = setTargetBindings(projectWith(doc3), 'mesh', 'm1', [
      { parameter: 'headX', keys: [-30, 0, 30] },
    ]);
    expect(bound.ok).toBe(true);
    if (!bound.ok) return;
    const clamped = recordCurrentParametersAsKeyform(bound.project, 'mesh', 'm1', { headX: 99 });
    expect(clamped.ok).toBe(true);
    if (!clamped.ok) return;
    expect(clamped.values).toEqual({ headX: 30 });
  });
});

describe('关键形复制、粘贴与重置', () => {
  function boundMeshProject(): { project: CharacterModelProject; doc: CharacterModelDocument } {
    const mesh = baseMesh();
    const doc = makeDocument({ artMeshes: [mesh] });
    const bound = setTargetBindings(projectWith(doc), 'mesh', 'm1', [
      { parameter: 'eye', keys: [0, 1] },
    ]);
    if (!bound.ok) throw new Error(bound.error);
    return { project: bound.project, doc: bound.project.document };
  }

  it('ArtMesh 复制非默认关键形并粘贴到其他关键形；默认关键形不可粘贴', () => {
    const { project, doc } = boundMeshProject();
    const mesh = doc.artMeshes[0] as CharacterArtMesh;
    const defaultIndex = findDefaultKeyformIndexForTarget(mesh, doc.parameters);
    const otherIndex = defaultIndex === 0 ? 1 : 0;
    const copied = copyKeyformShape(mesh, otherIndex);
    expect(copied.ok).toBe(true);
    if (!copied.ok) return;
    const customShape: KeyformShape = {
      kind: 'mesh',
      vertices: [-6, 1, 14, 1, 14, 19, -6, 19],
    };
    const pasted = pasteKeyformShape(project, 'mesh', 'm1', otherIndex, customShape);
    expect(pasted.ok).toBe(true);
    if (!pasted.ok) return;
    const nextMesh = pasted.target as CharacterArtMesh;
    expect(nextMesh.keyforms?.[otherIndex]?.vertices).toEqual(customShape.kind === 'mesh' ? customShape.vertices : []);
    expect(nextMesh.vertices).toEqual(mesh.vertices);
    expect(meshIssues(pasted.project.document)).toEqual([]);

    const pasteDefault = pasteKeyformShape(project, 'mesh', 'm1', defaultIndex, customShape);
    expect(pasteDefault.ok).toBe(false);
    if (pasteDefault.ok) return;
    expect(pasteDefault.error).toContain('默认关键形');

    const wrongLength = pasteKeyformShape(project, 'mesh', 'm1', otherIndex, {
      kind: 'mesh',
      vertices: [0, 0, 1, 1],
    });
    expect(wrongLength.ok).toBe(false);
    const wrongKind = pasteKeyformShape(project, 'mesh', 'm1', otherIndex, {
      kind: 'warp',
      points: [0, 0],
    });
    expect(wrongKind.ok).toBe(false);
  });

  it('重置关键形恢复静止顶点/规则网格/restTransform', () => {
    const { project, doc } = boundMeshProject();
    const mesh = doc.artMeshes[0] as CharacterArtMesh;
    const defaultIndex = findDefaultKeyformIndexForTarget(mesh, doc.parameters);
    const otherIndex = defaultIndex === 0 ? 1 : 0;
    const edited = pasteKeyformShape(project, 'mesh', 'm1', otherIndex, {
      kind: 'mesh',
      vertices: [1, 1, 2, 2, 3, 3, 4, 4],
    });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    const reset = resetKeyformShape(edited.project, 'mesh', 'm1', otherIndex);
    expect(reset.ok).toBe(true);
    if (!reset.ok) return;
    const resetMesh = reset.target as CharacterArtMesh;
    expect(resetMesh.keyforms?.[otherIndex]?.vertices).toEqual(mesh.vertices);
    const badIndex = resetKeyformShape(reset.project, 'mesh', 'm1', 9);
    expect(badIndex.ok).toBe(false);
  });

  it('Warp 默认关键形拒绝粘贴；非默认粘贴后可重置回规则网格', () => {
    const deformer = warp();
    const doc = makeDocument({ deformers: [deformer] });
    const bound = setTargetBindings(projectWith(doc), 'deformer', 'warp_head', [
      { parameter: 'headX', keys: [-30, 0, 30] },
    ]);
    expect(bound.ok).toBe(true);
    if (!bound.ok) return;
    const next = bound.target as CharacterWarpDeformer;
    const defaultIndex = findDefaultKeyformIndexForTarget(next, doc.parameters);
    const otherIndex = defaultIndex === 0 ? 1 : 0;
    const points = warpGridPoints(deformer.bounds, deformer.cols, deformer.rows);
    const customPoints = [...points];
    customPoints[0] = (customPoints[0] ?? 0) - 15;
    const pasted = pasteKeyformShape(bound.project, 'deformer', 'warp_head', otherIndex, {
      kind: 'warp',
      points: customPoints,
    });
    expect(pasted.ok).toBe(true);
    if (!pasted.ok) return;
    expect((pasted.target as CharacterWarpDeformer).keyforms?.[otherIndex]?.points[0]).toBe(-65);
    const pasteDefault = pasteKeyformShape(bound.project, 'deformer', 'warp_head', defaultIndex, {
      kind: 'warp',
      points: customPoints,
    });
    expect(pasteDefault.ok).toBe(false);
    const reset = resetKeyformShape(pasted.project, 'deformer', 'warp_head', otherIndex);
    expect(reset.ok).toBe(true);
    if (!reset.ok) return;
    expect((reset.target as CharacterWarpDeformer).keyforms?.[otherIndex]?.points).toEqual(points);
    expect(meshIssues(pasted.project.document)).toEqual([]);
  });

  it('Rotation 粘贴到默认关键形同步 restTransform，非默认只改变换；重置回到 rest', () => {
    const deformer = rotation({ restTransform: { rotation: 0 } });
    const doc = makeDocument({ deformers: [deformer] });
    const bound = setTargetBindings(projectWith(doc), 'deformer', 'rot_hair', [
      { parameter: 'headX', keys: [-30, 0, 30] },
    ]);
    expect(bound.ok).toBe(true);
    if (!bound.ok) return;
    const defaultIndex = findDefaultKeyformIndexForTarget(bound.target, doc.parameters);
    const otherIndex = defaultIndex === 0 ? 1 : 0;
    const transform = { x: 2, y: 3, rotation: 12, scaleX: 1.1, scaleY: 0.9 };
    const pasteOther = pasteKeyformShape(bound.project, 'deformer', 'rot_hair', otherIndex, {
      kind: 'rotation',
      transform,
    });
    expect(pasteOther.ok).toBe(true);
    if (!pasteOther.ok) return;
    const otherDeformer = pasteOther.target as CharacterRotationDeformer;
    expect(otherDeformer.keyforms?.[otherIndex]?.transform).toEqual(transform);
    expect(otherDeformer.restTransform).toEqual({ rotation: 0 });
    expect(meshIssues(pasteOther.project.document)).toEqual([]);
    const pasteDefault = pasteKeyformShape(bound.project, 'deformer', 'rot_hair', defaultIndex, {
      kind: 'rotation',
      transform,
    });
    expect(pasteDefault.ok).toBe(true);
    if (!pasteDefault.ok) return;
    const defaultDeformer = pasteDefault.target as CharacterRotationDeformer;
    expect(defaultDeformer.restTransform).toEqual(transform);
    expect(defaultDeformer.keyforms?.[defaultIndex]?.transform).toEqual(transform);
    expect(meshIssues(pasteDefault.project.document)).toEqual([]);
    const reset = resetKeyformShape(pasteOther.project, 'deformer', 'rot_hair', otherIndex);
    expect(reset.ok).toBe(true);
    if (!reset.ok) return;
    expect((reset.target as CharacterRotationDeformer).keyforms?.[otherIndex]?.transform).toEqual({
      x: 0,
      y: 0,
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
    });
  });

  it('无关键形时复制/粘贴/重置均返回错误', () => {
    const mesh = baseMesh();
    const doc = makeDocument({ artMeshes: [mesh] });
    const project = projectWith(doc);
    expect(copyKeyformShape(mesh, 0).ok).toBe(false);
    expect(
      pasteKeyformShape(project, 'mesh', 'm1', 0, { kind: 'mesh', vertices: mesh.vertices }).ok,
    ).toBe(false);
    expect(resetKeyformShape(project, 'mesh', 'm1', 0).ok).toBe(false);
  });
});
