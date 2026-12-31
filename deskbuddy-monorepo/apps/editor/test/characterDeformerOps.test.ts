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
  DEFAULT_ROTATION_TRANSFORM,
  buildDeformerTree,
  canSetDeformerParent,
  countDeformerReferences,
  createRotationDeformer,
  createWarpDeformer,
  deleteDeformer,
  findDefaultDeformerKeyformIndex,
  getDeformerAncestorIds,
  getDeformerDepth,
  getDeformerDescendantIds,
  getDeformerImpactedMeshIds,
  getDeformerParentOptions,
  getDeformerSubtreeIds,
  resampleWarpPoints,
  resolveRotationKeyformTransform,
  resolveRotationRest,
  resizeWarpDeformer,
  setArtMeshParent,
  setDeformerParent,
  setRotationPivot,
  setRotationTransform,
  setWarpControlPoint,
  suggestDeformerName,
  updateDeformerIdentity,
  updateWarpBounds,
  warpGridPoints,
} from '../src/lib';
import type { CharacterModelProject } from '../src/lib';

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

function makeDocument(overrides: Partial<CharacterModelDocument> = {}): CharacterModelDocument {
  return {
    formatVersion: '1.0',
    modelId: 'deformer_test',
    name: '变形器测试',
    canvas: { width: 300, height: 340, originX: 150, originY: 177 },
    images: [{ name: 'face', file: 'textures/face.png', width: 256, height: 256 }],
    parameters: [
      param('p', 0, 1, 0),
      param('q', -1, 1, 0),
    ],
    deformers: [],
    artMeshes: [],
    expressions: [],
    motions: [],
    physics: [],
    ...overrides,
  };
}

function makeProject(document: CharacterModelDocument = makeDocument()): CharacterModelProject {
  return { document, images: [], meta: { layers: {} } };
}

function boundWarp(): CharacterWarpDeformer {
  return {
    id: 'warp_head',
    type: 'warp',
    parent: null,
    bounds: { x: -50, y: 0, width: 100, height: 100 },
    cols: 2,
    rows: 2,
    bindings: [{ parameter: 'p', keys: [0, 1] }],
    keyforms: [
      { values: { p: 0 }, points: [-50, 0, 50, 0, -50, 100, 50, 100] },
      { values: { p: 1 }, points: [-40, 0, 60, 0, -40, 100, 60, 100] },
    ],
  };
}

function rotationDeformer(overrides: Partial<CharacterRotationDeformer> = {}): CharacterRotationDeformer {
  return {
    id: 'rot_hair',
    type: 'rotation',
    parent: null,
    pivot: { x: 0, y: 100 },
    restTransform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
    ...overrides,
  };
}

function deformerIssues(document: CharacterModelDocument): string[] {
  const result = validateCharacterModel(document);
  return [...result.errors, ...result.warnings]
    .filter((issue) => issue.path === 'deformers' || issue.path.startsWith('deformers'))
    .map((issue) => `${issue.path}: ${issue.message}`);
}

