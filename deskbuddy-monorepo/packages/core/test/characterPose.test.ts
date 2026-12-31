import { describe, expect, it } from 'vitest';
import type {
  CharacterArtMesh,
  CharacterModelDocument,
  CharacterParameterDef,
  CharacterRotationDeformer,
  CharacterWarpDeformer,
} from '@deskbuddy/types';
import {
  compileCharacterModel,
  compileKeyformGrid,
  createPoseBuffers,
  evaluateCharacterPose,
  getDeformerAncestorIndices,
  invertPointThroughDeformer,
  invertPointThroughDeformerChain,
  mapPointThroughDeformer,
  mapPointThroughDeformerChain,
  sampleAxis,
  sampleKeyformWeights,
} from '../src';

function baseDoc(overrides: Partial<CharacterModelDocument> = {}): CharacterModelDocument {
  return {
    formatVersion: '1.0',
    modelId: 'test_model',
    name: '测试模型',
    canvas: { width: 300, height: 340, originX: 150, originY: 177 },
    images: [{ name: 'face', file: 'textures/face.png', width: 256, height: 256 }],
    parameters: [],
    deformers: [],
    artMeshes: [],
    expressions: [],
    motions: [],
    physics: [],
    ...overrides,
  };
}

function param(id: string, min: number, max: number, def: number): CharacterParameterDef {
  return { id, label: id, min, max, default: def };
}

function mesh(overrides: Partial<CharacterArtMesh> = {}): CharacterArtMesh {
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

function close(actual: number, expected: number, epsilon = 1e-6): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(epsilon);
}

function expectPoint(actual: { x: number; y: number }, x: number, y: number, epsilon = 1e-6): void {
  close(actual.x, x, epsilon);
  close(actual.y, y, epsilon);
}

describe('关键形采样', () => {
  it('单轴分段线性并超出端点取端值', () => {
    expect(sampleAxis([-1, 0, 1], -2)).toEqual({ low: 0, high: 0, weight: 0 });
    expect(sampleAxis([-1, 0, 1], -1)).toEqual({ low: 0, high: 0, weight: 0 });
    expect(sampleAxis([-1, 0, 1], -0.5)).toEqual({ low: 0, high: 1, weight: 0.5 });
    expect(sampleAxis([-1, 0, 1], 0.25)).toEqual({ low: 1, high: 2, weight: 0.25 });
    expect(sampleAxis([-1, 0, 1], 2)).toEqual({ low: 2, high: 2, weight: 0 });
  });

  it('多轴多线性权重乘积正确且缺失关键形被跳过', () => {
    const grid = compileKeyformGrid(
      [
        { parameter: 'a', keys: [-1, 0, 1] },
        { parameter: 'b', keys: [0, 1] },
      ],
      [
        { values: { a: -1, b: 0 } },
        { values: { a: 0, b: 0 } },
        { values: { a: 1, b: 0 } },
        { values: { a: -1, b: 1 } },
        { values: { a: 0, b: 1 } },
        { values: { a: 1, b: 1 } },
      ],
    );
    const corners = sampleKeyformWeights(grid, { a: 0.5, b: 0.5 });
    const weightByIndex = new Map(corners.map((corner) => [corner.keyformIndex, corner.weight]));
    expect(corners).toHaveLength(4);
    close(weightByIndex.get(1) ?? 0, 0.25);
    close(weightByIndex.get(2) ?? 0, 0.25);
    close(weightByIndex.get(4) ?? 0, 0.25);
    close(weightByIndex.get(5) ?? 0, 0.25);
    const total = corners.reduce((sum, corner) => sum + corner.weight, 0);
    close(total, 1);

    const partial = compileKeyformGrid(
      [{ parameter: 'a', keys: [0, 1] }],
      [{ values: { a: 0 } }],
    );
    expect(sampleKeyformWeights(partial, { a: 0.5 })).toEqual([{ keyformIndex: 0, weight: 0.5 }]);
    expect(sampleKeyformWeights(partial, { a: 1 })).toEqual([]);
  });
});

