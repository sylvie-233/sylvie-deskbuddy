/**
 * 纯像素与切图数学工具：不触碰 DOM / Canvas，可在 Node 与浏览器中复用。
 * 像素数据采用 ImageData 兼容结构（RGBA 每像素 4 字节）。
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PixelDataLike {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export interface GridSliceOptions {
  columns: number;
  rows: number;
  /** 原画四周留白（像素），默认 0 */
  margin?: number;
  /** 单元格之间的间距（像素），默认 0 */
  spacing?: number;
  /** 显式指定单元格宽度；缺省按可用宽度自动均分 */
  cellWidth?: number;
  /** 显式指定单元格高度；缺省按可用高度自动均分 */
  cellHeight?: number;
}

export interface TrimBoundsOptions {
  /** alpha 阈值：仅 alpha 严格大于该值的像素计入有效内容，默认 1 */
  threshold?: number;
  /** 限定搜索区域（原图像素坐标），缺省整张图 */
  rect?: Rect;
}

function assertPositiveNumber(value: unknown, name: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} 必须是大于 0 的有限数字`);
  }
}

function assertPositiveInteger(value: unknown, name: string): asserts value is number {
  assertPositiveNumber(value, name);
  if (!Number.isInteger(value)) {
    throw new Error(`${name} 必须是正整数`);
  }
}

function assertNonNegativeNumber(value: unknown, name: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${name} 必须是大于等于 0 的有限数字`);
  }
}