describe('Warp 创建与控制网格', () => {
  it('warpGridPoints 按 row-major 且 row 0 为 y 最小（底部）', () => {
    const bounds = { x: -50, y: 0, width: 100, height: 80 };
    expect(warpGridPoints(bounds, 2, 2)).toEqual([-50, 0, 50, 0, -50, 80, 50, 80]);
    const grid32 = warpGridPoints(bounds, 3, 2);
    expect(grid32).toEqual([-50, 0, 0, 0, 50, 0, -50, 80, 0, 80, 50, 80]);
  });

  it('创建 Warp 生成合法默认网格与唯一 id，并通过 core 校验', () => {
    let project = makeProject();
    const first = createWarpDeformer(project, { x: -20, y: 10, width: 80, height: 60 }, { cols: 3, rows: 2 });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.deformer.id).toBe('warp');
    expect(first.deformer.parent).toBeNull();
    expect(first.deformer.cols).toBe(3);
    expect(first.deformer.rows).toBe(2);
    project = first.project;
    const second = createWarpDeformer(project, { x: 0, y: 0, width: 10, height: 10 });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.deformer.id).toBe('warp_2');
    const doc = second.project.document;
    expect(deformerIssues(doc)).toEqual([]);
  });

  it('创建 Warp 拦截非法 bounds / 网格尺寸 / 缺失父级 / 数量上限', () => {
    const project = makeProject();
    expect(createWarpDeformer(project, { x: 0, y: 0, width: 0, height: 10 }).ok).toBe(false);
    expect(createWarpDeformer(project, { x: 0, y: 0, width: 10, height: -1 }).ok).toBe(false);
    expect(createWarpDeformer(project, { x: 0, y: 0, width: 10, height: 10 }, { cols: 1 }).ok).toBe(false);
    expect(
      createWarpDeformer(project, { x: 0, y: 0, width: 10, height: 10 }, { cols: 2, rows: 9 }).ok,
    ).toBe(false);
    expect(
      createWarpDeformer(project, { x: 0, y: 0, width: 10, height: 10 }, { parent: 'nope' }).ok,
    ).toBe(false);
    const many = makeDocument({
      deformers: Array.from({ length: 64 }, (_, index) => ({
        id: `w${index}`,
        type: 'warp' as const,
        parent: null,
        bounds: { x: 0, y: 0, width: 10, height: 10 },
        cols: 2,
        rows: 2,
      })),
    });
    expect(createWarpDeformer(makeProject(many), { x: 0, y: 0, width: 10, height: 10 }).ok).toBe(false);
  });

  it('resampleWarpPoints 将 2x2 变形网格重采样为 3x3', () => {
    const points = [-40, 0, 60, 0, -40, 100, 60, 100];
    const resampled = resampleWarpPoints(points, 2, 2, 3, 3);
    expect(resampled).toHaveLength(18);
    // 顶行（row 2）：x 在 -40..60 间线性采样
    expect(resampled.slice(12, 18)).toEqual([-40, 100, 10, 100, 60, 100]);
    expect(resampled.slice(0, 6)).toEqual([-40, 0, 10, 0, 60, 0]);
  });

  it('resizeWarpDeformer 重采样非默认关键形并保持默认关键形为规则网格', () => {
    const deformer = boundWarp();
    const result = resizeWarpDeformer(deformer, 3, 3, { p: 0 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.deformer.keyforms?.[0]?.points).toEqual(warpGridPoints(deformer.bounds, 3, 3));
    expect(result.deformer.keyforms?.[1]?.points).toHaveLength(18);
    expect(result.deformer.keyforms?.[1]?.points[0]).toBeCloseTo(-40);
    expect(result.deformer.keyforms?.[1]?.points[2]).toBeCloseTo(10);
    expect(result.deformer.keyforms?.[1]?.points[4]).toBeCloseTo(60);
    expect(resizeWarpDeformer(deformer, 9, 2).ok).toBe(false);
    const doc = makeDocument({ deformers: [result.deformer] });
    expect(deformerIssues(doc)).toEqual([]);
  });

  it('resizeWarpDeformer 无 keyforms 时仅更新行列', () => {
    const deformer: CharacterWarpDeformer = {
      id: 'w',
      type: 'warp',
      parent: null,
      bounds: { x: 0, y: 0, width: 40, height: 20 },
      cols: 2,
      rows: 2,
    };
    const result = resizeWarpDeformer(deformer, 4, 3);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.deformer.cols).toBe(4);
    expect(result.deformer.rows).toBe(3);
    expect(result.deformer.keyforms).toBeUndefined();
  });

  it('updateWarpBounds 同步默认关键形并对非默认关键形按比例缩放', () => {
    const deformer = boundWarp();
    const result = updateWarpBounds(
      deformer,
      { x: -100, y: 0, width: 200, height: 200 },
      { p: 0 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.deformer.bounds).toEqual({ x: -100, y: 0, width: 200, height: 200 });
    expect(result.deformer.keyforms?.[0]?.points).toEqual(warpGridPoints(result.deformer.bounds, 2, 2));
    expect(result.deformer.keyforms?.[1]?.points).toEqual([-80, 0, 120, 0, -80, 200, 120, 200]);
    expect(updateWarpBounds(deformer, { x: 0, y: 0, width: 0, height: 10 }).ok).toBe(false);
    const doc = makeDocument({ deformers: [result.deformer] });
    expect(deformerIssues(doc)).toEqual([]);
  });

  it('setWarpControlPoint 仅允许编辑非默认关键形，默认/无关键形返回提示', () => {
    const deformer = boundWarp();
    expect(findDefaultDeformerKeyformIndex(deformer.bindings, deformer.keyforms, { p: 0 })).toBe(0);
    const noKeyforms: CharacterWarpDeformer = {
      id: 'w',
      type: 'warp',
      parent: null,
      bounds: { x: 0, y: 0, width: 10, height: 10 },
      cols: 2,
      rows: 2,
    };
    const noKeyformResult = setWarpControlPoint(noKeyforms, 0, 1, 2);
    expect(noKeyformResult.ok).toBe(false);
    const defaultResult = setWarpControlPoint(deformer, 0, 1, 2, { parameterDefaults: { p: 0 } });
    expect(defaultResult.ok).toBe(false);
    const edit = setWarpControlPoint(deformer, 3, 75, 120, {
      keyformIndex: 1,
      parameterDefaults: { p: 0 },
    });
    expect(edit.ok).toBe(true);
    if (!edit.ok) return;
    expect(edit.deformer.keyforms?.[1]?.points).toEqual([-40, 0, 60, 0, -40, 100, 75, 120]);
    expect(edit.deformer.keyforms?.[0]?.points).toEqual(deformer.keyforms?.[0]?.points);
    expect(setWarpControlPoint(deformer, 4, 0, 0, { keyformIndex: 1 }).ok).toBe(false);
    expect(setWarpControlPoint(deformer, 0, Number.NaN, 0, { keyformIndex: 1 }).ok).toBe(false);
    expect(setWarpControlPoint(deformer, 0, 0, 0, { keyformIndex: 9 }).ok).toBe(false);
  });
});

