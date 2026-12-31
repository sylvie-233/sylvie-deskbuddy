/**
 * 角色变形器编辑纯逻辑（E-08~E-10）：
 * - Warp / Rotation 创建、id 重命名、bounds / 网格尺寸 / 枢轴 / restTransform 与关键形编辑；
 * - 变形器父子树、循环与深度上限校验、删除重挂（不留悬空引用）；
 * - 所有坐标与控制点顺序严格对齐 core（row-major、row 0 为 y 最小行）。
 * 不依赖 DOM / WebGL，可在 Node 中单测。
 */
import type {
  CharacterBinding,
  CharacterDeformer,
  CharacterModelDocument,
  CharacterRotationDeformer,
  CharacterRotationTransform,
  CharacterWarpBounds,
  CharacterWarpDeformer,
} from '@deskbuddy/types';
import { CHARACTER_ID_PATTERN, CHARACTER_MODEL_LIMITS } from '@deskbuddy/core';
import type { CharacterModelProject } from './projectModel';
import { createUniqueModelId, sanitizeModelId } from './meshOps';

export interface DeformerOpFailure {
  ok: false;
  error: string;
}

export const DEFAULT_ROTATION_TRANSFORM: Readonly<Required<CharacterRotationTransform>> = {
  x: 0,
  y: 0,
  rotation: 0,
  scaleX: 1,
  scaleY: 1,
};

export const ROTATION_SCALE_MIN = 0.1;
export const ROTATION_SCALE_MAX = 10;
export const WARP_GRID_MIN = 2;
export const WARP_GRID_MAX = CHARACTER_MODEL_LIMITS.maxWarpCols;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundNumber(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** 生成 Warp 规则控制网格点：row-major，row 0 为 y 最小（底部）一行，行内 col 从左到右 */
export function warpGridPoints(
  bounds: CharacterWarpBounds,
  cols: number,
  rows: number,
): number[] {
  const points: number[] = [];
  const colDenominator = Math.max(1, cols - 1);
  const rowDenominator = Math.max(1, rows - 1);
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      points.push(bounds.x + (bounds.width * col) / colDenominator);
      points.push(bounds.y + (bounds.height * row) / rowDenominator);
    }
  }
  return points;
}

/** 校验并归一化 Warp bounds（宽高需为正数） */
export function normalizeWarpBounds(bounds: CharacterWarpBounds): CharacterWarpBounds | null {
  if (
    !isFiniteNumber(bounds.x) ||
    !isFiniteNumber(bounds.y) ||
    !isFiniteNumber(bounds.width) ||
    !isFiniteNumber(bounds.height)
  ) {
    return null;
  }
  if (!(bounds.width > 0) || !(bounds.height > 0)) return null;
  return {
    x: roundNumber(bounds.x),
    y: roundNumber(bounds.y),
    width: roundNumber(bounds.width),
    height: roundNumber(bounds.height),
  };
}

export function isValidWarpGridSize(cols: number, rows: number): boolean {
  return (
    Number.isInteger(cols) &&
    Number.isInteger(rows) &&
    cols >= 2 &&
    cols <= CHARACTER_MODEL_LIMITS.maxWarpCols &&
    rows >= 2 &&
    rows <= CHARACTER_MODEL_LIMITS.maxWarpRows
  );
}

export function uniqueDeformerId(
  desired: string,
  existing: ReadonlySet<string>,
  fallback = 'deformer',
): string {
  return createUniqueModelId(desired, existing, fallback);
}

function projectDeformerIds(document: CharacterModelDocument): Set<string> {
  return new Set(document.deformers.map((deformer) => deformer.id));
}

function mapDocument(
  project: CharacterModelProject,
  updater: (document: CharacterModelDocument) => CharacterModelDocument,
): CharacterModelProject {
  return {
    ...project,
    document: updater(project.document),
  };
}

function replaceDeformerList(
  project: CharacterModelProject,
  deformers: CharacterDeformer[],
): CharacterModelProject {
  return mapDocument(project, (document) => ({ ...document, deformers }));
}

function sumWarpControlPoints(deformers: readonly CharacterDeformer[]): number {
  let total = 0;
  for (const deformer of deformers) {
    if (deformer.type === 'warp') total += deformer.cols * deformer.rows;
  }
  return total;
}

export interface CreateWarpResult {
  ok: true;
  project: CharacterModelProject;
  deformer: CharacterWarpDeformer;
  warnings: string[];
}

export interface CreateRotationResult {
  ok: true;
  project: CharacterModelProject;
  deformer: CharacterRotationDeformer;
  warnings: string[];
}