describe('WarpDeformer', () => {
  it('规则网格下恒等映射（区域内与外推 clamp）', () => {
    const warp: CharacterWarpDeformer = {
      id: 'warp_base',
      type: 'warp',
      parent: null,
      bounds: { x: -50, y: 0, width: 100, height: 80 },
      cols: 3,
      rows: 2,
    };
    const compiled = compileCharacterModel(baseDoc({ deformers: [warp] }));
    const pose = evaluateCharacterPose(compiled, {}).deformerPoses[0] as Float64Array;
    const compiledWarp = compiled.deformers[0]!;
    expectPoint(mapPointThroughDeformer(compiledWarp, pose, 12, 34), 12, 34);
    expectPoint(mapPointThroughDeformer(compiledWarp, pose, -50, 0), -50, 0);
    expectPoint(mapPointThroughDeformer(compiledWarp, pose, 99, 99), 50, 80);
  });

  it('转头关键形：端点与中点插值符合控制点线性混合', () => {
    const warp: CharacterWarpDeformer = {
      id: 'warp_head',
      type: 'warp',
      parent: null,
      bounds: { x: -50, y: 70, width: 100, height: 80 },
      cols: 2,
      rows: 2,
      bindings: [{ parameter: 'headAngleX', keys: [-30, 0, 30] }],
      keyforms: [
        { values: { headAngleX: -30 }, points: [-60, 70, 42, 72, -58, 150, 44, 148] },
        { values: { headAngleX: 0 }, points: [-50, 70, 50, 70, -50, 150, 50, 150] },
        { values: { headAngleX: 30 }, points: [-42, 72, 60, 70, -44, 148, 58, 150] },
      ],
    };
    const doc = baseDoc({
      parameters: [param('headAngleX', -30, 30, 0)],
      deformers: [warp],
      artMeshes: [mesh({ parent: 'warp_head', vertices: [0, 110] })],
    });
    const compiled = compileCharacterModel(doc);
    const pose = { buffers: createPoseBuffers(compiled) };

    // 顶点 (0,110) 位于区域中心 (u=v=0.5)：-30° 控制点中点 (-8, 110)
    const atLeft = evaluateCharacterPose(compiled, { headAngleX: -30 }, pose.buffers);
    expectPoint({ x: atLeft.meshVertices[0]![0]!, y: atLeft.meshVertices[0]![1]! }, -8, 110);
    const atRight = evaluateCharacterPose(compiled, { headAngleX: 30 }, pose.buffers);
    expectPoint({ x: atRight.meshVertices[0]![0]!, y: atRight.meshVertices[0]![1]! }, 8, 110);

    const atDefault = evaluateCharacterPose(compiled, { headAngleX: 0 }, pose.buffers);
    expectPoint({ x: atDefault.meshVertices[0]![0]!, y: atDefault.meshVertices[0]![1]! }, 0, 110);

    // -15 为 -30 与 0 的中点：控制网格与顶点都应是两关键形均值
    const atHalf = evaluateCharacterPose(compiled, { headAngleX: -15 }, pose.buffers);
    expectPoint({ x: atHalf.meshVertices[0]![0]!, y: atHalf.meshVertices[0]![1]! }, -4, 110);

    // 超出参数范围先 clamp 到端点
    const atOut = evaluateCharacterPose(compiled, { headAngleX: 999 }, pose.buffers);
    const expected = atRight.meshVertices[0]!;
    for (let i = 0; i < expected.length; i += 1) close(atOut.meshVertices[0]![i]!, expected[i]!);
  });

  it('3x3 控制网格内部点双线性插值', () => {
    const warp: CharacterWarpDeformer = {
      id: 'warp_3x3',
      type: 'warp',
      parent: null,
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      cols: 3,
      rows: 3,
      bindings: [{ parameter: 'p', keys: [0, 1] }],
      keyforms: [
        {
          values: { p: 0 },
          points: [0, 0, 50, 0, 100, 0, 0, 50, 50, 50, 100, 50, 0, 100, 50, 100, 100, 100],
        },
        {
          values: { p: 1 },
          points: [
            0, 0, 50, 0, 100, 0,
            0, 50, 60, 40, 100, 50,
            0, 100, 50, 100, 100, 100,
          ],
        },
      ],
    };
    const compiled = compileCharacterModel(baseDoc({ parameters: [param('p', 0, 1, 0)], deformers: [warp] }));
    const compiledWarp = compiled.deformers[0]!;
    // 默认关键形为规则网格：恒等映射
    const atDefault = evaluateCharacterPose(compiled, { p: 0 }).deformerPoses[0]!;
    expectPoint(mapPointThroughDeformer(compiledWarp, atDefault, 25, 25), 25, 25);
    expectPoint(mapPointThroughDeformer(compiledWarp, atDefault, 50, 50), 50, 50);

    const atOne = evaluateCharacterPose(compiled, { p: 1 }).deformerPoses[0]!;
    // (25,25) 位于左上单元格中心，四角均值 = ((0+50+0+60)/4, (0+0+50+40)/4)
    expectPoint(mapPointThroughDeformer(compiledWarp, atOne, 25, 25), 27.5, 22.5);
    // 中心控制点 (50,50) 映射到 (60,40)
    expectPoint(mapPointThroughDeformer(compiledWarp, atOne, 50, 50), 60, 40);
  });
});

