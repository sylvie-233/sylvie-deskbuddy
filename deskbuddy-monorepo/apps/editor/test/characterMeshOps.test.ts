import { describe, expect, it } from 'vitest';
import type { CharacterArtMesh, CharacterModelDocument } from '@deskbuddy/types';
import {
  addLayerWithAutoMesh,
  addVertexToMesh,
  autoGridVertexCount,
  computeDefaultPlacement,
  createUniqueModelId,
  deleteArtMesh,
  deleteLayer,
  deleteVerticesFromMesh,
  deriveAutoGridCells,
  duplicateArtMesh,
  expandPixelBounds,
  extractAlphaBounds,
  findDefaultKeyformIndex,
  findLayerDataUrl,
  generateAutoMesh,
  getLayerDrawOrder,
  getLockedMeshIds,
  meshVertexBounds,
  moveLayerInDrawOrder,
  moveMeshVertices,
  normalizeCharacterModelProject,
  pixelBoundsToModelRect,
  regenerateAutoMesh,
  renameLayer,
  sanitizeModelId,
  updateLayerMeta,
  validateMeshTopology,
} from '../src/lib';
import type { PixelDataLike } from '../src/lib';

function makePixels(
  width: number,
  height: number,
  painter: (x: number, y: number) => number,
): PixelDataLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const alpha = painter(x, y);
      const offset = (y * width + x) * 4;
      data[offset] = 120;
      data[offset + 1] = 180;
      data[offset + 2] = 220;
      data[offset + 3] = alpha;
    }
  }
  return { width, height, data };
}

/** 100x100 图片，非透明区域 x∈[20,39]、y∈[30,59]（20x30） */
function samplePixels(): PixelDataLike {
  return makePixels(100, 100, (x, y) => (x >= 20 && x <= 39 && y >= 30 && y <= 59 ? 200 : 0));
}

function makeDocument(): CharacterModelDocument {
  return {
    formatVersion: '1.0.0',
    modelId: 'test_char',
    name: '测试角色',
    canvas: { width: 300, height: 340, originX: 150, originY: 177 },
    images: [
      { name: 'layerA', file: 'textures/layerA.png', width: 100, height: 100 },
      { name: 'layerB', file: 'textures/layerB.png', width: 100, height: 100 },
      { name: 'layerC', file: 'textures/layerC.png', width: 100, height: 100 },
    ],
    parameters: [
      { id: 'eyeOpen', label: '眼睛开合', min: 0, max: 1, default: 1 },
      { id: 'breath', label: '呼吸', min: 0, max: 1, default: 0 },
    ],
    deformers: [],
    artMeshes: [],
    expressions: [],
    motions: [],
    physics: [],
  };
}