/** 创建 Warp 变形器（bounds 在模型设计坐标系；默认 parent=null） */
export function createWarpDeformer(
  project: CharacterModelProject,
  bounds: CharacterWarpBounds,
  options: { name?: string; cols?: number; rows?: number; parent?: string | null } = {},
): CreateWarpResult | DeformerOpFailure {
  const document = project.document;
  if (document.deformers.length >= CHARACTER_MODEL_LIMITS.maxDeformers) {
    return { ok: false, error: `变形器数量已达上限 ${CHARACTER_MODEL_LIMITS.maxDeformers}` };
  }
  const cols = options.cols ?? 2;
  const rows = options.rows ?? 2;
  if (!isValidWarpGridSize(cols, rows)) {
    return {
      ok: false,
      error: `Warp 网格列/行数需为 2~${CHARACTER_MODEL_LIMITS.maxWarpCols} 的整数`,
    };
  }
  const totalControl = sumWarpControlPoints(document.deformers) + cols * rows;
  if (totalControl > CHARACTER_MODEL_LIMITS.maxTotalControlPoints) {
    return {
      ok: false,
      error: `变形器控制点总数将超过上限 ${CHARACTER_MODEL_LIMITS.maxTotalControlPoints}`,
    };
  }
  const normalizedBounds = normalizeWarpBounds(bounds);
  if (!normalizedBounds) {
    return { ok: false, error: 'Warp 变形区域 bounds 的宽高必须大于 0 且为有限数字' };
  }
  const parent = options.parent ?? null;
  if (parent !== null && !document.deformers.some((item) => item.id === parent)) {
    return { ok: false, error: `父变形器「${parent}」不存在` };
  }
  const id = uniqueDeformerId('warp', projectDeformerIds(document), 'warp');
  const trimmedName = options.name?.trim();
  const deformer: CharacterWarpDeformer = {
    id,
    ...(trimmedName ? { name: trimmedName } : {}),
    type: 'warp',
    parent,
    bounds: normalizedBounds,
    cols,
    rows,
  };
  const warnings: string[] = [];
  if (rows !== cols) warnings.push('Warp 网格行列不一致，控制点仍按 row-major（底行起）排列');
  return {
    ok: true,
    project: replaceDeformerList(project, [...document.deformers, deformer]),
    deformer,
    warnings,
  };
}

/** 创建 Rotation 变形器（pivot 位于父级静止空间；restTransform 默认单位五元组） */
export function createRotationDeformer(
  project: CharacterModelProject,
  pivot: { x: number; y: number },
  options: { name?: string; parent?: string | null } = {},
): CreateRotationResult | DeformerOpFailure {
  const document = project.document;
  if (document.deformers.length >= CHARACTER_MODEL_LIMITS.maxDeformers) {
    return { ok: false, error: `变形器数量已达上限 ${CHARACTER_MODEL_LIMITS.maxDeformers}` };
  }
  if (!isFiniteNumber(pivot.x) || !isFiniteNumber(pivot.y)) {
    return { ok: false, error: 'Rotation 枢轴坐标必须是有限数字' };
  }
  const parent = options.parent ?? null;
  if (parent !== null && !document.deformers.some((item) => item.id === parent)) {
    return { ok: false, error: `父变形器「${parent}」不存在` };
  }
  const id = uniqueDeformerId('rot', projectDeformerIds(document), 'rot');
  const trimmedName = options.name?.trim();
  const deformer: CharacterRotationDeformer = {
    id,
    ...(trimmedName ? { name: trimmedName } : {}),
    type: 'rotation',
    parent,
    pivot: { x: roundNumber(pivot.x), y: roundNumber(pivot.y) },
  };
  return {
    ok: true,
    project: replaceDeformerList(project, [...document.deformers, deformer]),
    deformer,
    warnings: [],
  };
}

function bindingsDefaultSignature(
  bindings: readonly CharacterBinding[] | undefined,
  parameterDefaults: Readonly<Record<string, number>>,
): string | null {
  if (!bindings || bindings.length === 0) return null;
  const entries = bindings.map((binding) => {
    const fallback = binding.keys[0] ?? 0;
    const rawDefault = parameterDefaults[binding.parameter];
    return [binding.parameter, isFiniteNumber(rawDefault) ? rawDefault : fallback] as const;
  });
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  return JSON.stringify(entries);
}

function keyformValuesSignature(
  values: Readonly<Record<string, number>>,
  bindings: readonly CharacterBinding[],
): string {
  const entries = bindings.map((binding) => [binding.parameter, values[binding.parameter] ?? Number.NaN] as const);
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  return JSON.stringify(entries);
}

function approxEqual(a: number, b: number, epsilon = 1e-4): boolean {
  return Math.abs(a - b) <= epsilon;
}

/** 找出绑定参数默认值组合对应的关键形下标；无 bindings/keyforms 或缺失返回 -1 */
export function findDefaultKeyformIndex(
  bindings: readonly CharacterBinding[] | undefined,
  keyforms: readonly { values: Record<string, number> }[] | undefined,
  parameterDefaults: Readonly<Record<string, number>> = {},
): number {
  if (!bindings || bindings.length === 0 || !keyforms || keyforms.length === 0) return -1;
  const expected = bindings.map((binding) => {
    const fallback = binding.keys[0] ?? 0;
    const rawDefault = parameterDefaults[binding.parameter];
    return {
      parameter: binding.parameter,
      value: isFiniteNumber(rawDefault) ? rawDefault : fallback,
    };
  });
  let bestIndex = -1;
  let bestDelta = Number.POSITIVE_INFINITY;
  keyforms.forEach((keyform, index) => {
    let delta = 0;
    for (const item of expected) {
      const actual = keyform.values[item.parameter];
      if (!isFiniteNumber(actual)) return;
      delta = Math.max(delta, Math.abs(actual - item.value));
    }
    if (delta <= 1e-4 && delta < bestDelta) {
      bestDelta = delta;
      bestIndex = index;
    }
  });
  return bestIndex;
}

