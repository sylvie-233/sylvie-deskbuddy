/**
 * 预览渲染几何构建（纯函数）：把模型设计坐标/UV 转成 WebGL 裁剪空间顶点。
 * 与 core 姿态求值解耦，便于单测与跨端坐标口径校验。
 */
import { modelToScreen, type CharacterViewTransform } from './previewRuntime';

const CLIP_EPSILON = 1e-9;

/** 将模型点转换为裁剪空间坐标（x 向右、y 向下画布坐标 → NDC y 向上） */
export function modelToClip(
  transform: CharacterViewTransform,
  x: number,
  y: number,
): { x: number; y: number } {
  const screen = modelToScreen(transform, x, y);
  const width = Math.max(CLIP_EPSILON, transform.width);
  const height = Math.max(CLIP_EPSILON, transform.height);
  return {
    x: (screen.x / width) * 2 - 1,
    y: 1 - (screen.y / height) * 2,
  };
}

/**
 * 纹理三角形交错顶点：[clipX, clipY, u, v, ...]。
 * 顶点顺序与 poseVertices 一致；uv 采用画布约定（左上 0,0，v 向下）。
 */
export function buildTexturedVertices(
  uv: readonly number[],
  poseVertices: ArrayLike<number>,
  transform: CharacterViewTransform,
): Float32Array {
  const vertexCount = Math.floor(Math.min(uv.length, poseVertices.length) / 2);
  const out = new Float32Array(vertexCount * 4);
  for (let index = 0; index < vertexCount; index += 1) {
    const x = poseVertices[index * 2] ?? 0;
    const y = poseVertices[index * 2 + 1] ?? 0;
    const clip = modelToClip(transform, x, y);
    out[index * 4] = clip.x;
    out[index * 4 + 1] = clip.y;
    out[index * 4 + 2] = uv[index * 2] ?? 0;
    out[index * 4 + 3] = uv[index * 2 + 1] ?? 0;
  }
  return out;
}

/** 由三角形索引生成去重后的线框线段端点：[clipX, clipY, clipX, clipY, ...] */
export function buildWireframeSegments(
  poseVertices: ArrayLike<number>,
  indices: readonly number[],
  transform: CharacterViewTransform,
): Float32Array {
  const vertexCount = Math.floor(poseVertices.length / 2);
  const seen = new Set<string>();
  const segments: number[] = [];
  const pushSegment = (a: number, b: number): void => {
    if (a === b || a < 0 || b < 0 || a >= vertexCount || b >= vertexCount) return;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seen.has(key)) return;
    seen.add(key);
    const pa = modelToClip(transform, poseVertices[a * 2] ?? 0, poseVertices[a * 2 + 1] ?? 0);
    const pb = modelToClip(transform, poseVertices[b * 2] ?? 0, poseVertices[b * 2 + 1] ?? 0);
    segments.push(pa.x, pa.y, pb.x, pb.y);
  };
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i] ?? 0;
    const b = indices[i + 1] ?? 0;
    const c = indices[i + 2] ?? 0;
    pushSegment(a, b);
    pushSegment(b, c);
    pushSegment(c, a);
  }
  return Float32Array.from(segments);
}

/** 点位置数组：[clipX, clipY, ...]；indices 省略时输出全部顶点 */
export function buildPointPositions(
  poseVertices: ArrayLike<number>,
  transform: CharacterViewTransform,
  indices?: readonly number[],
): Float32Array {
  const vertexCount = Math.floor(poseVertices.length / 2);
  const source: readonly number[] =
    indices && indices.length > 0
      ? indices
      : Array.from({ length: vertexCount }, (_item, index) => index);
  const out = new Float32Array(source.length * 2);
  let cursor = 0;
  for (const vertexIndex of source) {
    if (!Number.isInteger(vertexIndex) || vertexIndex < 0 || vertexIndex >= vertexCount) continue;
    const point = modelToClip(
      transform,
      poseVertices[vertexIndex * 2] ?? 0,
      poseVertices[vertexIndex * 2 + 1] ?? 0,
    );
    out[cursor] = point.x;
    out[cursor + 1] = point.y;
    cursor += 2;
  }
  return out.subarray(0, cursor);
}

/** 变形器控制网格线段：按 row-major 控制点数组（x/y 交替）连接相邻行列 */
export function buildControlGridSegments(
  points: ArrayLike<number>,
  cols: number,
  rows: number,
  transform: CharacterViewTransform,
): Float32Array {
  const segments: number[] = [];
  const pointClip = (row: number, col: number): { x: number; y: number } | null => {
    if (row < 0 || col < 0 || row >= rows || col >= cols) return null;
    const index = (row * cols + col) * 2;
    if (index + 1 >= points.length) return null;
    return modelToClip(transform, points[index] ?? 0, points[index + 1] ?? 0);
  };
  const connect = (a: { x: number; y: number } | null, b: { x: number; y: number } | null): void => {
    if (!a || !b) return;
    segments.push(a.x, a.y, b.x, b.y);
  };
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const current = pointClip(row, col);
      if (col + 1 < cols) connect(current, pointClip(row, col + 1));
      if (row + 1 < rows) connect(current, pointClip(row + 1, col));
    }
  }
  return Float32Array.from(segments);
}

/** 模型坐标矩形 → 裁剪空间线段（r 选择框/创建变形器预览） */
export function buildRectSegments(
  rect: { x: number; y: number; width: number; height: number },
  transform: CharacterViewTransform,
): Float32Array {
  const x0 = rect.x;
  const y0 = rect.y;
  const x1 = rect.x + rect.width;
  const y1 = rect.y + rect.height;
  const corners = [
    modelToClip(transform, x0, y0),
    modelToClip(transform, x1, y0),
    modelToClip(transform, x1, y1),
    modelToClip(transform, x0, y1),
  ];
  const segments: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    if (!a || !b) continue;
    segments.push(a.x, a.y, b.x, b.y);
  }
  return Float32Array.from(segments);
}
