/**
 * 物理编辑纯逻辑（E-19）：
 * - 物理项增删改/复制、输入参数与权重（1~4 个）、输出参数、弹簧-阻尼参数；
 * - 校验与 @deskbuddy/core modelValidation 的物理规则保持一致，并补充稳定性警告；
 * - 头发 / 尾巴 / 配饰预设模板（按模型已声明参数自动挑选输入与输出）；
 * - 实时模拟复用 core PhysicsSimulator（固定 1/60s 步长），本文件不重复实现物理公式。
 * 不依赖 DOM / WebGL，可在 Node 中单测。
 */
import type {
  CharacterModelDocument,
  CharacterParameterDef,
  CharacterPhysicsEntry,
} from '@deskbuddy/types';
import { CHARACTER_ID_PATTERN, CHARACTER_MODEL_LIMITS } from '@deskbuddy/core';
import type { CharacterModelProject } from './projectModel';
import { createUniqueModelId } from './meshOps';

export const MAX_PHYSICS = CHARACTER_MODEL_LIMITS.maxPhysics;
export const MAX_PHYSICS_INPUTS = CHARACTER_MODEL_LIMITS.maxPhysicsInputs;

export const PHYSICS_WEIGHT_MIN = -2;
export const PHYSICS_WEIGHT_MAX = 2;
export const PHYSICS_STIFFNESS_MIN = 0.1;
export const PHYSICS_STIFFNESS_MAX = 50;
export const PHYSICS_DAMPING_MIN = 0.5;
export const PHYSICS_DAMPING_MAX = 20;
export const PHYSICS_GRAVITY_MIN = -1;
export const PHYSICS_GRAVITY_MAX = 1;
export const PHYSICS_WIND_MIN = -1;
export const PHYSICS_WIND_MAX = 1;
export const PHYSICS_MAX_SPEED_MIN = 0.1;
export const PHYSICS_MAX_SPEED_MAX = 20;

/** 与 core PhysicsSimulator 缺省值保持一致 */
export const DEFAULT_PHYSICS_STIFFNESS = 4;
export const DEFAULT_PHYSICS_DAMPING = 1.5;
export const DEFAULT_PHYSICS_GRAVITY = 0;
export const DEFAULT_PHYSICS_WIND = 0;
export const DEFAULT_PHYSICS_MAX_SPEED = 4;
export const DEFAULT_PHYSICS_WEIGHT = 1;

/** 稳定性启发式阈值（仅警告，不阻断导出；core 本身会夹持 x/v 保证不发散） */
export const STABILITY_DAMPING_MIN_SAFE = 1;
export const STABILITY_STIFFNESS_MAX_SAFE = 20;
export const STABILITY_RATIO_MAX_SAFE = 15;
export const STABILITY_MAX_SPEED_SAFE = 12;

export interface PhysicsInputFields {
  parameter: string;
  weight: number;
}

export interface PhysicsFields {
  id: string;
  name: string;
  inputs: PhysicsInputFields[];
  output: string;
  stiffness: number;
  damping: number;
  gravity: number;
  wind: number;
  maxSpeed: number;
}

export interface PhysicsValidation {
  errors: string[];
  warnings: string[];
}

export interface PhysicsOpFailure {
  ok: false;
  error: string;
}

export type PhysicsOpResult<T> = ({ ok: true } & T) | PhysicsOpFailure;

const PRESET_ID_PREFIX: Record<PhysicsPresetKind, string> = {
  hair: 'hair_sway',
  tail: 'tail_sway',
  accessory: 'accessory_sway',
};

