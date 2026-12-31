/**
 * 角色模型 ArtMesh 与图层纯逻辑操作：
 * alpha 边界、自动网格生成、拓扑校验、顶点增删/移动、图层顺序与重命名、ArtMesh 复制/删除/重置。
 * 不依赖 DOM / Canvas，可被 Node 单测与浏览器模块共同复用。
 */
import type {
  CharacterArtMesh,
  CharacterArtMeshKeyform,
  CharacterBlendMode,
  CharacterCanvas,
  CharacterImageAsset,
  CharacterLayerGroup,
  CharacterModelDocument,
} from '@deskbuddy/types';
import { CHARACTER_ID_PATTERN, CHARACTER_MODEL_FORMAT_VERSION, CHARACTER_MODEL_LIMITS } from '@deskbuddy/core';
import type { PixelDataLike, Rect } from '../imageOps';
import {
  cloneCharacterModelProject,
  imageFileForDataUrl,
  sanitizeImageName,
  uniqueImageName,
  type AutoMeshSettings,
  type CharacterLayerMeta,
  type CharacterModelProject,
} from './projectModel';

export type { AutoMeshSettings };

export const DEFAULT_AUTO_MESH_SETTINGS = {
  threshold: 1,
  margin: 2,
  /** 自动估算时的目标单元格边长（像素） */
  cellSize: 64,
  /** 自动估算时的最大行列单元格数 */
  autoMaxCells: 8,
} as const;

/** 像素坐标矩形（左上原点，x/y 为整数，width/height 为正整数） */
export interface PixelBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 模型坐标矩形（x 向右、y 向上；x/y 为左下角） */
export interface ModelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AutoMeshResult {
  mesh: CharacterArtMesh;
  /** 实际使用的像素边界（含外扩；全透明回退整图） */
  bounds: PixelBounds;
  /** 像素边界映射到模型坐标后的矩形 */
  modelRect: ModelRect;
  cols: number;
  rows: number;
  /** 图片全透明时回退为整图 */
  usedFallback: boolean;
  warnings: string[];
}

export interface AutoMeshBuildInput {
  id: string;
  name?: string;
  imageName: string;
  imageWidth: number;
  imageHeight: number;
  pixels: PixelDataLike;
  canvas: CharacterCanvas;
  zIndex?: number;
  opacity?: number;
  blendMode?: CharacterBlendMode;
  parent?: string | null;
  settings?: AutoMeshSettings;
  /** 未提供时按画布等比最大化居中放置 */
  placement?: ModelRect;
}

export interface MeshTopologyIssue {
  severity: 'error' | 'warn';
  code: string;
  message: string;
}

export type MeshOpResult =
  | { ok: true; project: CharacterModelProject; mesh?: CharacterArtMesh; warnings?: string[]; usedFallback?: boolean }
  | { ok: false; error: string };

export interface LayerImportInput {
  /** 建议名称（文件名或已有标识符）；自动清洗并去重 */
  name: string;
  dataUrl: string;
  width: number;
  height: number;
  pixels: PixelDataLike;
  settings?: AutoMeshSettings;
}

const EPSILON = 1e-6;

function clampNumber(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function cloneMesh(mesh: CharacterArtMesh): CharacterArtMesh {
  return JSON.parse(JSON.stringify(mesh)) as CharacterArtMesh;
}

/** 清洗模型内部 id 片段：保留字母数字与 _-，首字符保持字母 */
export function sanitizeModelId(raw: string, fallback = 'item'): string {
  const base = String(raw ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^[^A-Za-z]+/, '');
  const trimmed = base.slice(0, 32);
  if (trimmed.length > 0 && CHARACTER_ID_PATTERN.test(trimmed)) return trimmed;
  const fallbackClean = fallback.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^[^A-Za-z]+/, '');
  const usable = fallbackClean.slice(0, 32);
  return usable.length > 0 && CHARACTER_ID_PATTERN.test(usable) ? usable : 'item';
}

/** 在已有 id 集合中生成唯一合法 id（冲突时追加 _2、_3…） */
export function createUniqueModelId(
  desired: string,
  existing: Iterable<string>,
  fallback = 'item',
): string {
  const used = existing instanceof Set ? existing : new Set(existing);
  const base = sanitizeModelId(desired, fallback);
  if (!used.has(base)) return base;
  let index = 2;
  for (;;) {
    const suffix = `_${index}`;
    const prefix = base.slice(0, Math.max(1, 32 - suffix.length));
    const candidate = `${prefix}${suffix}`;
    if (!used.has(candidate)) return candidate;
    index += 1;
  }
}

