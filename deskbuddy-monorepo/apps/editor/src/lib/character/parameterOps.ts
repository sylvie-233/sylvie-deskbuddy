/**
 * 参数面板纯逻辑（E-11）：
 * - 标准参数一键添加（常用 / 全量）、自定义参数增删改与即时校验；
 * - 标准参数范围/默认值/id 不可篡改；
 * - 修改参数范围/默认值或删除参数时检测引用（绑定、关键形、轨道、表情、物理），
 *   可选择联动夹持/清理引用并重建关键形网格；
 * - 参数 id 重命名级联更新全部引用。
 * 不依赖 DOM，可在 Node 中单测。
 */
import type {
  CharacterArtMesh,
  CharacterBinding,
  CharacterDeformer,
  CharacterModelDocument,
  CharacterParameterDef,
  CharacterPhysicsEntry,
} from '@deskbuddy/types';
import {
  CHARACTER_ID_PATTERN,
  CHARACTER_MODEL_LIMITS,
  STANDARD_PARAMETER_MAP,
  createStandardParameter,
} from '@deskbuddy/core';
import type { CharacterModelProject } from './projectModel';
import {
  COMMON_STANDARD_PARAMETER_IDS,
  getTargetBindings,
  rebuildKeyformsForTarget,
  type KeyformTargetKind,
} from './keyformOps';

export interface ParameterOpFailure {
  ok: false;
  error: string;
  /** 需要联动清理/夹持引用后重试 */
  needsCleanup?: boolean;
}

export type ParameterOpResult<T> = ({ ok: true } & T) | ParameterOpFailure;

export interface ParameterFields {
  id: string;
  label: string;
  min: number;
  max: number;
  default: number;
}

export interface ParameterPatch {
  id?: string;
  label?: string;
  min?: number;
  max?: number;
  default?: number;
}

export interface ParameterReferenceSummary {
  bindings: Array<{ targetKind: KeyformTargetKind; targetId: string }>;
  motionTracks: string[];
  expressions: string[];
  physicsInputs: string[];
  physicsOutputs: string[];
  total: number;
}

export interface ParameterChangeImpact {
  needsCleanup: boolean;
  messages: string[];
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function approxEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9;
}

function mapDocument(
  project: CharacterModelProject,
  updater: (document: CharacterModelDocument) => CharacterModelDocument,
): CharacterModelProject {
  return { ...project, document: updater(project.document) };
}

export function isStandardParameter(def: CharacterParameterDef): boolean {
  return def.standard === true || STANDARD_PARAMETER_MAP.has(def.id);
}

export function validateParameterFields(
  candidate: ParameterFields,
  existing: readonly CharacterParameterDef[],
  options: { ignoreId?: string; allowStandardId?: boolean } = {},
): string[] {
  const errors: string[] = [];
  const id = candidate.id.trim();
  const label = candidate.label.trim();
  if (!CHARACTER_ID_PATTERN.test(id)) {
    errors.push('参数 ID 需以字母开头，仅含字母、数字、下划线与连字符（1–32 字符）');
  }
  if (existing.some((def) => def.id === id && def.id !== options.ignoreId)) {
    errors.push(`参数 ID「${id}」已存在`);
  }
  if (!options.allowStandardId && STANDARD_PARAMETER_MAP.has(id) && id !== options.ignoreId) {
    errors.push(`参数 ID「${id}」为标准参数保留 ID，请使用标准参数库添加`);
  }
  if (label.length === 0) {
    errors.push('显示名称不能为空');
  } else if (label.length > 32) {
    errors.push('显示名称长度不能超过 32 个字符');
  }
  const { min, max, default: defaultValue } = candidate;
  if (!isFiniteNumber(min)) errors.push('min 必须是有限数字');
  if (!isFiniteNumber(max)) errors.push('max 必须是有限数字');
  if (!isFiniteNumber(defaultValue)) errors.push('default 必须是有限数字');
  if (isFiniteNumber(min) && isFiniteNumber(max) && min >= max) {
    errors.push('min 必须小于 max');
  }
  if (
    isFiniteNumber(min) &&
    isFiniteNumber(max) &&
    isFiniteNumber(defaultValue) &&
    min < max &&
    (defaultValue < min || defaultValue > max)
  ) {
    errors.push('default 必须在 [min, max] 范围内');
  }
  return errors;
}