function rectMesh(
  id: string,
  image: string,
  zIndex: number,
  extra: Partial<CharacterArtMesh> = {},
): CharacterArtMesh {
  return {
    id,
    image,
    zIndex,
    opacity: 1,
    blendMode: 'normal',
    parent: null,
    vertices: [-10, 10, 10, 10, 10, -10, -10, -10],
    uv: [0, 0, 1, 0, 1, 1, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
    ...extra,
  };
}

function makeProject(artMeshes: CharacterArtMesh[]) {
  const document = makeDocument();
  document.artMeshes = artMeshes;
  return {
    document,
    images: document.images.map((image) => ({
      name: image.name,
      dataUrl: `data:image/png;base64,${image.name}`,
      width: image.width,
      height: image.height,
    })),
    meta: {
      layers: {
        layerA: { locked: true },
      },
    },
  };
}

describe('alpha 边界与自动 ArtMesh', () => {
  it('extractAlphaBounds 返回非透明像素紧致边界并保留半透明边缘', () => {
    const pixels = makePixels(10, 8, (x, y) => {
      if (x === 2 && y === 3) return 30;
      if (x === 7 && y === 6) return 2;
      return 0;
    });
    expect(extractAlphaBounds(pixels)).toEqual({ x: 2, y: 3, width: 6, height: 4 });
    // threshold=5 时 alpha=2 的像素不计入
    expect(extractAlphaBounds(pixels, { threshold: 5 })).toEqual({ x: 2, y: 3, width: 1, height: 1 });
    // 全透明返回 null
    expect(extractAlphaBounds(makePixels(4, 4, () => 0))).toBeNull();
    // 数据长度不足时返回 null
    expect(extractAlphaBounds({ width: 4, height: 4, data: new Uint8ClampedArray(4) })).toBeNull();
  });

  it('expandPixelBounds 外扩并夹紧到图片范围', () => {
    expect(expandPixelBounds({ x: 20, y: 30, width: 20, height: 30 }, 2, 100, 100)).toEqual({
      x: 18,
      y: 28,
      width: 24,
      height: 34,
    });
    expect(expandPixelBounds({ x: 0, y: 0, width: 5, height: 5 }, 10, 100, 100)).toEqual({
      x: 0,
      y: 0,
      width: 15,
      height: 15,
    });
    expect(expandPixelBounds({ x: 95, y: 95, width: 5, height: 5 }, 10, 100, 100)).toEqual({
      x: 85,
      y: 85,
      width: 15,
      height: 15,
    });
  });

  it('默认放置按画布等比最大化居中', () => {
    const canvas = { width: 300, height: 340, originX: 150, originY: 177 };
    const full = { x: -150, y: -163, width: 300, height: 340 };
    const placement = computeDefaultPlacement(canvas, 300, 340);
    // 300x340 图片恰好覆盖画布（模型坐标 x/y 为左下角）
    expect(placement).toEqual({
      x: -150,
      y: -163,
      width: 300,
      height: 340,
    });
    // 小图片按画布等比最大化居中
    expect(computeDefaultPlacement(canvas, 100, 100)).toEqual({
      x: -150,
      y: -143,
      width: 300,
      height: 300,
    });
    expect(
      pixelBoundsToModelRect({ x: 0, y: 0, width: 300, height: 340 }, 300, 340, placement),
    ).toEqual(full);
  });

  it('像素边界映射到模型坐标时 y 轴翻转', () => {
    const placement = { x: -150, y: -143, width: 300, height: 300 };
    const rect = pixelBoundsToModelRect({ x: 18, y: 28, width: 24, height: 34 }, 100, 100, placement);
    expect(rect.x).toBeCloseTo(-96, 6);
    expect(rect.y).toBeCloseTo(-29, 6);
    expect(rect.width).toBeCloseTo(72, 6);
    expect(rect.height).toBeCloseTo(102, 6);
    const top = rect.y + rect.height;
    expect(top).toBeCloseTo(73, 6);
  });

  it('generateAutoMesh 按 alpha 边界与网格参数生成规则网格', () => {
    const result = generateAutoMesh({
      id: 'layerA_mesh',
      imageName: 'layerA',
      imageWidth: 100,
      imageHeight: 100,
      pixels: samplePixels(),
      canvas: { width: 300, height: 340, originX: 150, originY: 177 },
      zIndex: 3,
    });
    expect(result.usedFallback).toBe(false);
    expect(result.bounds).toEqual({ x: 18, y: 28, width: 24, height: 34 });
    expect(result.cols).toBe(1);
    expect(result.rows).toBe(1);
    expect(result.modelRect.x).toBeCloseTo(-96, 6);
    expect(result.modelRect.y).toBeCloseTo(-29, 6);
    expect(result.modelRect.width).toBeCloseTo(72, 6);
    expect(result.modelRect.height).toBeCloseTo(102, 6);
    expect(result.mesh.id).toBe('layerA_mesh');
    expect(result.mesh.image).toBe('layerA');
    expect(result.mesh.zIndex).toBe(3);
    expect(result.mesh.parent).toBeNull();
    expect(result.mesh.vertices).toHaveLength(8);
    expect(result.mesh.uv).toHaveLength(8);
    expect(result.mesh.uv[0]).toBeCloseTo(0.18, 6);
    expect(result.mesh.uv[1]).toBeCloseTo(0.28, 6);
    expect(result.mesh.uv[2]).toBeCloseTo(0.42, 6);
    expect(result.mesh.uv[3]).toBeCloseTo(0.28, 6);
    expect(result.mesh.uv[4]).toBeCloseTo(0.18, 6);
    expect(result.mesh.uv[5]).toBeCloseTo(0.62, 6);
    expect(result.mesh.uv[6]).toBeCloseTo(0.42, 6);
    expect(result.mesh.uv[7]).toBeCloseTo(0.62, 6);
    // 顶点按行主序：0 左上、1 右上、2 左下、3 右下
    expect(result.mesh.vertices[0]).toBeCloseTo(-96, 6);
    expect(result.mesh.vertices[1]).toBeCloseTo(73, 6);
    expect(result.mesh.vertices[2]).toBeCloseTo(-24, 6);
    expect(result.mesh.vertices[3]).toBeCloseTo(73, 6);
    expect(result.mesh.vertices[4]).toBeCloseTo(-96, 6);
    expect(result.mesh.vertices[5]).toBeCloseTo(-29, 6);
    expect(result.mesh.vertices[6]).toBeCloseTo(-24, 6);
    expect(result.mesh.vertices[7]).toBeCloseTo(-29, 6);
    expect(result.mesh.indices).toEqual([0, 1, 3, 0, 3, 2]);
    expect(validateMeshTopology(result.mesh)).toEqual([]);
  });

  it('generateAutoMesh 支持显式行列并保持无退化三角形与 UV 归一化', () => {
    const result = generateAutoMesh({
      id: 'grid_mesh',
      imageName: 'layerA',
      imageWidth: 100,
      imageHeight: 100,
      pixels: samplePixels(),
      canvas: { width: 300, height: 340, originX: 150, originY: 177 },
      settings: { threshold: 1, margin: 0, cols: 2, rows: 1 },
    });
    expect(result.bounds).toEqual({ x: 20, y: 30, width: 20, height: 30 });
    expect(result.cols).toBe(2);
    expect(result.rows).toBe(1);
    expect(result.mesh.vertices).toHaveLength(6 * 2);
    expect(result.mesh.indices).toHaveLength(4 * 3);
    const issues = validateMeshTopology(result.mesh);
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([]);
    for (const uv of result.mesh.uv) {
      expect(uv).toBeGreaterThanOrEqual(0);
      expect(uv).toBeLessThanOrEqual(1);
    }
    // 中间一列顶点位于左右边界正中
    expect(result.mesh.vertices[2]).toBeCloseTo((result.modelRect.x + result.modelRect.x + result.modelRect.width) / 2, 6);
  });

  it('完全透明图片回退整图并给出警告', () => {
    const result = generateAutoMesh({
      id: 'empty_mesh',
      imageName: 'layerA',
      imageWidth: 40,
      imageHeight: 20,
      pixels: makePixels(40, 20, () => 0),
      canvas: { width: 300, height: 340, originX: 150, originY: 177 },
    });
    expect(result.usedFallback).toBe(true);
    expect(result.bounds).toEqual({ x: 0, y: 0, width: 40, height: 20 });
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.mesh.uv[0]).toBe(0);
    expect(result.mesh.uv[2]).toBe(1);
  });

  it('行列超过顶点上限或名称非法时抛出错误', () => {
    expect(() =>
      generateAutoMesh({
        id: 'too_many',
        imageName: 'layerA',
        imageWidth: 100,
        imageHeight: 100,
        pixels: samplePixels(),
        canvas: { width: 300, height: 340, originX: 150, originY: 177 },
        settings: { cols: 32, rows: 32 },
      }),
    ).toThrow(/上限/);
    expect(autoGridVertexCount(2, 2)).toBe(9);
    expect(deriveAutoGridCells({ x: 0, y: 0, width: 300, height: 300 })).toEqual({ cols: 5, rows: 5 });
    expect(() =>
      generateAutoMesh({
        id: 'bad',
        imageName: '1非法',
        imageWidth: 10,
        imageHeight: 10,
        pixels: makePixels(10, 10, () => 255),
        canvas: { width: 300, height: 340, originX: 150, originY: 177 },
      }),
    ).toThrow(/图片名称/);
  });
});