function fail(error: string): PhysicsOpFailure {
  return { ok: false, error };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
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

function replacePhysicsAt(
  document: CharacterModelDocument,
  index: number,
  nextEntry: CharacterPhysicsEntry,
): CharacterModelDocument {
  const physics = document.physics.slice();
  physics[index] = nextEntry;
  return { ...document, physics };
}

function inRange(value: number, min: number, max: number): boolean {
  return value >= min && value <= max;
}

/** 将物理项规范化为编辑字段（省略的可选参数使用 core 缺省值） */
export function physicsToFields(entry: CharacterPhysicsEntry): PhysicsFields {
  return {
    id: entry.id,
    name: entry.name ?? '',
    inputs: (Array.isArray(entry.inputs) ? entry.inputs : []).map((input) => ({
      parameter: typeof input?.parameter === 'string' ? input.parameter : '',
      weight: typeof input?.weight === 'number' ? input.weight : Number.NaN,
    })),
    output: entry.output,
    stiffness: entry.stiffness ?? DEFAULT_PHYSICS_STIFFNESS,
    damping: entry.damping ?? DEFAULT_PHYSICS_DAMPING,
    gravity: entry.gravity ?? DEFAULT_PHYSICS_GRAVITY,
    wind: entry.wind ?? DEFAULT_PHYSICS_WIND,
    maxSpeed: entry.maxSpeed ?? DEFAULT_PHYSICS_MAX_SPEED,
  };
}

/** 由编辑字段构造契约物理项（省略空 name；数值保留 4 位小数） */
export function fieldsToPhysics(fields: PhysicsFields): CharacterPhysicsEntry {
  const entry: CharacterPhysicsEntry = {
    id: fields.id.trim(),
    inputs: fields.inputs.map((input) => ({
      parameter: input.parameter.trim(),
      weight: roundNumber(input.weight),
    })),
    output: fields.output.trim(),
    stiffness: roundNumber(fields.stiffness),
    damping: roundNumber(fields.damping),
    gravity: roundNumber(fields.gravity),
    wind: roundNumber(fields.wind),
    maxSpeed: roundNumber(fields.maxSpeed),
  };
  const name = fields.name.trim();
  if (name.length > 0) entry.name = name;
  return entry;
}

/** 稳定性启发式警告：damping 过低、stiffness 过高、刚度/阻尼比过高、maxSpeed 过高 */
export function physicsStabilityWarnings(fields: PhysicsFields): string[] {
  const warnings: string[] = [];
  const { stiffness, damping, maxSpeed } = fields;
  if (isFiniteNumber(damping) && damping < STABILITY_DAMPING_MIN_SAFE) {
    warnings.push(
      `damping ${roundNumber(damping)} 偏低（<${STABILITY_DAMPING_MIN_SAFE}），弹簧可能持续振荡`,
    );
  }
  if (isFiniteNumber(stiffness) && stiffness > STABILITY_STIFFNESS_MAX_SAFE) {
    warnings.push(
      `stiffness ${roundNumber(stiffness)} 偏高（>${STABILITY_STIFFNESS_MAX_SAFE}），响应可能过于剧烈`,
    );
  }
  if (
    isFiniteNumber(stiffness) &&
    isFiniteNumber(damping) &&
    damping > 0 &&
    stiffness / damping > STABILITY_RATIO_MAX_SAFE
  ) {
    warnings.push(
      `刚度/阻尼比 ${roundNumber(stiffness / damping, 2)} 偏高（>${STABILITY_RATIO_MAX_SAFE}），输出可能抖动`,
    );
  }
  if (isFiniteNumber(maxSpeed) && maxSpeed > STABILITY_MAX_SPEED_SAFE) {
    warnings.push(
      `maxSpeed ${roundNumber(maxSpeed)} 偏高（>${STABILITY_MAX_SPEED_SAFE}），物理输出变化可能过快`,
    );
  }
  return warnings;
}

/**
 * 校验物理字段：规则/文案与 core validatePhysics 对齐，并补充编辑器侧的
 * 稳定性警告、表情驱动输出警告与物理链/环检查。
 */
export function validatePhysicsFields(
  fields: PhysicsFields,
  document: CharacterModelDocument,
  options: { ignoreId?: string } = {},
): PhysicsValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const ignoreId = options.ignoreId ?? '';
  const id = fields.id.trim();
  if (id.length === 0) {
    errors.push('物理项 id 不能为空');
  } else if (!CHARACTER_ID_PATTERN.test(id)) {
    errors.push('物理项 id 必须以字母开头，仅包含字母、数字、下划线或短横线，长度不超过 32');
  } else if (
    document.physics.some((item) => item.id === id && item.id !== ignoreId)
  ) {
    errors.push(`已存在相同 id 的物理项「${id}」`);
  }

  const others = document.physics.filter((item) => item.id !== ignoreId);
  const defs = new Map(document.parameters.map((def) => [def.id, def]));
  const output = fields.output.trim();
  const outputDef = defs.get(output);
  if (!outputDef) {
    errors.push(`引用了未声明的输出参数「${output}」`);
  } else {
    if (others.some((item) => item.output === output)) {
      errors.push(`输出参数「${output}」被多个物理项使用`);
    }
    const mid = (outputDef.min + outputDef.max) / 2;
    if (Math.abs(outputDef.default - mid) > 1e-9) {
      warnings.push(
        `输出参数「${output}」默认值不在区间中点，静止平衡点将为区间中点 ${mid}`,
      );
    }
  }

  if (!Array.isArray(fields.inputs) || fields.inputs.length === 0 || fields.inputs.length > MAX_PHYSICS_INPUTS) {
    errors.push(`inputs 必须是 1~${MAX_PHYSICS_INPUTS} 个输入的数组`);
  } else {
    const seenInputs = new Set<string>();
    fields.inputs.forEach((input) => {
      const parameter = input.parameter.trim();
      const def = defs.get(parameter);
      if (!def) {
        errors.push(`引用了未声明的参数「${parameter}」`);
      } else {
        if (seenInputs.has(parameter)) {
          errors.push(`输入参数「${parameter}」重复`);
        }
        seenInputs.add(parameter);
        if (parameter === output) {
          errors.push('物理输入参数不能与输出参数相同');
        } else {
          const owner = others.find((item) => item.output === parameter);
          if (owner) {
            errors.push(`物理输出参数「${parameter}」不能再作为任何物理项的输入`);
          }
        }
      }
      if (!isFiniteNumber(input.weight) || input.weight === 0 || !inRange(input.weight, PHYSICS_WEIGHT_MIN, PHYSICS_WEIGHT_MAX)) {
        errors.push('weight 必须是 [-2, 2] 内且非 0 的有限数字');
      }
    });
  }

  if (outputDef) {
    for (const other of others) {
      const asInput = other.inputs.some((input) => input.parameter === output);
      if (asInput) {
        errors.push(`物理输出参数「${output}」不能再作为任何物理项的输入`);
      }
    }
    for (const motion of document.motions) {
      const driven = motion.tracks.some((track) => track.parameter === output);
      if (driven) {
        warnings.push(
          `动作「${motion.name || motion.id}」的轨道驱动了物理输出参数「${output}」，运行时会被物理输出覆盖`,
        );
      }
    }
    for (const expression of document.expressions) {
      if (Object.prototype.hasOwnProperty.call(expression.parameters, output)) {
        warnings.push(
          `表情「${expression.name || expression.id}」驱动了物理输出参数「${output}」，运行时会被物理输出覆盖`,
        );
      }
    }
  }

  if (
    !isFiniteNumber(fields.stiffness) ||
    !inRange(fields.stiffness, PHYSICS_STIFFNESS_MIN, PHYSICS_STIFFNESS_MAX)
  ) {
    errors.push(
      `stiffness 必须是 [${PHYSICS_STIFFNESS_MIN}, ${PHYSICS_STIFFNESS_MAX}] 内的有限数字`,
    );
  }
  if (
    !isFiniteNumber(fields.damping) ||
    !inRange(fields.damping, PHYSICS_DAMPING_MIN, PHYSICS_DAMPING_MAX)
  ) {
    errors.push(`damping 必须是 [${PHYSICS_DAMPING_MIN}, ${PHYSICS_DAMPING_MAX}] 内的有限数字`);
  }
  if (
    !isFiniteNumber(fields.gravity) ||
    !inRange(fields.gravity, PHYSICS_GRAVITY_MIN, PHYSICS_GRAVITY_MAX)
  ) {
    errors.push(`gravity 必须是 [${PHYSICS_GRAVITY_MIN}, ${PHYSICS_GRAVITY_MAX}] 内的有限数字`);
  }
  if (
    !isFiniteNumber(fields.wind) ||
    !inRange(fields.wind, PHYSICS_WIND_MIN, PHYSICS_WIND_MAX)
  ) {
    errors.push(`wind 必须是 [${PHYSICS_WIND_MIN}, ${PHYSICS_WIND_MAX}] 内的有限数字`);
  }
  if (
    !isFiniteNumber(fields.maxSpeed) ||
    !inRange(fields.maxSpeed, PHYSICS_MAX_SPEED_MIN, PHYSICS_MAX_SPEED_MAX)
  ) {
    errors.push(
      `maxSpeed 必须是 [${PHYSICS_MAX_SPEED_MIN}, ${PHYSICS_MAX_SPEED_MAX}] 内的有限数字`,
    );
  }

  if (errors.length === 0) {
    warnings.push(...physicsStabilityWarnings(fields));
  }
  return { errors, warnings };
}