/**
 * 将旧控制网格重采样到新列/行数（按归一化 u/v 在旧网格上双线性采样）。
 * 旧规则网格重采样后仍是新规则网格（误差远小于 1e-6）。
 */
export function resampleWarpPoints(
  points: readonly number[],
  oldCols: number,
  oldRows: number,
  newCols: number,
  newRows: number,
): number[] {
  if (!isValidWarpGridSize(oldCols, oldRows) || !isValidWarpGridSize(newCols, newRows)) {
    return [];
  }
  if (oldCols === newCols && oldRows === newRows) return [...points];
  const expected = oldCols * oldRows * 2;
  if (points.length !== expected) {
    // 非法旧数据时退化为空数组，由调用方重置为规则网格
    return [];
  }
  const sample = (x: number, y: number): [number, number] => {
    const u = clampNumber(x / Math.max(1, newCols - 1), 0, 1) * (oldCols - 1);
    const v = clampNumber(y / Math.max(1, newRows - 1), 0, 1) * (oldRows - 1);
    const col0 = Math.min(oldCols - 2, Math.floor(u));
    const row0 = Math.min(oldRows - 2, Math.floor(v));
    const fx = u - col0;
    const fy = v - row0;
    const i00 = (row0 * oldCols + col0) * 2;
    const i10 = (row0 * oldCols + col0 + 1) * 2;
    const i01 = ((row0 + 1) * oldCols + col0) * 2;
    const i11 = ((row0 + 1) * oldCols + col0 + 1) * 2;
    const x00 = points[i00] ?? 0;
    const y00 = points[i00 + 1] ?? 0;
    const x10 = points[i10] ?? 0;
    const y10 = points[i10 + 1] ?? 0;
    const x01 = points[i01] ?? 0;
    const y01 = points[i01 + 1] ?? 0;
    const x11 = points[i11] ?? 0;
    const y11 = points[i11 + 1] ?? 0;
    const topX = x00 + (x10 - x00) * fx;
    const topY = y00 + (y10 - y00) * fx;
    const bottomX = x01 + (x11 - x01) * fx;
    const bottomY = y01 + (y11 - y01) * fx;
    return [topX + (bottomX - topX) * fy, topY + (bottomY - topY) * fy];
  };
  const output: number[] = [];
  for (let row = 0; row < newRows; row += 1) {
    for (let col = 0; col < newCols; col += 1) {
      const [x, y] = sample(col, row);
      output.push(x, y);
    }
  }
  return output;
}

/** 调整 Warp 网格列/行数；已有 keyforms 重采样，默认关键形强制保持规则网格 */
export function resizeWarpDeformer(
  deformer: CharacterWarpDeformer,
  cols: number,
  rows: number,
  parameterDefaults: Readonly<Record<string, number>> = {},
): { ok: true; deformer: CharacterWarpDeformer; warnings: string[] } | DeformerOpFailure {
  if (!isValidWarpGridSize(cols, rows)) {
    return {
      ok: false,
      error: `Warp 网格列/行数需为 2~${CHARACTER_MODEL_LIMITS.maxWarpCols} 的整数`,
    };
  }
  if (deformer.cols === cols && deformer.rows === rows) {
    return { ok: true, deformer, warnings: [] };
  }
  const grid = warpGridPoints(deformer.bounds, cols, rows);
  const defaultIndex = findDefaultKeyformIndex(deformer.bindings, deformer.keyforms, parameterDefaults);
  const keyforms = deformer.keyforms?.map((keyform, index) => {
    if (index === defaultIndex) {
      return { ...keyform, points: [...grid] };
    }
    const resampled = resampleWarpPoints(keyform.points, deformer.cols, deformer.rows, cols, rows);
    return { ...keyform, points: resampled.length > 0 ? resampled : [...grid] };
  });
  const next: CharacterWarpDeformer = {
    ...deformer,
    cols,
    rows,
    ...(keyforms ? { keyforms } : {}),
  };
  return { ok: true, deformer: next, warnings: keyforms ? ['已按归一化位置重采样关键形控制点'] : [] };
}

/** 修改 Warp bounds；已有 keyforms 按新旧 bounds 比例缩放，默认关键形保持规则网格 */
export function updateWarpBounds(
  deformer: CharacterWarpDeformer,
  bounds: CharacterWarpBounds,
  parameterDefaults: Readonly<Record<string, number>> = {},
): { ok: true; deformer: CharacterWarpDeformer; warnings: string[] } | DeformerOpFailure {
  const normalized = normalizeWarpBounds(bounds);
  if (!normalized) {
    return { ok: false, error: 'Warp 变形区域 bounds 的宽高必须大于 0 且为有限数字' };
  }
  if (
    normalized.x === deformer.bounds.x &&
    normalized.y === deformer.bounds.y &&
    normalized.width === deformer.bounds.width &&
    normalized.height === deformer.bounds.height
  ) {
    return { ok: true, deformer, warnings: [] };
  }
  const old = deformer.bounds;
  const grid = warpGridPoints(normalized, deformer.cols, deformer.rows);
  const defaultIndex = findDefaultKeyformIndex(deformer.bindings, deformer.keyforms, parameterDefaults);
  const scalePoint = (x: number, y: number): [number, number] => {
    const u = (x - old.x) / old.width;
    const v = (y - old.y) / old.height;
    return [
      roundNumber(normalized.x + u * normalized.width),
      roundNumber(normalized.y + v * normalized.height),
    ];
  };
  const keyforms = deformer.keyforms?.map((keyform, index) => {
    if (index === defaultIndex) return { ...keyform, points: [...grid] };
    const points: number[] = [];
    for (let i = 0; i + 1 < keyform.points.length; i += 2) {
      const [x, y] = scalePoint(keyform.points[i] ?? 0, keyform.points[i + 1] ?? 0);
      points.push(x, y);
    }
    return { ...keyform, points };
  });
  return {
    ok: true,
    deformer: { ...deformer, bounds: normalized, ...(keyforms ? { keyforms } : {}) },
    warnings: keyforms ? ['已按新区域比例缩放关键形控制点'] : [],
  };
}