export function suggestCustomParameterId(existing: readonly CharacterParameterDef[]): string {
  const used = new Set(existing.map((def) => def.id));
  let index = 1;
  while (used.has(`param${index}`)) index += 1;
  return `param${index}`;
}

export interface AddStandardParametersSuccess {
  project: CharacterModelProject;
  added: CharacterParameterDef[];
  skipped: string[];
}

export function addStandardParameters(
  project: CharacterModelProject,
  ids?: readonly string[],
): ParameterOpResult<AddStandardParametersSuccess> {
  const requested = ids ?? [...STANDARD_PARAMETER_MAP.keys()];
  const existingIds = new Set(project.document.parameters.map((def) => def.id));
  const added: CharacterParameterDef[] = [];
  const skipped: string[] = [];
  for (const id of requested) {
    if (!STANDARD_PARAMETER_MAP.has(id)) return { ok: false, error: `未知的标准参数「${id}」` };
    if (existingIds.has(id)) {
      skipped.push(id);
      continue;
    }
    const def = createStandardParameter(id);
    if (!def) continue;
    added.push(def);
    existingIds.add(id);
  }
  if (project.document.parameters.length + added.length > CHARACTER_MODEL_LIMITS.maxParameters) {
    return {
      ok: false,
      error: `参数数量将超过上限 ${CHARACTER_MODEL_LIMITS.maxParameters}`,
    };
  }
  if (added.length === 0) {
    return { ok: true, project, added, skipped };
  }
  return {
    ok: true,
    project: mapDocument(project, (doc) => ({
      ...doc,
      parameters: [...doc.parameters, ...added],
    })),
    added,
    skipped,
  };
}

export function addCommonStandardParameters(
  project: CharacterModelProject,
): ParameterOpResult<AddStandardParametersSuccess> {
  return addStandardParameters(project, COMMON_STANDARD_PARAMETER_IDS);
}

export function addAllStandardParameters(
  project: CharacterModelProject,
): ParameterOpResult<AddStandardParametersSuccess> {
  return addStandardParameters(project);
}

export interface CreateParameterSuccess {
  project: CharacterModelProject;
  parameter: CharacterParameterDef;
}

export function createCustomParameter(
  project: CharacterModelProject,
  input: ParameterFields,
): ParameterOpResult<CreateParameterSuccess> {
  const document = project.document;
  if (document.parameters.length >= CHARACTER_MODEL_LIMITS.maxParameters) {
    return { ok: false, error: `参数数量已达上限 ${CHARACTER_MODEL_LIMITS.maxParameters}` };
  }
  const candidate: ParameterFields = {
    id: input.id.trim(),
    label: input.label.trim(),
    min: input.min,
    max: input.max,
    default: input.default,
  };
  const errors = validateParameterFields(candidate, document.parameters);
  if (errors.length > 0) return { ok: false, error: errors[0] ?? '参数配置不合法' };
  const parameter: CharacterParameterDef = {
    id: candidate.id,
    label: candidate.label,
    min: candidate.min,
    max: candidate.max,
    default: candidate.default,
  };
  const nextProject = mapDocument(project, (doc) => ({
    ...doc,
    parameters: [...doc.parameters, parameter],
  }));
  return { ok: true, project: nextProject, parameter };
}