/** 建议下一个可添加的输入参数（未被本项使用、非输出、非任何物理项的输出参数） */
export function suggestPhysicsInputParameter(
  document: CharacterModelDocument,
  fields: Pick<PhysicsFields, 'inputs' | 'output'>,
  ignoreId = '',
): string {
  const usedInputs = new Set(fields.inputs.map((input) => input.parameter));
  const usedOutputs = new Set(
    document.physics.filter((item) => item.id !== ignoreId).map((item) => item.output),
  );
  const candidate = document.parameters.find(
    (def) =>
      def.id !== fields.output &&
      !usedInputs.has(def.id) &&
      !usedOutputs.has(def.id),
  );
  return candidate?.id ?? '';
}

function pickFirstMatching(
  document: CharacterModelDocument,
  patterns: readonly RegExp[],
  exclude: ReadonlySet<string>,
): CharacterParameterDef | undefined {
  for (const pattern of patterns) {
    for (const def of document.parameters) {
      if (exclude.has(def.id)) continue;
      if (pattern.test(`${def.id} ${def.label ?? ''}`)) return def;
    }
  }
  return undefined;
}

export type PhysicsPresetKind = 'hair' | 'tail' | 'accessory';

export interface PhysicsPresetDef {
  kind: PhysicsPresetKind;
  label: string;
  description: string;
}