export interface WarpControlEditOptions {
  /** 目标关键形下标；缺省时定位默认关键形（默认关键形不可自由改动） */
  keyformIndex?: number;
  parameterDefaults?: Readonly<Record<string, number>>;
}

/**
 * 拖动 / 设置 Warp 控制点（位于父级静止空间）。
 * - 未绑定关键形：静止网格恒由 bounds 决定，返回错误提示先创建关键形；
 * - 默认关键形必须严格等于规则网格，返回错误提示调整 bounds；
 * - 非默认关键形：直接写入该关键形 points。
 */
export function setWarpControlPoint(
  deformer: CharacterWarpDeformer,
  controlIndex: number,
  x: number,
  y: number,
  options: WarpControlEditOptions = {},
): { ok: true; deformer: CharacterWarpDeformer } | DeformerOpFailure {
  const controlCount = deformer.cols * deformer.rows;
  if (!Number.isInteger(controlIndex) || controlIndex < 0 || controlIndex >= controlCount) {
    return { ok: false, error: `控制点下标 ${controlIndex} 超出范围（0~${controlCount - 1}）` };
  }
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) {
    return { ok: false, error: '控制点坐标必须是有限数字' };
  }
  const keyforms = deformer.keyforms ?? [];
  if (!deformer.bindings || deformer.bindings.length === 0 || keyforms.length === 0) {
    return {
      ok: false,
      error: 'Warp 静止网格由 bounds 决定；请先在参数分区绑定参数并创建关键形后再编辑变形网格',
    };
  }
  const defaultIndex = findDefaultKeyformIndex(
    deformer.bindings,
    keyforms,
    options.parameterDefaults ?? {},
  );
  const targetIndex = options.keyformIndex ?? defaultIndex;
  if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= keyforms.length) {
    return { ok: false, error: '请选择要编辑的关键形' };
  }
  if (targetIndex === defaultIndex) {
    return {
      ok: false,
      error: '默认关键形的控制点必须等于 bounds 内规则网格；请调整 bounds 或切换到其他关键形编辑',
    };
  }
  const nextKeyforms = keyforms.map((keyform, index) => {
    if (index !== targetIndex) return keyform;
    const points = [...keyform.points];
    while (points.length < controlCount * 2) points.push(0);
    points[controlIndex * 2] = roundNumber(x);
    points[controlIndex * 2 + 1] = roundNumber(y);
    return { ...keyform, points };
  });
  return { ok: true, deformer: { ...deformer, keyforms: nextKeyforms } };
}

export interface RotationTransformEditResult {
  ok: true;
  deformer: CharacterRotationDeformer;
  warnings: string[];
}

function clampRotationScale(value: number, field: string, warnings: string[]): number {
  const clamped = clampNumber(value, ROTATION_SCALE_MIN, ROTATION_SCALE_MAX);
  if (clamped !== value) {
    warnings.push(`${field} 已限幅到 [${ROTATION_SCALE_MIN}, ${ROTATION_SCALE_MAX}]（输入 ${value}）`);
  }
  return clamped;
}

function normalizeRotationValues(
  raw: CharacterRotationTransform,
  base: Required<CharacterRotationTransform>,
  warnings: string[],
): Required<CharacterRotationTransform> | null {
  const result: Required<CharacterRotationTransform> = { ...base };
  if (raw.x !== undefined) {
    if (!isFiniteNumber(raw.x)) return null;
    result.x = roundNumber(raw.x);
  }
  if (raw.y !== undefined) {
    if (!isFiniteNumber(raw.y)) return null;
    result.y = roundNumber(raw.y);
  }
  if (raw.rotation !== undefined) {
    if (!isFiniteNumber(raw.rotation)) return null;
    result.rotation = roundNumber(raw.rotation);
    if (Math.abs(result.rotation) > 180) {
      warnings.push(`旋转角度 ${result.rotation}° 超出建议范围 [-180, 180]；关键形插值不做 ±180 环绕`);
    }
  }
  if (raw.scaleX !== undefined) {
    if (!isFiniteNumber(raw.scaleX)) return null;
    result.scaleX = roundNumber(clampRotationScale(raw.scaleX, 'scaleX', warnings));
  }
  if (raw.scaleY !== undefined) {
    if (!isFiniteNumber(raw.scaleY)) return null;
    result.scaleY = roundNumber(clampRotationScale(raw.scaleY, 'scaleY', warnings));
  }
  return result;
}