function clampValue(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * 将矩形裁剪到画布范围内，返回非负坐标与尺寸；完全在画布外时返回零尺寸矩形。
 */
export function clampRect(rect: Rect, width: number, height: number): Rect {
  const canvasW = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
  const canvasH = Number.isFinite(height) ? Math.max(0, Math.floor(height)) : 0;
  if (canvasW === 0 || canvasH === 0) {
    return { x: 0, y: 0, w: 0, h: 0 };
  }
  const safeW = Number.isFinite(rect.w) ? Math.max(0, rect.w) : 0;
  const safeH = Number.isFinite(rect.h) ? Math.max(0, rect.h) : 0;
  const rawX = Number.isFinite(rect.x) ? rect.x : 0;
  const rawY = Number.isFinite(rect.y) ? rect.y : 0;

  const left = clampValue(Math.floor(rawX), 0, canvasW);
  const top = clampValue(Math.floor(rawY), 0, canvasH);
  const right = clampValue(Math.ceil(rawX + safeW), 0, canvasW);
  const bottom = clampValue(Math.ceil(rawY + safeH), 0, canvasH);

  return {
    x: left,
    y: top,
    w: Math.max(0, right - left),
    h: Math.max(0, bottom - top),
  };
}

/**
 * 判断两个矩形是否重叠（仅边或角接触不算重叠）。
 */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  if (!(a.w > 0 && a.h > 0 && b.w > 0 && b.h > 0)) return false;
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/**
 * 网格切分：按 columns × rows 计算每个单元格在原画中的矩形。
 * - columns / rows 必须为正整数，margin / spacing 必须为非负有限数，否则抛错；
 * - 未提供 cellWidth / cellHeight 时按剩余空间均分并向下取整；
 * - 单元格尺寸为 0 或超出画布边界的项会被跳过（不产生空帧）。
 */
export function sliceGridRects(width: number, height: number, options: GridSliceOptions): Rect[] {
  assertPositiveInteger(width, 'width');
  assertPositiveInteger(height, 'height');
  if (!options || typeof options !== 'object') {
    throw new Error('网格切分参数不能为空');
  }
  assertPositiveInteger(options.columns, 'columns');
  assertPositiveInteger(options.rows, 'rows');
  const margin = options.margin ?? 0;
  const spacing = options.spacing ?? 0;
  assertNonNegativeNumber(margin, 'margin');
  assertNonNegativeNumber(spacing, 'spacing');

  let cellW: number;
  if (options.cellWidth !== undefined) {
    assertPositiveNumber(options.cellWidth, 'cellWidth');
    cellW = Math.floor(options.cellWidth);
  } else {
    const availableW = width - margin * 2 - spacing * (options.columns - 1);
    cellW = Math.floor(availableW / options.columns);
  }

  let cellH: number;
  if (options.cellHeight !== undefined) {
    assertPositiveNumber(options.cellHeight, 'cellHeight');
    cellH = Math.floor(options.cellHeight);
  } else {
    const availableH = height - margin * 2 - spacing * (options.rows - 1);
    cellH = Math.floor(availableH / options.rows);
  }

  const rects: Rect[] = [];
  if (cellW <= 0 || cellH <= 0) return rects;

  for (let row = 0; row < options.rows; row += 1) {
    for (let col = 0; col < options.columns; col += 1) {
      // 使用向下取整后的整数坐标，保证切图不落在半像素上
      const x = Math.floor(margin + col * (cellW + spacing));
      const y = Math.floor(margin + row * (cellH + spacing));
      if (x < 0 || y < 0) continue;
      if (x + cellW > width || y + cellH > height) continue;
      rects.push({ x, y, w: cellW, h: cellH });
    }
  }
  return rects;
}

/**
 * 在给定矩形范围内查找 alpha 大于阈值的像素边界（绝对原图坐标）。
 * 全部透明或范围为空时返回 null。
 */
export function trimBounds(pixels: PixelDataLike, options: TrimBoundsOptions = {}): Rect | null {
  if (!pixels || typeof pixels !== 'object') return null;
  const { width, height, data } = pixels;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  if (!data || data.length === 0) return null;

  const rawThreshold = options.threshold ?? 1;
  const threshold = Number.isFinite(rawThreshold) ? rawThreshold : 1;

  const search: Rect = options.rect
    ? clampRect(options.rect, width, height)
    : { x: 0, y: 0, w: width, h: height };
  if (search.w <= 0 || search.h <= 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;

  const xEnd = search.x + search.w;
  const yEnd = search.y + search.h;
  for (let y = search.y; y < yEnd; y += 1) {
    for (let x = search.x; x < xEnd; x += 1) {
      const alphaIndex = (y * width + x) * 4 + 3;
      const alpha = data[alphaIndex] ?? 0;
      if (alpha > threshold) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return {
    x: minX,
    y: minY,
    w: maxX - minX + 1,
    h: maxY - minY + 1,
  };
}

/**
 * 校验一组切分矩形：越界、零尺寸、彼此重叠都会返回可读问题描述。
 * 返回空数组表示全部合法。
 */
export function validateCutRects(rects: readonly Rect[], width: number, height: number): string[] {
  const issues: string[] = [];
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    issues.push('画布尺寸必须大于 0');
    return issues;
  }
  if (!Array.isArray(rects)) return ['切分区域列表必须是数组'];

  const validRects: Array<{ index: number; rect: Rect }> = [];
  rects.forEach((rect, index) => {
    const label = `第 ${index + 1} 个切分区域`;
    if (!rect || typeof rect !== 'object') {
      issues.push(`${label}不是有效对象`);
      return;
    }
    const { x, y, w, h } = rect;
    const numbersValid =
      Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h);
    if (!numbersValid) {
      issues.push(`${label}的坐标或尺寸不是有限数字`);
      return;
    }
    if (w <= 0 || h <= 0) {
      issues.push(`${label}尺寸无效（${w}×${h}），宽高必须大于 0`);
      return;
    }
    if (x < 0 || y < 0) {
      issues.push(`${label}坐标不能为负数（x=${x}, y=${y}）`);
      return;
    }
    if (x + w > width || y + h > height) {
      issues.push(`${label}超出画布范围（${width}×${height}）`);
      return;
    }
    validRects.push({ index, rect });
  });

  for (let i = 0; i < validRects.length; i += 1) {
    const a = validRects[i];
    if (!a) continue;
    for (let j = i + 1; j < validRects.length; j += 1) {
      const b = validRects[j];
      if (!b) continue;
      if (rectsOverlap(a.rect, b.rect)) {
        issues.push(`第 ${a.index + 1} 个切分区域与第 ${b.index + 1} 个切分区域重叠`);
      }
    }
  }

  return issues;
}
