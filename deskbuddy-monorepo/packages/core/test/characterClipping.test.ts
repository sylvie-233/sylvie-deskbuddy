import { describe, expect, it } from 'vitest';
import { clipMeshByMask } from '../src';

interface RectSpec {
  x: number;
  y: number;
  width: number;
  height: number;
}

function rectMesh(rect: RectSpec): {
  vertices: number[];
  uv: number[];
  indices: number[];
} {
  const { x, y, width, height } = rect;
  return {
    vertices: [x, y, x + width, y, x + width, y + height, x, y + height],
    uv: [0, 0, 1, 0, 1, 1, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
  };
}

/** 遮罩网格（UV 无意义，仅为满足接口） */
function maskRect(rect: RectSpec): { vertices: number[]; uv: number[]; indices: number[] } {
  return rectMesh(rect);
}

function subjectSquare(uvMap: (x: number, y: number) => [number, number]) {
  const corners: Array<[number, number]> = [
    [0, 0],
    [20, 0],
    [20, 20],
    [0, 20],
  ];
  const vertices: number[] = [];
  const uv: number[] = [];
  for (const [x, y] of corners) {
    vertices.push(x, y);
    const [u, v] = uvMap(x, y);
    uv.push(u, v);
  }
  return { vertices, uv, indices: [0, 1, 2, 0, 2, 3] };
}

function polygonArea(vertices: readonly number[], indices: readonly number[]): number {
  let area2 = 0;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const ia = (indices[i] ?? 0) * 2;
    const ib = (indices[i + 1] ?? 0) * 2;
    const ic = (indices[i + 2] ?? 0) * 2;
    const ax = vertices[ia] ?? 0;
    const ay = vertices[ia + 1] ?? 0;
    const bx = vertices[ib] ?? 0;
    const by = vertices[ib + 1] ?? 0;
    const cx = vertices[ic] ?? 0;
    const cy = vertices[ic + 1] ?? 0;
    area2 += (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  }
  return Math.abs(area2) / 2;
}

describe('遮挡蒙版几何裁剪（E-25）', () => {
  it('半区遮罩裁剪主体并保留线性插值 UV', () => {
    const subject = subjectSquare((x, y) => [x / 20, y / 20]);
    const clipped = clipMeshByMask(subject, maskRect({ x: -5, y: -5, width: 15, height: 30 }));
    expect(clipped.clippedTriangleCount).toBeGreaterThan(0);
    expect(clipped.indices.length).toBeGreaterThanOrEqual(3);
    expect(clipped.indices.length % 3).toBe(0);
    expect(clipped.vertices.length).toBe(clipped.uv.length);
    expect(clipped.vertices.length / 2).toBe(clipped.uv.length / 2);
    expect(polygonArea(clipped.vertices, clipped.indices)).toBeCloseTo(200, 6);
    for (let i = 0; i < clipped.vertices.length; i += 2) {
      const x = clipped.vertices[i] ?? Number.NaN;
      const y = clipped.vertices[i + 1] ?? Number.NaN;
      const u = clipped.uv[i] ?? Number.NaN;
      const v = clipped.uv[i + 1] ?? Number.NaN;
      expect(x).toBeGreaterThanOrEqual(-1e-6);
      expect(x).toBeLessThanOrEqual(10 + 1e-6);
      expect(y).toBeGreaterThanOrEqual(-1e-6);
      expect(y).toBeLessThanOrEqual(20 + 1e-6);
      expect(u).toBeCloseTo(x / 20, 6);
      expect(v).toBeCloseTo(y / 20, 6);
      // 索引必须合法
    }
    for (const index of clipped.indices) {
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(clipped.vertices.length / 2);
    }
  });

  it('凹凸遮罩（L 形两块三角形）裁剪面积正确且顶点均在遮罩内', () => {
    const subject = rectMesh({ x: 0, y: 0, width: 20, height: 20 });
    const maskA = maskRect({ x: 0, y: 0, width: 10, height: 20 });
    const maskB = maskRect({ x: 10, y: 0, width: 10, height: 10 });
    const mask = {
      vertices: [...maskA.vertices, ...maskB.vertices],
      uv: [...maskA.uv, ...maskB.uv],
      indices: [
        0, 1, 2, 0, 2, 3,
        4, 5, 6, 4, 6, 7,
      ],
    };
    const clipped = clipMeshByMask(subject, mask);
    expect(polygonArea(clipped.vertices, clipped.indices)).toBeCloseTo(300, 6);
    for (let i = 0; i < clipped.vertices.length; i += 2) {
      const x = clipped.vertices[i] ?? Number.NaN;
      const y = clipped.vertices[i + 1] ?? Number.NaN;
      expect(x <= 10 + 1e-6 || y <= 10 + 1e-6).toBe(true);
    }
  });

  it('遮罩与主体不相交、遮罩为空或索引非法时返回空几何', () => {
    const subject = rectMesh({ x: 0, y: 0, width: 20, height: 20 });
    const disjoint = clipMeshByMask(subject, maskRect({ x: 100, y: 100, width: 10, height: 10 }));
    expect(disjoint.vertices).toEqual([]);
    expect(disjoint.indices).toEqual([]);
    expect(disjoint.clippedTriangleCount).toBe(0);

    const emptyMask = clipMeshByMask(subject, { vertices: [], uv: [], indices: [] });
    expect(emptyMask.indices).toEqual([]);

    const invalidMask = clipMeshByMask(subject, {
      vertices: [0, 0, 1, 0, 0, 1],
      uv: [0, 0, 0, 0, 0, 0],
      indices: [0, 1, 9],
    });
    expect(invalidMask.indices).toEqual([]);

    const invalidSubject = clipMeshByMask(
      { vertices: [0, 0, 1, 0, 0, 1], uv: [0, 0, 1, 0, 0, 1], indices: [0, 5, 6] },
      maskRect({ x: -10, y: -10, width: 20, height: 20 }),
    );
    expect(invalidSubject.indices).toEqual([]);
  });

  it('非有限坐标与退化三角形被安全跳过', () => {
    const subject = {
      vertices: [0, 0, 10, 0, Number.NaN, 10, 0, 0, 10, 0, 0, 10],
      uv: [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 0],
      indices: [0, 1, 2, 3, 4, 5],
    };
    const clipped = clipMeshByMask(subject, maskRect({ x: -10, y: -10, width: 30, height: 30 }));
    expect(clipped.vertices.every((value) => Number.isFinite(value))).toBe(true);
    expect(clipped.uv.every((value) => Number.isFinite(value))).toBe(true);
    expect(clipped.indices.length).toBeGreaterThanOrEqual(3);
  });
});