export function resolveRotationRest(
  deformer: CharacterRotationDeformer,
): Required<CharacterRotationTransform> {
  return {
    ...DEFAULT_ROTATION_TRANSFORM,
    ...(deformer.restTransform ?? {}),
  };
}

export function resolveRotationKeyformTransform(
  deformer: CharacterRotationDeformer,
  keyformIndex: number,
): Required<CharacterRotationTransform> {
  const rest = resolveRotationRest(deformer);
  const keyform = deformer.keyforms?.[keyformIndex];
  if (!keyform) return rest;
  return {
    x: keyform.transform.x ?? rest.x,
    y: keyform.transform.y ?? rest.y,
    rotation: keyform.transform.rotation ?? rest.rotation,
    scaleX: keyform.transform.scaleX ?? rest.scaleX,
    scaleY: keyform.transform.scaleY ?? rest.scaleY,
  };
}

export interface RotationTransformEditOptions {
  /** 目标关键形下标；缺省时编辑 restTransform 并同步默认关键形 */
  keyformIndex?: number;
  parameterDefaults?: Readonly<Record<string, number>>;
}

/**
 * 编辑 Rotation 变换：
 * - 未指定 keyformIndex：更新 restTransform，若已有关键形则同步默认关键形 transform = restTransform；
 * - 指定非默认关键形：在完整五元组基础上覆盖局部字段；
 * - 指定默认关键形：同步写回 restTransform（保持 1e-6 一致性）。
 * scaleX/scaleY 自动限幅 [0.1, 10]；|rotation| > 180 生成提示。
 */
export function setRotationTransform(
  deformer: CharacterRotationDeformer,
  patch: CharacterRotationTransform,
  options: RotationTransformEditOptions = {},
): RotationTransformEditResult | DeformerOpFailure {
  const warnings: string[] = [];
  const keyforms = deformer.keyforms ?? [];
  const hasKeyforms = Boolean(deformer.bindings && deformer.bindings.length > 0 && keyforms.length > 0);
  const defaultIndex = hasKeyforms
    ? findDefaultKeyformIndex(deformer.bindings, keyforms, options.parameterDefaults ?? {})
    : -1;
  const isDefaultTarget = options.keyformIndex === undefined || options.keyformIndex === defaultIndex;

  if (isDefaultTarget) {
    const rest = resolveRotationRest(deformer);
    const nextRest = normalizeRotationValues(patch, rest, warnings);
    if (!nextRest) return { ok: false, error: 'Rotation 变换字段必须是有限数字' };
    const nextKeyforms = keyforms.map((keyform, index) =>
      index === defaultIndex
        ? { ...keyform, transform: { ...nextRest } }
        : keyform,
    );
    const next: CharacterRotationDeformer = {
      ...deformer,
      restTransform: nextRest,
      ...(hasKeyforms ? { keyforms: nextKeyforms } : {}),
    };
    return { ok: true, deformer: next, warnings };
  }

  const targetIndex = options.keyformIndex;
  if (
    targetIndex === undefined ||
    !Number.isInteger(targetIndex) ||
    targetIndex < 0 ||
    targetIndex >= keyforms.length
  ) {
    return { ok: false, error: '关键形下标无效' };
  }
  const base = resolveRotationKeyformTransform(deformer, targetIndex);
  const nextTransform = normalizeRotationValues(patch, base, warnings);
  if (!nextTransform) return { ok: false, error: 'Rotation 变换字段必须是有限数字' };
  const nextKeyforms = keyforms.map((keyform, index) =>
    index === targetIndex ? { ...keyform, transform: { ...nextTransform } } : keyform,
  );
  return {
    ok: true,
    deformer: { ...deformer, keyforms: nextKeyforms },
    warnings,
  };
}

/** 设置 Rotation 枢轴（父级静止空间坐标） */
export function setRotationPivot(
  deformer: CharacterRotationDeformer,
  pivot: { x: number; y: number },
): { ok: true; deformer: CharacterRotationDeformer } | DeformerOpFailure {
  if (!isFiniteNumber(pivot.x) || !isFiniteNumber(pivot.y)) {
    return { ok: false, error: 'Rotation 枢轴坐标必须是有限数字' };
  }
  return {
    ok: true,
    deformer: { ...deformer, pivot: { x: roundNumber(pivot.x), y: roundNumber(pivot.y) } },
  };
}