/** 计算非透明像素紧致边界；alpha 严格大于阈值才计入。全透明返回 null */
export function extractAlphaBounds(
  image: PixelDataLike,
  options: { threshold?: number } = {},
): PixelBounds | null {
  const width = Math.max(0, Math.floor(image.width));
  const height = Math.max(0, Math.floor(image.height));
  if (width === 0 || height === 0) return null;
  const data = image.data;
  if (data.length < width * height * 4) return null;
  const threshold = clampNumber(
    isFiniteNumber(options.threshold) ? options.threshold : DEFAULT_AUTO_MESH_SETTINGS.threshold,
    0,
    254,
  );
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const alpha = data[(y * width + x) * 4 + 3] ?? 0;
      if (alpha > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** 向外扩展像素边界（含半透明边缘），并夹紧在图片范围内 */
export function expandPixelBounds(
  bounds: PixelBounds,
  margin: number,
  imageWidth: number,
  imageHeight: number,
): PixelBounds {
  const safeMargin = Math.max(0, Math.round(isFiniteNumber(margin) ? margin : 0));
  const maxW = Math.max(1, Math.floor(imageWidth));
  const maxH = Math.max(1, Math.floor(imageHeight));
  const x0 = clampNumber(Math.floor(bounds.x) - safeMargin, 0, maxW - 1);
  const y0 = clampNumber(Math.floor(bounds.y) - safeMargin, 0, maxH - 1);
  const x1 = clampNumber(Math.ceil(bounds.x + bounds.width) + safeMargin, x0 + 1, maxW);
  const y1 = clampNumber(Math.ceil(bounds.y + bounds.height) + safeMargin, y0 + 1, maxH);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** 默认放置：图片按画布等比最大化并居中（不超出画布） */
export function computeDefaultPlacement(
  canvas: CharacterCanvas,
  imageWidth: number,
  imageHeight: number,
): ModelRect {
  const safeW = Math.max(1, imageWidth);
  const safeH = Math.max(1, imageHeight);
  const scale = Math.min(canvas.width / safeW, canvas.height / safeH);
  const width = safeW * scale;
  const height = safeH * scale;
  const centerX = canvas.width / 2 - canvas.originX;
  const centerY = canvas.originY - canvas.height / 2;
  return { x: centerX - width / 2, y: centerY - height / 2, width, height };
}

/** 像素边界（左上原点）→ 模型坐标矩形（y 向上） */
export function pixelBoundsToModelRect(
  bounds: PixelBounds,
  imageWidth: number,
  imageHeight: number,
  placement: ModelRect,
): ModelRect {
  const safeW = Math.max(1, imageWidth);
  const safeH = Math.max(1, imageHeight);
  const x0 = placement.x + (bounds.x / safeW) * placement.width;
  const x1 = placement.x + ((bounds.x + bounds.width) / safeW) * placement.width;
  const top = placement.y + ((safeH - bounds.y) / safeH) * placement.height;
  const bottom = placement.y + ((safeH - (bounds.y + bounds.height)) / safeH) * placement.height;
  return { x: x0, y: bottom, width: x1 - x0, height: top - bottom };
}

/** 自动估算网格单元格数：按像素尺寸约每 64px 一格，夹紧 1..8 */
export function deriveAutoGridCells(
  bounds: PixelBounds,
  options: AutoMeshSettings = {},
): { cols: number; rows: number } {
  const maxAuto = DEFAULT_AUTO_MESH_SETTINGS.autoMaxCells;
  const cellSize = DEFAULT_AUTO_MESH_SETTINGS.cellSize;
  const autoCols = clampNumber(Math.round(bounds.width / cellSize), 1, maxAuto);
  const autoRows = clampNumber(Math.round(bounds.height / cellSize), 1, maxAuto);
  const cols = isInteger(options.cols) && options.cols > 0 ? options.cols : autoCols;
  const rows = isInteger(options.rows) && options.rows > 0 ? options.rows : autoRows;
  return { cols, rows };
}

export function autoGridVertexCount(cols: number, rows: number): number {
  return (Math.max(1, cols) + 1) * (Math.max(1, rows) + 1);
}

/** 生成规则网格 ArtMesh（顶点按行主序，自上而下、自左向右；三角形绕序与示例模型一致） */
export function generateAutoMesh(input: AutoMeshBuildInput): AutoMeshResult {
  const { imageWidth, imageHeight, pixels, canvas } = input;
  const safeW = Math.max(1, Math.floor(imageWidth));
  const safeH = Math.max(1, Math.floor(imageHeight));
  if (!input.imageName || !CHARACTER_ID_PATTERN.test(input.imageName)) {
    throw new Error('图片名称不合法');
  }
  const settings = input.settings ?? {};
  const threshold = isFiniteNumber(settings.threshold) ? settings.threshold : DEFAULT_AUTO_MESH_SETTINGS.threshold;
  const margin = isFiniteNumber(settings.margin) ? settings.margin : DEFAULT_AUTO_MESH_SETTINGS.margin;
  const rawBounds = extractAlphaBounds(
    { width: pixels.width, height: pixels.height, data: pixels.data },
    { threshold },
  );
  const usedFallback = rawBounds === null;
  const contentBounds: PixelBounds = rawBounds ?? { x: 0, y: 0, width: safeW, height: safeH };
  const bounds = usedFallback
    ? contentBounds
    : expandPixelBounds(contentBounds, margin, safeW, safeH);
  const { cols, rows } = deriveAutoGridCells(contentBounds, settings);
  if (cols < 1 || rows < 1) throw new Error('网格行/列数必须大于 0');
  const vertexCount = autoGridVertexCount(cols, rows);
  if (vertexCount > CHARACTER_MODEL_LIMITS.maxVerticesPerMesh) {
    throw new Error(
      `网格顶点数 ${vertexCount} 超过单网格上限 ${CHARACTER_MODEL_LIMITS.maxVerticesPerMesh}，请减少行/列数`,
    );
  }
  if (cols > 64 || rows > 64) throw new Error('网格行/列数过大');

  const placement = input.placement ?? computeDefaultPlacement(canvas, safeW, safeH);
  const modelRect = pixelBoundsToModelRect(bounds, safeW, safeH, placement);
  const u0 = bounds.x / safeW;
  const u1 = (bounds.x + bounds.width) / safeW;
  const v0 = bounds.y / safeH;
  const v1 = (bounds.y + bounds.height) / safeH;

  const vertices: number[] = [];
  const uv: number[] = [];
  for (let row = 0; row <= rows; row += 1) {
    const fy = row / rows;
    const y = modelRect.y + (1 - fy) * modelRect.height;
    const v = v0 + fy * (v1 - v0);
    for (let col = 0; col <= cols; col += 1) {
      const fx = col / cols;
      vertices.push(modelRect.x + fx * modelRect.width, y);
      uv.push(u0 + fx * (u1 - u0), v);
    }
  }

  const indices: number[] = [];
  const stride = cols + 1;
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const tl = row * stride + col;
      const tr = tl + 1;
      const bl = tl + stride;
      const br = bl + 1;
      indices.push(tl, tr, br, tl, br, bl);
    }
  }

  const warnings: string[] = [];
  if (usedFallback) warnings.push('图片完全透明，已使用整张图片范围生成网格');
  if (vertexCount > CHARACTER_MODEL_LIMITS.maxVerticesPerMesh) {
    warnings.push(`网格顶点数 ${vertexCount} 超过上限`);
  }

  const mesh: CharacterArtMesh = {
    id: input.id,
    ...(input.name ? { name: input.name } : {}),
    image: input.imageName,
    zIndex: input.zIndex ?? 0,
    opacity: input.opacity ?? 1,
    blendMode: input.blendMode ?? 'normal',
    parent: input.parent ?? null,
    vertices,
    uv,
    indices,
  };
  return { mesh, bounds, modelRect, cols, rows, usedFallback, warnings };
}

/** 拓扑与顶点合法性校验（不依赖模型文档其余部分） */
export function validateMeshTopology(
  mesh: Pick<CharacterArtMesh, 'vertices' | 'uv' | 'indices'>,
): MeshTopologyIssue[] {
  const issues: MeshTopologyIssue[] = [];
  const vertices = Array.isArray(mesh.vertices) ? mesh.vertices : [];
  const uv = Array.isArray(mesh.uv) ? mesh.uv : [];
  const indices = Array.isArray(mesh.indices) ? mesh.indices : [];
  if (vertices.length % 2 !== 0) {
    issues.push({ severity: 'error', code: 'vertices_len', message: '顶点数组长度必须为偶数（x/y 交替）' });
  }
  if (vertices.length < 6) {
    issues.push({ severity: 'error', code: 'vertices_min', message: '至少需要 3 个顶点' });
  }
  if (uv.length !== vertices.length) {
    issues.push({ severity: 'error', code: 'uv_len', message: 'UV 必须与顶点数组等长' });
  }
  for (let i = 0; i < vertices.length; i += 1) {
    if (!isFiniteNumber(vertices[i])) {
      issues.push({ severity: 'error', code: 'vertex_non_finite', message: `顶点坐标 #${i} 不是有限数字` });
      break;
    }
  }
  for (let i = 0; i < uv.length; i += 1) {
    const value = uv[i];
    if (!isFiniteNumber(value) || value < 0 || value > 1) {
      issues.push({ severity: 'error', code: 'uv_range', message: `UV #${i} 必须在 [0, 1] 内` });
      break;
    }
  }
  if (indices.length === 0 || indices.length % 3 !== 0) {
    issues.push({ severity: 'error', code: 'indices_len', message: '三角形索引数量必须为 3 的正整数倍' });
  }
  const vertexCount = Math.floor(vertices.length / 2);
  const used = new Set<number>();
  let triangleCount = 0;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i] ?? -1;
    const b = indices[i + 1] ?? -1;
    const c = indices[i + 2] ?? -1;
    triangleCount += 1;
    const triOk = [a, b, c].every((index) => isInteger(index) && index >= 0 && index < vertexCount);
    if (!triOk) {
      issues.push({
        severity: 'error',
        code: 'indices_range',
        message: `三角形 #${triangleCount} 引用了越界或非法顶点下标`,
      });
      continue;
    }
    if (a === b || b === c || a === c) {
      issues.push({
        severity: 'error',
        code: 'indices_duplicate',
        message: `三角形 #${triangleCount} 存在重复顶点`,
      });
      continue;
    }
    used.add(a);
    used.add(b);
    used.add(c);
    const area = triangleDoubleArea(vertices, a, b, c);
    if (!Number.isFinite(area) || Math.abs(area) <= 1e-7) {
      issues.push({
        severity: 'error',
        code: 'triangle_degenerate',
        message: `三角形 #${triangleCount} 面积为零（退化三角形）`,
      });
    }
  }
  if (triangleCount === 0 && indices.length === 0) {
    issues.push({ severity: 'error', code: 'triangles_empty', message: '网格没有三角形' });
  }
  if (vertexCount > CHARACTER_MODEL_LIMITS.maxVerticesPerMesh) {
    issues.push({
      severity: 'warn',
      code: 'vertices_limit',
      message: `顶点数 ${vertexCount} 超过单网格建议上限 ${CHARACTER_MODEL_LIMITS.maxVerticesPerMesh}`,
    });
  }
  if (vertexCount > 0 && used.size < vertexCount) {
    issues.push({
      severity: 'warn',
      code: 'vertices_unused',
      message: `存在 ${vertexCount - used.size} 个未被三角形引用的顶点`,
    });
  }
  return issues;
}