describe('RotationDeformer', () => {
  it('绕枢轴 90° 逆时针旋转（y-up）并保持枢轴不动', () => {
    const rot: CharacterRotationDeformer = {
      id: 'rot',
      type: 'rotation',
      parent: null,
      pivot: { x: 10, y: 20 },
      restTransform: { rotation: 90 },
    };
    const compiled = compileCharacterModel(baseDoc({ deformers: [rot] }));
    const pose = evaluateCharacterPose(compiled, {}).deformerPoses[0]!;
    expectPoint(mapPointThroughDeformer(compiled.deformers[0]!, pose, 10, 20), 10, 20);
    expectPoint(mapPointThroughDeformer(compiled.deformers[0]!, pose, 20, 20), 10, 30);
    expectPoint(mapPointThroughDeformer(compiled.deformers[0]!, pose, 10, 30), 0, 20);
  });

  it('缩放 + 平移 + 旋转组合公式', () => {
    const rot: CharacterRotationDeformer = {
      id: 'rot',
      type: 'rotation',
      parent: null,
      pivot: { x: 5, y: 5 },
      restTransform: { x: 3, y: -2, rotation: 180, scaleX: 2, scaleY: 3 },
    };
    const compiled = compileCharacterModel(baseDoc({ deformers: [rot] }));
    const pose = evaluateCharacterPose(compiled, {}).deformerPoses[0]!;
    // local = (2*(15-5), 3*(5-5)) = (20,0); R(180) => (-20,0); + pivot +(3,-2) => (-12,3)
    expectPoint(mapPointThroughDeformer(compiled.deformers[0]!, pose, 15, 5), -12, 3);
  });

  it('发丝摆动关键形：-1/0/1 端点与 0.5 插值，缺省字段由 restTransform 补全', () => {
    const rot: CharacterRotationDeformer = {
      id: 'rot_hair',
      type: 'rotation',
      parent: null,
      pivot: { x: 0, y: 150 },
      restTransform: { x: 0, y: 0, rotation: 0, scaleX: 2, scaleY: 1 },
      bindings: [{ parameter: 'hairSwayFront', keys: [-1, 0, 1] }],
      keyforms: [
        { values: { hairSwayFront: -1 }, transform: { rotation: -12 } },
        { values: { hairSwayFront: 0 }, transform: { rotation: 0 } },
        { values: { hairSwayFront: 1 }, transform: { rotation: 12 } },
      ],
    };
    const compiled = compileCharacterModel(baseDoc({ parameters: [param('hairSwayFront', -1, 1, 0)], deformers: [rot] }));
    const buffers = createPoseBuffers(compiled);
    const deformer = compiled.deformers[0]!;

    const atRest = evaluateCharacterPose(compiled, { hairSwayFront: 0 }, buffers);
    // scaleX=2 相对枢轴：x 从 0→10 变为 0→20
    expectPoint(mapPointThroughDeformer(deformer, atRest.deformerPoses[0]!, 10, 150), 20, 150);

    const atHalf = evaluateCharacterPose(compiled, { hairSwayFront: 0.5 }, buffers);
    const radians = (6 * Math.PI) / 180;
    const localX = 2 * 10;
    expectPoint(
      mapPointThroughDeformer(deformer, atHalf.deformerPoses[0]!, 10, 150),
      Math.cos(radians) * localX,
      150 + Math.sin(radians) * localX,
    );
    close(atHalf.deformerPoses[0]![2]!, 6);
    close(atHalf.deformerPoses[0]![3]!, 2);

    const atMin = evaluateCharacterPose(compiled, { hairSwayFront: -1 }, buffers);
    close(atMin.deformerPoses[0]![2]!, -12);
  });

  it('旋转关键形缺省字段沿用 restTransform 的缩放/平移', () => {
    const rot: CharacterRotationDeformer = {
      id: 'rot',
      type: 'rotation',
      parent: null,
      pivot: { x: 0, y: 0 },
      restTransform: { x: 1, y: 2, rotation: 0, scaleX: 2, scaleY: 2 },
      bindings: [{ parameter: 'p', keys: [0, 1] }],
      keyforms: [
        { values: { p: 0 }, transform: { x: 1, y: 2, rotation: 0, scaleX: 2, scaleY: 2 } },
        { values: { p: 1 }, transform: { x: 3, y: 2 } },
      ],
    };
    const compiled = compileCharacterModel(baseDoc({ parameters: [param('p', 0, 1, 0)], deformers: [rot] }));
    const atOne = evaluateCharacterPose(compiled, { p: 1 }).deformerPoses[0]!;
    close(atOne[0]!, 3);
    close(atOne[1]!, 2);
    close(atOne[3]!, 2);
    close(atOne[4]!, 2);
  });
});