describe('拓扑校验与顶点编辑', () => {
  it('validateMeshTopology 报告退化三角形、越界下标、UV 与未引用顶点', () => {
    const base = rectMesh('m', 'layerA', 0);
    expect(validateMeshTopology(base)).toEqual([]);

    const degenerate = validateMeshTopology({
      ...base,
      vertices: [0, 0, 1, 0, 2, 0, 0, 1],
    });
    expect(degenerate.some((issue) => issue.code === 'triangle_degenerate')).toBe(true);

    const outOfRange = validateMeshTopology({ ...base, indices: [0, 1, 9] });
    expect(outOfRange.some((issue) => issue.code === 'indices_range')).toBe(true);

    const badUv = validateMeshTopology({ ...base, uv: [0, 0, 1.5, 0, 1, 1, 0, 1] });
    expect(badUv.some((issue) => issue.code === 'uv_range')).toBe(true);

    const duplicateIndex = validateMeshTopology({ ...base, indices: [0, 0, 2, 0, 2, 3] });
    expect(duplicateIndex.some((issue) => issue.code === 'indices_duplicate')).toBe(true);

    const unused = validateMeshTopology({
      ...base,
      vertices: [...base.vertices, 99, 99],
      uv: [...base.uv, 0.5, 0.5],
    });
    expect(unused.some((issue) => issue.code === 'vertices_unused' && issue.severity === 'warn')).toBe(true);

    const tooShort = validateMeshTopology({ vertices: [0, 0], uv: [0, 0], indices: [] });
    expect(tooShort.some((issue) => issue.code === 'vertices_min')).toBe(true);
  });

  it('addVertexToMesh 按重心坐标细分并同步关键形与 UV', () => {
    const mesh = rectMesh('m', 'layerA', 0, {
      bindings: [{ parameter: 'breath', keys: [0, 1] }],
      keyforms: [
        { values: { breath: 0 }, vertices: [-10, 10, 10, 10, 10, -10, -10, -10] },
        { values: { breath: 1 }, vertices: [-20, 20, 20, 20, 20, -20, -20, -20] },
      ],
    });
    const result = addVertexToMesh(mesh, 2, 2);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.vertexIndex).toBe(4);
    expect(result.mesh.vertices).toHaveLength(10);
    expect(result.mesh.vertices[8]).toBe(2);
    expect(result.mesh.vertices[9]).toBe(2);
    expect(result.mesh.uv).toHaveLength(10);
    expect(result.mesh.indices).toHaveLength(12);
    expect(result.mesh.keyforms?.[0]?.vertices).toHaveLength(10);
    expect(result.mesh.keyforms?.[1]?.vertices).toHaveLength(10);
    // 重心权重 (0.4, 0.2, 0.4)：UV=(0.6,0.4)，放大后的关键形顶点 interpolate 到 (4,4)
    expect(result.mesh.uv[8]).toBeCloseTo(0.6, 5);
    expect(result.mesh.uv[9]).toBeCloseTo(0.4, 5);
    expect(result.mesh.keyforms?.[0]?.vertices[8]).toBeCloseTo(2, 5);
    expect(result.mesh.keyforms?.[0]?.vertices[9]).toBeCloseTo(2, 5);
    expect(result.mesh.keyforms?.[1]?.vertices[8]).toBeCloseTo(4, 5);
    expect(result.mesh.keyforms?.[1]?.vertices[9]).toBeCloseTo(4, 5);
    expect(validateMeshTopology(result.mesh).filter((issue) => issue.severity === 'error')).toEqual([]);
    // 原输入不被修改
    expect(mesh.vertices).toHaveLength(8);
  });

  it('addVertexToMesh 拒绝网格外或与已有顶点重合的位置', () => {
    const mesh = rectMesh('m', 'layerA', 0);
    const outside = addVertexToMesh(mesh, 30, 30);
    expect(outside.ok).toBe(false);
    const existing = addVertexToMesh(mesh, 10, 10);
    expect(existing.ok).toBe(false);
  });

  it('deleteVerticesFromMesh 删除关联三角形、重排下标与关键形', () => {
    const generated = generateAutoMesh({
      id: 'grid',
      imageName: 'layerA',
      imageWidth: 40,
      imageHeight: 40,
      pixels: makePixels(40, 40, () => 255),
      canvas: { width: 300, height: 340, originX: 150, originY: 177 },
      settings: { cols: 2, rows: 2, margin: 0 },
    }).mesh;
    const mesh: CharacterArtMesh = {
      ...generated,
      bindings: [{ parameter: 'breath', keys: [0, 1] }],
      keyforms: [
        { values: { breath: 0 }, vertices: [...generated.vertices] },
        { values: { breath: 1 }, vertices: generated.vertices.map((value) => value * 1.1) },
      ],
    };
    expect(mesh.vertices).toHaveLength(18);
    expect(mesh.indices).toHaveLength(24);
    const result = deleteVerticesFromMesh(mesh, [0]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.removed).toBe(1);
    expect(result.mesh.vertices).toHaveLength(16);
    expect(result.mesh.uv).toHaveLength(16);
    expect(result.mesh.indices).toHaveLength(18);
    expect(result.mesh.keyforms?.[0]?.vertices).toHaveLength(16);
    expect(result.mesh.keyforms?.[1]?.vertices).toHaveLength(16);
    expect(Math.max(...result.mesh.indices)).toBeLessThan(8);
    expect(validateMeshTopology(result.mesh).filter((issue) => issue.severity === 'error')).toEqual([]);

    expect(deleteVerticesFromMesh(mesh, []).ok).toBe(true);
    expect(deleteVerticesFromMesh(mesh, Array.from({ length: 9 }, (_v, i) => i)).ok).toBe(false);
    // 单矩形删除任意顶点后无三角形剩余
    expect(deleteVerticesFromMesh(rectMesh('r', 'layerA', 0), [0]).ok).toBe(false);
  });

  it('moveMeshVertices 静态编辑同步默认关键形，指定关键形时只改该关键形', () => {
    const mesh = rectMesh('m', 'layerA', 0, {
      bindings: [{ parameter: 'eyeOpen', keys: [0, 1] }],
      keyforms: [
        { values: { eyeOpen: 0 }, vertices: [-10, 2, 10, 2, 10, -2, -10, -2] },
        { values: { eyeOpen: 1 }, vertices: [-10, 10, 10, 10, 10, -10, -10, -10] },
      ],
    });
    expect(findDefaultKeyformIndex(mesh, { eyeOpen: 1 })).toBe(1);
    expect(findDefaultKeyformIndex(mesh, { eyeOpen: 0 })).toBe(0);
    expect(findDefaultKeyformIndex(rectMesh('plain', 'layerA', 0))).toBe(-1);

    const staticMoved = moveMeshVertices(
      mesh,
      [{ index: 0, x: -12, y: 11 }],
      { parameterDefaults: { eyeOpen: 1 } },
    );
    expect(staticMoved.vertices[0]).toBe(-12);
    expect(staticMoved.keyforms?.[1]?.vertices[0]).toBe(-12);
    expect(staticMoved.keyforms?.[1]?.vertices[1]).toBe(11);
    expect(staticMoved.keyforms?.[0]?.vertices[0]).toBe(-10);

    const keyformMoved = moveMeshVertices(
      mesh,
      [{ index: 1, x: 15, y: 9 }],
      { keyformIndex: 0, parameterDefaults: { eyeOpen: 1 } },
    );
    expect(keyformMoved.vertices[2]).toBe(10);
    expect(keyformMoved.keyforms?.[0]?.vertices[2]).toBe(15);
    expect(keyformMoved.keyforms?.[0]?.vertices[3]).toBe(9);
    expect(keyformMoved.keyforms?.[1]?.vertices[2]).toBe(10);

    // 非法下标被忽略
    const ignored = moveMeshVertices(mesh, [{ index: 99, x: 0, y: 0 }]);
    expect(ignored).toEqual(mesh);
  });
});

