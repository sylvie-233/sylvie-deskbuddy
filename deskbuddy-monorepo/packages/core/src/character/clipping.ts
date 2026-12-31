/**
 * 遮挡蒙版几何裁剪（E-25，formatVersion 1.1+）：
 * - 用遮罩 ArtMesh 的三角形区域（可凹凸、可由多个三角形组成）裁剪被遮罩 ArtMesh 的每个三角形；
 * - 纯几何计算，输入为已求值姿态的模型坐标顶点（x/y 交替，y 向上）与 UV；
 * - 与渲染后端无关：编辑器 WebGL 预览与 Phaser Mesh2D 运行时共用同一实现，保证跨端输出一致；
 * - 遮罩区域 = 遮罩网格所有三角形的并集；边界按 UV 线性插值，裁出的顶点自动携带插值后的 UV。
 */

export interface MeshClipSource {
  /** 模型坐标顶点（x/y 交替） */
  vertices: ArrayLike<number>;
  /** 与 vertices 等长的 UV（u/v 交替，左上原点、v 向下） */
  uv: ArrayLike<number>;
  /** 三角形索引（每 3 个为顶点下标） */
  indices: ArrayLike<number>;
}

export interface ClippedMeshGeometry {
  /** 裁剪后的模型坐标顶点（x/y 交替） */
  vertices: number[];
  /** 与 vertices 等长的 UV */
  uv: number[];
  /** 裁剪后的三角形索引（每 3 个为顶点下标） */
  indices: number[];
  /** 原始三角形与遮罩三角形相交求交次数（调试/测试用） */
  clippedTriangleCount: number;
}

const EPSILON = 1e-9;

interface ClipVertex {
  x: number;
  y: number;
  u: number;
  v: number;
}