describe('父链与 ArtMesh 关键形', () => {
  it('warp 嵌套在 rotation 下：先 warp 再 rotation 复合', () => {
    const warp: CharacterWarpDeformer = {
      id: 'warp_child',
      type: 'warp',
      parent: 'rot_parent',
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      cols: 2,
      rows: 2,
      bindings: [{ parameter: 'p', keys: [0, 1] }],
      keyforms: [
        { values: { p: 0 }, points: [0, 0, 100, 0, 0, 100, 100, 100] },
        { values: { p: 1 }, points: [0, 0, 100, 0, 0, 100, 100, 120] },
      ],
    };
    const rot: CharacterRotationDeformer = {
      id: 'rot_parent',
      type: 'rotation',
      parent: null,
      pivot: { x: 0, y: 0 },
      restTransform: { rotation: 90, x: 10, y: 0 },
    };
    const doc = baseDoc({
      parameters: [param('p', 0, 1, 0)],
      deformers: [warp, rot],
      artMeshes: [mesh({ parent: 'warp_child', vertices: [50, 50] })],
    });
    const compiled = compileCharacterModel(doc);
    expect(compiled.meshes[0]!.deformerChain).toEqual([0, 1]);
    const resultAtDefault = evaluateCharacterPose(compiled, { p: 0 });
    // warp(50,50)=(50,50)；rotation 90° 再平移 (10,0) → (-40,50)
    expectPoint({ x: resultAtDefault.meshVertices[0]![0]!, y: resultAtDefault.meshVertices[0]![1]! }, -40, 50);

    const atOne = evaluateCharacterPose(compiled, { p: 1 }, resultAtDefault.buffers);
    // warp(50,50)=(50,55)；rotation 90° → (-55,50) + (10,0) = (-45,50)
    expectPoint({ x: atOne.meshVertices[0]![0]!, y: atOne.meshVertices[0]![1]! }, -45, 50);
  });

  it('三层父链按由内到外顺序复合', () => {
    const rotOuter: CharacterRotationDeformer = {
      id: 'rot_outer',
      type: 'rotation',
      parent: null,
      pivot: { x: 0, y: 0 },
      restTransform: { x: 100, y: 0 },
    };
    const warpMid: CharacterWarpDeformer = {
      id: 'warp_mid',
      type: 'warp',
      parent: 'rot_outer',
      bounds: { x: -100, y: -100, width: 200, height: 200 },
      cols: 2,
      rows: 2,
      bindings: [{ parameter: 'p', keys: [0, 1] }],
      keyforms: [
        { values: { p: 0 }, points: [-100, -100, 100, -100, -100, 100, 100, 100] },
        { values: { p: 1 }, points: [-100, -100, 100, -100, -100, 100, 100, 100] },
      ],
    };
    const rotInner: CharacterRotationDeformer = {
      id: 'rot_inner',
      type: 'rotation',
      parent: 'warp_mid',
      pivot: { x: 0, y: 0 },
      restTransform: { scaleX: 2, scaleY: 2, rotation: 90 },
    };
    const doc = baseDoc({
      parameters: [param('p', 0, 1, 0)],
      deformers: [rotOuter, warpMid, rotInner],
      artMeshes: [mesh({ parent: 'rot_inner', vertices: [10, 0] })],
    });
    const compiled = compileCharacterModel(doc);
    expect(compiled.meshes[0]!.deformerChain).toEqual([2, 1, 0]);
    const result = evaluateCharacterPose(compiled, { p: 0 });
    // inner: scale(2)*(10,0) → (20,0), R90 → (0,20)；warp 恒等 → (0,20)；outer 平移 +100 → (100,20)
    expectPoint({ x: result.meshVertices[0]![0]!, y: result.meshVertices[0]![1]! }, 100, 20);
  });

  it('ArtMesh 关键形：张嘴与双轴多线性插值，默认姿态等于静态顶点', () => {
    const mouth: CharacterArtMesh = mesh({
      id: 'mouth_mesh',
      parent: null,
      bindings: [
        { parameter: 'mouthOpen', keys: [0, 1] },
        { parameter: 'mouthForm', keys: [-1, 1] },
      ],
      keyforms: [
        { values: { mouthOpen: 0, mouthForm: -1 }, vertices: [-10, 100, 10, 100, 10, 110, -10, 110] },
        { values: { mouthOpen: 0, mouthForm: 1 }, vertices: [-12, 100, 12, 100, 12, 112, -12, 112] },
        { values: { mouthOpen: 1, mouthForm: -1 }, vertices: [-10, 96, 10, 96, 10, 116, -10, 116] },
        { values: { mouthOpen: 1, mouthForm: 1 }, vertices: [-12, 96, 12, 96, 12, 118, -12, 118] },
      ],
    });
    const doc = baseDoc({
      parameters: [param('mouthOpen', 0, 1, 0), param('mouthForm', -1, 1, 0)],
      artMeshes: [mouth],
    });
    const compiled = compileCharacterModel(doc);
    const atDefault = evaluateCharacterPose(compiled, { mouthOpen: 0, mouthForm: 0 });
    // mouthForm 默认 0 = -1 与 1 的中点：[-11,100, 11,100, 11,111, -11,111]
    expectPoint({ x: atDefault.meshVertices[0]![0]!, y: atDefault.meshVertices[0]![1]! }, -11, 100);
    expectPoint({ x: atDefault.meshVertices[0]![4]!, y: atDefault.meshVertices[0]![5]! }, 11, 111);

    const openHalf = evaluateCharacterPose(compiled, { mouthOpen: 0.5, mouthForm: 0 }, atDefault.buffers);
    // mouthOpen 0.5 且 mouthForm 0（两关键形均值）：上沿 y=(110+112+116+118)/4=114，下沿 y=98
    expectPoint({ x: openHalf.meshVertices[0]![6]!, y: openHalf.meshVertices[0]![7]! }, -11, 114);
    expectPoint({ x: openHalf.meshVertices[0]![0]!, y: openHalf.meshVertices[0]![1]! }, -11, 98);
    expect(openHalf.meshVertices[0]).toBe(atDefault.meshVertices[0]);
  });

  it('无 bindings 的网格直接使用静态顶点；缺失参数使用参数默认值', () => {
    const doc = baseDoc({
      parameters: [param('p', 0, 1, 0.25)],
      artMeshes: [
        mesh({
          id: 'b',
          zIndex: 5,
          parent: null,
        }),
        mesh({
          id: 'a',
          zIndex: -1,
          parent: null,
          bindings: [{ parameter: 'p', keys: [0, 1] }],
          keyforms: [
            { values: { p: 0 }, vertices: [-10, 0, 10, 0, 10, 20, -10, 20] },
            { values: { p: 1 }, vertices: [-10, 0, 10, 0, 10, 40, -10, 40] },
          ],
        }),
      ],
    });
    const compiled = compileCharacterModel(doc);
    expect(compiled.meshes.map((entry) => entry.mesh.id)).toEqual(['a', 'b']);
    const result = evaluateCharacterPose(compiled, {});
    // 缺失 p 使用默认 0.25：顶边 y=20→40 的 25% = 25
    close(result.meshVertices[0]![5]!, 25);
    expect(Array.from(result.meshVertices[1]!)).toEqual([-10, 0, 10, 0, 10, 20, -10, 20]);
  });

  it('复用 buffers 返回同一对象且结果与新建一致', () => {
    const doc = baseDoc({
      parameters: [param('p', 0, 1, 0)],
      deformers: [{
        id: 'w',
        type: 'warp',
        parent: null,
        bounds: { x: -50, y: -50, width: 100, height: 100 },
        cols: 2,
        rows: 2,
        bindings: [{ parameter: 'p', keys: [0, 1] }],
        keyforms: [
          { values: { p: 0 }, points: [-50, -50, 50, -50, -50, 50, 50, 50] },
          { values: { p: 1 }, points: [-50, -50, 60, -50, -50, 50, 60, 60] },
        ],
      }],
      artMeshes: [mesh({ parent: 'w', vertices: [0, 0] })],
    });
    const compiled = compileCharacterModel(doc);
    const buffers = createPoseBuffers(compiled);
    const first = evaluateCharacterPose(compiled, { p: 0 }, buffers);
    expect(first.buffers).toBe(buffers);
    close(first.meshVertices[0]![0]!, 0);
    const second = evaluateCharacterPose(compiled, { p: 1 }, buffers);
    expect(second.buffers).toBe(buffers);
    expectPoint({ x: second.meshVertices[0]![0]!, y: second.meshVertices[0]![1]! }, 5, 2.5);
  });
});