/** 重命名变形器 id / name；修改 id 时同步更新子变形器与 ArtMesh 的 parent 引用 */
export function updateDeformerIdentity(
  project: CharacterModelProject,
  deformerId: string,
  patch: { id?: string; name?: string },
): { ok: true; project: CharacterModelProject; deformer: CharacterDeformer } | DeformerOpFailure {
  const document = project.document;
  const index = document.deformers.findIndex((item) => item.id === deformerId);
  if (index < 0) return { ok: false, error: `变形器「${deformerId}」不存在` };
  const current = document.deformers[index];
  if (!current) return { ok: false, error: `变形器「${deformerId}」不存在` };

  let nextId = current.id;
  if (patch.id !== undefined && patch.id !== current.id) {
    const trimmedId = patch.id.trim();
    if (!CHARACTER_ID_PATTERN.test(trimmedId)) {
      return {
        ok: false,
        error: 'ID 需以字母开头，仅含字母、数字、下划线与连字符（1–32 字符）',
      };
    }
    if (document.deformers.some((item) => item.id !== current.id && item.id === trimmedId)) {
      return { ok: false, error: `变形器 ID「${trimmedId}」已存在` };
    }
    nextId = trimmedId;
  }

  const nextName = patch.name !== undefined ? patch.name.trim() : current.name;
  const nextDeformer: CharacterDeformer = { ...current };
  nextDeformer.id = nextId;
  if (nextName && nextName.length > 0) nextDeformer.name = nextName;
  else delete nextDeformer.name;

  const nextDeformers = document.deformers.map((item, i) => {
    if (i === index) return nextDeformer;
    if (nextId !== current.id && item.parent === current.id) {
      return { ...item, parent: nextId };
    }
    return item;
  });
  const nextMeshes =
    nextId !== current.id
      ? document.artMeshes.map((mesh) =>
          mesh.parent === current.id ? { ...mesh, parent: nextId } : mesh,
        )
      : document.artMeshes;

  return {
    ok: true,
    project: mapDocument(project, (doc) => ({
      ...doc,
      deformers: nextDeformers,
      artMeshes: nextMeshes,
    })),
    deformer: nextDeformer,
  };
}

/** 将修改后的单个变形器写回工程 */
export function replaceDeformer(
  project: CharacterModelProject,
  deformer: CharacterDeformer,
): CharacterModelProject {
  return mapDocument(project, (document) => ({
    ...document,
    deformers: document.deformers.map((item) => (item.id === deformer.id ? deformer : item)),
  }));
}

/** 取得从根到指定节点的祖先 id 链（由近到远，不含自身） */
export function getDeformerAncestorIds(
  document: CharacterModelDocument,
  deformerId: string,
): string[] {
  const parentById = new Map<string, string | null>();
  for (const deformer of document.deformers) parentById.set(deformer.id, deformer.parent);
  const result: string[] = [];
  const visited = new Set<string>([deformerId]);
  let cursor = parentById.get(deformerId) ?? null;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    result.push(cursor);
    cursor = parentById.get(cursor) ?? null;
  }
  return result;
}

/** 取得变形器子树全部节点 id（含自身，带环保护） */
export function getDeformerSubtreeIds(
  document: CharacterModelDocument,
  deformerId: string,
): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const deformer of document.deformers) {
    if (!deformer.parent) continue;
    const list = childrenByParent.get(deformer.parent);
    if (list) list.push(deformer.id);
    else childrenByParent.set(deformer.parent, [deformer.id]);
  }
  const result: string[] = [];
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visited.has(id)) return;
    visited.add(id);
    result.push(id);
    for (const child of childrenByParent.get(id) ?? []) visit(child);
  };
  visit(deformerId);
  return result;
}

/** 计算变形器到根的层级深度（根为 0；带环保护返回 -1） */
export function getDeformerDepth(
  document: CharacterModelDocument,
  deformerId: string,
): number {
  const parentById = new Map<string, string | null>();
  for (const deformer of document.deformers) parentById.set(deformer.id, deformer.parent);
  let depth = 0;
  const visited = new Set<string>([deformerId]);
  let cursor = parentById.get(deformerId) ?? null;
  while (cursor) {
    if (visited.has(cursor)) return -1;
    visited.add(cursor);
    if (!parentById.has(cursor)) break;
    depth += 1;
    cursor = parentById.get(cursor) ?? null;
  }
  return depth;
}

/** 树中节点相对最大深度（自身为 0） */
function getSubtreeRelativeDepth(document: CharacterModelDocument, deformerId: string): number {
  const childrenByParent = new Map<string, string[]>();
  for (const deformer of document.deformers) {
    if (!deformer.parent) continue;
    const list = childrenByParent.get(deformer.parent);
    if (list) list.push(deformer.id);
    else childrenByParent.set(deformer.parent, [deformer.id]);
  }
  let maxDepth = 0;
  const visited = new Set<string>();
  const visit = (id: string, depth: number): void => {
    if (visited.has(id)) return;
    visited.add(id);
    if (depth > maxDepth) maxDepth = depth;
    for (const child of childrenByParent.get(id) ?? []) visit(child, depth + 1);
  };
  visit(deformerId, 0);
  return maxDepth;
}

/** 校验能否把 deformerId 的 parent 设为 parentId（null 表示根）；拦截自引用、成环与超过 8 层 */
export function canSetDeformerParent(
  document: CharacterModelDocument,
  deformerId: string,
  parentId: string | null,
): { ok: true } | DeformerOpFailure {
  const exists = document.deformers.some((item) => item.id === deformerId);
  if (!exists) return { ok: false, error: `变形器「${deformerId}」不存在` };
  if (parentId === null) return { ok: true };
  if (parentId === deformerId) {
    return { ok: false, error: '父变形器不能指向自身' };
  }
  if (!document.deformers.some((item) => item.id === parentId)) {
    return { ok: false, error: `父变形器「${parentId}」不存在` };
  }
  const subtree = new Set(getDeformerSubtreeIds(document, deformerId));
  if (subtree.has(parentId)) {
    return { ok: false, error: '不能将变形器设为自身后代的子级（会形成循环）' };
  }
  const parentDepth = getDeformerDepth(document, parentId);
  if (parentDepth < 0) {
    return { ok: false, error: '父变形器所在层级存在循环，无法设置父子关系' };
  }
  const newDepth = parentDepth + 1 + getSubtreeRelativeDepth(document, deformerId);
  if (newDepth > CHARACTER_MODEL_LIMITS.maxDeformerDepth) {
    return {
      ok: false,
      error: `变形器层级深度将达到 ${newDepth}，超过上限 ${CHARACTER_MODEL_LIMITS.maxDeformerDepth}`,
    };
  }
  return { ok: true };
}