interface MaskTriangle {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  cx: number;
  cy: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function readPoint(values: ArrayLike<number>, index: number): { x: number; y: number } | null {
  const x = values[index * 2];
  const y = values[index * 2 + 1];
  if (typeof x !== 'number' || typeof y !== 'number') return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

function readUv(values: ArrayLike<number>, index: number): { u: number; v: number } {
  const u = values[index * 2];
  const v = values[index * 2 + 1];
  return {
    u: typeof u === 'number' && Number.isFinite(u) ? u : 0,
    v: typeof v === 'number' && Number.isFinite(v) ? v : 0,
  };
}

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function triangleArea2(a: ClipVertex, b: ClipVertex, c: ClipVertex): number {
  return cross(b.x - a.x, b.y - a.y, c.x - a.x, c.y - a.y);
}

function collectMaskTriangles(mask: MeshClipSource): MaskTriangle[] {
  const result: MaskTriangle[] = [];
  const count = Math.floor(mask.indices.length / 3);
  for (let t = 0; t < count; t += 1) {
    const ia = mask.indices[t * 3];
    const ib = mask.indices[t * 3 + 1];
    const ic = mask.indices[t * 3 + 2];
    if (typeof ia !== 'number' || typeof ib !== 'number' || typeof ic !== 'number') continue;
    const a = readPoint(mask.vertices, ia);
    const b = readPoint(mask.vertices, ib);
    const c = readPoint(mask.vertices, ic);
    if (!a || !b || !c) continue;
    // 统一为逆时针方向（叉积 > 0），使每条边的内侧为 cross >= 0
    let p1 = b;
    let p2 = c;
    if (cross(b.x - a.x, b.y - a.y, c.x - a.x, c.y - a.y) < 0) {
      p1 = c;
      p2 = b;
    }
    if (Math.abs(cross(p1.x - a.x, p1.y - a.y, p2.x - a.x, p2.y - a.y)) <= EPSILON) continue;
    result.push({
      ax: a.x,
      ay: a.y,
      bx: p1.x,
      by: p1.y,
      cx: p2.x,
      cy: p2.y,
      minX: Math.min(a.x, p1.x, p2.x),
      maxX: Math.max(a.x, p1.x, p2.x),
      minY: Math.min(a.y, p1.y, p2.y),
      maxY: Math.max(a.y, p1.y, p2.y),
    });
  }
  return result;
}

function clipPolygonByEdge(
  polygon: readonly ClipVertex[],
  px: number,
  py: number,
  qx: number,
  qy: number,
): ClipVertex[] {
  if (polygon.length === 0) return [];
  const ex = qx - px;
  const ey = qy - py;
  const side = (point: ClipVertex): number => cross(ex, ey, point.x - px, point.y - py);
  const result: ClipVertex[] = [];
  for (let index = 0; index < polygon.length; index += 1) {
    const current = polygon[index];
    const next = polygon[(index + 1) % polygon.length];
    if (!current || !next) continue;
    const currentSide = side(current);
    const nextSide = side(next);
    const currentInside = currentSide >= -EPSILON;
    const nextInside = nextSide >= -EPSILON;
    if (currentInside) result.push(current);
    if (currentInside !== nextInside) {
      const denominator = currentSide - nextSide;
      if (Math.abs(denominator) <= EPSILON) continue;
      const t = currentSide / denominator;
      const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
      result.push({
        x: current.x + (next.x - current.x) * clamped,
        y: current.y + (next.y - current.y) * clamped,
        u: current.u + (next.u - current.u) * clamped,
        v: current.v + (next.v - current.v) * clamped,
      });
    }
  }
  return result;
}

/** 用单个凸裁剪三角形裁剪一个带 UV 的三角形，返回凸多边形（最多 6 顶点） */
function clipTriangleByTriangle(subject: readonly ClipVertex[], mask: MaskTriangle): ClipVertex[] {
  let polygon = subject as ClipVertex[];
  polygon = clipPolygonByEdge(polygon, mask.ax, mask.ay, mask.bx, mask.by);
  if (polygon.length === 0) return [];
  polygon = clipPolygonByEdge(polygon, mask.bx, mask.by, mask.cx, mask.cy);
  if (polygon.length === 0) return [];
  polygon = clipPolygonByEdge(polygon, mask.cx, mask.cy, mask.ax, mask.ay);
  return polygon;
}

function isDegeneratePolygon(polygon: readonly ClipVertex[]): boolean {
  for (let i = 1; i + 1 < polygon.length; i += 1) {
    const a = polygon[0];
    const b = polygon[i];
    const c = polygon[i + 1];
    if (a && b && c && Math.abs(triangleArea2(a, b, c)) > EPSILON) return false;
  }
  return true;
}

/**
 * 用遮罩网格几何裁剪主体网格：返回仅包含遮罩区域内部分的三角网格（模型坐标 + 插值 UV）。
 * 遮罩为空、主体无有效三角形或完全不相交时返回空几何（不绘制主体）。
 * 不修改输入数组；结果完全确定，可安全用于每帧实时裁剪。
 */
export function clipMeshByMask(subject: MeshClipSource, mask: MeshClipSource): ClippedMeshGeometry {
  const maskTriangles = collectMaskTriangles(mask);
  const empty: ClippedMeshGeometry = {
    vertices: [],
    uv: [],
    indices: [],
    clippedTriangleCount: 0,
  };
  if (maskTriangles.length === 0) return empty;

  const vertices: number[] = [];
  const uv: number[] = [];
  const indices: number[] = [];
  let clippedTriangleCount = 0;

  const subjectCount = Math.floor(subject.indices.length / 3);
  for (let t = 0; t < subjectCount; t += 1) {
    const ia = subject.indices[t * 3];
    const ib = subject.indices[t * 3 + 1];
    const ic = subject.indices[t * 3 + 2];
    if (typeof ia !== 'number' || typeof ib !== 'number' || typeof ic !== 'number') continue;
    const pa = readPoint(subject.vertices, ia);
    const pb = readPoint(subject.vertices, ib);
    const pc = readPoint(subject.vertices, ic);
    if (!pa || !pb || !pc) continue;
    const uva = readUv(subject.uv, ia);
    const uvb = readUv(subject.uv, ib);
    const uvc = readUv(subject.uv, ic);
    const triangle: ClipVertex[] = [
      { x: pa.x, y: pa.y, u: uva.u, v: uva.v },
      { x: pb.x, y: pb.y, u: uvb.u, v: uvb.v },
      { x: pc.x, y: pc.y, u: uvc.u, v: uvc.v },
    ];
    if (Math.abs(triangleArea2(triangle[0]!, triangle[1]!, triangle[2]!)) <= EPSILON) continue;
    const subjectMinX = Math.min(pa.x, pb.x, pc.x);
    const subjectMaxX = Math.max(pa.x, pb.x, pc.x);
    const subjectMinY = Math.min(pa.y, pb.y, pc.y);
    const subjectMaxY = Math.max(pa.y, pb.y, pc.y);

    for (const maskTriangle of maskTriangles) {
      if (
        subjectMaxX < maskTriangle.minX - EPSILON ||
        subjectMinX > maskTriangle.maxX + EPSILON ||
        subjectMaxY < maskTriangle.minY - EPSILON ||
        subjectMinY > maskTriangle.maxY + EPSILON
      ) {
        continue;
      }
      const polygon = clipTriangleByTriangle(triangle, maskTriangle);
      if (polygon.length < 3 || isDegeneratePolygon(polygon)) continue;
      clippedTriangleCount += 1;
      const baseIndex = vertices.length / 2;
      for (const point of polygon) {
        vertices.push(point.x, point.y);
        uv.push(point.u, point.v);
      }
      for (let i = 1; i + 1 < polygon.length; i += 1) {
        const a = polygon[0];
        const b = polygon[i];
        const c = polygon[i + 1];
        if (!a || !b || !c) continue;
        if (Math.abs(triangleArea2(a, b, c)) <= EPSILON) continue;
        indices.push(baseIndex, baseIndex + i, baseIndex + i + 1);
      }
    }
  }

  return { vertices, uv, indices, clippedTriangleCount };
}