describe('变形器映射链与逆映射', () => {
  const nestedDoc = (): CharacterModelDocument =>
    baseDoc({
      parameters: [param('p', 0, 1, 0)],
      deformers: [
        {
          id: 'rot',
          type: 'rotation',
          parent: null,
          pivot: { x: 0, y: 0 },
          restTransform: { x: 5, y: -3, rotation: 30, scaleX: 1.5, scaleY: 0.8 },
        },
        {
          id: 'warp',
          type: 'warp',
          parent: 'rot',
          bounds: { x: -50, y: -50, width: 100, height: 100 },
          cols: 2,
          rows: 2,
          bindings: [{ parameter: 'p', keys: [0, 1] }],
          keyforms: [
            { values: { p: 0 }, points: [-50, -50, 50, -50, -50, 50, 50, 50] },
            { values: { p: 1 }, points: [-40, -40, 60, -50, -50, 60, 70, 60] },
          ],
        },
      ],
    });

  it('祖先链与链式映射：child 控制点位于父级静止空间，经父级姿态映射', () => {
    const compiled = compileCharacterModel(nestedDoc());
    expect(getDeformerAncestorIndices(compiled, 0)).toEqual([]);
    expect(getDeformerAncestorIndices(compiled, 1)).toEqual([0]);
    const pose = evaluateCharacterPose(compiled, { p: 0 });
    const mapped = mapPointThroughDeformerChain(compiled, pose, [1, 0], 10, 20);
    const viaWarp = mapPointThroughDeformer(compiled.deformers[1]!, pose.deformerPoses[1]!, 10, 20);
    const viaRot = mapPointThroughDeformer(compiled.deformers[0]!, pose.deformerPoses[0]!, viaWarp.x, viaWarp.y);
    close(mapped.x, viaRot.x);
    close(mapped.y, viaRot.y);
  });

  it('Rotation 解析求逆往返一致', () => {
    const compiled = compileCharacterModel(nestedDoc());
    const pose = evaluateCharacterPose(compiled, { p: 0 });
    const rotation = compiled.deformers[0]!;
    const mapped = mapPointThroughDeformer(rotation, pose.deformerPoses[0]!, 12, -7);
    const inverted = invertPointThroughDeformer(rotation, pose.deformerPoses[0]!, mapped.x, mapped.y);
    expect(inverted).not.toBeNull();
    expectPoint(inverted!, 12, -7);
  });

  it('Warp 数值求逆往返一致（含 guess）', () => {
    const compiled = compileCharacterModel(nestedDoc());
    const pose = evaluateCharacterPose(compiled, { p: 1 });
    const warp = compiled.deformers[1]!;
    const mapped = mapPointThroughDeformer(warp, pose.deformerPoses[1]!, 10, 20);
    const inverted = invertPointThroughDeformer(warp, pose.deformerPoses[1]!, mapped.x, mapped.y, { x: 10, y: 20 });
    expect(inverted).not.toBeNull();
    expectPoint(inverted!, 10, 20, 1e-4);
  });

  it('链式求逆：嵌套 Warp → Rotation 还原输入点', () => {
    const compiled = compileCharacterModel(nestedDoc());
    const pose = evaluateCharacterPose(compiled, { p: 1 });
    const chain = getDeformerAncestorIndices(compiled, 1);
    const mapped = mapPointThroughDeformerChain(compiled, pose, [1, ...chain], 15, -8);
    const inverted = invertPointThroughDeformerChain(compiled, pose, [1, ...chain], mapped.x, mapped.y, { x: 15, y: -8 });
    expect(inverted).not.toBeNull();
    expectPoint(inverted!, 15, -8, 1e-4);
  });
});


