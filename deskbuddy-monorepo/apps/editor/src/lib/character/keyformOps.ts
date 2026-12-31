/**
 * 参数绑定与关键形编辑纯逻辑（E-11~E-13）：
 * - 绑定校验（最多 3 个参数，每轴 2~5 个严格递增 key，必须包含默认值）；
 * - 按绑定笛卡尔积自动补全/重建关键形网格，保留已有形状并同步默认关键形与静态数据；
 * - 关键形复制/粘贴/重置、按当前参数定位或新增 key 记录为关键形；
 * - 所有规则严格对齐 core validateCharacterModel（默认组合关键形 = 静止数据，误差 ≤ 1e-6）。
 * 不依赖 DOM / WebGL，可在 Node 中单测。
 */
import type {
  CharacterArtMesh,
  CharacterBinding,
  CharacterDeformer,
  CharacterModelDocument,
  CharacterParameterDef,
  CharacterRotationDeformer,
  CharacterRotationTransform,
  CharacterWarpDeformer,
} from '@deskbuddy/types';
import { CHARACTER_MODEL_LIMITS } from '@deskbuddy/core';
import type { CharacterModelProject } from './projectModel';
import { warpGridPoints } from './deformerOps';
import { findDefaultKeyformIndex, sanitizeModelId } from './meshOps';

export const MAX_BINDINGS_PER_TARGET = CHARACTER_MODEL_LIMITS.maxBindings;
export const MIN_KEYS_PER_AXIS = CHARACTER_MODEL_LIMITS.minKeysPerAxis;
export const MAX_KEYS_PER_AXIS = CHARACTER_MODEL_LIMITS.maxKeysPerAxis;
export const MAX_KEYFORMS = CHARACTER_MODEL_LIMITS.maxKeyforms;

const EPSILON = 1e-6;
const APPROX_TOLERANCE = 1e-4;

export type KeyformTargetKind = 'mesh' | 'deformer';

export interface KeyformOpFailure {
  ok: false;
  error: string;
}

export type KeyformOpResult<T> = ({ ok: true } & T) | KeyformOpFailure;

export type ThreeDTransform = Required<CharacterRotationTransform>;

export type KeyformShape =
  | { kind: 'mesh'; vertices: number[] }
  | { kind: 'warp'; points: number[] }
  | { kind: 'rotation'; transform: ThreeDTransform };

export interface KeyformTargetInfo {
  kind: KeyformTargetKind;
  id: string;
  shapeKind: 'mesh' | 'warp' | 'rotation';
  name: string;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function approxEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= APPROX_TOLERANCE;
}