export const PHYSICS_PRESETS: readonly PhysicsPresetDef[] = [
  { kind: 'hair', label: '头发', description: '头部转动驱动头发摆动（stiffness 6 / damping 2.2）' },
  { kind: 'tail', label: '尾巴', description: '身体摆动驱动尾巴（stiffness 5 / damping 1.8）' },
  { kind: 'accessory', label: '配饰', description: '头部/身体驱动配饰惯性（stiffness 8 / damping 2.5）' },
];

interface PresetSpec {
  label: string;
  name: string;
  inputPatterns: readonly RegExp[];
  outputPatterns: readonly RegExp[];
  stiffness: number;
  damping: number;
  gravity: number;
  wind: number;
  maxSpeed: number;
  missingOutputHint: string;
  missingInputHint: string;
}

const PRESET_SPECS: Record<PhysicsPresetKind, PresetSpec> = {
  hair: {
    label: '头发',
    name: '头发摆动',
    inputPatterns: [/^headAngleX$/i, /headAngle/i, /head/i, /bodyAngle/i],
    outputPatterns: [/hair.*(sway|swing|inertia)/i, /(sway|swing|inertia).*hair/i, /hair/i],
    stiffness: 6,
    damping: 2.2,
    gravity: 0,
    wind: 0,
    maxSpeed: 4,
    missingOutputHint: 'hairSwayFront / hairSwaySide / hairSwayBack',
    missingInputHint: 'headAngleX',
  },
  tail: {
    label: '尾巴',
    name: '尾巴摆动',
    inputPatterns: [/^bodyAngleZ$/i, /^bodyAngleX$/i, /bodyAngle/i, /headAngleX/i, /angle/i],
    outputPatterns: [/tail.*(sway|swing|inertia)/i, /(sway|swing|inertia).*tail/i, /tail/i],
    stiffness: 5,
    damping: 1.8,
    gravity: 0,
    wind: 0,
    maxSpeed: 4,
    missingOutputHint: 'tailSway',
    missingInputHint: 'bodyAngleZ / bodyAngleX',
  },
  accessory: {
    label: '配饰',
    name: '配饰摆动',
    inputPatterns: [/^headAngleX$/i, /^bodyAngleX$/i, /angle/i],
    outputPatterns: [/accessor/i, /ribbon|pendant|earring|cloth|skirt/i, /(sway|swing)/i],
    stiffness: 8,
    damping: 2.5,
    gravity: 0,
    wind: 0,
    maxSpeed: 5,
    missingOutputHint: 'accessorySway / ribbonSway',
    missingInputHint: 'headAngleX / bodyAngleX',
  },
};