/** 设置变形器 parent（带循环 / 自引用 / 深度校验） */
export function setDeformerParent(
  project: CharacterModelProject,
  deformerId: string,
  parentId: string | null,
): { ok: true; project: CharacterModelProject } | DeformerOpFailure {
  const check = canSetDeformerParent(project.document, deformerId, parentId);
  if (!check.ok) return check;
  const deformer = project.document.deformers.find((item) => item.id === deformerId);
  if (!deformer) return { ok: false, error: `变形器「${deformerId}」不存在` };
  if (deformer.parent === parentId) return { ok: true, project };
  return {
    ok: true,
    project: replaceDeformer(project, { ...deformer, parent: parentId }),
  };
}

/** 给 ArtMesh 分配父变形器（null 表示直接使用模型坐标） */
export function setArtMeshParent(
  project: CharacterModelProject,
  meshId: string,
  parentId: string | null,
): { ok: true; project: CharacterModelProject } | DeformerOpFailure {
  const document = project.document;
  const mesh = document.artMeshes.find((item) => item.id === meshId);
  if (!mesh) return { ok: false, error: `ArtMesh「${meshId}」不存在` };
  if (parentId !== null && !document.deformers.some((item) => item.id === parentId)) {
    return { ok: false, error: `父变形器「${parentId}」不存在` };
  }
  if (mesh.parent === parentId) return { ok: true, project };
  return {
    ok: true,
    project: mapDocument(project, (doc) => ({
      ...doc,
      artMeshes: doc.artMeshes.map((item) =>
        item.id === meshId ? { ...item, parent: parentId } : item,
      ),
    })),
  };
}

/** 选中变形器影响的全部 ArtMesh id（自身及后代变形器上的网格） */
export function getDeformerImpactedMeshIds(
  document: CharacterModelDocument,
  deformerId: string,
): string[] {
  const subtree = new Set(getDeformerSubtreeIds(document, deformerId));
  return document.artMeshes
    .filter((mesh) => mesh.parent !== null && subtree.has(mesh.parent))
    .map((mesh) => mesh.id);
}

/** 选中变形器影响的子变形器 id（不含自身） */
export function getDeformerDescendantIds(
  document: CharacterModelDocument,
  deformerId: string,
): string[] {
  return getDeformerSubtreeIds(document, deformerId).filter((id) => id !== deformerId);
}

export interface DeformerReferences {
  directChildren: number;
  descendantCount: number;
  directMeshes: number;
  impactedMeshCount: number;
}

export function countDeformerReferences(
  document: CharacterModelDocument,
  deformerId: string,
): DeformerReferences {
  const subtree = getDeformerSubtreeIds(document, deformerId);
  const subtreeSet = new Set(subtree);
  return {
    directChildren: document.deformers.filter((item) => item.parent === deformerId).length,
    descendantCount: subtree.length - 1,
    directMeshes: document.artMeshes.filter((mesh) => mesh.parent === deformerId).length,
    impactedMeshCount: document.artMeshes.filter(
      (mesh) => mesh.parent !== null && subtreeSet.has(mesh.parent),
    ).length,
  };
}

export type DeformerDeleteMode = 'reparent' | 'cascade';

export interface DeleteDeformerResult {
  ok: true;
  project: CharacterModelProject;
  removedDeformerIds: string[];
  reparentedDeformerIds: string[];
  reparentedMeshIds: string[];
}

/**
 * 删除变形器，绝不留下悬空 parent 引用：
 * - reparent：仅删除自身，直接子变形器与直接挂接的 ArtMesh 重挂到被删节点的 parent；
 * - cascade：删除自身及全部后代变形器，受影响 ArtMesh 重挂到被删节点的 parent。
 */
export function deleteDeformer(
  project: CharacterModelProject,
  deformerId: string,
  mode: DeformerDeleteMode = 'reparent',
): DeleteDeformerResult | DeformerOpFailure {
  const document = project.document;
  const target = document.deformers.find((item) => item.id === deformerId);
  if (!target) return { ok: false, error: `变形器「${deformerId}」不存在` };
  const fallbackParent = target.parent;
  const removedSet =
    mode === 'cascade'
      ? new Set(getDeformerSubtreeIds(document, deformerId))
      : new Set([deformerId]);
  const reparentedDeformerIds: string[] = [];
  const reparentedMeshIds: string[] = [];
  const nextDeformers: CharacterDeformer[] = [];
  for (const deformer of document.deformers) {
    if (removedSet.has(deformer.id)) continue;
    if (deformer.parent !== null && removedSet.has(deformer.parent)) {
      reparentedDeformerIds.push(deformer.id);
      nextDeformers.push({ ...deformer, parent: fallbackParent });
    } else {
      nextDeformers.push(deformer);
    }
  }
  const nextMeshes = document.artMeshes.map((mesh) => {
    if (mesh.parent !== null && removedSet.has(mesh.parent)) {
      reparentedMeshIds.push(mesh.id);
      return { ...mesh, parent: fallbackParent };
    }
    return mesh;
  });
  return {
    ok: true,
    project: mapDocument(project, (doc) => ({
      ...doc,
      deformers: nextDeformers,
      artMeshes: nextMeshes,
    })),
    removedDeformerIds: Array.from(removedSet),
    reparentedDeformerIds,
    reparentedMeshIds,
  };
}

