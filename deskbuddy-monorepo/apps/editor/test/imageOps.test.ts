import { describe, expect, it } from 'vitest';
import {
  clampRect,
  rectsOverlap,
  sliceGridRects,
  trimBounds,
  validateCutRects,
  type PixelDataLike,
} from '../src/lib/imageOps';

function makePixels(
  width: number,
  height: number,
  put: (x: number, y: number, alpha: number) => number = () => 0,
): PixelDataLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      data[offset] = 200;
      data[offset + 1] = 100;
      data[offset + 2] = 50;
      data[offset + 3] = put(x, y, 0);
    }
  }
  return { width, height, data };
}

describe('imageOps.clampRect / rectsOverlap', () => {
  it('将矩形裁剪到画布内并取整', () => {
    expect(clampRect({ x: -10, y: -5, w: 50, h: 40 }, 30, 30)).toEqual({ x: 0, y: 0, w: 30, h: 30 });
    expect(clampRect({ x: 1.2, y: 2.8, w: 5.1, h: 4.9 }, 30, 30)).toEqual({
      x: 1,
      y: 2,
      w: 6,
      h: 6,
    });
    expect(clampRect({ x: 40, y: 40, w: 10, h: 10 }, 30, 30)).toEqual({ x: 30, y: 30, w: 0, h: 0 });
    expect(clampRect({ x: 1, y: 1, w: 2, h: 2 }, 0, 10)).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it('判断矩形重叠（贴边不算）', () => {
    const a = { x: 0, y: 0, w: 10, h: 10 };
    expect(rectsOverlap(a, { x: 5, y: 5, w: 10, h: 10 })).toBe(true);
    expect(rectsOverlap(a, { x: 10, y: 0, w: 10, h: 10 })).toBe(false);
    expect(rectsOverlap(a, { x: 0, y: 10, w: 10, h: 10 })).toBe(false);
    expect(rectsOverlap(a, { x: 0, y: 0, w: 0, h: 10 })).toBe(false);
  });
});

describe('imageOps.sliceGridRects', () => {
  it('按行列均分，无留白与间距', () => {
    const rects = sliceGridRects(32, 32, { columns: 2, rows: 2 });
    expect(rects).toEqual([
      { x: 0, y: 0, w: 16, h: 16 },
      { x: 16, y: 0, w: 16, h: 16 },
      { x: 0, y: 16, w: 16, h: 16 },
      { x: 16, y: 16, w: 16, h: 16 },
    ]);
  });

  it('支持留白与间距，自动单元格向下取整', () => {
    const rects = sliceGridRects(40, 40, { columns: 2, rows: 2, margin: 4, spacing: 4 });
    expect(rects).toEqual([
      { x: 4, y: 4, w: 14, h: 14 },
      { x: 22, y: 4, w: 14, h: 14 },
      { x: 4, y: 22, w: 14, h: 14 },
      { x: 22, y: 22, w: 14, h: 14 },
    ]);
  });

  it('支持显式 cellWidth / cellHeight 并跳过越界单元格', () => {
    const rects = sliceGridRects(32, 32, {
      columns: 2,
      rows: 2,
      margin: 2,
      spacing: 4,
      cellWidth: 12,
      cellHeight: 12,
    });
    // 列 x=2、18；行 y=2、18；均放得下（18+12=30 <= 32）
    expect(rects).toHaveLength(4);
    expect(rects[0]).toEqual({ x: 2, y: 2, w: 12, h: 12 });
    expect(rects[3]).toEqual({ x: 18, y: 18, w: 12, h: 12 });

    const partial = sliceGridRects(32, 32, {
      columns: 2,
      rows: 2,
      margin: 2,
      spacing: 0,
      cellWidth: 20,
      cellHeight: 20,
    });
    expect(partial).toEqual([{ x: 2, y: 2, w: 20, h: 20 }]);
  });

  it('可用空间不足时跳过空单元格（返回空数组）', () => {
    expect(sliceGridRects(4, 4, { columns: 3, rows: 3, margin: 2 })).toEqual([]);
    expect(sliceGridRects(10, 10, { columns: 3, rows: 3, margin: 6, spacing: 1 })).toEqual([]);
  });

  it('非法参数抛出错误', () => {
    expect(() => sliceGridRects(0, 10, { columns: 1, rows: 1 })).toThrow();
    expect(() => sliceGridRects(10, 10, { columns: 0, rows: 1 })).toThrow();
    expect(() => sliceGridRects(10, 10, { columns: 1.5, rows: 1 })).toThrow();
    expect(() => sliceGridRects(10, 10, { columns: 1, rows: 1, margin: -1 })).toThrow();
    expect(() => sliceGridRects(10, 10, { columns: 1, rows: 1, spacing: Number.NaN })).toThrow();
    expect(() => sliceGridRects(10, 10, { columns: 1, rows: 1, cellWidth: 0 })).toThrow();
    expect(() => sliceGridRects(10, 10, { columns: 1, rows: 1, cellHeight: -3 })).toThrow();
  });
});

describe('imageOps.trimBounds', () => {
  it('默认 threshold=1，计算 alpha > 1 的紧致边界', () => {
    const pixels = makePixels(4, 4, (x, y) => {
      if (x === 1 && y === 1) return 255;
      if (x === 2 && y === 2) return 128;
      if (x === 3 && y === 3) return 1; // 不大于阈值，不计入
      return 0;
    });
    expect(trimBounds(pixels)).toEqual({ x: 1, y: 1, w: 2, h: 2 });
  });

  it('支持自定义阈值与限定 rect（绝对坐标）', () => {
    const pixels = makePixels(4, 4, (x, y) => {
      if (x === 1 && y === 1) return 255;
      if (x === 2 && y === 2) return 128;
      return 0;
    });
    expect(trimBounds(pixels, { threshold: 200 })).toEqual({ x: 1, y: 1, w: 1, h: 1 });
    expect(trimBounds(pixels, { threshold: 1, rect: { x: 2, y: 2, w: 2, h: 2 } })).toEqual({
      x: 2,
      y: 2,
      w: 1,
      h: 1,
    });
    expect(trimBounds(pixels, { rect: { x: 0, y: 0, w: 1, h: 1 } })).toBeNull();
  });

  it('全透明、空数据或未知范围返回 null', () => {
    expect(trimBounds(makePixels(3, 3))).toBeNull();
    expect(trimBounds({ width: 3, height: 3, data: new Uint8ClampedArray() })).toBeNull();
    expect(trimBounds({ width: 0, height: 3, data: new Uint8ClampedArray() })).toBeNull();
  });
});

describe('imageOps.validateCutRects', () => {
  it('合法矩形返回空数组', () => {
    expect(
      validateCutRects(
        [
          { x: 0, y: 0, w: 10, h: 10 },
          { x: 10, y: 0, w: 10, h: 10 },
        ],
        20,
        20,
      ),
    ).toEqual([]);
  });

  it('报告越界、零尺寸、负数、重叠与非有限数字', () => {
    expect(validateCutRects([{ x: 0, y: 0, w: 0, h: 10 }], 20, 20)[0]).toContain('尺寸无效');
    expect(validateCutRects([{ x: -1, y: 0, w: 5, h: 5 }], 20, 20)[0]).toContain('不能为负数');
    expect(validateCutRects([{ x: 15, y: 0, w: 10, h: 10 }], 20, 20)[0]).toContain('超出画布');
    const overlap = validateCutRects(
      [
        { x: 0, y: 0, w: 10, h: 10 },
        { x: 5, y: 5, w: 10, h: 10 },
      ],
      20,
      20,
    );
    expect(overlap).toHaveLength(1);
    expect(overlap[0]).toContain('重叠');
    expect(validateCutRects([{ x: Number.NaN, y: 0, w: 5, h: 5 }], 20, 20)[0]).toContain('有限数字');
    expect(validateCutRects([], 0, 20)[0]).toContain('画布尺寸');
  });
});