/** 三角形有向面积的两倍（y 向上坐标；>0 逆时针） */
export function triangleDoubleArea(
  vertices: ArrayLike<number>,
  a: number,
  b: number,
  c: number,
): number {
  const ax = vertices[a * 2] ?? 0;
  const ay = vertices[a * 2 + 1] ?? 0;
  const bx = vertices[b * 2] ?? 0;
  const by = vertices[b * 2 + 1] ?? 0;
  const cx = vertices[c * 2] ?? 0;
  const cy = vertices[c * 2 + 1] ?? 0;
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

/** 计算点在三角形内的重心坐标；不在三角形内（含边界容差）返回 null */
export function barycentricInTriangle(
  px: number,
  py: number,
  vertices: ArrayLike<number>,
  a: number,
  b: number,
  c: number,
): { a: number; b: number; c: number } | null {
  const ax = vertices[a * 2] ?? 0;
  const ay = vertices[a * 2 + 1] ?? 0;
  const bx = vertices[b * 2] ?? 0;
  const by = vertices[b * 2 + 1] ?? 0;
  const cx = vertices[c * 2] ?? 0;
  const cy = vertices[c * 2 + 1] ?? 0;
  const denom = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
  if (Math.abs(denom) <= 1e-12) return null;
  const wa = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / denom;
  const wb = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / denom;
  const wc = 1 - wa - wb;
  const tolerance = -1e-5;
  if (wa < tolerance || wb < tolerance || wc < tolerance) return null;
  return { a: wa, b: wb, c: wc };
}

/**
 * 判断关键形是否为默认关键形：所有绑定参数取值都与参数默认值一致；
 * 未提供默认值的参数退化为取该轴最小值（常见默认值）。
 */
export function findDefaultKeyformIndex(
  mesh: Pick<CharacterArtMesh, 'bindings' | 'keyforms'>,
  parameterDefaults?: Record<string, number>,
): number {
  const keyforms = mesh.keyforms ?? [];
  const bindings = mesh.bindings ?? [];
  if (keyforms.length === 0 || bindings.length === 0) return -1;
  for (let index = 0; index < keyforms.length; index += 1) {
    const values = keyforms[index]?.values ?? {};
    let matches = true;
    for (const binding of bindings) {
      const expected = isFiniteNumber(parameterDefaults?.[binding.parameter])
        ? (parameterDefaults?.[binding.parameter] as number)
        : binding.keys[0];
      const actual = values[binding.parameter];
      if (!isFiniteNumber(actual) || !isFiniteNumber(expected) || Math.abs(actual - expected) > 1e-4) {
        matches = false;
        break;
      }
    }
    if (matches) return index;
  }
  return -1;
}

export interface MoveVerticesOptions {
  /** 指定则只编辑该关键形（E3 关键形编辑模式） */
  keyformIndex?: number;
  /** 参数默认值映射；缺省时静态编辑也会同步默认关键形（按各轴最小值匹配） */
  parameterDefaults?: Record<string, number>;
}

/** 更新网格顶点位置（绝对坐标）。静态编辑时同步默认关键形，保证绑定网格在默认参数下可见 */
export function moveMeshVertices(
  mesh: CharacterArtMesh,
  updates: readonly { index: number; x: number; y: number }[],
  options: MoveVerticesOptions = {},
): CharacterArtMesh {
  const next = cloneMesh(mesh);
  const vertexCount = Math.floor(next.vertices.length / 2);
  const valid = updates.filter(
    (update) =>
      isInteger(update.index) &&
      update.index >= 0 &&
      update.index < vertexCount &&
      isFiniteNumber(update.x) &&
      isFiniteNumber(update.y),
  );
  if (valid.length === 0) return next;

  const applyTo = (target: number[]): void => {
    if (target.length < vertexCount * 2) return;
    for (const update of valid) {
      target[update.index * 2] = update.x;
      target[update.index * 2 + 1] = update.y;
    }
  };

  if (isInteger(options.keyformIndex) && options.keyformIndex >= 0) {
    const keyform = next.keyforms?.[options.keyformIndex];
    if (keyform) {
      applyTo(keyform.vertices);
      return next;
    }
  }

  applyTo(next.vertices);
  if (next.keyforms && next.keyforms.length > 0) {
    const defaultIndex = findDefaultKeyformIndex(next, options.parameterDefaults);
    if (defaultIndex >= 0) {
      const keyform = next.keyforms[defaultIndex];
      if (keyform && keyform.vertices.length === next.vertices.length) {
        applyTo(keyform.vertices);
      }
    }
  }
  return next;
}

export type AddVertexResult =
  | { ok: true; mesh: CharacterArtMesh; vertexIndex: number }
  | { ok: false; error: string };

/** 在包含指定点的三角形内插入顶点（重心坐标细分），同步更新所有关键形 */
export function addVertexToMesh(mesh: CharacterArtMesh, x: number, y: number): AddVertexResult {
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return { ok: false, error: '顶点坐标无效' };
  const vertexCount = Math.floor(mesh.vertices.length / 2);
  if (vertexCount + 1 > CHARACTER_MODEL_LIMITS.maxVerticesPerMesh) {
    return {
      ok: false,
      error: `顶点数已达上限 ${CHARACTER_MODEL_LIMITS.maxVerticesPerMesh}`,
    };
  }
  for (let index = 0; index < vertexCount; index += 1) {
    const vx = mesh.vertices[index * 2] ?? 0;
    const vy = mesh.vertices[index * 2 + 1] ?? 0;
    if (Math.hypot(vx - x, vy - y) < 1e-4) {
      return { ok: false, error: '该位置已存在顶点' };
    }
  }
  let chosen: { triangle: number; weights: { a: number; b: number; c: number } } | null = null;
  let bestScore = -Infinity;
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = mesh.indices[i] ?? -1;
    const b = mesh.indices[i + 1] ?? -1;
    const c = mesh.indices[i + 2] ?? -1;
    if (a < 0 || b < 0 || c < 0 || a >= vertexCount || b >= vertexCount || c >= vertexCount) continue;
    if (a === b || b === c || a === c) continue;
    const weights = barycentricInTriangle(x, y, mesh.vertices, a, b, c);
    if (!weights) continue;
    const score = Math.min(weights.a, weights.b, weights.c);
    if (score > bestScore) {
      bestScore = score;
      chosen = { triangle: i, weights };
    }
  }
  if (!chosen) return { ok: false, error: '顶点必须落在三角形内部' };

  const next = cloneMesh(mesh);
  const newIndex = vertexCount;
  next.vertices.push(x, y);
  const a = next.indices[chosen.triangle] ?? 0;
  const b = next.indices[chosen.triangle + 1] ?? 0;
  const c = next.indices[chosen.triangle + 2] ?? 0;
  const uv0 = (next.uv[a * 2] ?? 0) * chosen.weights.a + (next.uv[b * 2] ?? 0) * chosen.weights.b + (next.uv[c * 2] ?? 0) * chosen.weights.c;
  const uv1 = (next.uv[a * 2 + 1] ?? 0) * chosen.weights.a + (next.uv[b * 2 + 1] ?? 0) * chosen.weights.b + (next.uv[c * 2 + 1] ?? 0) * chosen.weights.c;
  next.uv.push(uv0, uv1);
  next.indices.splice(chosen.triangle, 3, a, b, newIndex, b, c, newIndex, c, a, newIndex);

  if (next.keyforms) {
    for (const keyform of next.keyforms) {
      if (keyform.vertices.length < vertexCount * 2) continue;
      const interpolate = (axis: 0 | 1): number => {
        const va = keyform.vertices[a * 2 + axis] ?? 0;
        const vb = keyform.vertices[b * 2 + axis] ?? 0;
        const vc = keyform.vertices[c * 2 + axis] ?? 0;
        return va * chosen.weights.a + vb * chosen.weights.b + vc * chosen.weights.c;
      };
      keyform.vertices.push(interpolate(0), interpolate(1));
    }
  }
  return { ok: true, mesh: next, vertexIndex: newIndex };
}