/** 汇总参数被哪些目标引用 */
export function getParameterReferences(
  document: CharacterModelDocument,
  parameterId: string,
): ParameterReferenceSummary {
  const bindings: Array<{ targetKind: KeyformTargetKind; targetId: string }> = [];
  for (const mesh of document.artMeshes) {
    if ((mesh.bindings ?? []).some((binding) => binding.parameter === parameterId)) {
      bindings.push({ targetKind: 'mesh', targetId: mesh.id });
    }
  }
  for (const deformer of document.deformers) {
    if ((deformer.bindings ?? []).some((binding) => binding.parameter === parameterId)) {
      bindings.push({ targetKind: 'deformer', targetId: deformer.id });
    }
  }
  const motionTracks: string[] = [];
  for (const motion of document.motions) {
    if ((motion.tracks ?? []).some((track) => track.parameter === parameterId)) {
      motionTracks.push(motion.id);
    }
  }
  const expressions: string[] = [];
  for (const expression of document.expressions) {
    if (parameterId in (expression.parameters ?? {})) expressions.push(expression.id);
  }
  const physicsInputs: string[] = [];
  const physicsOutputs: string[] = [];
  for (const entry of document.physics) {
    if ((entry.inputs ?? []).some((input) => input.parameter === parameterId)) {
      physicsInputs.push(entry.id);
    }
    if (entry.output === parameterId) physicsOutputs.push(entry.id);
  }
  return {
    bindings,
    motionTracks,
    expressions,
    physicsInputs,
    physicsOutputs,
    total:
      bindings.length +
      motionTracks.length +
      expressions.length +
      physicsInputs.length +
      physicsOutputs.length,
  };
}

/** 检查参数范围/默认值变化是否会破坏现有引用（需要联动清理） */
export function analyzeParameterChangeImpact(
  document: CharacterModelDocument,
  current: CharacterParameterDef,
  next: Pick<CharacterParameterDef, 'min' | 'max' | 'default'>,
): ParameterChangeImpact {
  const messages: string[] = [];
  const rangeChanged = !approxEqual(current.min, next.min) || !approxEqual(current.max, next.max);
  const defaultChanged = !approxEqual(current.default, next.default);
  if (!rangeChanged && !defaultChanged) return { needsCleanup: false, messages };

  const targets: Array<{ kind: KeyformTargetKind; id: string; bindings: CharacterBinding[] }> = [];
  for (const mesh of document.artMeshes) {
    if ((mesh.bindings ?? []).length > 0) {
      targets.push({ kind: 'mesh', id: mesh.id, bindings: mesh.bindings ?? [] });
    }
  }
  for (const deformer of document.deformers) {
    if ((deformer.bindings ?? []).length > 0) {
      targets.push({ kind: 'deformer', id: deformer.id, bindings: deformer.bindings ?? [] });
    }
  }

  let bindingOutOfRange = 0;
  let bindingMissingDefault = 0;
  let bindingDefaultSync = 0;
  for (const target of targets) {
    const binding = target.bindings.find((item) => item.parameter === current.id);
    if (!binding) continue;
    const outOfRange = binding.keys.some(
      (key) => !isFiniteNumber(key) || key < next.min - 1e-9 || key > next.max + 1e-9,
    );
    const missingDefault = !binding.keys.some((key) => isFiniteNumber(key) && approxEqual(key, next.default));
    if (outOfRange) bindingOutOfRange += 1;
    if (missingDefault) bindingMissingDefault += 1;
    if (defaultChanged) bindingDefaultSync += 1;
  }
  if (bindingOutOfRange > 0) {
    messages.push(`${bindingOutOfRange} 个目标绑定的 key 超出新范围 [${next.min}, ${next.max}]`);
  }
  if (bindingMissingDefault > 0) {
    messages.push(`${bindingMissingDefault} 个目标绑定的 key 列表不包含新默认值 ${next.default}`);
  }
  if (bindingDefaultSync > 0) {
    messages.push(`${bindingDefaultSync} 个目标的关键形默认组合需要同步为静止数据`);
  }
  let trackOut = 0;
  for (const motion of document.motions) {
    for (const track of motion.tracks ?? []) {
      if (track.parameter !== current.id) continue;
      for (const key of track.keys ?? []) {
        if (!isFiniteNumber(key.value) || key.value < next.min - 1e-9 || key.value > next.max + 1e-9) {
          trackOut += 1;
        }
      }
    }
  }
  if (trackOut > 0) messages.push(`${trackOut} 个动作关键帧数值超出新范围（需夹持）`);

  let expressionOut = 0;
  for (const expression of document.expressions) {
    const value = expression.parameters?.[current.id];
    if (typeof value === 'number' && (value < next.min - 1e-9 || value > next.max + 1e-9)) {
      expressionOut += 1;
    }
  }
  if (expressionOut > 0) messages.push(`${expressionOut} 个表情参数值超出新范围（需夹持）`);

  const targetCount = targets.filter((target) =>
    target.bindings.some((item) => item.parameter === current.id),
  ).length;
  const needsBindingsRebuild =
    targetCount > 0 && (defaultChanged || bindingOutOfRange > 0 || bindingMissingDefault > 0);
  return {
    needsCleanup: needsBindingsRebuild || trackOut > 0 || expressionOut > 0,
    messages,
  };
}