/** 按预设模板构造物理字段（不修改工程；未找到匹配参数时返回错误） */
export function buildPhysicsPresetFields(
  document: CharacterModelDocument,
  kind: PhysicsPresetKind,
): PhysicsOpResult<{ fields: PhysicsFields; warnings: string[] }> {
  const spec = PRESET_SPECS[kind];
  const outputDef = pickFirstMatching(document, spec.outputPatterns, new Set());
  if (!outputDef) {
    return fail(
      `模型缺少${spec.label}对应的输出参数（如 ${spec.missingOutputHint}），请先在参数页添加`,
    );
  }
  const inputDef = pickFirstMatching(
    document,
    spec.inputPatterns,
    new Set([outputDef.id]),
  );
  if (!inputDef) {
    return fail(
      `模型缺少${spec.label}对应的输入参数（如 ${spec.missingInputHint}），请先在参数页添加`,
    );
  }
  const usedIds = document.physics.map((item) => item.id);
  const fields: PhysicsFields = {
    id: createUniqueModelId(PRESET_ID_PREFIX[kind], usedIds, 'phys'),
    name: spec.name,
    inputs: [{ parameter: inputDef.id, weight: DEFAULT_PHYSICS_WEIGHT }],
    output: outputDef.id,
    stiffness: spec.stiffness,
    damping: spec.damping,
    gravity: spec.gravity,
    wind: spec.wind,
    maxSpeed: spec.maxSpeed,
  };
  const validation = validatePhysicsFields(fields, document);
  if (validation.errors.length > 0) return fail(validation.errors[0] ?? '预设物理项无效');
  return { ok: true, fields, warnings: validation.warnings };
}

function pickDefaultOutput(document: CharacterModelDocument): CharacterParameterDef | undefined {
  const usedOutputs = new Set(document.physics.map((entry) => entry.output));
  // 输出参数不能再作为任何物理项的输入，因此也不能选已被用作输入的参数
  const usedInputs = new Set(
    document.physics.flatMap((entry) => entry.inputs.map((input) => input.parameter)),
  );
  return document.parameters.find((def) => !usedOutputs.has(def.id) && !usedInputs.has(def.id));
}

function pickDefaultInput(
  document: CharacterModelDocument,
  outputId: string,
): CharacterParameterDef | undefined {
  const usedOutputs = new Set(document.physics.map((entry) => entry.output));
  return document.parameters.find(
    (def) => def.id !== outputId && !usedOutputs.has(def.id),
  );
}

export interface CreatePhysicsOptions {
  id?: string;
  name?: string;
  inputs?: PhysicsInputFields[];
  output?: string;
  stiffness?: number;
  damping?: number;
  gravity?: number;
  wind?: number;
  maxSpeed?: number;
}

export function createPhysicsEntry(
  project: CharacterModelProject,
  options: CreatePhysicsOptions = {},
): PhysicsOpResult<{
  project: CharacterModelProject;
  entry: CharacterPhysicsEntry;
  warnings: string[];
}> {
  const document = project.document;
  if (document.physics.length >= MAX_PHYSICS) {
    return fail(`物理项数量已达上限 ${MAX_PHYSICS}`);
  }
  if (document.parameters.length < 2) {
    return fail('至少需要声明两个参数（物理输入与输出）才能创建物理项');
  }
  const output = options.output?.trim() || pickDefaultOutput(document)?.id || '';
  if (output === '') {
    return fail('所有参数都已被物理项用作输出，没有可用的输出参数');
  }
  const defaultInput = pickDefaultInput(document, output);
  if (!defaultInput && (!options.inputs || options.inputs.length === 0)) {
    return fail('没有可用的输入参数（输入参数不能与输出参数或其它物理输出相同）');
  }
  const usedIds = document.physics.map((item) => item.id);
  const desiredId = options.id?.trim() || `phys_${document.physics.length + 1}`;
  const id = createUniqueModelId(desiredId, usedIds, 'phys');
  const fields: PhysicsFields = {
    id,
    name: options.name ?? `物理 ${document.physics.length + 1}`,
    inputs:
      options.inputs && options.inputs.length > 0
        ? options.inputs.map((input) => ({ ...input }))
        : [{ parameter: defaultInput?.id ?? '', weight: DEFAULT_PHYSICS_WEIGHT }],
    output,
    stiffness: options.stiffness ?? DEFAULT_PHYSICS_STIFFNESS,
    damping: options.damping ?? DEFAULT_PHYSICS_DAMPING,
    gravity: options.gravity ?? DEFAULT_PHYSICS_GRAVITY,
    wind: options.wind ?? DEFAULT_PHYSICS_WIND,
    maxSpeed: options.maxSpeed ?? DEFAULT_PHYSICS_MAX_SPEED,
  };
  const validation = validatePhysicsFields(fields, document);
  if (validation.errors.length > 0) return fail(validation.errors[0] ?? '物理字段无效');
  const entry = fieldsToPhysics(fields);
  const nextDocument: CharacterModelDocument = {
    ...document,
    physics: [...document.physics, entry],
  };
  return {
    ok: true,
    project: mapDocument(project, () => nextDocument),
    entry,
    warnings: validation.warnings,
  };
}