describe('图层组渲染顺序与组透明度（E-26）', () => {
  it('按图层组父子层级展开：组内按 zIndex 排序，组整体参与同级排序，组透明度逐级相乘', () => {
    const doc = baseDoc({
      layerGroups: [
        { id: 'root_group', parent: null, zIndex: 10, opacity: 0.5 },
        { id: 'sub_group', parent: 'root_group', zIndex: 5, opacity: 0.8 },
      ],
      artMeshes: [
        mesh({ id: 'root_mid', zIndex: 2, opacity: 0.9 }),
        mesh({ id: 'in_sub', zIndex: 1, group: 'sub_group' }),
        mesh({ id: 'in_root', zIndex: 1, group: 'root_group' }),
        mesh({ id: 'root_top', zIndex: 20 }),
        mesh({ id: 'in_sub_low', zIndex: 0, group: 'sub_group' }),
      ],
    });
    const compiled = compileCharacterModel(doc);
    // root 容器：[root_mid(z2), root_group(z10), root_top(z20)]
    // root_group 内部：[sub_group(z5, opacity .8), in_root(z1)] 按 zIndex：in_root(z1) 先于 sub_group(z5)
    // sub_group 内部：[in_sub_low(z0), in_sub(z1)]
    expect(compiled.meshes.map((item) => item.mesh.id)).toEqual([
      'root_mid',
      'in_root',
      'in_sub_low',
      'in_sub',
      'root_top',
    ]);
    expect(compiled.meshes.map((item) => item.renderOrder)).toEqual([0, 1, 2, 3, 4]);
    const opacityById = Object.fromEntries(
      compiled.meshes.map((item) => [item.mesh.id, item.groupOpacity]),
    );
    expect(opacityById.root_mid).toBe(1);
    expect(opacityById.root_top).toBe(1);
    expect(opacityById.in_root).toBeCloseTo(0.5);
    expect(opacityById.in_sub).toBeCloseTo(0.4);
    expect(opacityById.in_sub_low).toBeCloseTo(0.4);
  });

  it('无图层组时保持 zIndex 升序与文档顺序，组透明度为 1', () => {
    const doc = baseDoc({
      artMeshes: [
        mesh({ id: 'a', zIndex: 5 }),
        mesh({ id: 'b', zIndex: 1 }),
        mesh({ id: 'c', zIndex: 5 }),
      ],
    });
    const compiled = compileCharacterModel(doc);
    expect(compiled.meshes.map((item) => item.mesh.id)).toEqual(['b', 'a', 'c']);
    expect(compiled.meshes.every((item) => item.groupOpacity === 1)).toBe(true);
  });
});