/** 将 key 列表限制到参数范围：去重、包含默认值、保持 2~5 个严格递增 key */
export function normalizeBindingKeysForParameter(
  keys: readonly number[],
  def: CharacterParameterDef,
): number[] {
  const clipped = keys
    .filter(isFiniteNumber)
    .map((key) => Math.min(def.max, Math.max(def.min, key)))
    .sort((a, b) => a - b);
  let unique: number[] = [];
  for (const key of clipped) {
    if (unique.length === 0 || Math.abs((unique[unique.length - 1] as number) - key) > 1e-9) {
      unique.push(key);
    }
  }
  if (!unique.some((key) => approxEqual(key, def.default))) {
    unique.push(def.default);
    unique.sort((a, b) => a - b);
  }
  if (unique.length < 2) {
    const fallback = approxEqual(def.default, def.min) ? def.max : def.min;
    unique.push(fallback);
    unique = unique
      .filter(
        (key, index, list) => index === 0 || Math.abs((list[index - 1] as number) - key) > 1e-9,
      )
      .sort((a, b) => a - b);
  }
  if (unique.length > CHARACTER_MODEL_LIMITS.maxKeysPerAxis) {
    const kept: number[] = [def.default];
    for (const candidate of [unique[0] as number, unique[unique.length - 1] as number, ...unique]) {
      if (kept.length >= CHARACTER_MODEL_LIMITS.maxKeysPerAxis) break;
      if (!kept.some((item) => Math.abs(item - candidate) <= 1e-9)) kept.push(candidate);
    }
    unique = kept.sort((a, b) => a - b);
  }
  return unique;
}

function clampTrackValues(
  document: CharacterModelDocument,
  parameterId: string,
  def: CharacterParameterDef,
): { document: CharacterModelDocument; count: number } {
  let count = 0;
  const motions = document.motions.map((motion) => {
    let changed = false;
    const tracks = (motion.tracks ?? []).map((track) => {
      if (track.parameter !== parameterId) return track;
      const keys = (track.keys ?? []).map((key) => {
        if (!isFiniteNumber(key.value)) return key;
        const clamped = Math.min(def.max, Math.max(def.min, key.value));
        if (clamped !== key.value) {
          count += 1;
          changed = true;
          return { ...key, value: clamped };
        }
        return key;
      });
      return changed ? { ...track, keys } : track;
    });
    return changed ? { ...motion, tracks } : motion;
  });
  return { document: { ...document, motions }, count };
}

function clampExpressionValues(
  document: CharacterModelDocument,
  parameterId: string,
  def: CharacterParameterDef,
): { document: CharacterModelDocument; count: number } {
  let count = 0;
  const expressions = document.expressions.map((expression) => {
    const value = expression.parameters?.[parameterId];
    if (typeof value !== 'number') return expression;
    const clamped = Math.min(def.max, Math.max(def.min, value));
    if (clamped === value) return expression;
    count += 1;
    return {
      ...expression,
      parameters: { ...expression.parameters, [parameterId]: clamped },
    };
  });
  return { document: { ...document, expressions }, count };
}