/** 由预设模板直接创建并写入物理项 */
export function createPhysicsFromPreset(
  project: CharacterModelProject,
  kind: PhysicsPresetKind,
): PhysicsOpResult<{
  project: CharacterModelProject;
  entry: CharacterPhysicsEntry;
  warnings: string[];
}> {
  if (project.document.physics.length >= MAX_PHYSICS) {
    return fail(`物理项数量已达上限 ${MAX_PHYSICS}`);
  }
  const preset = buildPhysicsPresetFields(project.document, kind);
  if (!preset.ok) return preset;
  return createPhysicsEntry(project, preset.fields);
}

export interface UpdatePhysicsSuccess {
  project: CharacterModelProject;
  entry: CharacterPhysicsEntry;
  warnings: string[];
}

export function updatePhysicsEntry(
  project: CharacterModelProject,
  entryId: string,
  fields: PhysicsFields,
): PhysicsOpResult<UpdatePhysicsSuccess> {
  const document = project.document;
  const index = document.physics.findIndex((item) => item.id === entryId);
  if (index < 0) return fail(`物理项「${entryId}」不存在`);
  const validation = validatePhysicsFields(fields, document, { ignoreId: entryId });
  if (validation.errors.length > 0) return fail(validation.errors[0] ?? '物理字段无效');
  const entry = fieldsToPhysics(fields);
  return {
    ok: true,
    project: mapDocument(project, () => replacePhysicsAt(document, index, entry)),
    entry,
    warnings: validation.warnings,
  };
}

export function deletePhysicsEntry(
  project: CharacterModelProject,
  entryId: string,
): PhysicsOpResult<{ project: CharacterModelProject; removed: CharacterPhysicsEntry }> {
  const document = project.document;
  const removed = document.physics.find((item) => item.id === entryId);
  if (!removed) return fail(`物理项「${entryId}」不存在`);
  const nextDocument: CharacterModelDocument = {
    ...document,
    physics: document.physics.filter((item) => item.id !== entryId),
  };
  return { ok: true, project: mapDocument(project, () => nextDocument), removed };
}

export function duplicatePhysicsEntry(
  project: CharacterModelProject,
  entryId: string,
): PhysicsOpResult<{ project: CharacterModelProject; entry: CharacterPhysicsEntry }> {
  const document = project.document;
  if (document.physics.length >= MAX_PHYSICS) {
    return fail(`物理项数量已达上限 ${MAX_PHYSICS}`);
  }
  const source = document.physics.find((item) => item.id === entryId);
  if (!source) return fail(`物理项「${entryId}」不存在`);
  const fields = physicsToFields(source);
  const usedIds = document.physics.map((item) => item.id);
  const id = createUniqueModelId(`${source.id}_copy`, usedIds, 'phys');
  const usedOutputs = new Set(document.physics.map((item) => item.output));
  const usedInputs = new Set(
    document.physics.flatMap((item) => item.inputs.map((input) => input.parameter)),
  );
  const sourceInputs = new Set(fields.inputs.map((input) => input.parameter));
  const alternativeOutput = document.parameters.find(
    (def) => !usedOutputs.has(def.id) && !sourceInputs.has(def.id) && !usedInputs.has(def.id),
  );
  if (!alternativeOutput) {
    return fail('没有可用的输出参数，无法复制物理项（输出参数需唯一且不能作为输入）');
  }
  const nextFields: PhysicsFields = {
    ...fields,
    id,
    name: `${source.name || source.id} 副本`,
    output: alternativeOutput.id,
    inputs: fields.inputs.map((input) => ({ ...input })),
  };
  const validation = validatePhysicsFields(nextFields, document);
  if (validation.errors.length > 0) return fail(validation.errors[0] ?? '物理字段无效');
  const entry = fieldsToPhysics(nextFields);
  const nextDocument: CharacterModelDocument = {
    ...document,
    physics: [...document.physics, entry],
  };
  return { ok: true, project: mapDocument(project, () => nextDocument), entry };
}