export interface DeformerTreeNode {
  deformer: CharacterDeformer;
  depth: number;
  /** 父级引用缺失（被当作根展示并提示） */
  missingParent: boolean;
  /** 处于父子环中 */
  inCycle: boolean;
}

/** 构建变形器树（父节点在前的先序扁平列表），容错缺失父级与环 */
export function buildDeformerTree(document: CharacterModelDocument): DeformerTreeNode[] {
  const byId = new Map<string, CharacterDeformer>();
  for (const deformer of document.deformers) byId.set(deformer.id, deformer);
  const childrenByParent = new Map<string, CharacterDeformer[]>();
  const roots: CharacterDeformer[] = [];
  for (const deformer of document.deformers) {
    if (deformer.parent === null) {
      roots.push(deformer);
    } else if (!byId.has(deformer.parent)) {
      roots.push(deformer);
    } else {
      const list = childrenByParent.get(deformer.parent);
      if (list) list.push(deformer);
      else childrenByParent.set(deformer.parent, [deformer]);
    }
  }
  const nodes: DeformerTreeNode[] = [];
  const visited = new Set<string>();
  const visit = (deformer: CharacterDeformer, depth: number, inCycle: boolean): void => {
    if (visited.has(deformer.id)) return;
    visited.add(deformer.id);
    const missingParent = deformer.parent !== null && !byId.has(deformer.parent);
    nodes.push({
      deformer,
      depth,
      missingParent,
      inCycle,
    });
    for (const child of childrenByParent.get(deformer.id) ?? []) {
      visit(child, depth + 1, inCycle);
    }
  };
  for (const root of roots) visit(root, 0, false);
  // 处理纯环（没有任何根可达）的节点：按文档顺序以深度 0 展示并标记 inCycle
  for (const deformer of document.deformers) {
    if (!visited.has(deformer.id)) visit(deformer, 0, true);
  }
  return nodes;
}

/** 父变形器候选下拉：排除自身与全部后代（避免成环），并检查深度上限 */
export function getDeformerParentOptions(
  document: CharacterModelDocument,
  deformerId: string,
): { id: string; name: string; depth: number; disabled: boolean; reason?: string }[] {
  const result: { id: string; name: string; depth: number; disabled: boolean; reason?: string }[] = [];
  for (const node of buildDeformerTree(document)) {
    if (node.deformer.id === deformerId) continue;
    const check = canSetDeformerParent(document, deformerId, node.deformer.id);
    result.push({
      id: node.deformer.id,
      name: node.deformer.name || node.deformer.id,
      depth: node.depth,
      disabled: !check.ok,
      ...(!check.ok ? { reason: check.error } : {}),
    });
  }
  return result;
}

/** 给变形器分配父级并返回更新后的工程（供属性面板下拉直接使用） */
export function withDeformerParent(
  project: CharacterModelProject,
  deformerId: string,
  parentId: string | null,
): { ok: true; project: CharacterModelProject } | DeformerOpFailure {
  return setDeformerParent(project, deformerId, parentId);
}

/** 关键形 values 签名与默认参数组合比较（UI 辅助） */
export function isDefaultKeyformValues(
  bindings: readonly CharacterBinding[] | undefined,
  values: Readonly<Record<string, number>>,
  parameterDefaults: Readonly<Record<string, number>>,
): boolean {
  const defaultSignature = bindingsDefaultSignature(bindings, parameterDefaults);
  if (!defaultSignature || !bindings || bindings.length === 0) return false;
  return keyformValuesSignature(values, bindings) === defaultSignature;
}

/** 校验并生成合法变形器显示名（允许空；用于重命名面板） */
export function sanitizeDeformerDisplayName(raw: string): string {
  return raw.trim();
}

/** 生成新变形器的默认显示名（如「Warp 1」）；仅用于 UI 占位提示 */
export function suggestDeformerName(document: CharacterModelDocument, type: 'warp' | 'rotation'): string {
  const prefix = type === 'warp' ? 'Warp' : 'Rotation';
  let index = 1;
  const existing = new Set(document.deformers.map((item) => item.name));
  while (existing.has(`${prefix} ${index}`)) index += 1;
  return `${prefix} ${index}`;
}

/** 供调用方构造合法 id 时使用（与 sanitizeModelId 对齐） */
export function sanitizeDeformerId(raw: string, fallback = 'deformer'): string {
  return sanitizeModelId(raw, fallback);
}

// 保留 approxEqual 供后续关键形编辑复用
export { approxEqual as deformerApproxEqual };