function renameParameterReferences(
  document: CharacterModelDocument,
  oldId: string,
  newId: string,
): { document: CharacterModelDocument; count: number } {
  let count = 0;

  const renameBindings = (bindings: CharacterBinding[] | undefined): CharacterBinding[] | undefined => {
    if (!bindings) return bindings;
    return bindings.map((binding) => {
      if (binding.parameter !== oldId) return binding;
      count += 1;
      return { ...binding, parameter: newId };
    });
  };

  const renameValues = (values: Record<string, number>): Record<string, number> => {
    if (!(oldId in values)) return values;
    const next: Record<string, number> = {};
    for (const [key, value] of Object.entries(values)) {
      if (key === oldId) {
        next[newId] = value;
        count += 1;
      } else {
        next[key] = value;
      }
    }
    return next;
  };

  const renameTarget = <T extends CharacterArtMesh | CharacterDeformer>(target: T): T => {
    const nextBindings = renameBindings(target.bindings);
    const bindingsChanged = nextBindings !== target.bindings;
    let keyforms = target.keyforms;
    if (keyforms) {
      let changed = false;
      const mapped = keyforms.map((keyform) => {
        const values = renameValues(keyform.values);
        if (values !== keyform.values) changed = true;
        return values === keyform.values ? keyform : { ...keyform, values };
      });
      if (changed) keyforms = mapped as NonNullable<T['keyforms']>;
    }
    if (!bindingsChanged && keyforms === target.keyforms) return target;
    return {
      ...target,
      ...(nextBindings !== undefined ? { bindings: nextBindings } : {}),
      ...(keyforms !== undefined ? { keyforms } : {}),
    } as T;
  };

  const artMeshes = document.artMeshes.map(renameTarget);
  const deformers = document.deformers.map(renameTarget);
  const motions = document.motions.map((motion) => {
    let changed = false;
    const tracks = (motion.tracks ?? []).map((track) => {
      if (track.parameter !== oldId) return track;
      changed = true;
      count += 1;
      return { ...track, parameter: newId };
    });
    return changed ? { ...motion, tracks } : motion;
  });
  const expressions = document.expressions.map((expression) => {
    if (!(oldId in expression.parameters)) return expression;
    count += 1;
    return { ...expression, parameters: renameValues(expression.parameters) };
  });
  const physics = document.physics.map((entry) => {
    let changed = false;
    let inputs = entry.inputs ?? [];
    if (inputs.some((input) => input.parameter === oldId)) {
      inputs = inputs.map((input) => {
        if (input.parameter !== oldId) return input;
        changed = true;
        count += 1;
        return { ...input, parameter: newId };
      });
    }
    let output = entry.output;
    if (output === oldId) {
      output = newId;
      changed = true;
      count += 2; // 输出引用计 2 便于与输入区分（仅用于提示计数）
    }
    if (!changed) return entry;
    return { ...entry, inputs, output };
  });
  return {
    document: { ...document, artMeshes, deformers, motions, expressions, physics },
    count,
  };
}

export interface UpdateParameterSuccess {
  project: CharacterModelProject;
  parameter: CharacterParameterDef;
  warnings: string[];
}