describe('图层顺序、重命名与元数据', () => {
  it('getLayerDrawOrder 按图层最大 zIndex 排序，无网格图层靠后', () => {
    const project = makeProject([
      rectMesh('a', 'layerA', 5),
      rectMesh('b1', 'layerB', 10),
      rectMesh('b2', 'layerB', 12),
    ]);
    expect(getLayerDrawOrder(project as never)).toEqual(['layerA', 'layerB', 'layerC']);
  });

  it('moveLayerInDrawOrder 交换相邻图层 zIndex 槽位并保留层内顺序', () => {
    const project = makeProject([
      rectMesh('a', 'layerA', 5),
      rectMesh('b1', 'layerB', 10),
      rectMesh('b2', 'layerB', 12),
    ]);
    const moved = moveLayerInDrawOrder(project as never, 'layerA', 'up');
    const byId = new Map(moved.document.artMeshes.map((mesh) => [mesh.id, mesh]));
    expect(byId.get('b1')?.zIndex).toBe(5);
    expect(byId.get('b2')?.zIndex).toBe(10);
    expect(byId.get('a')?.zIndex).toBe(12);
    expect(moved.document.images.map((image) => image.name)).toEqual(['layerB', 'layerA', 'layerC']);
    expect(getLayerDrawOrder(moved)).toEqual(['layerB', 'layerA', 'layerC']);

    // 再次下移恢复原状
    const back = moveLayerInDrawOrder(moved, 'layerA', 'down');
    const byIdBack = new Map(back.document.artMeshes.map((mesh) => [mesh.id, mesh]));
    expect(byIdBack.get('a')?.zIndex).toBe(5);
    expect(byIdBack.get('b1')?.zIndex).toBe(10);
    expect(byIdBack.get('b2')?.zIndex).toBe(12);

    // 已在最前/最后时不变
    const atTop = moveLayerInDrawOrder(project as never, 'layerB', 'up');
    expect(atTop.document.artMeshes.map((mesh) => mesh.zIndex)).toEqual([5, 10, 12]);
    // 原工程未被修改
    expect(project.document.artMeshes[0]?.zIndex).toBe(5);
  });

  it('renameLayer 校验名称并同步图片、元数据与 ArtMesh 引用', () => {
    const project = makeProject([rectMesh('a', 'layerA', 5)]);
    const ok = renameLayer(project as never, 'layerA', 'hair_front');
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.project.document.images[0]?.name).toBe('hair_front');
    expect(ok.project.document.images[0]?.file).toMatch(/^textures\/hair_front\./);
    expect(ok.project.images[0]?.name).toBe('hair_front');
    expect(ok.project.document.artMeshes[0]?.image).toBe('hair_front');
    expect(ok.project.meta.layers.hair_front).toEqual({ locked: true });
    expect(ok.project.meta.layers.layerA).toBeUndefined();
    // 原工程未变
    expect(project.document.images[0]?.name).toBe('layerA');

    const invalid = renameLayer(project as never, 'layerA', '1bad name');
    expect(invalid.ok).toBe(false);
    const duplicate = renameLayer(project as never, 'layerA', 'layerB');
    expect(duplicate.ok).toBe(false);
    const same = renameLayer(project as never, 'layerA', 'layerA');
    expect(same.ok).toBe(true);
  });

  it('deleteLayer 移除图片、元数据与引用网格', () => {
    const project = makeProject([
      rectMesh('a', 'layerA', 5),
      rectMesh('b', 'layerB', 10),
    ]);
    const result = deleteLayer(project as never, 'layerA');
    expect(result.removedMeshIds).toEqual(['a']);
    expect(result.project.document.images.map((image) => image.name)).toEqual(['layerB', 'layerC']);
    expect(result.project.images.map((image) => image.name)).toEqual(['layerB', 'layerC']);
    expect(result.project.document.artMeshes.map((mesh) => mesh.id)).toEqual(['b']);
    expect(result.project.meta.layers.layerA).toBeUndefined();
  });

  it('updateLayerMeta 合并并清理空字段，normalize 保留 autoMesh', () => {
    const project = makeProject([]);
    let next = updateLayerMeta(project as never, 'layerB', { hidden: true, locked: true });
    expect(next.meta.layers.layerB).toEqual({ hidden: true, locked: true });
    next = updateLayerMeta(next, 'layerB', {
      hidden: false,
      autoMesh: { threshold: 4, margin: 6, cols: 2, rows: 3 },
    });
    expect(next.meta.layers.layerB).toEqual({
      locked: true,
      autoMesh: { threshold: 4, margin: 6, cols: 2, rows: 3 },
    });
    next = updateLayerMeta(next, 'layerB', { locked: false, autoMesh: {} });
    expect(next.meta.layers.layerB).toBeUndefined();

    const normalized = normalizeCharacterModelProject({
      document: next.document,
      meta: {
        layers: {
          layerA: { hidden: true, autoMesh: { threshold: 999, margin: -3, cols: 0, rows: 2 } },
          layerB: { locked: true },
        },
      },
    });
    expect(normalized.meta.layers.layerA?.hidden).toBe(true);
    expect(normalized.meta.layers.layerA?.autoMesh).toEqual({ threshold: 254, margin: 0, rows: 2 });
    expect(normalized.meta.layers.layerB).toEqual({ locked: true });
  });
});