export type DeleteVerticesResult =
  | { ok: true; mesh: CharacterArtMesh; removed: number }
  | { ok: false; error: string };

/** 删除顶点及其关联三角形，并重排下标与关键形顶点 */
export function deleteVerticesFromMesh(
  mesh: CharacterArtMesh,
  vertexIndices: readonly number[],
): DeleteVerticesResult {
  const vertexCount = Math.floor(mesh.vertices.length / 2);
  const removeSet = new Set<number>();
  for (const raw of vertexIndices) {
    if (isInteger(raw) && raw >= 0 && raw < vertexCount) removeSet.add(raw);
  }
  if (removeSet.size === 0) return { ok: true, mesh: cloneMesh(mesh), removed: 0 };
  if (removeSet.size >= vertexCount) {
    return { ok: false, error: '不能删除网格的全部顶点' };
  }

  const keptIndices: number[] = [];
  for (let index = 0; index < vertexCount; index += 1) {
    if (!removeSet.has(index)) keptIndices.push(index);
  }
  const remap = new Map<number, number>();
  keptIndices.forEach((oldIndex, newIndex) => remap.set(oldIndex, newIndex));

  const newIndices: number[] = [];
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = mesh.indices[i] ?? -1;
    const b = mesh.indices[i + 1] ?? -1;
    const c = mesh.indices[i + 2] ?? -1;
    if (removeSet.has(a) || removeSet.has(b) || removeSet.has(c)) continue;
    const na = remap.get(a);
    const nb = remap.get(b);
    const nc = remap.get(c);
    if (na === undefined || nb === undefined || nc === undefined) continue;
    newIndices.push(na, nb, nc);
  }
  if (newIndices.length === 0) {
    return { ok: false, error: '删除后至少需要保留一个三角形' };
  }

  const next = cloneMesh(mesh);
  const nextVertices: number[] = [];
  const nextUv: number[] = [];
  for (const oldIndex of keptIndices) {
    nextVertices.push(next.vertices[oldIndex * 2] ?? 0, next.vertices[oldIndex * 2 + 1] ?? 0);
    nextUv.push(next.uv[oldIndex * 2] ?? 0, next.uv[oldIndex * 2 + 1] ?? 0);
  }
  next.vertices = nextVertices;
  next.uv = nextUv;
  next.indices = newIndices;
  if (next.keyforms) {
    for (const keyform of next.keyforms) {
      const kfVertices = keyform.vertices;
      if (kfVertices.length !== vertexCount * 2) continue;
      const rebuilt: number[] = [];
      for (const oldIndex of keptIndices) {
        rebuilt.push(kfVertices[oldIndex * 2] ?? 0, kfVertices[oldIndex * 2 + 1] ?? 0);
      }
      keyform.vertices = rebuilt;
    }
  }
  return { ok: true, mesh: next, removed: removeSet.size };
}

/* ------------------------------------------------------------------ */
/* 图层顺序 / 重命名 / 删除                                             */
/* ------------------------------------------------------------------ */

/** 图层绘制顺序（由后到前）：有网格的图层按最大 zIndex 排序，无网格图层按 images 顺序置于最后 */
export function getLayerDrawOrder(project: CharacterModelProject): string[] {
  const document = project.document;
  const entries = document.images.map((image, imageIndex) => {
    const meshes = document.artMeshes.filter((mesh) => mesh.image === image.name);
    const zValues = meshes.map((mesh) => mesh.zIndex);
    return {
      name: image.name,
      imageIndex,
      hasMeshes: meshes.length > 0,
      maxZ: zValues.length > 0 ? Math.max(...zValues) : Number.NEGATIVE_INFINITY,
      minZ: zValues.length > 0 ? Math.min(...zValues) : Number.NEGATIVE_INFINITY,
    };
  });
  entries.sort((left, right) => {
    if (left.hasMeshes && right.hasMeshes) {
      if (left.maxZ !== right.maxZ) return left.maxZ - right.maxZ;
      if (left.minZ !== right.minZ) return left.minZ - right.minZ;
      return left.imageIndex - right.imageIndex;
    }
    if (left.hasMeshes !== right.hasMeshes) return left.hasMeshes ? -1 : 1;
    return left.imageIndex - right.imageIndex;
  });
  return entries.map((entry) => entry.name);
}

/**
 * 上移/下移图层绘制层级：交换相邻图层的全部 ArtMesh zIndex 槽位，
 * 同一图层多个网格保持内部相对顺序与原有 zIndex 数值集合。
 */