export function updateParameter(
  project: CharacterModelProject,
  parameterId: string,
  patch: ParameterPatch,
  options: { cleanup?: boolean } = {},
): ParameterOpResult<UpdateParameterSuccess> {
  const document = project.document;
  const index = document.parameters.findIndex((def) => def.id === parameterId);
  const current = index >= 0 ? document.parameters[index] : undefined;
  if (!current || index < 0) return { ok: false, error: `参数「${parameterId}」不存在` };

  const label = patch.label !== undefined ? patch.label.trim() : current.label;
  if (label.length === 0) return { ok: false, error: '显示名称不能为空' };
  if (label.length > 32) return { ok: false, error: '显示名称长度不能超过 32 个字符' };

  const nextId = patch.id !== undefined ? patch.id.trim() : current.id;
  const nextMin = patch.min !== undefined ? patch.min : current.min;
  const nextMax = patch.max !== undefined ? patch.max : current.max;
  const nextDefault = patch.default !== undefined ? patch.default : current.default;

  if (isStandardParameter(current)) {
    if (nextId !== current.id) {
      return { ok: false, error: '标准参数的 ID 固定，不可修改' };
    }
    if (
      !isFiniteNumber(nextMin) ||
      !isFiniteNumber(nextMax) ||
      !isFiniteNumber(nextDefault) ||
      !approxEqual(nextMin, current.min) ||
      !approxEqual(nextMax, current.max) ||
      !approxEqual(nextDefault, current.default)
    ) {
      return { ok: false, error: '标准参数的范围与默认值固定，仅可修改显示名称' };
    }
    const nextDef: CharacterParameterDef = { ...current, label };
    const nextProject = mapDocument(project, (doc) => ({
      ...doc,
      parameters: doc.parameters.map((def, cursor) => (cursor === index ? nextDef : def)),
    }));
    return { ok: true, project: nextProject, parameter: nextDef, warnings: [] };
  }

  const candidate: ParameterFields = {
    id: nextId,
    label,
    min: nextMin,
    max: nextMax,
    default: nextDefault,
  };
  if (!isFiniteNumber(candidate.min) || !isFiniteNumber(candidate.max) || !isFiniteNumber(candidate.default)) {
    return { ok: false, error: 'min / max / default 必须是有限数字' };
  }
  const errors = validateParameterFields(candidate, document.parameters, {
    ignoreId: current.id,
    allowStandardId: false,
  });
  if (errors.length > 0) return { ok: false, error: errors[0] ?? '参数配置不合法' };

  const nextDef: CharacterParameterDef = {
    ...current,
    id: candidate.id,
    label: candidate.label,
    min: candidate.min,
    max: candidate.max,
    default: candidate.default,
  };
  const idChanged = nextDef.id !== current.id;
  const rangeChanged = !approxEqual(current.min, nextDef.min) || !approxEqual(current.max, nextDef.max);
  const defaultChanged = !approxEqual(current.default, nextDef.default);
  const impact = analyzeParameterChangeImpact(document, current, nextDef);

  if (impact.needsCleanup && !options.cleanup) {
    return {
      ok: false,
      error: `修改参数「${current.id}」的范围/默认值会影响现有引用：${impact.messages.join('；')}。请勾选「联动清理引用」后重试`,
      needsCleanup: true,
    };
  }

  let nextDocument: CharacterModelDocument = {
    ...document,
    parameters: document.parameters.map((def, cursor) => (cursor === index ? nextDef : def)),
  };
  const warnings: string[] = [];

  if (idChanged) {
    const renamed = renameParameterReferences(nextDocument, current.id, nextDef.id);
    nextDocument = renamed.document;
    if (renamed.count > 0) warnings.push(`已级联更新 ${renamed.count} 处参数「${current.id}」引用`);
  }

  const targetParamId = nextDef.id;
  if (rangeChanged || defaultChanged) {
    const needsTargetRebuild =
      options.cleanup === true ||
      nextDocument.artMeshes.some(
        (mesh) =>
          (mesh.bindings ?? []).some((binding) => binding.parameter === targetParamId) &&
          (mesh.bindings ?? []).length > 0,
      ) ||
      nextDocument.deformers.some(
        (deformer) =>
          (deformer.bindings ?? []).some((binding) => binding.parameter === targetParamId) &&
          (deformer.bindings ?? []).length > 0,
      );
    if (needsTargetRebuild) {
      let rebuiltCount = 0;
      let normalizedKeyCount = 0;
      const rebuildTarget = <T extends CharacterArtMesh | CharacterDeformer>(target: T): T => {
        const bindings = getTargetBindings(target);
        if (!bindings.some((binding) => binding.parameter === targetParamId)) return target;
        const nextBindings = bindings.map((binding) => {
          if (binding.parameter !== targetParamId) return binding;
          const keys = normalizeBindingKeysForParameter(binding.keys, nextDef);
          if (
            keys.length !== binding.keys.length ||
            keys.some((key, cursor) => !approxEqual(key, binding.keys[cursor] ?? NaN))
          ) {
            normalizedKeyCount += 1;
          }
          return { parameter: binding.parameter, keys };
        });
        const rebuilt = rebuildKeyformsForTarget(target, nextBindings, nextDocument.parameters);
        rebuiltCount += 1;
        return rebuilt;
      };
      nextDocument = {
        ...nextDocument,
        artMeshes: nextDocument.artMeshes.map(rebuildTarget),
        deformers: nextDocument.deformers.map(rebuildTarget),
      };
      if (rebuiltCount > 0) {
        warnings.push(
          normalizedKeyCount > 0
            ? `已联动调整 ${normalizedKeyCount} 个目标绑定 key 并重建 ${rebuiltCount} 个目标的关键形`
            : `已同步 ${rebuiltCount} 个目标的默认关键形`,
        );
      }
    }
    if (options.cleanup) {
      const clampedTracks = clampTrackValues(nextDocument, targetParamId, nextDef);
      nextDocument = clampedTracks.document;
      if (clampedTracks.count > 0) warnings.push(`已夹持 ${clampedTracks.count} 个动作关键帧数值`);
      const clampedExpressions = clampExpressionValues(nextDocument, targetParamId, nextDef);
      nextDocument = clampedExpressions.document;
      if (clampedExpressions.count > 0) warnings.push(`已夹持 ${clampedExpressions.count} 个表情参数值`);
    }
  }

  return {
    ok: true,
    project: { ...project, document: nextDocument },
    parameter: nextDef,
    warnings,
  };
}