function roundNumber(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function mapDocument(
  project: CharacterModelProject,
  updater: (document: CharacterModelDocument) => CharacterModelDocument,
): CharacterModelProject {
  return { ...project, document: updater(project.document) };
}

export function getTargetShapeKind(target: CharacterArtMesh | CharacterDeformer): 'mesh' | 'warp' | 'rotation' {
  if ('type' in target) return target.type;
  return 'mesh';
}

export function findKeyformTarget(
  document: CharacterModelDocument,
  targetKind: KeyformTargetKind,
  targetId: string,
): CharacterArtMesh | CharacterDeformer | undefined {
  if (targetKind === 'mesh') {
    return document.artMeshes.find((item) => item.id === targetId);
  }
  return document.deformers.find((item) => item.id === targetId);
}

export function listKeyformTargets(document: CharacterModelDocument): KeyformTargetInfo[] {
  const result: KeyformTargetInfo[] = [];
  for (const mesh of document.artMeshes) {
    result.push({
      kind: 'mesh',
      id: mesh.id,
      shapeKind: 'mesh',
      name: mesh.name || mesh.id,
    });
  }
  for (const deformer of document.deformers) {
    result.push({
      kind: 'deformer',
      id: deformer.id,
      shapeKind: deformer.type,
      name: deformer.name || deformer.id,
    });
  }
  return result;
}

function replaceTargetInDocument(
  document: CharacterModelDocument,
  targetKind: KeyformTargetKind,
  target: CharacterArtMesh | CharacterDeformer,
): CharacterModelDocument {
  if (targetKind === 'mesh') {
    return {
      ...document,
      artMeshes: document.artMeshes.map((item) => (item.id === target.id ? (target as CharacterArtMesh) : item)),
    };
  }
  return {
    ...document,
    deformers: document.deformers.map((item) => (item.id === target.id ? (target as CharacterDeformer) : item)),
  };
}

export function getTargetBindings(target: CharacterArtMesh | CharacterDeformer): CharacterBinding[] {
  return target.bindings ?? [];
}

export function getTargetKeyformCount(target: CharacterArtMesh | CharacterDeformer): number {
  return target.keyforms?.length ?? 0;
}

/** 绑定笛卡尔积（绑定顺序为外层→内层；值对象仅含已绑定参数） */
export function buildBindingCombos(bindings: readonly CharacterBinding[]): Array<Record<string, number>> {
  if (bindings.length === 0) return [];
  let combos: Array<Record<string, number>> = [{}];
  for (const binding of bindings) {
    const next: Array<Record<string, number>> = [];
    for (const combo of combos) {
      for (const key of binding.keys) {
        next.push({ ...combo, [binding.parameter]: key });
      }
    }
    combos = next;
  }
  return combos;
}

export function countBindingCombos(bindings: readonly CharacterBinding[]): number {
  if (bindings.length === 0) return 0;
  let total = 1;
  for (const binding of bindings) total *= Math.max(0, binding.keys.length);
  return total;
}

export function validateBindings(
  bindings: readonly CharacterBinding[],
  parameters: readonly CharacterParameterDef[],
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (bindings.length === 0) {
    return { ok: true, errors };
  }
  if (bindings.length > MAX_BINDINGS_PER_TARGET) {
    errors.push(`每个目标最多绑定 ${MAX_BINDINGS_PER_TARGET} 个参数（当前 ${bindings.length} 个）`);
  }
  const paramMap = new Map(parameters.map((def) => [def.id, def]));
  const seen = new Set<string>();
  bindings.forEach((binding, index) => {
    const def = paramMap.get(binding.parameter);
    if (!def) {
      errors.push(`绑定 #${index + 1} 引用了未声明的参数「${binding.parameter}」`);
      return;
    }
    if (seen.has(binding.parameter)) {
      errors.push(`参数「${binding.parameter}」被重复绑定`);
    }
    seen.add(binding.parameter);
    if (binding.keys.length < MIN_KEYS_PER_AXIS || binding.keys.length > MAX_KEYS_PER_AXIS) {
      errors.push(
        `参数「${binding.parameter}」的 key 数量必须在 ${MIN_KEYS_PER_AXIS}~${MAX_KEYS_PER_AXIS} 个之间（当前 ${binding.keys.length} 个）`,
      );
      return;
    }
    for (let i = 0; i < binding.keys.length; i += 1) {
      const key = binding.keys[i];
      if (!isFiniteNumber(key)) {
        errors.push(`参数「${binding.parameter}」的 key[${i}] 不是有限数字`);
        continue;
      }
      if (key < def.min - EPSILON || key > def.max + EPSILON) {
        errors.push(`参数「${binding.parameter}」的 key ${key} 超出范围 [${def.min}, ${def.max}]`);
      }
      if (i > 0 && isFiniteNumber(binding.keys[i - 1]) && key <= (binding.keys[i - 1] as number) + EPSILON) {
        errors.push(`参数「${binding.parameter}」的 key 必须严格递增（${binding.keys[i - 1]} → ${key}）`);
      }
    }
    if (!binding.keys.some((key) => isFiniteNumber(key) && approxEqual(key, def.default))) {
      errors.push(`参数「${binding.parameter}」的 key 列表必须包含默认值 ${def.default}`);
    }
  });
  const combos = countBindingCombos(bindings);
  if (combos > MAX_KEYFORMS) {
    errors.push(`关键形组合数 ${combos} 超过上限 ${MAX_KEYFORMS}（请减少参数或 key 数量）`);
  }
  return { ok: errors.length === 0, errors };
}

/** 为绑定参数生成建议 key 列表：包含 min / default / max 且去重递增 */
export function suggestBindingKeys(def: CharacterParameterDef): number[] {
  const keys = [def.min, def.default, def.max].filter(isFiniteNumber).sort((a, b) => a - b);
  const result: number[] = [];
  for (const key of keys) {
    if (result.length === 0 || !approxEqual(result[result.length - 1] as number, key)) {
      result.push(key);
    }
  }
  return result;
}

/** 解析 key 文本输入（支持逗号、中文逗号、空格分隔） */
export function parseBindingKeysInput(text: string): { ok: true; keys: number[] } | { ok: false; error: string } {
  const parts = text
    .split(/[\s,，、;；]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return { ok: false, error: '请输入至少两个 key（用逗号分隔）' };
  const keys: number[] = [];
  for (const part of parts) {
    const value = Number(part);
    if (!Number.isFinite(value)) return { ok: false, error: `key「${part}」不是有效数字` };
    keys.push(value);
  }
  return { ok: true, keys };
}

export function formatBindingKeys(keys: readonly number[]): string {
  return keys.join(', ');
}

function normalizeRotationTransform(transform: CharacterRotationTransform | undefined): ThreeDTransform {
  return {
    x: isFiniteNumber(transform?.x) ? transform.x : 0,
    y: isFiniteNumber(transform?.y) ? transform.y : 0,
    rotation: isFiniteNumber(transform?.rotation) ? transform.rotation : 0,
    scaleX: isFiniteNumber(transform?.scaleX) ? transform.scaleX : 1,
    scaleY: isFiniteNumber(transform?.scaleY) ? transform.scaleY : 1,
  };
}

function rotationTuple(transform: CharacterRotationTransform | undefined): number[] {
  const normalized = normalizeRotationTransform(transform);
  return [normalized.x, normalized.y, normalized.rotation, normalized.scaleX, normalized.scaleY];
}

function rotationFromTuple(tuple: readonly number[]): ThreeDTransform {
  return {
    x: tuple[0] ?? 0,
    y: tuple[1] ?? 0,
    rotation: tuple[2] ?? 0,
    scaleX: tuple[3] ?? 1,
    scaleY: tuple[4] ?? 1,
  };
}

function cloneNumbers(values: readonly number[]): number[] {
  return Array.from(values, (value) => (Number.isFinite(value) ? value : 0));
}

function defaultShapeTuple(
  target: CharacterArtMesh | CharacterDeformer,
): { kind: 'mesh' | 'warp' | 'rotation'; values: number[] } {
  if ('type' in target) {
    if (target.type === 'warp') {
      return { kind: 'warp', values: warpGridPoints(target.bounds, target.cols, target.rows) };
    }
    return { kind: 'rotation', values: rotationTuple(target.restTransform) };
  }
  return { kind: 'mesh', values: cloneNumbers(target.vertices) };
}

function existingShapeTuple(
  target: CharacterArtMesh | CharacterDeformer,
  index: number,
): { values: number[]; valuesMap: Record<string, number> } | null {
  if ('type' in target) {
    if (target.type === 'warp') {
      const keyform = target.keyforms?.[index];
      if (!keyform) return null;
      return { values: cloneNumbers(keyform.points), valuesMap: keyform.values };
    }
    const keyform = target.keyforms?.[index];
    if (!keyform) return null;
    return { values: rotationTuple(keyform.transform), valuesMap: keyform.values };
  }
  const keyform = target.keyforms?.[index];
  if (!keyform) return null;
  return { values: cloneNumbers(keyform.vertices), valuesMap: keyform.values };
}

function shapeLengthForTarget(target: CharacterArtMesh | CharacterDeformer): number {
  return defaultShapeTuple(target).values.length;
}

function buildTargetWithKeyforms(
  target: CharacterArtMesh | CharacterDeformer,
  bindings: CharacterBinding[] | undefined,
  keyformValues: Array<{ values: Record<string, number>; shape: number[] }>,
): CharacterArtMesh | CharacterDeformer {
  if ('type' in target) {
    if (target.type === 'warp') {
      const next: CharacterWarpDeformer = { ...target };
      if (bindings && bindings.length > 0) {
        next.bindings = bindings.map((binding) => ({ parameter: binding.parameter, keys: [...binding.keys] }));
        next.keyforms = keyformValues.map((item) => ({
          values: { ...item.values },
          points: cloneNumbers(item.shape),
        }));
      } else {
        delete next.bindings;
        delete next.keyforms;
      }
      return next;
    }
    const next: CharacterRotationDeformer = { ...target };
    if (bindings && bindings.length > 0) {
      next.bindings = bindings.map((binding) => ({ parameter: binding.parameter, keys: [...binding.keys] }));
      next.keyforms = keyformValues.map((item) => ({
        values: { ...item.values },
        transform: rotationFromTuple(item.shape),
      }));
    } else {
      delete next.bindings;
      delete next.keyforms;
    }
    return next;
  }
  const next: CharacterArtMesh = { ...target };
  if (bindings && bindings.length > 0) {
    next.bindings = bindings.map((binding) => ({ parameter: binding.parameter, keys: [...binding.keys] }));
    next.keyforms = keyformValues.map((item) => ({
      values: { ...item.values },
      vertices: cloneNumbers(item.shape),
    }));
  } else {
    delete next.bindings;
    delete next.keyforms;
  }
  return next;
}

/** 比较组合与已有 keyform 的 values 在全部 binding 参数上的距离（归一化） */
function comboDistanceToExisting(
  combo: Record<string, number>,
  existingValues: Record<string, number>,
  bindings: readonly CharacterBinding[],
  paramMap: ReadonlyMap<string, CharacterParameterDef>,
): number {
  let total = 0;
  const bindingParams = new Set(bindings.map((binding) => binding.parameter));
  for (const binding of bindings) {
    const def = paramMap.get(binding.parameter);
    const span = def ? Math.max(1e-6, def.max - def.min) : 1;
    const targetValue = combo[binding.parameter] ?? def?.default ?? 0;
    const otherValue = isFiniteNumber(existingValues[binding.parameter])
      ? (existingValues[binding.parameter] as number)
      : (def?.default ?? targetValue);
    total += Math.abs(targetValue - otherValue) / span;
  }
  for (const [paramId, rawValue] of Object.entries(existingValues)) {
    if (bindingParams.has(paramId) || !isFiniteNumber(rawValue)) continue;
    const def = paramMap.get(paramId);
    const span = def ? Math.max(1e-6, def.max - def.min) : 1;
    const defaultValue = def?.default ?? rawValue;
    total += 0.25 * (Math.abs(rawValue - defaultValue) / span);
  }
  return total;
}

function isDefaultCombo(
  combo: Record<string, number>,
  bindings: readonly CharacterBinding[],
  paramMap: ReadonlyMap<string, CharacterParameterDef>,
): boolean {
  return bindings.every((binding) => {
    const def = paramMap.get(binding.parameter);
    const expected = def?.default ?? binding.keys[0] ?? 0;
    return approxEqual(combo[binding.parameter] ?? 0, expected);
  });
}

/**
 * 依据 bindings 重建完整关键形网格：
 * - 默认组合关键形强制同步为静止数据（mesh.vertices / warp 规则网格 / rotation.restTransform 完整五元组）；
 * - 已有组合保留原形状（即使参数 id / key 数量调整），新增组合从最接近的已有关键形克隆，首次生成使用默认形状；
 * - bindings 为空时移除 bindings 与 keyforms。
 */
export function rebuildKeyformsForTarget<T extends CharacterArtMesh | CharacterDeformer>(
  target: T,
  bindings: readonly CharacterBinding[],
  parameters: readonly CharacterParameterDef[],
): T {
  if (bindings.length === 0) {
    return buildTargetWithKeyforms(target, undefined, []) as T;
  }
  const paramMap = new Map(parameters.map((def) => [def.id, def]));
  const combos = buildBindingCombos(bindings);
  const defaultShape = defaultShapeTuple(target);
  const shapeLength = shapeLengthForTarget(target);
  const existingKeyforms = target.keyforms ?? [];
  const existingShapes: Array<{ values: number[]; valuesMap: Record<string, number> }> = [];
  for (let index = 0; index < existingKeyforms.length; index += 1) {
    const shape = existingShapeTuple(target, index);
    if (!shape) continue;
    // 形状长度不匹配的历史数据不直接沿用，避免生成非法关键形
    const usable = shape.values.length === shapeLength ? shape.values : defaultShape.values;
    existingShapes.push({ values: usable, valuesMap: shape.valuesMap });
  }

  const keyformValues = combos.map((combo) => {
    if (isDefaultCombo(combo, bindings, paramMap)) {
      return { values: { ...combo }, shape: cloneNumbers(defaultShape.values) };
    }
    let bestIndex = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let index = 0; index < existingShapes.length; index += 1) {
      const candidate = existingShapes[index];
      if (!candidate) continue;
      const distance = comboDistanceToExisting(combo, candidate.valuesMap, bindings, paramMap);
      if (distance < bestDistance - 1e-12) {
        bestDistance = distance;
        bestIndex = index;
      }
    }
    const chosen = bestIndex >= 0 ? existingShapes[bestIndex] : undefined;
    const shape = chosen && chosen.values.length === shapeLength ? chosen.values : defaultShape.values;
    return { values: { ...combo }, shape: cloneNumbers(shape) };
  });

  return buildTargetWithKeyforms(target, [...bindings], keyformValues) as T;
}

export interface SetTargetBindingsSuccess {
  project: CharacterModelProject;
  target: CharacterArtMesh | CharacterDeformer;
  keyformCount: number;
  created: number;
  removed: number;
  warnings: string[];
}

export function setTargetBindings(
  project: CharacterModelProject,
  targetKind: KeyformTargetKind,
  targetId: string,
  bindings: readonly CharacterBinding[],
): KeyformOpResult<SetTargetBindingsSuccess> {
  const document = project.document;
  const target = findKeyformTarget(document, targetKind, targetId);
  if (!target) return { ok: false, error: `找不到${targetKind === 'mesh' ? ' ArtMesh' : '变形器'}「${targetId}」` };
  const sanitized = bindings.map((binding) => ({
    parameter: binding.parameter,
    keys: binding.keys.filter(isFiniteNumber),
  }));
  if (sanitized.length > 0) {
    const validation = validateBindings(sanitized, document.parameters);
    if (!validation.ok) return { ok: false, error: validation.errors[0] ?? '绑定配置不合法' };
  }
  const previousCount = getTargetKeyformCount(target);
  const nextTarget = rebuildKeyformsForTarget(target, sanitized, document.parameters);
  const nextCount = getTargetKeyformCount(nextTarget);
  const warnings: string[] = [];
  if (sanitized.length === 0 && previousCount > 0) {
    warnings.push(`已移除绑定并清理 ${previousCount} 个关键形`);
  } else if (nextCount > previousCount) {
    warnings.push(`已补全 ${nextCount - previousCount} 个缺失关键形`);
  } else if (nextCount < previousCount) {
    warnings.push(`已移除 ${previousCount - nextCount} 个多余关键形`);
  }
  const nextProject = mapDocument(project, (doc) => replaceTargetInDocument(doc, targetKind, nextTarget));
  return {
    ok: true,
    project: nextProject,
    target: nextTarget,
    keyformCount: nextCount,
    created: Math.max(0, nextCount - previousCount),
    removed: Math.max(0, previousCount - nextCount),
    warnings,
  };
}

export function repairTargetKeyforms(
  project: CharacterModelProject,
  targetKind: KeyformTargetKind,
  targetId: string,
): KeyformOpResult<SetTargetBindingsSuccess> {
  const target = findKeyformTarget(project.document, targetKind, targetId);
  if (!target) return { ok: false, error: `找不到目标「${targetId}」` };
  const bindings = getTargetBindings(target);
  if (bindings.length === 0) return { ok: false, error: '该目标尚未绑定参数，无法生成关键形网格' };
  const validation = validateBindings(bindings, project.document.parameters);
  if (!validation.ok) return { ok: false, error: validation.errors[0] ?? '绑定配置不合法' };
  return setTargetBindings(project, targetKind, targetId, bindings);
}

export function findDefaultKeyformIndexForTarget(
  target: CharacterArtMesh | CharacterDeformer,
  parameters: readonly CharacterParameterDef[],
): number {
  const defaults: Record<string, number> = {};
  for (const def of parameters) defaults[def.id] = def.default;
  const bindings = target.bindings ?? [];
  if (bindings.length === 0 || !target.keyforms || target.keyforms.length === 0) return -1;
  for (let index = 0; index < target.keyforms.length; index += 1) {
    const values = target.keyforms[index]?.values ?? {};
    const matches = bindings.every((binding) => {
      const expected = defaults[binding.parameter] ?? binding.keys[0] ?? 0;
      const actual = values[binding.parameter];
      return isFiniteNumber(actual) && approxEqual(actual, expected);
    });
    if (matches) return index;
  }
  return -1;
}

export function findKeyformIndexByValues(
  bindings: readonly CharacterBinding[],
  keyforms: ReadonlyArray<{ values: Record<string, number> }> | undefined,
  values: Readonly<Record<string, number>>,
  tolerance = APPROX_TOLERANCE,
): number {
  if (!keyforms || keyforms.length === 0 || bindings.length === 0) return -1;
  for (let index = 0; index < keyforms.length; index += 1) {
    const entry = keyforms[index]?.values ?? {};
    const matches = bindings.every((binding) => {
      const expected = values[binding.parameter];
      const actual = entry[binding.parameter];
      return (
        isFiniteNumber(expected) &&
        isFiniteNumber(actual) &&
        Math.abs(expected - actual) <= tolerance
      );
    });
    if (matches) return index;
  }
  return -1;
}

/** 按参数取值定位关键形；所有绑定参数必须精确落在 key 上 */
export function findKeyformIndexForParameters(
  target: CharacterArtMesh | CharacterDeformer,
  parameterValues: Readonly<Record<string, number>>,
  parameters: readonly CharacterParameterDef[],
  tolerance = APPROX_TOLERANCE,
): number {
  const bindings = target.bindings ?? [];
  if (bindings.length === 0) return -1;
  const effective: Record<string, number> = {};
  for (const binding of bindings) {
    const def = parameters.find((item) => item.id === binding.parameter);
    const raw = parameterValues[binding.parameter];
    effective[binding.parameter] = isFiniteNumber(raw) ? raw : (def?.default ?? binding.keys[0] ?? 0);
  }
  return findKeyformIndexByValues(bindings, target.keyforms, effective, tolerance);
}

export interface RecordKeyformSuccess {
  project: CharacterModelProject;
  target: CharacterArtMesh | CharacterDeformer;
  keyformIndex: number;
  values: Record<string, number>;
  addedKeys: string[];
  keyformCount: number;
}

/**
 * 记录当前参数姿态为关键形：
 * - 当前参数值若不在绑定 key 列表中且该轴 key 未满 5 个，则自动插入该 key；
 * - 重建关键形网格（新组合从最近关键形克隆）并定位到对应关键形；
 * - 当前参数值必须落在参数范围内（越界会被夹持到范围）。
 */
export function recordCurrentParametersAsKeyform(
  project: CharacterModelProject,
  targetKind: KeyformTargetKind,
  targetId: string,
  parameterValues: Readonly<Record<string, number>>,
): KeyformOpResult<RecordKeyformSuccess> {
  const document = project.document;
  const target = findKeyformTarget(document, targetKind, targetId);
  if (!target) return { ok: false, error: `找不到目标「${targetId}」` };
  const bindings = getTargetBindings(target);
  if (bindings.length === 0) {
    return { ok: false, error: '请先为该目标绑定参数，再记录当前姿态为关键形' };
  }
  const paramMap = new Map(document.parameters.map((def) => [def.id, def]));
  const addedKeys: string[] = [];
  const nextBindings: CharacterBinding[] = [];
  const comboValues: Record<string, number> = {};
  for (const binding of bindings) {
    const def = paramMap.get(binding.parameter);
    if (!def) return { ok: false, error: `绑定引用了未声明的参数「${binding.parameter}」` };
    const raw = parameterValues[binding.parameter];
    const value = roundNumber(
      Math.min(def.max, Math.max(def.min, isFiniteNumber(raw) ? raw : def.default)),
    );
    comboValues[binding.parameter] = value;
    const keys = [...binding.keys];
    if (!keys.some((key) => approxEqual(key, value))) {
      if (keys.length >= MAX_KEYS_PER_AXIS) {
        return {
          ok: false,
          error: `参数「${binding.parameter}」已有 ${MAX_KEYS_PER_AXIS} 个 key，无法新增当前值 ${value}`,
        };
      }
      keys.push(value);
      keys.sort((a, b) => a - b);
      addedKeys.push(`${binding.parameter}=${value}`);
    }
    nextBindings.push({ parameter: binding.parameter, keys });
  }
  const validation = validateBindings(nextBindings, document.parameters);
  if (!validation.ok) return { ok: false, error: validation.errors[0] ?? '绑定配置不合法' };
  const nextTarget = rebuildKeyformsForTarget(target, nextBindings, document.parameters);
  const keyformIndex = findKeyformIndexByValues(nextBindings, nextTarget.keyforms, comboValues);
  if (keyformIndex < 0) return { ok: false, error: '未找到与当前参数匹配的关键形' };
  const nextProject = mapDocument(project, (doc) => replaceTargetInDocument(doc, targetKind, nextTarget));
  const normalizedValues: Record<string, number> = {};
  for (const binding of nextBindings) {
    const keyform = nextTarget.keyforms?.[keyformIndex];
    const value = keyform?.values[binding.parameter];
    if (isFiniteNumber(value)) normalizedValues[binding.parameter] = value;
  }
  return {
    ok: true,
    project: nextProject,
    target: nextTarget,
    keyformIndex,
    values: normalizedValues,
    addedKeys,
    keyformCount: getTargetKeyformCount(nextTarget),
  };
}

export function isDefaultKeyformIndex(
  target: CharacterArtMesh | CharacterDeformer,
  keyformIndex: number,
  parameters: readonly CharacterParameterDef[],
): boolean {
  return findDefaultKeyformIndexForTarget(target, parameters) === keyformIndex;
}

export function copyKeyformShape(
  target: CharacterArtMesh | CharacterDeformer,
  keyformIndex: number,
): KeyformOpResult<{ shape: KeyformShape }> {
  const keyforms = target.keyforms ?? [];
  if (keyforms.length === 0) return { ok: false, error: '该目标没有关键形，无法复制' };
  if (!Number.isInteger(keyformIndex) || keyformIndex < 0 || keyformIndex >= keyforms.length) {
    return { ok: false, error: '请先选择要复制的关键形' };
  }
  if ('type' in target) {
    if (target.type === 'warp') {
      const keyform = target.keyforms?.[keyformIndex];
      if (!keyform) return { ok: false, error: '关键形不存在' };
      return { ok: true, shape: { kind: 'warp', points: cloneNumbers(keyform.points) } };
    }
    const keyform = target.keyforms?.[keyformIndex];
    if (!keyform) return { ok: false, error: '关键形不存在' };
    return { ok: true, shape: { kind: 'rotation', transform: normalizeRotationTransform(keyform.transform) } };
  }
  const keyform = target.keyforms?.[keyformIndex];
  if (!keyform) return { ok: false, error: '关键形不存在' };
  return { ok: true, shape: { kind: 'mesh', vertices: cloneNumbers(keyform.vertices) } };
}

function validateShapeNumbers(values: readonly number[], expectedLength: number, label: string): string | null {
  if (values.length !== expectedLength) {
    return `${label}数量 ${values.length / 2} 与目标 ${expectedLength / 2} 不一致，无法粘贴`;
  }
  if (values.some((value) => !isFiniteNumber(value))) return `${label}包含非法数值`;
  return null;
}

export interface PasteKeyformSuccess {
  project: CharacterModelProject;
  target: CharacterArtMesh | CharacterDeformer;
  defaultSynced: boolean;
}

/** 粘贴关键形形状；默认组合会同步静态数据（默认 grid 不可粘贴，需调整 bounds/cols/rows） */
export function pasteKeyformShape(
  project: CharacterModelProject,
  targetKind: KeyformTargetKind,
  targetId: string,
  keyformIndex: number,
  shape: KeyformShape,
): KeyformOpResult<PasteKeyformSuccess> {
  const document = project.document;
  const target = findKeyformTarget(document, targetKind, targetId);
  if (!target) return { ok: false, error: `找不到目标「${targetId}」` };
  const keyforms = target.keyforms ?? [];
  if (keyforms.length === 0) return { ok: false, error: '该目标没有关键形，无法粘贴' };
  if (!Number.isInteger(keyformIndex) || keyformIndex < 0 || keyformIndex >= keyforms.length) {
    return { ok: false, error: '请先选择要粘贴到的关键形' };
  }
  const shapeKind = getTargetShapeKind(target);
  if (shape.kind !== shapeKind) {
    const label = { mesh: 'ArtMesh', warp: 'Warp', rotation: 'Rotation' } as const;
    return { ok: false, error: `剪贴板形状类型（${label[shape.kind]}）与当前目标（${label[shapeKind]}）不一致` };
  }
  const defaultIndex = findDefaultKeyformIndexForTarget(target, document.parameters);
  const isDefault = defaultIndex === keyformIndex;
  if (shape.kind === 'mesh') {
    if (isDefault) {
      return { ok: false, error: '默认关键形与静止网格 vertices 绑定，请直接编辑网格顶点而非粘贴' };
    }
    const mesh = target as CharacterArtMesh;
    const error = validateShapeNumbers(shape.vertices, mesh.vertices.length, '顶点');
    if (error) return { ok: false, error };
    const next: CharacterArtMesh = {
      ...mesh,
      keyforms: (mesh.keyforms ?? []).map((keyform, index) =>
        index === keyformIndex ? { ...keyform, vertices: cloneNumbers(shape.vertices) } : keyform,
      ),
    };
    const nextProject = mapDocument(project, (doc) => replaceTargetInDocument(doc, targetKind, next));
    return { ok: true, project: nextProject, target: next, defaultSynced: false };
  }
  if (shape.kind === 'warp') {
    if (isDefault) {
      return { ok: false, error: '默认关键形必须等于 bounds 内的规则网格，请调整 bounds / 网格尺寸后编辑其他关键形' };
    }
    const warp = target as CharacterWarpDeformer;
    const expected = warp.cols * warp.rows * 2;
    const error = validateShapeNumbers(shape.points, expected, '控制点');
    if (error) return { ok: false, error };
    const next: CharacterWarpDeformer = {
      ...warp,
      keyforms: (warp.keyforms ?? []).map((keyform, index) =>
        index === keyformIndex ? { ...keyform, points: cloneNumbers(shape.points) } : keyform,
      ),
    };
    const nextProject = mapDocument(project, (doc) => replaceTargetInDocument(doc, targetKind, next));
    return { ok: true, project: nextProject, target: next, defaultSynced: false };
  }
  const transform = normalizeRotationTransform(shape.transform);
  const tuple = rotationTuple(transform);
  if (tuple.some((value) => !isFiniteNumber(value))) return { ok: false, error: '旋转变换包含非法数值' };
  const rotation = target as CharacterRotationDeformer;
  const nextKeyforms = (rotation.keyforms ?? []).map((keyform, index) =>
    index === keyformIndex ? { ...keyform, transform: { ...transform } } : keyform,
  );
  const next: CharacterRotationDeformer = {
    ...rotation,
    keyforms: nextKeyforms,
    ...(isDefault ? { restTransform: { ...transform } } : {}),
  };
  const nextProject = mapDocument(project, (doc) => replaceTargetInDocument(doc, targetKind, next));
  return { ok: true, project: nextProject, target: next, defaultSynced: isDefault };
}

export interface ResetKeyformSuccess {
  project: CharacterModelProject;
  target: CharacterArtMesh | CharacterDeformer;
}

/** 重置关键形为默认形状（mesh 静止顶点 / warp 规则网格 / rotation restTransform） */
export function resetKeyformShape(
  project: CharacterModelProject,
  targetKind: KeyformTargetKind,
  targetId: string,
  keyformIndex: number,
): KeyformOpResult<ResetKeyformSuccess> {
  const document = project.document;
  const target = findKeyformTarget(document, targetKind, targetId);
  if (!target) return { ok: false, error: `找不到目标「${targetId}」` };
  const keyforms = target.keyforms ?? [];
  if (keyforms.length === 0) return { ok: false, error: '该目标没有关键形，无法重置' };
  if (!Number.isInteger(keyformIndex) || keyformIndex < 0 || keyformIndex >= keyforms.length) {
    return { ok: false, error: '请先选择要重置的关键形' };
  }
  const defaultShape = defaultShapeTuple(target);
  const defaultIndex = findDefaultKeyformIndexForTarget(target, document.parameters);
  let next: CharacterArtMesh | CharacterDeformer;
  if ('type' in target) {
    if (target.type === 'warp') {
      next = {
        ...target,
        keyforms: (target.keyforms ?? []).map((keyform, index) =>
          index === keyformIndex ? { ...keyform, points: cloneNumbers(defaultShape.values) } : keyform,
        ),
      };
    } else {
      const transform = rotationFromTuple(defaultShape.values);
      next = {
        ...target,
        keyforms: (target.keyforms ?? []).map((keyform, index) =>
          index === keyformIndex ? { ...keyform, transform: { ...transform } } : keyform,
        ),
        ...(defaultIndex >= 0 && defaultIndex === keyformIndex ? { restTransform: { ...transform } } : {}),
      };
    }
  } else {
    const mesh = target as CharacterArtMesh;
    const vertices = cloneNumbers(mesh.vertices);
    next = {
      ...mesh,
      keyforms: (mesh.keyforms ?? []).map((keyform, index) =>
        index === keyformIndex ? { ...keyform, vertices: cloneNumbers(vertices) } : keyform,
      ),
    };
  }
  const nextProject = mapDocument(project, (doc) => replaceTargetInDocument(doc, targetKind, next));
  return { ok: true, project: nextProject, target: next };
}

/** 为选区目标生成新的绑定参数（默认 key 建议值）；返回 null 表示不可添加 */
export function buildNewBinding(
  def: CharacterParameterDef,
  existingBindings: readonly CharacterBinding[],
): KeyformOpResult<{ bindings: CharacterBinding[] }> {
  if (existingBindings.length >= MAX_BINDINGS_PER_TARGET) {
    return { ok: false, error: `每个目标最多绑定 ${MAX_BINDINGS_PER_TARGET} 个参数` };
  }
  if (existingBindings.some((binding) => binding.parameter === def.id)) {
    return { ok: false, error: `参数「${def.id}」已绑定` };
  }
  const keys = suggestBindingKeys(def);
  if (keys.length < MIN_KEYS_PER_AXIS) {
    return { ok: false, error: `参数「${def.id}」范围与默认值无法生成至少 ${MIN_KEYS_PER_AXIS} 个有效 key` };
  }
  const next = [...existingBindings, { parameter: def.id, keys }];
  const combos = countBindingCombos(next);
  if (combos > MAX_KEYFORMS) {
    return { ok: false, error: `添加该参数后关键形组合数 ${combos} 超过上限 ${MAX_KEYFORMS}` };
  }
  return { ok: true, bindings: next };
}

export function buildBindingKeyUpdate(
  bindings: readonly CharacterBinding[],
  index: number,
  keys: readonly number[],
): CharacterBinding[] {
  return bindings.map((binding, cursor) =>
    cursor === index ? { parameter: binding.parameter, keys: [...keys] } : { ...binding, keys: [...binding.keys] },
  );
}

export function removeBindingAt(
  bindings: readonly CharacterBinding[],
  index: number,
): CharacterBinding[] {
  return bindings.filter((_, cursor) => cursor !== index).map((binding) => ({
    parameter: binding.parameter,
    keys: [...binding.keys],
  }));
}

/** 常用标准参数（一键添加常用参数使用；其余标准参数可通过全量添加） */
export const COMMON_STANDARD_PARAMETER_IDS: readonly string[] = [
  'headAngleX',
  'headAngleY',
  'headAngleZ',
  'eyeOpenLeft',
  'eyeOpenRight',
  'eyeBallX',
  'eyeBallY',
  'mouthOpen',
  'mouthForm',
  'bodyAngleX',
  'bodyAngleY',
  'bodyAngleZ',
  'breath',
  'hairSwayFront',
  'hairSwaySide',
  'hairSwayBack',
] as const;

/** 生成自定义参数建议 id */
export function suggestCustomParameterId(existing: readonly CharacterParameterDef[], prefix = 'param'): string {
  return sanitizeModelId(prefix, 'param') === prefix
    ? createUnique(existing, prefix)
    : createUnique(existing, 'param');
}

function createUnique(existing: readonly CharacterParameterDef[], base: string): string {
  const used = new Set(existing.map((def) => def.id));
  let index = 1;
  while (used.has(`${base}${index}`)) index += 1;
  return `${base}${index}`;
}

/**
 * 用于与 meshOps.findDefaultKeyformIndex 兼容的薄包装：返回 target 默认关键形下标。
 * 保留给需要 mesh 语义的调用方。
 */
export function findDefaultMeshKeyformIndex(
  mesh: Pick<CharacterArtMesh, 'bindings' | 'keyforms'>,
  parameterDefaults?: Record<string, number>,
): number {
  return findDefaultKeyformIndex(mesh, parameterDefaults);
}