export function moveLayerInDrawOrder(
  project: CharacterModelProject,
  imageName: string,
  direction: 'up' | 'down',
): CharacterModelProject {
  const order = getLayerDrawOrder(project);
  const index = order.indexOf(imageName);
  if (index < 0) return cloneCharacterModelProject(project);
  const targetIndex = index + (direction === 'up' ? 1 : -1);
  if (targetIndex < 0 || targetIndex >= order.length) return cloneCharacterModelProject(project);
  const nextOrder = [...order];
  const moved = nextOrder[index];
  const swapped = nextOrder[targetIndex];
  if (moved === undefined || swapped === undefined) return cloneCharacterModelProject(project);
  nextOrder[index] = swapped;
  nextOrder[targetIndex] = moved;

  const next = cloneCharacterModelProject(project);
  const document = next.document;
  const orderSet = new Set(nextOrder);
  const zPool = document.artMeshes
    .filter((mesh) => orderSet.has(mesh.image))
    .map((mesh) => mesh.zIndex)
    .sort((left, right) => left - right);

  const meshesByImage = new Map<string, CharacterArtMesh[]>();
  for (const mesh of document.artMeshes) {
    if (!orderSet.has(mesh.image)) continue;
    const list = meshesByImage.get(mesh.image) ?? [];
    list.push(mesh);
    meshesByImage.set(mesh.image, list);
  }
  for (const list of meshesByImage.values()) {
    list.sort((left, right) => left.zIndex - right.zIndex);
  }

  let cursor = 0;
  for (const name of nextOrder) {
    const list = meshesByImage.get(name) ?? [];
    for (const mesh of list) {
      const nextZ = zPool[cursor];
      if (nextZ !== undefined) mesh.zIndex = nextZ;
      cursor += 1;
    }
  }

  // images 顺序同步为新绘制顺序（由后到前）
  const imageByName = new Map(document.images.map((image) => [image.name, image]));
  const reordered = nextOrder
    .map((name) => imageByName.get(name))
    .filter((image): image is CharacterImageAsset => Boolean(image));
  if (reordered.length === document.images.length) {
    document.images = reordered;
  }
  return next;
}

export type RenameLayerResult =
  | { ok: true; project: CharacterModelProject }
  | { ok: false; error: string };

/** 重命名图层（图片名）：同步 images、内嵌图片、元数据与 ArtMesh 引用 */
export function renameLayer(
  project: CharacterModelProject,
  oldName: string,
  newName: string,
): RenameLayerResult {
  const trimmed = newName.trim();
  if (!CHARACTER_ID_PATTERN.test(trimmed)) {
    return { ok: false, error: '图层名必须以字母开头，仅含字母、数字、下划线、连字符，最长 32 字符' };
  }
  const existing = project.document.images.find((image) => image.name === oldName);
  if (!existing) return { ok: false, error: `图层「${oldName}」不存在` };
  if (trimmed === oldName) return { ok: true, project: cloneCharacterModelProject(project) };
  if (project.document.images.some((image) => image.name === trimmed)) {
    return { ok: false, error: `图层名「${trimmed}」已存在` };
  }
  const next = cloneCharacterModelProject(project);
  const image = next.document.images.find((item) => item.name === oldName);
  if (!image) return { ok: false, error: `图层「${oldName}」不存在` };
  image.name = trimmed;
  const embedded = next.images.find((item) => item.name === oldName);
  if (embedded) {
    embedded.name = trimmed;
    image.file = imageFileForDataUrl(trimmed, embedded.dataUrl);
  } else {
    const ext = image.file.slice(image.file.lastIndexOf('.'));
    image.file = `textures/${trimmed}${ext}`;
  }
  for (const mesh of next.document.artMeshes) {
    if (mesh.image === oldName) mesh.image = trimmed;
  }
  const oldMeta = next.meta.layers[oldName];
  if (oldMeta) {
    next.meta.layers[trimmed] = oldMeta;
    delete next.meta.layers[oldName];
  }
  return { ok: true, project: next };
}

export interface DeleteLayerResult {
  ok: boolean;
  project: CharacterModelProject;
  removedMeshIds: string[];
}

/** 删除图层（内嵌图片 + 元数据 + 引用该图层的 ArtMesh） */
export function deleteLayer(project: CharacterModelProject, imageName: string): DeleteLayerResult {
  const next = cloneCharacterModelProject(project);
  next.document.images = next.document.images.filter((image) => image.name !== imageName);
  next.images = next.images.filter((image) => image.name !== imageName);
  delete next.meta.layers[imageName];
  const removedMeshIds: string[] = [];
  next.document.artMeshes = next.document.artMeshes.filter((mesh) => {
    if (mesh.image === imageName) {
      removedMeshIds.push(mesh.id);
      return false;
    }
    return true;
  });
  if (removedMeshIds.length > 0) stripMaskReferences(next.document, removedMeshIds);
  return { ok: true, project: next, removedMeshIds };
}

/** 写入/合并图层元数据（历史由调用方处理） */
export function updateLayerMeta(
  project: CharacterModelProject,
  imageName: string,
  patch: Partial<CharacterLayerMeta>,
): CharacterModelProject {
  const next = cloneCharacterModelProject(project);
  const current: CharacterLayerMeta = { ...(next.meta.layers[imageName] ?? {}) };
  const merged: CharacterLayerMeta = { ...current, ...patch };
  // 清理未设置的布尔字段与空 autoMesh
  const cleaned: CharacterLayerMeta = {};
  if (merged.hidden) cleaned.hidden = true;
  if (merged.locked) cleaned.locked = true;
  if (merged.autoMesh && Object.keys(merged.autoMesh).length > 0) cleaned.autoMesh = { ...merged.autoMesh };
  if (Object.keys(cleaned).length > 0) next.meta.layers[imageName] = cleaned;
  else delete next.meta.layers[imageName];
  return next;
}

/* ------------------------------------------------------------------ */
/* 导入/重置/复制/删除 ArtMesh                                          */
/* ------------------------------------------------------------------ */

function maxMeshZIndex(document: CharacterModelDocument): number {
  let max = -1;
  for (const mesh of document.artMeshes) {
    if (isFiniteNumber(mesh.zIndex) && mesh.zIndex > max) max = mesh.zIndex;
  }
  return max;
}

function normalizeAutoMeshSettings(settings: AutoMeshSettings | undefined): AutoMeshSettings {
  const result: AutoMeshSettings = {};
  if (!settings) return result;
  if (isFiniteNumber(settings.threshold) && settings.threshold !== DEFAULT_AUTO_MESH_SETTINGS.threshold) {
    result.threshold = clampNumber(settings.threshold, 0, 254);
  }
  if (isFiniteNumber(settings.margin) && settings.margin !== DEFAULT_AUTO_MESH_SETTINGS.margin) {
    result.margin = clampNumber(Math.round(settings.margin), 0, 256);
  }
  if (isInteger(settings.cols) && settings.cols > 0) result.cols = settings.cols;
  if (isInteger(settings.rows) && settings.rows > 0) result.rows = settings.rows;
  return result;
}