export function addPhysicsInput(
  project: CharacterModelProject,
  entryId: string,
): PhysicsOpResult<{ project: CharacterModelProject; entry: CharacterPhysicsEntry }> {
  const document = project.document;
  const index = document.physics.findIndex((item) => item.id === entryId);
  const current = index >= 0 ? document.physics[index] : undefined;
  if (!current) return fail(`物理项「${entryId}」不存在`);
  if (current.inputs.length >= MAX_PHYSICS_INPUTS) {
    return fail(`每个物理项最多 ${MAX_PHYSICS_INPUTS} 个输入参数`);
  }
  const fields = physicsToFields(current);
  const parameter = suggestPhysicsInputParameter(document, fields, entryId);
  if (parameter === '') return fail('没有可用的输入参数可添加');
  const nextFields: PhysicsFields = {
    ...fields,
    inputs: [...fields.inputs, { parameter, weight: DEFAULT_PHYSICS_WEIGHT }],
  };
  const validation = validatePhysicsFields(nextFields, document, { ignoreId: entryId });
  if (validation.errors.length > 0) return fail(validation.errors[0] ?? '无法添加输入参数');
  const entry = fieldsToPhysics(nextFields);
  return {
    ok: true,
    project: mapDocument(project, () => replacePhysicsAt(document, index, entry)),
    entry,
  };
}

/** 修改输入参数或其权重（index 越界/字段非法时返回错误） */
export function setPhysicsInput(
  project: CharacterModelProject,
  entryId: string,
  inputIndex: number,
  patch: { parameter?: string; weight?: number },
): PhysicsOpResult<{ project: CharacterModelProject; entry: CharacterPhysicsEntry }> {
  const document = project.document;
  const index = document.physics.findIndex((item) => item.id === entryId);
  const current = index >= 0 ? document.physics[index] : undefined;
  if (!current) return fail(`物理项「${entryId}」不存在`);
  if (inputIndex < 0 || inputIndex >= current.inputs.length) {
    return fail(`输入下标 ${inputIndex} 超出范围`);
  }
  const fields = physicsToFields(current);
  const nextInputs = fields.inputs.map((input, i) => {
    if (i !== inputIndex) return input;
    return {
      parameter: patch.parameter !== undefined ? patch.parameter.trim() : input.parameter,
      weight: patch.weight !== undefined ? patch.weight : input.weight,
    };
  });
  const nextFields: PhysicsFields = { ...fields, inputs: nextInputs };
  const validation = validatePhysicsFields(nextFields, document, { ignoreId: entryId });
  if (validation.errors.length > 0) return fail(validation.errors[0] ?? '物理输入无效');
  const entry = fieldsToPhysics(nextFields);
  return {
    ok: true,
    project: mapDocument(project, () => replacePhysicsAt(document, index, entry)),
    entry,
  };
}

export function removePhysicsInput(
  project: CharacterModelProject,
  entryId: string,
  inputIndex: number,
): PhysicsOpResult<{ project: CharacterModelProject; entry: CharacterPhysicsEntry }> {
  const document = project.document;
  const index = document.physics.findIndex((item) => item.id === entryId);
  const current = index >= 0 ? document.physics[index] : undefined;
  if (!current) return fail(`物理项「${entryId}」不存在`);
  if (inputIndex < 0 || inputIndex >= current.inputs.length) {
    return fail(`输入下标 ${inputIndex} 超出范围`);
  }
  if (current.inputs.length <= 1) {
    return fail('至少保留一个输入参数');
  }
  const fields = physicsToFields(current);
  const nextFields: PhysicsFields = {
    ...fields,
    inputs: fields.inputs.filter((_, i) => i !== inputIndex),
  };
  const entry = fieldsToPhysics(nextFields);
  return {
    ok: true,
    project: mapDocument(project, () => replacePhysicsAt(document, index, entry)),
    entry,
  };
}
