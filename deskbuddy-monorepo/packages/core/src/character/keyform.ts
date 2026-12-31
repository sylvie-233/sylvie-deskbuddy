import type { CharacterBinding, CharacterParameterDef } from '@deskbuddy/types';
import { clamp } from '../guards';

const SAMPLE_EPSILON = 1e-12;

export interface KeyformLike {
  values: Record<string, number>;
}

export interface CompiledKeyformGrid {
  readonly bindings: readonly CharacterBinding[];
  /** 各绑定轴的 key 数量 */
  readonly sizes: readonly number[];
  /** 列优先扁平索引步长（按 bindings 顺序） */
  readonly strides: readonly number[];
  /** 笛卡尔积扁平下标 → keyforms 数组下标；缺失为 -1 */
  readonly keyformIndices: Int32Array;
}

export interface KeyformCorner {
  keyformIndex: number;
  weight: number;
}

function approxEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9;
}

/**
 * 把 bindings + keyforms 编译成可快速采样的规则网格。
 * 调用前应已通过 validateCharacterModel；缺失/重复的组合会保持 -1 并跳过。
 */
export function compileKeyformGrid(
  bindings: readonly CharacterBinding[],
  keyforms: readonly KeyformLike[],
): CompiledKeyformGrid {
  const sizes = bindings.map((binding) => binding.keys.length);
  const strides: number[] = [];
  let total = 1;
  for (let i = 0; i < bindings.length; i += 1) {
    strides.push(total);
    total *= sizes[i] ?? 1;
  }
  const keyformIndices = new Int32Array(total);
  keyformIndices.fill(-1);
  if (bindings.length > 0) {
    for (let keyformIndex = 0; keyformIndex < keyforms.length; keyformIndex += 1) {
      const keyform = keyforms[keyformIndex];
      if (!keyform) continue;
      let flat = 0;
      let matched = true;
      for (let axis = 0; axis < bindings.length; axis += 1) {
        const binding = bindings[axis];
        if (!binding) {
          matched = false;
          break;
        }
        const value = keyform.values[binding.parameter];
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          matched = false;
          break;
        }
        const keyIndex = binding.keys.findIndex((key) => approxEqual(key, value));
        if (keyIndex < 0) {
          matched = false;
          break;
        }
        flat += keyIndex * (strides[axis] ?? 0);
      }
      if (matched && keyformIndices[flat] === -1) {
        keyformIndices[flat] = keyformIndex;
      }
    }
  }
  return { bindings, sizes, strides, keyformIndices };
}

/** 单轴采样：返回相邻 key 下标与高 key 的权重 */
export function sampleAxis(keys: readonly number[], value: number): { low: number; high: number; weight: number } {
  const length = keys.length;
  if (length === 0) return { low: 0, high: 0, weight: 0 };
  const first = keys[0] as number;
  const last = keys[length - 1] as number;
  if (length === 1 || value <= first) return { low: 0, high: 0, weight: 0 };
  if (value >= last) return { low: length - 1, high: length - 1, weight: 0 };
  for (let i = 0; i < length - 1; i += 1) {
    const lowKey = keys[i] as number;
    const highKey = keys[i + 1] as number;
    if (value >= lowKey && value < highKey) {
      const span = highKey - lowKey;
      return { low: i, high: i + 1, weight: span > 0 ? (value - lowKey) / span : 0 };
    }
  }
  return { low: length - 1, high: length - 1, weight: 0 };
}

/**
 * 计算多线性关键形采样角点（最多 2^绑定数 个）：
 * 权重乘积归一；无绑定返回空数组；缺失关键形跳过。
 */
export function sampleKeyformWeights(
  grid: CompiledKeyformGrid,
  parameters: Readonly<Record<string, number>>,
  defaults?: Readonly<Record<string, number>>,
): KeyformCorner[] {
  const axisCount = grid.bindings.length;
  if (axisCount === 0) return [];
  const axisSamples = grid.bindings.map((binding) => {
    const rawValue = parameters[binding.parameter] ?? defaults?.[binding.parameter] ?? binding.keys[0] ?? 0;
    const value = Math.min(
      binding.keys[binding.keys.length - 1] ?? rawValue,
      Math.max(binding.keys[0] ?? rawValue, rawValue),
    );
    return sampleAxis(binding.keys, value);
  });

  const corners: KeyformCorner[] = [];
  const visit = (axis: number, flatIndex: number, weight: number): void => {
    if (weight <= SAMPLE_EPSILON) return;
    if (axis === axisCount) {
      const keyformIndex = grid.keyformIndices[flatIndex];
      if (keyformIndex !== undefined && keyformIndex >= 0) {
        corners.push({ keyformIndex, weight });
      }
      return;
    }
    const sample = axisSamples[axis];
    const stride = grid.strides[axis] ?? 0;
    if (!sample) return;
    if (sample.low === sample.high) {
      visit(axis + 1, flatIndex + sample.low * stride, weight);
      return;
    }
    visit(axis + 1, flatIndex + sample.low * stride, weight * (1 - sample.weight));
    visit(axis + 1, flatIndex + sample.high * stride, weight * sample.weight);
  };
  visit(0, 0, 1);
  return corners;
}

/** 对等长数值数组按关键形角点权重做加权求和，结果写入 out（会先清零） */
export function interpolateNumberArrays(
  out: Float64Array,
  corners: readonly KeyformCorner[],
  getArray: (keyformIndex: number) => ArrayLike<number> | undefined,
): boolean {
  out.fill(0);
  let totalWeight = 0;
  for (const corner of corners) {
    const source = getArray(corner.keyformIndex);
    if (!source || source.length !== out.length) continue;
    totalWeight += corner.weight;
    for (let i = 0; i < out.length; i += 1) {
      out[i] = (out[i] ?? 0) + corner.weight * (source[i] ?? 0);
    }
  }
  if (totalWeight <= SAMPLE_EPSILON) return false;
  if (Math.abs(totalWeight - 1) > 1e-9) {
    for (let i = 0; i < out.length; i += 1) out[i] = (out[i] ?? 0) / totalWeight;
  }
  return true;
}

export function clampParameterValue(def: CharacterParameterDef, value: number): number {
  return clamp(value, def.min, def.max);
}

/** 参数归一化：default 映射到 0，range/2 映射到 ±1 */
export function normalizeParameterValue(def: CharacterParameterDef, value: number): number {
  const halfRange = (def.max - def.min) / 2;
  if (!(halfRange > 0)) return 0;
  const clamped = clampParameterValue(def, value);
  return (clamped - def.default) / halfRange;
}