/** 导入单个图层：内嵌图片 + 自动生成规则 ArtMesh + 记录自动网格参数 */
export function addLayerWithAutoMesh(
  project: CharacterModelProject,
  layer: LayerImportInput,
): MeshOpResult & { name?: string } {
  const document = project.document;
  if (document.images.length >= CHARACTER_MODEL_LIMITS.imageCount) {
    return { ok: false, error: `图层数量已达上限 ${CHARACTER_MODEL_LIMITS.imageCount}` };
  }
  if (!Number.isInteger(layer.width) || !Number.isInteger(layer.height) || layer.width < 1 || layer.height < 1) {
    return { ok: false, error: '图片尺寸无效' };
  }
  if (layer.width > 8192 || layer.height > 8192) {
    return { ok: false, error: '图片尺寸超过 8192 上限' };
  }
  if (!/^data:image\/(png|jpe?g|webp);/i.test(layer.dataUrl)) {
    return { ok: false, error: '仅支持 PNG / WebP / JPG 图片' };
  }
  if (document.artMeshes.length >= CHARACTER_MODEL_LIMITS.maxArtMeshes) {
    return { ok: false, error: `ArtMesh 数量已达上限 ${CHARACTER_MODEL_LIMITS.maxArtMeshes}` };
  }
  const usedNames = new Set(document.images.map((image) => image.name));
  const name = uniqueImageName(layer.name, usedNames);
  const usedIds = new Set(document.artMeshes.map((mesh) => mesh.id));
  const meshId = createUniqueModelId(`${name}_mesh`, usedIds, 'mesh');
  const zIndex = maxMeshZIndex(document) + 1;
  const normalizedSettings = normalizeAutoMeshSettings(layer.settings);
  let generated: AutoMeshResult;
  try {
    generated = generateAutoMesh({
      id: meshId,
      imageName: name,
      imageWidth: layer.width,
      imageHeight: layer.height,
      pixels: layer.pixels,
      canvas: document.canvas,
      zIndex,
      settings: normalizedSettings,
    });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '自动网格生成失败' };
  }

  const next = cloneCharacterModelProject(project);
  const file = imageFileForDataUrl(name, layer.dataUrl);
  next.document.images.push({ name, file, width: layer.width, height: layer.height });
  next.images.push({ name, dataUrl: layer.dataUrl, width: layer.width, height: layer.height });
  next.document.artMeshes.push(generated.mesh);
  if (Object.keys(normalizedSettings).length > 0) {
    const existingMeta = next.meta.layers[name] ?? {};
    next.meta.layers[name] = { ...existingMeta, autoMesh: normalizedSettings };
  }
  return { ok: true, project: next, mesh: generated.mesh, warnings: generated.warnings, usedFallback: generated.usedFallback, name };
}

/** 依据图层图片与自动网格参数重新生成 ArtMesh 几何（保留 id/名称/层级/混合与关键形取值） */
export function regenerateAutoMesh(
  project: CharacterModelProject,
  meshId: string,
  pixels: PixelDataLike,
  options: { settings?: AutoMeshSettings } = {},
): MeshOpResult {
  const mesh = project.document.artMeshes.find((item) => item.id === meshId);
  if (!mesh) return { ok: false, error: `ArtMesh「${meshId}」不存在` };
  const image = project.document.images.find((item) => item.name === mesh.image);
  const embedded = project.images.find((item) => item.name === mesh.image);
  if (!image) return { ok: false, error: `图层「${mesh.image}」不存在` };
  const settings = options.settings ?? project.meta.layers[mesh.image]?.autoMesh ?? {};
  let generated: AutoMeshResult;
  try {
    generated = generateAutoMesh({
      id: mesh.id,
      name: mesh.name,
      imageName: mesh.image,
      imageWidth: image.width,
      imageHeight: image.height,
      pixels,
      canvas: project.document.canvas,
      zIndex: mesh.zIndex,
      opacity: mesh.opacity,
      blendMode: mesh.blendMode,
      parent: mesh.parent,
      settings,
    });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '自动网格生成失败' };
  }
  const next = cloneCharacterModelProject(project);
  const target = next.document.artMeshes.find((item) => item.id === meshId);
  if (!target) return { ok: false, error: `ArtMesh「${meshId}」不存在` };
  target.vertices = generated.mesh.vertices;
  target.uv = generated.mesh.uv;
  target.indices = generated.mesh.indices;
  if (target.keyforms && target.keyforms.length > 0) {
    // 重置关键形几何为自动网格（保留绑定与取值组合）
    target.keyforms = target.keyforms.map((keyform) => ({
      values: { ...keyform.values },
      vertices: [...generated.mesh.vertices],
    }));
  }
  const existingMeta = next.meta.layers[mesh.image] ?? {};
  const settingsPatch = options.settings ? normalizeAutoMeshSettings(options.settings) : existingMeta.autoMesh;
  if (settingsPatch && Object.keys(settingsPatch).length > 0) {
    next.meta.layers[mesh.image] = { ...existingMeta, autoMesh: { ...settingsPatch } };
  }
  if (embedded && pixels.width !== image.width) {
    // 保持内嵌图片元数据与像素尺寸一致（正常情况不会发生）
    embedded.width = image.width;
  }
  return {
    ok: true,
    project: next,
    mesh: target,
    warnings: generated.warnings,
    usedFallback: generated.usedFallback,
  };
}

/** 复制 ArtMesh（生成唯一 id，zIndex 置顶，保留全部拓扑与关键形） */
export function duplicateArtMesh(project: CharacterModelProject, meshId: string): MeshOpResult {
  const source = project.document.artMeshes.find((mesh) => mesh.id === meshId);
  if (!source) return { ok: false, error: `ArtMesh「${meshId}」不存在` };
  if (project.document.artMeshes.length >= CHARACTER_MODEL_LIMITS.maxArtMeshes) {
    return { ok: false, error: `ArtMesh 数量已达上限 ${CHARACTER_MODEL_LIMITS.maxArtMeshes}` };
  }
  const usedIds = new Set(project.document.artMeshes.map((mesh) => mesh.id));
  const nextId = createUniqueModelId(`${source.id}_copy`, usedIds, 'mesh');
  const copy = cloneMesh(source);
  copy.id = nextId;
  copy.name = `${source.name || source.id} 副本`;
  copy.zIndex = maxMeshZIndex(project.document) + 1;
  const next = cloneCharacterModelProject(project);
  next.document.artMeshes.push(copy);
  return { ok: true, project: next, mesh: copy };
}

/** 删除 ArtMesh（清理引用它的遮罩绑定；其图层元数据按图层图片存储，不删除） */
export function deleteArtMesh(project: CharacterModelProject, meshId: string): MeshOpResult {
  if (!project.document.artMeshes.some((mesh) => mesh.id === meshId)) {
    return { ok: false, error: `ArtMesh「${meshId}」不存在` };
  }
  const next = cloneCharacterModelProject(project);
  next.document.artMeshes = next.document.artMeshes.filter((mesh) => mesh.id !== meshId);
  stripMaskReferences(next.document, [meshId]);
  return { ok: true, project: next };
}

/* ------------------------------------------------------------------ */
/* 遮挡蒙版（E-25 / formatVersion 1.1）                                 */
/* ------------------------------------------------------------------ */

function touchMaskFormatVersion(document: CharacterModelDocument): void {
  // 使用扩展字段（遮罩/图层组）时文档升级到当前写出版本（1.2.0）
  document.formatVersion = CHARACTER_MODEL_FORMAT_VERSION;
}

/** 清理指向已删除网格的遮罩引用 */
function stripMaskReferences(document: CharacterModelDocument, removedMeshIds: readonly string[]): void {
  if (removedMeshIds.length === 0) return;
  const removed = new Set(removedMeshIds);
  let changed = false;
  for (const mesh of document.artMeshes) {
    if (mesh.mask && removed.has(mesh.mask.meshId)) {
      delete mesh.mask;
      changed = true;
    }
  }
  if (changed) touchMaskFormatVersion(document);
}