export interface DeleteParameterSuccess {
  project: CharacterModelProject;
  warnings: string[];
}

export function deleteParameter(
  project: CharacterModelProject,
  parameterId: string,
  options: { cleanup?: boolean } = {},
): ParameterOpResult<DeleteParameterSuccess> {
  const document = project.document;
  const current = document.parameters.find((def) => def.id === parameterId);
  if (!current) return { ok: false, error: `参数「${parameterId}」不存在` };
  const refs = getParameterReferences(document, parameterId);
  if (refs.total > 0 && !options.cleanup) {
    const parts: string[] = [];
    if (refs.bindings.length > 0) parts.push(`${refs.bindings.length} 个绑定目标`);
    if (refs.motionTracks.length > 0) parts.push(`${refs.motionTracks.length} 个动作轨道`);
    if (refs.expressions.length > 0) parts.push(`${refs.expressions.length} 个表情`);
    if (refs.physicsInputs.length > 0 || refs.physicsOutputs.length > 0) {
      parts.push(`${new Set([...refs.physicsInputs, ...refs.physicsOutputs]).size} 个物理项`);
    }
    return {
      ok: false,
      error: `参数「${parameterId}」被 ${parts.join('、')} 引用；确认后可将引用一并清理`,
      needsCleanup: true,
    };
  }

  const warnings: string[] = [];
  let nextDocument: CharacterModelDocument = {
    ...document,
    parameters: document.parameters.filter((def) => def.id !== parameterId),
  };

  const rebuildTarget = <T extends CharacterArtMesh | CharacterDeformer>(target: T): T => {
    const bindings = getTargetBindings(target);
    if (!bindings.some((binding) => binding.parameter === parameterId)) return target;
    const remaining = bindings
      .filter((binding) => binding.parameter !== parameterId)
      .map((binding) => ({ parameter: binding.parameter, keys: [...binding.keys] }));
    return rebuildKeyformsForTarget(target, remaining, nextDocument.parameters);
  };
  const previousTargets =
    document.artMeshes.filter((mesh) =>
      (mesh.bindings ?? []).some((binding) => binding.parameter === parameterId),
    ).length +
    document.deformers.filter((deformer) =>
      (deformer.bindings ?? []).some((binding) => binding.parameter === parameterId),
    ).length;
  nextDocument = {
    ...nextDocument,
    artMeshes: nextDocument.artMeshes.map(rebuildTarget),
    deformers: nextDocument.deformers.map(rebuildTarget),
  };
  if (previousTargets > 0) warnings.push(`已从 ${previousTargets} 个目标移除参数绑定并重建关键形`);

  if (refs.motionTracks.length > 0) {
    nextDocument = {
      ...nextDocument,
      motions: nextDocument.motions.map((motion) => ({
        ...motion,
        tracks: (motion.tracks ?? []).filter((track) => track.parameter !== parameterId),
      })),
    };
    warnings.push(`已移除 ${refs.motionTracks.length} 个动作中的参数轨道`);
  }

  if (refs.expressions.length > 0) {
    const keptExpressions: CharacterModelDocument['expressions'] = [];
    let removedExpressions = 0;
    for (const expression of nextDocument.expressions) {
      if (!(parameterId in expression.parameters)) {
        keptExpressions.push(expression);
        continue;
      }
      const parameters = { ...expression.parameters };
      delete parameters[parameterId];
      if (Object.keys(parameters).length === 0) {
        removedExpressions += 1;
      } else {
        keptExpressions.push({ ...expression, parameters });
      }
    }
    nextDocument = { ...nextDocument, expressions: keptExpressions };
    warnings.push(
      removedExpressions > 0
        ? `已清理 ${refs.expressions.length} 个表情引用（移除 ${removedExpressions} 个空表情）`
        : `已清理 ${refs.expressions.length} 个表情中的参数引用`,
    );
  }

  if (refs.physicsInputs.length > 0 || refs.physicsOutputs.length > 0) {
    const removedIds = new Set([...refs.physicsInputs, ...refs.physicsOutputs]);
    const keptPhysics: CharacterPhysicsEntry[] = [];
    let removedCount = 0;
    for (const entry of nextDocument.physics) {
      if (entry.output === parameterId) {
        removedCount += 1;
        continue;
      }
      const inputs = (entry.inputs ?? []).filter((input) => input.parameter !== parameterId);
      if (inputs.length === 0 && (entry.inputs ?? []).length > 0) {
        removedCount += 1;
        continue;
      }
      if (inputs.length !== (entry.inputs ?? []).length) {
        keptPhysics.push({ ...entry, inputs });
      } else {
        keptPhysics.push(entry);
      }
    }
    const affected = removedIds.size;
    nextDocument = { ...nextDocument, physics: keptPhysics };
    warnings.push(
      removedCount > 0
        ? `已清理 ${affected} 个物理项引用（移除 ${removedCount} 个失效物理项）`
        : `已清理 ${affected} 个物理项中的参数引用`,
    );
  }

  return { ok: true, project: { ...project, document: nextDocument }, warnings };
}

/** 参数是否可安全改名（保留接口：自定义参数 id 检查） */
export function canRenameParameterId(
  parameters: readonly CharacterParameterDef[],
  parameterId: string | undefined,
  nextId: string,
): { ok: true } | { ok: false; error: string } {
  const trimmed = nextId.trim();
  const current = parameterId ? parameters.find((def) => def.id === parameterId) : undefined;
  if (current && isStandardParameter(current)) {
    return { ok: false, error: '标准参数的 ID 固定，不可修改' };
  }
  const errors = validateParameterFields(
    {
      id: trimmed,
      label: current?.label ?? trimmed,
      min: current?.min ?? 0,
      max: current?.max ?? 1,
      default: current?.default ?? 0,
    },
    parameters,
    { ignoreId: parameterId },
  );
  const idError = errors.find((message) => message.includes('ID') || message.includes('标准参数'));
  if (idError) return { ok: false, error: idError };
  return { ok: true };
}