describe('导入、重置、复制与删除 ArtMesh', () => {
  it('addLayerWithAutoMesh 创建内嵌图片与自动网格并去重命名', () => {
    const empty = {
      document: makeDocument(),
      images: [],
      meta: { layers: {} },
    };
    empty.document.images = [];
    const pixels = samplePixels();
    const first = addLayerWithAutoMesh(empty as never, {
      name: 'layerA.png',
      dataUrl: 'data:image/png;base64,AAAA',
      width: 100,
      height: 100,
      pixels,
      settings: { threshold: 1, margin: 2, cols: 2, rows: 1 },
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.name).toBe('layerA');
    expect(first.project.document.images[0]).toMatchObject({
      name: 'layerA',
      width: 100,
      height: 100,
    });
    expect(first.project.images[0]?.dataUrl).toBe('data:image/png;base64,AAAA');
    expect(first.mesh?.id).toBe('layerA_mesh');
    expect(first.mesh?.zIndex).toBe(0);
    expect(first.mesh?.indices).toHaveLength(12);
    expect(first.project.meta.layers.layerA?.autoMesh).toEqual({ cols: 2, rows: 1 });
    expect(findLayerDataUrl(first.project, 'layerA')).toBe('data:image/png;base64,AAAA');

    const second = addLayerWithAutoMesh(first.project, {
      name: 'layerA.png',
      dataUrl: 'data:image/png;base64,BBBB',
      width: 100,
      height: 100,
      pixels,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.name).toBe('layerA_2');
    expect(second.mesh?.id).toBe('layerA_2_mesh');
    expect(second.mesh?.zIndex).toBe(1);
  });

  it('addLayerWithAutoMesh 拒绝非法 dataUrl 与超限尺寸', () => {
    const base = { document: makeDocument(), images: [], meta: { layers: {} } } as never;
    const badUrl = addLayerWithAutoMesh(base, {
      name: 'x',
      dataUrl: 'data:text/plain;base64,AAAA',
      width: 10,
      height: 10,
      pixels: makePixels(10, 10, () => 255),
    });
    expect(badUrl.ok).toBe(false);
    const huge = addLayerWithAutoMesh(base, {
      name: 'x',
      dataUrl: 'data:image/png;base64,AAAA',
      width: 9000,
      height: 10,
      pixels: makePixels(10, 10, () => 255),
    });
    expect(huge.ok).toBe(false);
  });

  it('regenerateAutoMesh 重置几何并保留 id/层级/关键形取值', () => {
    const imported = addLayerWithAutoMesh(
      { document: makeDocument(), images: [], meta: { layers: {} } } as never,
      {
        name: 'layerD',
        dataUrl: 'data:image/png;base64,AAAA',
        width: 100,
        height: 100,
        pixels: samplePixels(),
        settings: { cols: 1, rows: 1, margin: 2 },
      },
    );
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    const mesh = imported.mesh as CharacterArtMesh;
    const mutated: CharacterArtMesh = {
      ...mesh,
      name: '自定义名',
      zIndex: 9,
      opacity: 0.5,
      blendMode: 'add',
      vertices: [...mesh.vertices],
      bindings: [{ parameter: 'breath', keys: [0, 1] }],
      keyforms: [
        { values: { breath: 0 }, vertices: [-1, -1, -1, -1, -1, -1, -1, -1] },
        { values: { breath: 1 }, vertices: [-2, -2, -2, -2, -2, -2, -2, -2] },
      ],
    };
    const project = {
      ...imported.project,
      document: {
        ...imported.project.document,
        artMeshes: [mutated],
        parameters: makeDocument().parameters,
      },
    };
    const result = regenerateAutoMesh(project, mutated.id, samplePixels(), {
      settings: { cols: 2, rows: 1, margin: 0 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const next = result.project.document.artMeshes[0];
    expect(next?.id).toBe(mutated.id);
    expect(next?.name).toBe('自定义名');
    expect(next?.zIndex).toBe(9);
    expect(next?.opacity).toBe(0.5);
    expect(next?.blendMode).toBe('add');
    expect(next?.vertices).toHaveLength(6 * 2);
    expect(next?.keyforms?.[0]?.values).toEqual({ breath: 0 });
    expect(next?.keyforms?.[0]?.vertices).toEqual(next?.vertices);
    expect(next?.keyforms?.[1]?.vertices).toEqual(next?.vertices);
    expect(result.project.meta.layers.layerD?.autoMesh).toEqual({ margin: 0, cols: 2, rows: 1 });
    expect(result.warnings).toEqual([]);
  });

  it('duplicateArtMesh 生成唯一 id 并置顶，deleteArtMesh 移除网格', () => {
    const project = makeProject([rectMesh('body_mesh', 'layerA', 3)]);
    const first = duplicateArtMesh(project as never, 'body_mesh');
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.mesh?.id).toBe('body_mesh_copy');
    expect(first.mesh?.zIndex).toBe(4);
    expect(first.mesh?.name).toContain('副本');
    expect(first.project.document.artMeshes).toHaveLength(2);
    // 深拷贝：修改副本不影响原网格
    expect(first.project.document.artMeshes[0]?.vertices).not.toBe(first.mesh?.vertices);

    const second = duplicateArtMesh(first.project, 'body_mesh_copy');
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.mesh?.id).toBe('body_mesh_copy_copy');
    expect(second.mesh?.zIndex).toBe(5);

    const deleted = deleteArtMesh(second.project, 'body_mesh');
    expect(deleted.ok).toBe(true);
    if (!deleted.ok) return;
    expect(deleted.project.document.artMeshes.map((mesh) => mesh.id)).toEqual([
      'body_mesh_copy',
      'body_mesh_copy_copy',
    ]);
    expect(deleteArtMesh(project as never, 'missing').ok).toBe(false);
    expect(duplicateArtMesh(project as never, 'missing').ok).toBe(false);
  });

  it('工具函数：唯一 ID、锁定网格、顶点包围盒', () => {
    expect(sanitizeModelId('1 角色@mesh')).toBe('mesh');
    expect(sanitizeModelId('hair_mesh-2')).toBe('hair_mesh-2');
    expect(createUniqueModelId('mesh', new Set(['mesh', 'mesh_2']))).toBe('mesh_3');
    expect(createUniqueModelId('mesh', new Set())).toBe('mesh');

    const project = makeProject([
      rectMesh('a', 'layerA', 5),
      rectMesh('b', 'layerB', 10),
    ]);
    expect(getLockedMeshIds(project as never)).toEqual(['a']);
    expect(meshVertexBounds([-10, 10, 10, 10, 10, -10, -10, -10])).toEqual({
      x: -10,
      y: -10,
      w: 20,
      h: 20,
    });
    expect(meshVertexBounds([])).toBeNull();
  });
});