/** 找出引用了指定遮罩网格的所有 ArtMesh */
export function findMaskReferencingMeshes(
  document: CharacterModelDocument,
  maskMeshId: string,
): CharacterArtMesh[] {
  return document.artMeshes.filter((mesh) => mesh.mask?.meshId === maskMeshId);
}

/** 返回可作为遮罩的 ArtMesh（isMask: true） */
export function getMaskMeshes(document: CharacterModelDocument): CharacterArtMesh[] {
  return document.artMeshes.filter((mesh) => mesh.isMask === true);
}

/**
 * 设置/取消 ArtMesh 的遮罩标记（isMask）。
 * - 设为遮罩时清除其自身的 mask 引用；
 * - 取消遮罩时若有其他网格引用，拒绝并提示先解除绑定。
 */
export function setMeshIsMask(
  project: CharacterModelProject,
  meshId: string,
  isMask: boolean,
): MeshOpResult {
  const source = project.document.artMeshes.find((mesh) => mesh.id === meshId);
  if (!source) return { ok: false, error: `ArtMesh「${meshId}」不存在` };
  if (isMask) {
    if (source.isMask === true && !source.mask) {
      return { ok: true, project: cloneCharacterModelProject(project), mesh: source };
    }
    const next = cloneCharacterModelProject(project);
    const target = next.document.artMeshes.find((mesh) => mesh.id === meshId);
    if (!target) return { ok: false, error: `ArtMesh「${meshId}」不存在` };
    target.isMask = true;
    delete target.mask;
    touchMaskFormatVersion(next.document);
    return { ok: true, project: next, mesh: target };
  }
  if (source.isMask !== true) {
    return { ok: true, project: cloneCharacterModelProject(project), mesh: source };
  }
  const owners = findMaskReferencingMeshes(project.document, meshId);
  if (owners.length > 0) {
    const names = owners.map((mesh) => mesh.name || mesh.id).slice(0, 3).join('、');
    return {
      ok: false,
      error: `遮罩「${source.name || source.id}」仍被 ${owners.length} 个网格引用（${names}${owners.length > 3 ? ' 等' : ''}），请先解除遮罩绑定`,
    };
  }
  const next = cloneCharacterModelProject(project);
  const target = next.document.artMeshes.find((mesh) => mesh.id === meshId);
  if (!target) return { ok: false, error: `ArtMesh「${meshId}」不存在` };
  delete target.isMask;
  return { ok: true, project: next, mesh: target };
}

/**
 * 设置/清除 ArtMesh 的遮罩引用（mask.meshId；null 清除）。
 * 目标必须是 isMask: true 的网格；遮罩网格自身不能引用遮罩；不能引用自身。
 */
export function setMeshMask(
  project: CharacterModelProject,
  meshId: string,
  maskMeshId: string | null,
): MeshOpResult {
  const source = project.document.artMeshes.find((mesh) => mesh.id === meshId);
  if (!source) return { ok: false, error: `ArtMesh「${meshId}」不存在` };
  if (maskMeshId === null || maskMeshId.length === 0) {
    if (!source.mask) return { ok: true, project: cloneCharacterModelProject(project), mesh: source };
    const next = cloneCharacterModelProject(project);
    const target = next.document.artMeshes.find((mesh) => mesh.id === meshId);
    if (!target) return { ok: false, error: `ArtMesh「${meshId}」不存在` };
    delete target.mask;
    touchMaskFormatVersion(next.document);
    return { ok: true, project: next, mesh: target };
  }
  if (source.isMask === true) {
    return { ok: false, error: '遮罩网格（isMask）不能同时引用其他遮罩' };
  }
  if (maskMeshId === meshId) {
    return { ok: false, error: '遮罩不能引用自身' };
  }
  const maskMesh = project.document.artMeshes.find((mesh) => mesh.id === maskMeshId);
  if (!maskMesh) {
    return { ok: false, error: `引用了不存在的遮罩网格「${maskMeshId}」` };
  }
  if (maskMesh.isMask !== true) {
    return { ok: false, error: `目标网格「${maskMesh.name || maskMesh.id}」不是遮罩网格（需先设为遮罩）` };
  }
  const next = cloneCharacterModelProject(project);
  const target = next.document.artMeshes.find((mesh) => mesh.id === meshId);
  if (!target) return { ok: false, error: `ArtMesh「${meshId}」不存在` };
  target.mask = { meshId: maskMeshId };
  touchMaskFormatVersion(next.document);
  return { ok: true, project: next, mesh: target };
}

/** 重命名 ArtMesh id，并同步更新所有指向它的遮罩引用 */
export function renameArtMesh(
  project: CharacterModelProject,
  meshId: string,
  nextId: string,
): MeshOpResult {
  const source = project.document.artMeshes.find((mesh) => mesh.id === meshId);
  if (!source) return { ok: false, error: `ArtMesh「${meshId}」不存在` };
  const trimmed = nextId.trim();
  if (trimmed === meshId) {
    return { ok: true, project: cloneCharacterModelProject(project), mesh: source };
  }
  if (!CHARACTER_ID_PATTERN.test(trimmed)) {
    return {
      ok: false,
      error: 'ID 需以字母开头，仅含字母、数字、下划线与连字符（1–32 字符）',
    };
  }
  if (project.document.artMeshes.some((mesh) => mesh.id === trimmed)) {
    return { ok: false, error: `ArtMesh ID「${trimmed}」已存在` };
  }
  const next = cloneCharacterModelProject(project);
  for (const mesh of next.document.artMeshes) {
    if (mesh.id === meshId) {
      mesh.id = trimmed;
    }
    if (mesh.mask && mesh.mask.meshId === meshId) {
      mesh.mask = { meshId: trimmed };
    }
  }
  return {
    ok: true,
    project: next,
    mesh: next.document.artMeshes.find((mesh) => mesh.id === trimmed),
  };
}

/* ------------------------------------------------------------------ */
/* 图层组（E-26 / formatVersion 1.2）                                   */
/* ------------------------------------------------------------------ */

/** 读取文档图层组列表（缺省返回空数组） */
export function getLayerGroups(document: CharacterModelDocument): CharacterLayerGroup[] {
  return document.layerGroups ?? [];
}

/** 图层组是否可作为 parentId 的父级（存在、非自身、且不会成环） */
function canUseGroupParent(
  groups: readonly CharacterLayerGroup[],
  groupId: string | null,
  parentId: string | null,
): boolean {
  if (parentId === null) return true;
  if (parentId === groupId) return false;
  const byId = new Map(groups.map((group) => [group.id, group]));
  if (!byId.has(parentId)) return false;
  if (groupId === null) return true;
  let cursor: string | null = parentId;
  const visited = new Set<string>();
  while (cursor) {
    if (cursor === groupId) return false;
    if (visited.has(cursor)) return false;
    visited.add(cursor);
    cursor = byId.get(cursor)?.parent ?? null;
  }
  return true;
}