describe('Rotation 创建与变换', () => {
  it('创建 Rotation 使用默认 restTransform 并通过 core 校验', () => {
    const project = makeProject();
    const first = createRotationDeformer(project, { x: 12.345, y: -6.789 });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.deformer.id).toBe('rot');
    expect(first.deformer.pivot).toEqual({ x: 12.345, y: -6.789 });
    expect(first.deformer.restTransform).toBeUndefined();
    expect(resolveRotationRest(first.deformer)).toEqual(DEFAULT_ROTATION_TRANSFORM);
    const second = createRotationDeformer(first.project, { x: 0, y: 0 }, { name: '头发' });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.deformer.id).toBe('rot_2');
    expect(second.deformer.name).toBe('头发');
    expect(createRotationDeformer(project, { x: Number.POSITIVE_INFINITY, y: 0 }).ok).toBe(false);
    expect(deformerIssues(second.project.document)).toEqual([]);
  });

  it('编辑 restTransform 同步默认关键形，且通过 1e-6 一致性校验', () => {
    const deformer = rotationDeformer({
      bindings: [{ parameter: 'p', keys: [0, 1] }],
      keyforms: [
        { values: { p: 0 }, transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } },
        { values: { p: 1 }, transform: { rotation: 15 } },
      ],
    });
    const result = setRotationTransform(
      deformer,
      { rotation: 30, x: 5 },
      { parameterDefaults: { p: 0 } },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.deformer.restTransform).toEqual({ x: 5, y: 0, rotation: 30, scaleX: 1, scaleY: 1 });
    expect(result.deformer.keyforms?.[0]?.transform).toEqual({
      x: 5,
      y: 0,
      rotation: 30,
      scaleX: 1,
      scaleY: 1,
    });
    expect(result.deformer.keyforms?.[1]?.transform).toEqual({ rotation: 15 });
    const doc = makeDocument({ deformers: [result.deformer] });
    expect(deformerIssues(doc)).toEqual([]);
  });

  it('编辑非默认关键形时基于完整五元组覆盖局部字段', () => {
    const deformer = rotationDeformer({
      restTransform: { rotation: 10, scaleX: 2 },
      bindings: [{ parameter: 'p', keys: [0, 1] }],
      keyforms: [
        { values: { p: 0 }, transform: { rotation: 10, scaleX: 2, scaleY: 1, x: 0, y: 0 } },
        { values: { p: 1 }, transform: { rotation: 20 } },
      ],
    });
    expect(resolveRotationKeyformTransform(deformer, 1)).toEqual({
      x: 0,
      y: 0,
      rotation: 20,
      scaleX: 2,
      scaleY: 1,
    });
    const result = setRotationTransform(
      deformer,
      { rotation: -25, y: 8 },
      { keyformIndex: 1, parameterDefaults: { p: 0 } },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.deformer.keyforms?.[1]?.transform).toEqual({
      x: 0,
      y: 8,
      rotation: -25,
      scaleX: 2,
      scaleY: 1,
    });
    expect(result.deformer.restTransform?.rotation).toBe(10);
    const doc = makeDocument({ deformers: [result.deformer] });
    expect(deformerIssues(doc)).toEqual([]);
  });

  it('指定默认关键形编辑时同步回 restTransform', () => {
    const deformer = rotationDeformer({
      bindings: [{ parameter: 'p', keys: [0, 1] }],
      keyforms: [
        { values: { p: 0 }, transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } },
        { values: { p: 1 }, transform: { rotation: 12 } },
      ],
    });
    const result = setRotationTransform(
      deformer,
      { scaleX: 1.5 },
      { keyformIndex: 0, parameterDefaults: { p: 0 } },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.deformer.restTransform).toEqual({ x: 0, y: 0, rotation: 0, scaleX: 1.5, scaleY: 1 });
    expect(result.deformer.keyforms?.[0]?.transform).toEqual({
      x: 0,
      y: 0,
      rotation: 0,
      scaleX: 1.5,
      scaleY: 1,
    });
  });

  it('缩放自动限幅到 [0.1, 10]，角度超范围生成警告', () => {
    const deformer = rotationDeformer();
    const result = setRotationTransform(deformer, { scaleX: 0.01, scaleY: 99, rotation: 270 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.deformer.restTransform?.scaleX).toBe(0.1);
    expect(result.deformer.restTransform?.scaleY).toBe(10);
    expect(result.deformer.restTransform?.rotation).toBe(270);
    expect(result.warnings.some((text) => text.includes('scaleX'))).toBe(true);
    expect(result.warnings.some((text) => text.includes('scaleY'))).toBe(true);
    expect(result.warnings.some((text) => text.includes('旋转角度'))).toBe(true);
    expect(setRotationTransform(deformer, { rotation: Number.NaN }).ok).toBe(false);
  });

  it('无 bindings 时仅更新 restTransform 且不产生 keyforms', () => {
    const deformer = rotationDeformer({ restTransform: undefined });
    const result = setRotationTransform(deformer, { rotation: 45 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.deformer.restTransform).toEqual({ x: 0, y: 0, rotation: 45, scaleX: 1, scaleY: 1 });
    expect(result.deformer.keyforms).toBeUndefined();
    expect(deformerIssues(makeDocument({ deformers: [result.deformer] }))).toEqual([]);
  });

  it('setRotationPivot 更新枢轴并拒绝非法坐标', () => {
    const deformer = rotationDeformer();
    const result = setRotationPivot(deformer, { x: -10.5, y: 20 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.deformer.pivot).toEqual({ x: -10.5, y: 20 });
    expect(setRotationPivot(deformer, { x: Number.NaN, y: 0 }).ok).toBe(false);
  });
});

describe('变形器身份与父子层级', () => {
  function hierarchyProject(): CharacterModelProject {
    const doc = makeDocument({
      deformers: [
        { id: 'root', type: 'rotation', parent: null, pivot: { x: 0, y: 0 } },
        { id: 'warp_a', type: 'warp', parent: 'root', bounds: { x: 0, y: 0, width: 10, height: 10 }, cols: 2, rows: 2 },
        { id: 'warp_b', type: 'warp', parent: 'root', bounds: { x: 0, y: 0, width: 10, height: 10 }, cols: 2, rows: 2 },
      ],
      artMeshes: [
        baseMesh({ id: 'meshA', parent: 'warp_a' }),
        baseMesh({ id: 'meshB', parent: 'warp_b' }),
        baseMesh({ id: 'meshRoot', parent: null }),
      ],
    });
    return makeProject(doc);
  }

  it('updateDeformerIdentity 重命名 id 时同步更新子变形器与 ArtMesh 引用', () => {
    const project = hierarchyProject();
    const result = updateDeformerIdentity(project, 'root', { id: 'body_root', name: '身体根' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const doc = result.project.document;
    expect(doc.deformers[0]?.id).toBe('body_root');
    expect(doc.deformers[0]?.name).toBe('身体根');
    expect(doc.deformers[1]?.parent).toBe('body_root');
    expect(doc.deformers[2]?.parent).toBe('body_root');
    expect(deformerIssues(doc)).toEqual([]);
    expect(updateDeformerIdentity(project, 'root', { id: '1bad' }).ok).toBe(false);
    expect(updateDeformerIdentity(project, 'root', { id: 'warp_a' }).ok).toBe(false);
    expect(updateDeformerIdentity(project, 'missing', { id: 'ok' }).ok).toBe(false);
    const clearName = updateDeformerIdentity(project, 'root', { name: '' });
    expect(clearName.ok).toBe(true);
    if (clearName.ok) expect(clearName.deformer.name).toBeUndefined();
  });

  it('buildDeformerTree 先序输出父子树与深度', () => {
    const doc = hierarchyProject().document;
    const tree = buildDeformerTree(doc);
    expect(tree.map((node) => [node.deformer.id, node.depth, node.missingParent, node.inCycle])).toEqual([
      ['root', 0, false, false],
      ['warp_a', 1, false, false],
      ['warp_b', 1, false, false],
    ]);
  });

  it('canSetDeformerParent 拒绝自引用、后代成环、缺失父级与超过 8 层', () => {
    const project = hierarchyProject();
    const doc = project.document;
    expect(canSetDeformerParent(doc, 'root', 'root').ok).toBe(false);
    expect(canSetDeformerParent(doc, 'root', 'warp_a').ok).toBe(false);
    expect(canSetDeformerParent(doc, 'root', 'missing').ok).toBe(false);
    expect(canSetDeformerParent(doc, 'warp_a', 'root').ok).toBe(true);
    expect(canSetDeformerParent(doc, 'warp_a', 'warp_b').ok).toBe(true);

    const chainDeformers = Array.from({ length: 9 }, (_, index) => ({
      id: `d${index}`,
      type: 'rotation' as const,
      parent: index === 0 ? null : `d${index - 1}`,
      pivot: { x: 0, y: 0 },
    }));
    // d0(root) → d1 → ... → d8（depth 8，合法边界）
    const chainDoc = makeDocument({ deformers: chainDeformers });
    expect(getDeformerDepth(chainDoc, 'd8')).toBe(8);
    expect(canSetDeformerParent(chainDoc, 'd0', 'd8').ok).toBe(false);
    // 把新根挂到 d8 下会形成 depth 9
    const extraDoc = makeDocument({
      deformers: [
        ...chainDeformers,
        { id: 'x', type: 'rotation', parent: null, pivot: { x: 0, y: 0 } },
      ],
    });
    const tooDeep = canSetDeformerParent(extraDoc, 'x', 'd8');
    expect(tooDeep.ok).toBe(false);
    if (!tooDeep.ok) expect(tooDeep.error).toContain('8');
  });

  it('setDeformerParent 成功更新并返回新工程；setArtMeshParent 拦截缺失父级', () => {
    const project = hierarchyProject();
    const result = setDeformerParent(project, 'warp_b', 'warp_a');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.project.document.deformers.find((item) => item.id === 'warp_b')?.parent).toBe('warp_a');
    expect(deformerIssues(result.project.document)).toEqual([]);

    const meshResult = setArtMeshParent(result.project, 'meshRoot', 'warp_b');
    expect(meshResult.ok).toBe(true);
    if (!meshResult.ok) return;
    expect(meshResult.project.document.artMeshes.find((mesh) => mesh.id === 'meshRoot')?.parent).toBe('warp_b');
    expect(setArtMeshParent(result.project, 'meshRoot', 'missing').ok).toBe(false);
    expect(setArtMeshParent(result.project, 'missing', null).ok).toBe(false);
  });

  it('getDeformerParentOptions 禁用自身与后代并给出原因', () => {
    const project = hierarchyProject();
    const options = getDeformerParentOptions(project.document, 'root');
    expect(options.map((option) => option.id)).toEqual(['warp_a', 'warp_b']);
    expect(options.every((option) => option.disabled)).toBe(true);
    expect(options[0]?.reason).toContain('循环');
    const childOptions = getDeformerParentOptions(project.document, 'warp_a');
    expect(childOptions.find((option) => option.id === 'root')?.disabled).toBe(false);
    expect(childOptions.find((option) => option.id === 'warp_b')?.disabled).toBe(false);
  });

  it('影响范围统计：自身及后代变形器上的 ArtMesh', () => {
    const doc = hierarchyProject().document;
    expect(getDeformerSubtreeIds(doc, 'root')).toEqual(['root', 'warp_a', 'warp_b']);
    expect(getDeformerAncestorIds(doc, 'warp_a')).toEqual(['root']);
    expect(getDeformerDescendantIds(doc, 'root')).toEqual(['warp_a', 'warp_b']);
    expect(getDeformerImpactedMeshIds(doc, 'root')).toEqual(['meshA', 'meshB']);
    expect(getDeformerImpactedMeshIds(doc, 'warp_a')).toEqual(['meshA']);
    expect(countDeformerReferences(doc, 'root')).toEqual({
      directChildren: 2,
      descendantCount: 2,
      directMeshes: 0,
      impactedMeshCount: 2,
    });
    expect(countDeformerReferences(doc, 'warp_a')).toEqual({
      directChildren: 0,
      descendantCount: 0,
      directMeshes: 1,
      impactedMeshCount: 1,
    });
  });

  it('deleteDeformer reparent 模式重挂直接子项与网格且不留悬空引用', () => {
    const project = hierarchyProject();
    const result = deleteDeformer(project, 'root', 'reparent');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const doc = result.project.document;
    expect(result.removedDeformerIds).toEqual(['root']);
    expect(result.reparentedDeformerIds).toEqual(['warp_a', 'warp_b']);
    expect(doc.deformers.map((item) => item.id)).toEqual(['warp_a', 'warp_b']);
    expect(doc.deformers.every((item) => item.parent === null)).toBe(true);
    expect(deformerIssues(doc)).toEqual([]);
  });

  it('deleteDeformer cascade 模式删除子树并把受影响 ArtMesh 重挂到父级', () => {
    const doc = hierarchyProject().document;
    const parented: CharacterModelProject = makeProject({
      ...doc,
      deformers: doc.deformers.map((item) => (item.id === 'root' ? { ...item, parent: null } : item)),
    });
    const result = deleteDeformer(parented, 'root', 'cascade');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.project.document;
    expect(result.removedDeformerIds).toEqual(['root', 'warp_a', 'warp_b']);
    expect(next.deformers).toHaveLength(0);
    expect(result.reparentedMeshIds).toEqual(['meshA', 'meshB']);
    expect(next.artMeshes.every((mesh) => mesh.parent === null)).toBe(true);
    expect(deformerIssues(next)).toEqual([]);
    expect(deleteDeformer(parented, 'missing').ok).toBe(false);

    // 删除处于中间的节点时，受影响网格重挂到被删节点的父级
    const nested: CharacterModelProject = makeProject({
      ...doc,
      deformers: doc.deformers.map((item) =>
        item.id === 'warp_b' ? { ...item, parent: 'warp_a' } : item,
      ),
    });
    const mid = deleteDeformer(nested, 'warp_a', 'cascade');
    expect(mid.ok).toBe(true);
    if (!mid.ok) return;
    expect(mid.project.document.artMeshes.find((mesh) => mesh.id === 'meshA')?.parent).toBe('root');
    expect(mid.project.document.artMeshes.find((mesh) => mesh.id === 'meshB')?.parent).toBe('root');
    expect(deformerIssues(mid.project.document)).toEqual([]);
  });

  it('suggestDeformerName 生成不重复的默认名', () => {
    const doc = makeDocument({
      deformers: [
        { id: 'rot', type: 'rotation', parent: null, pivot: { x: 0, y: 0 }, name: 'Rotation 1' },
      ],
    });
    expect(suggestDeformerName(doc, 'rotation')).toBe('Rotation 2');
    expect(suggestDeformerName(doc, 'warp')).toBe('Warp 1');
  });
});