/** 新建图层组（默认透明度 1、顶层、zIndex 排在现有图层组之上） */
export function addLayerGroup(
  project: CharacterModelProject,
  input: {
    name?: string;
    parent?: string | null;
    zIndex?: number;
    opacity?: number;
  } = {},
): MeshOpResult {
  const groups = getLayerGroups(project.document);
  if (groups.length >= CHARACTER_MODEL_LIMITS.maxLayerGroups) {
    return { ok: false, error: `图层组数量已达上限 ${CHARACTER_MODEL_LIMITS.maxLayerGroups}` };
  }
  const parent = input.parent ?? null;
  if (parent !== null && !canUseGroupParent(groups, null, parent)) {
    return { ok: false, error: `父图层组「${parent}」不存在` };
  }
  const maxZ = groups.reduce(
    (max, group) => (Number.isFinite(group.zIndex) && group.zIndex > max ? group.zIndex : max),
    -1,
  );
  const zIndex = input.zIndex ?? Math.min(1000, maxZ + 1);
  if (!Number.isInteger(zIndex) || zIndex < -1000 || zIndex > 1000) {
    return { ok: false, error: '图层组 zIndex 必须是 [-1000, 1000] 内的整数' };
  }
  const opacity = input.opacity ?? 1;
  if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
    return { ok: false, error: '图层组透明度必须在 0..1 之间' };
  }
  const usedIds = new Set(groups.map((group) => group.id));
  const id = createUniqueModelId('group', usedIds, 'group');
  const name = input.name?.trim() || `图层组 ${groups.length + 1}`;
  const next = cloneCharacterModelProject(project);
  const nextGroups = next.document.layerGroups ?? [];
  nextGroups.push({ id, name, parent, zIndex, opacity });
  next.document.layerGroups = nextGroups;
  touchMaskFormatVersion(next.document);
  return { ok: true, project: next };
}

/** 更新图层组属性（名称/父级/排序/透明度）；拒绝成环与非法范围 */
export function updateLayerGroup(
  project: CharacterModelProject,
  groupId: string,
  patch: Partial<Pick<CharacterLayerGroup, 'name' | 'parent' | 'zIndex' | 'opacity'>>,
): MeshOpResult {
  const groups = getLayerGroups(project.document);
  const source = groups.find((group) => group.id === groupId);
  if (!source) return { ok: false, error: `图层组「${groupId}」不存在` };
  if (patch.parent !== undefined && !canUseGroupParent(groups, groupId, patch.parent)) {
    return { ok: false, error: '父图层组无效：不存在、为自身或会形成循环' };
  }
  if (
    patch.zIndex !== undefined &&
    (!Number.isInteger(patch.zIndex) || patch.zIndex < -1000 || patch.zIndex > 1000)
  ) {
    return { ok: false, error: '图层组 zIndex 必须是 [-1000, 1000] 内的整数' };
  }
  if (
    patch.opacity !== undefined &&
    (!Number.isFinite(patch.opacity) || patch.opacity < 0 || patch.opacity > 1)
  ) {
    return { ok: false, error: '图层组透明度必须在 0..1 之间' };
  }
  const next = cloneCharacterModelProject(project);
  const target = (next.document.layerGroups ?? []).find((group) => group.id === groupId);
  if (!target) return { ok: false, error: `图层组「${groupId}」不存在` };
  if (patch.parent !== undefined) target.parent = patch.parent;
  if (patch.zIndex !== undefined) target.zIndex = patch.zIndex;
  if (patch.opacity !== undefined) target.opacity = patch.opacity;
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (trimmed.length > 0) target.name = trimmed;
    else delete target.name;
  }
  touchMaskFormatVersion(next.document);
  return { ok: true, project: next };
}

/** 删除图层组：子图层组与归属网格上移到其父组，不删除任何 ArtMesh */
export function deleteLayerGroup(project: CharacterModelProject, groupId: string): MeshOpResult {
  const groups = getLayerGroups(project.document);
  const source = groups.find((group) => group.id === groupId);
  if (!source) return { ok: false, error: `图层组「${groupId}」不存在` };
  const parentId = source.parent && groups.some((group) => group.id === source.parent) ? source.parent : null;
  const next = cloneCharacterModelProject(project);
  const nextGroups = next.document.layerGroups ?? [];
  for (const group of nextGroups) {
    if (group.parent === groupId) group.parent = parentId;
  }
  next.document.layerGroups = nextGroups.filter((group) => group.id !== groupId);
  for (const mesh of next.document.artMeshes) {
    if (mesh.group === groupId) {
      if (parentId) mesh.group = parentId;
      else delete mesh.group;
    }
  }
  touchMaskFormatVersion(next.document);
  return { ok: true, project: next };
}

/** 设置 ArtMesh 所属图层组（null 清除归属） */
export function setMeshGroup(
  project: CharacterModelProject,
  meshId: string,
  groupId: string | null,
): MeshOpResult {
  const source = project.document.artMeshes.find((mesh) => mesh.id === meshId);
  if (!source) return { ok: false, error: `ArtMesh「${meshId}」不存在` };
  if (groupId !== null && groupId.length > 0 && !getLayerGroups(project.document).some((group) => group.id === groupId)) {
    return { ok: false, error: `图层组「${groupId}」不存在` };
  }
  const normalized = groupId && groupId.length > 0 ? groupId : null;
  if ((source.group ?? null) === normalized) {
    return { ok: true, project: cloneCharacterModelProject(project), mesh: source };
  }
  const next = cloneCharacterModelProject(project);
  const target = next.document.artMeshes.find((mesh) => mesh.id === meshId);
  if (!target) return { ok: false, error: `ArtMesh「${meshId}」不存在` };
  if (normalized) target.group = normalized;
  else delete target.group;
  touchMaskFormatVersion(next.document);
  return { ok: true, project: next, mesh: target };
}

/** 读取图层图片的内嵌 dataUrl */
export function findLayerDataUrl(project: CharacterModelProject, imageName: string): string | null {
  return project.images.find((image) => image.name === imageName)?.dataUrl ?? null;
}

/** 按 ArtMesh id 收集受锁定图层影响的网格 id */
export function getLockedMeshIds(project: CharacterModelProject): string[] {
  const result: string[] = [];
  for (const mesh of project.document.artMeshes) {
    if (project.meta.layers[mesh.image]?.locked) result.push(mesh.id);
  }
  return result;
}

/** 计算网格在指定关键形（或静止形状）下的顶点包围盒，便于测试与框选 */
export function meshVertexBounds(vertices: readonly number[]): Rect | null {
  const count = Math.floor(vertices.length / 2);
  if (count === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < count; i += 1) {
    const x = vertices[i * 2] ?? 0;
    const y = vertices[i * 2 + 1] ?? 0;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** 关键形辅助：构造默认空关键形列表（供 E3 复用） */
export function cloneKeyforms(keyforms: readonly CharacterArtMeshKeyform[] | undefined): CharacterArtMeshKeyform[] | undefined {
  return keyforms ? (JSON.parse(JSON.stringify(keyforms)) as CharacterArtMeshKeyform[]) : undefined;
}

/** 内部复用：确保 layers 元数据中的 autoMesh 也经过范围收敛 */
export function normalizeLayerAutoMesh(raw: unknown): AutoMeshSettings | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const settings: AutoMeshSettings = {};
  if (isFiniteNumber(record.threshold)) settings.threshold = clampNumber(record.threshold, 0, 254);
  if (isFiniteNumber(record.margin)) settings.margin = clampNumber(Math.round(record.margin), 0, 256);
  if (isInteger(record.cols) && record.cols > 0) settings.cols = record.cols;
  if (isInteger(record.rows) && record.rows > 0) settings.rows = record.rows;
  return Object.keys(settings).length > 0 ? settings : undefined;
}

export { EPSILON as MESH_EPSILON, sanitizeImageName };
