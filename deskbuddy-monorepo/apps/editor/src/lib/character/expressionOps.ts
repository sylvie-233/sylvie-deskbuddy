/**
 * 表情编辑纯逻辑（E-17）：
 * - 表情增删改/复制、参数表编辑、从当前参数滑杆捕获、引用查询；
 * - 预览混合完全复用 @deskbuddy/core 的 expressionMixer（override/add + 夹取），
 *   保证编辑器预览与桌面运行时口径一致。
 * 不依赖 DOM / WebGL，可在 Node 中单测。
 */
import type {
  CharacterExpression,
  CharacterModelDocument,
  CharacterParameterDef,
  PetEmotion,
} from '@deskbuddy/types';
import {
  CHARACTER_ID_PATTERN,
  CHARACTER_MODEL_LIMITS,
  DEFAULT_EXPRESSION_FADE_IN_MS,
  DEFAULT_EXPRESSION_FADE_OUT_MS,
  applyExpressionParameters,
  clamp,
  compileCharacterModel,
} from '@deskbuddy/core';
import { PET_EMOTIONS } from '../constants';
import type { CharacterModelProject } from './projectModel';
import { createUniqueModelId } from './meshOps';

export const MAX_EXPRESSIONS = CHARACTER_MODEL_LIMITS.maxExpressions;
export const EXPRESSION_FADE_MIN_MS = 0;
export const EXPRESSION_FADE_MAX_MS = 5000;

export type ExpressionMode = 'override' | 'add';

export const DEFAULT_EXPRESSION_MODE: ExpressionMode = 'override';

export const EXPRESSION_MODE_OPTIONS: readonly { value: ExpressionMode; label: string }[] = [
  { value: 'override', label: '覆盖 override' },
  { value: 'add', label: '叠加 add' },
];

export interface ExpressionFields {
  id: string;
  name: string;
  emotion: PetEmotion | '';
  mode: ExpressionMode;
  fadeInMs: number;
  fadeOutMs: number;
  parameters: Record<string, number>;
}

export interface ExpressionOpFailure {
  ok: false;
  error: string;
  needsCleanup?: boolean;
}

export type ExpressionOpResult<T> = ({ ok: true } & T) | ExpressionOpFailure;

export interface ExpressionValidation {
  errors: string[];
  warnings: string[];
}

export interface ExpressionReferenceItem {
  motionId: string;
  motionName: string;
  eventIndex: number;
  timeMs: number;
}

export interface ExpressionReferenceSummary {
  motionEvents: ExpressionReferenceItem[];
}

export interface ExpressionParameterRow {
  id: string;
  label: string;
  min: number;
  max: number;
  default: number;
  value: number;
  inRange: boolean;
}

function fail(error: string, needsCleanup = false): ExpressionOpFailure {
  return needsCleanup ? { ok: false, error, needsCleanup: true } : { ok: false, error };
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

function replaceExpressionAt(
  document: CharacterModelDocument,
  index: number,
  nextExpression: CharacterExpression,
): CharacterModelDocument {
  const expressions = document.expressions.slice();
  expressions[index] = nextExpression;
  return { ...document, expressions };
}

/** 将表情规范化为编辑字段（草稿同步用） */
export function expressionToFields(expression: CharacterExpression): ExpressionFields {
  return {
    id: expression.id,
    name: expression.name ?? '',
    emotion: expression.emotion ?? '',
    mode: expression.mode ?? 'override',
    fadeInMs: expression.fadeInMs ?? DEFAULT_EXPRESSION_FADE_IN_MS,
    fadeOutMs: expression.fadeOutMs ?? DEFAULT_EXPRESSION_FADE_OUT_MS,
    parameters: { ...expression.parameters },
  };
}

/** 由编辑字段构造契约表情对象（省略空 name/emotion） */
export function fieldsToExpression(fields: ExpressionFields): CharacterExpression {
  const expression: CharacterExpression = {
    id: fields.id.trim(),
    parameters: { ...fields.parameters },
    mode: fields.mode,
    fadeInMs: Math.round(fields.fadeInMs),
    fadeOutMs: Math.round(fields.fadeOutMs),
  };
  const name = fields.name.trim();
  if (name.length > 0) expression.name = name;
  if (fields.emotion !== '') expression.emotion = fields.emotion;
  return expression;
}

/** 校验表情字段（与 core 契约保持一致，额外检查重复情绪映射给出 warning） */
export function validateExpressionFields(
  fields: ExpressionFields,
  document: CharacterModelDocument,
  options: { ignoreId?: string } = {},
): ExpressionValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const id = fields.id.trim();
  if (id.length === 0) {
    errors.push('表情 id 不能为空');
  } else if (!CHARACTER_ID_PATTERN.test(id)) {
    errors.push('表情 id 必须以字母开头，仅包含字母、数字、下划线或短横线，长度不超过 32');
  } else if (
    document.expressions.some(
      (item) => item.id === id && item.id !== (options.ignoreId ?? ''),
    )
  ) {
    errors.push(`已存在相同 id 的表情「${id}」`);
  }

  if (fields.emotion !== '' && !PET_EMOTIONS.includes(fields.emotion)) {
    errors.push(`无效的情绪：${String(fields.emotion)}`);
  } else if (fields.emotion !== '') {
    const duplicate = document.expressions.find(
      (item) => item.id !== (options.ignoreId ?? '') && item.emotion === fields.emotion,
    );
    if (duplicate) {
      warnings.push(
        `情绪「${fields.emotion}」已映射到表情「${duplicate.name || duplicate.id}」，运行时按顺序优先匹配前者`,
      );
    }
  }

  if (!Number.isFinite(fields.fadeInMs)) {
    errors.push('淡入时长必须是有限数字');
  } else if (fields.fadeInMs < EXPRESSION_FADE_MIN_MS || fields.fadeInMs > EXPRESSION_FADE_MAX_MS) {
    errors.push(`淡入时长必须在 ${EXPRESSION_FADE_MIN_MS}~${EXPRESSION_FADE_MAX_MS}ms 内`);
  }
  if (!Number.isFinite(fields.fadeOutMs)) {
    errors.push('淡出时长必须是有限数字');
  } else if (fields.fadeOutMs < EXPRESSION_FADE_MIN_MS || fields.fadeOutMs > EXPRESSION_FADE_MAX_MS) {
    errors.push(`淡出时长必须在 ${EXPRESSION_FADE_MIN_MS}~${EXPRESSION_FADE_MAX_MS}ms 内`);
  }
  if (fields.mode !== 'override' && fields.mode !== 'add') {
    errors.push('mode 必须是 override 或 add');
  }

  const paramIds = Object.keys(fields.parameters);
  if (paramIds.length === 0) {
    errors.push('表情至少需要包含一个参数');
  }
  const defs = new Map(document.parameters.map((def) => [def.id, def]));
  for (const paramId of paramIds) {
    const def = defs.get(paramId);
    const value = fields.parameters[paramId];
    if (!def) {
      errors.push(`参数「${paramId}」未在模型中声明`);
      continue;
    }
    if (!isFiniteNumber(value)) {
      errors.push(`参数「${paramId}」取值必须是有限数字`);
    } else if (value < def.min || value > def.max) {
      errors.push(`参数「${paramId}」取值 ${value} 超出范围 [${def.min}, ${def.max}]`);
    }
  }
  return { errors, warnings };
}

/** 表情参数表（按模型参数顺序列出表情中使用的参数） */
export function listExpressionParameterRows(
  document: CharacterModelDocument,
  expression: CharacterExpression | null | undefined,
): ExpressionParameterRow[] {
  if (!expression) return [];
  const rows: ExpressionParameterRow[] = [];
  for (const def of document.parameters) {
    if (!Object.prototype.hasOwnProperty.call(expression.parameters, def.id)) continue;
    const value = expression.parameters[def.id];
    const raw = typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN;
    rows.push({
      id: def.id,
      label: def.label || def.id,
      min: def.min,
      max: def.max,
      default: def.default,
      value: raw,
      inRange: Number.isFinite(raw) && raw >= def.min && raw <= def.max,
    });
  }
  return rows;
}

export function getExpressionReferences(
  document: CharacterModelDocument,
  expressionId: string,
): ExpressionReferenceSummary {
  const motionEvents: ExpressionReferenceItem[] = [];
  for (const motion of document.motions) {
    (motion.events ?? []).forEach((event, eventIndex) => {
      if (event.type === 'expression' && event.expressionId === expressionId) {
        motionEvents.push({
          motionId: motion.id,
          motionName: motion.name || motion.id,
          eventIndex,
          timeMs: event.timeMs,
        });
      }
    });
  }
  return { motionEvents };
}

export interface CreateExpressionOptions {
  id?: string;
  name?: string;
  emotion?: PetEmotion;
  mode?: ExpressionMode;
  fadeInMs?: number;
  fadeOutMs?: number;
  parameters?: Record<string, number>;
}

export function createExpression(
  project: CharacterModelProject,
  options: CreateExpressionOptions = {},
): ExpressionOpResult<{ project: CharacterModelProject; expression: CharacterExpression; warnings: string[] }> {
  const document = project.document;
  if (document.expressions.length >= MAX_EXPRESSIONS) {
    return fail(`表情数量已达上限 ${MAX_EXPRESSIONS}`);
  }
  const declared = new Map(document.parameters.map((def) => [def.id, def]));
  let parameters: Record<string, number> = {};
  if (options.parameters && Object.keys(options.parameters).length > 0) {
    const invalid: string[] = [];
    for (const [paramId, raw] of Object.entries(options.parameters)) {
      const def = declared.get(paramId);
      if (!def) {
        invalid.push(`参数「${paramId}」未在模型中声明`);
      } else if (!isFiniteNumber(raw)) {
        invalid.push(`参数「${paramId}」取值必须是有限数字`);
      } else if (raw < def.min || raw > def.max) {
        invalid.push(`参数「${paramId}」取值 ${raw} 超出范围 [${def.min}, ${def.max}]`);
      } else {
        parameters[paramId] = raw;
      }
    }
    if (invalid.length > 0) return fail(invalid[0] ?? '表情参数无效');
  } else {
    const first = document.parameters[0];
    if (!first) return fail('模型尚未声明任何参数，无法创建表情');
    parameters = { [first.id]: first.default };
  }

  const usedIds = document.expressions.map((item) => item.id);
  const desiredId = options.id?.trim() || `expr_${document.expressions.length + 1}`;
  const id = createUniqueModelId(desiredId, usedIds, 'expr');
  const fields: ExpressionFields = {
    id,
    name: options.name ?? `表情 ${document.expressions.length + 1}`,
    emotion: options.emotion ?? '',
    mode: options.mode ?? DEFAULT_EXPRESSION_MODE,
    fadeInMs: options.fadeInMs ?? DEFAULT_EXPRESSION_FADE_IN_MS,
    fadeOutMs: options.fadeOutMs ?? DEFAULT_EXPRESSION_FADE_OUT_MS,
    parameters,
  };
  const validation = validateExpressionFields(fields, document);
  if (validation.errors.length > 0) return fail(validation.errors[0] ?? '表情字段无效');
  const expression = fieldsToExpression(fields);
  const nextDocument: CharacterModelDocument = {
    ...document,
    expressions: [...document.expressions, expression],
  };
  return {
    ok: true,
    project: mapDocument(project, () => nextDocument),
    expression,
    warnings: validation.warnings,
  };
}

export interface UpdateExpressionSuccess {
  project: CharacterModelProject;
  expression: CharacterExpression;
  warnings: string[];
  updatedEventRefs: number;
}

export function updateExpression(
  project: CharacterModelProject,
  expressionId: string,
  fields: ExpressionFields,
  options: { renameRefs?: boolean } = {},
): ExpressionOpResult<UpdateExpressionSuccess> {
  const document = project.document;
  const index = document.expressions.findIndex((item) => item.id === expressionId);
  if (index < 0) return fail(`表情「${expressionId}」不存在`);
  const validation = validateExpressionFields(fields, document, { ignoreId: expressionId });
  if (validation.errors.length > 0) return fail(validation.errors[0] ?? '表情字段无效');

  const nextExpression = fieldsToExpression(fields);
  const nextId = nextExpression.id;
  const renamed = nextId !== expressionId;
  let nextDocument = replaceExpressionAt(document, index, nextExpression);
  let updatedEventRefs = 0;
  if (renamed && options.renameRefs !== false) {
    const motions = document.motions.map((motion) => {
      let changed = false;
      const events = (motion.events ?? []).map((event) => {
        if (event.type === 'expression' && event.expressionId === expressionId) {
          changed = true;
          updatedEventRefs += 1;
          return { ...event, expressionId: nextId };
        }
        return event;
      });
      if (!changed) return motion;
      return { ...motion, events };
    });
    if (updatedEventRefs > 0) nextDocument = { ...nextDocument, motions };
  }
  const warnings = [...validation.warnings];
  if (renamed && updatedEventRefs === 0) {
    const oldRefs = getExpressionReferences(document, expressionId).motionEvents.length;
    if (oldRefs === 0 && options.renameRefs === false) {
      warnings.push(`表情 id 已改为「${nextId}」，但动作事件仍引用旧 id`);
    }
  }
  return {
    ok: true,
    project: mapDocument(project, () => nextDocument),
    expression: nextExpression,
    warnings,
    updatedEventRefs,
  };
}

export interface DeleteExpressionSuccess {
  project: CharacterModelProject;
  removed: CharacterExpression;
  removedEvents: number;
}

export function deleteExpression(
  project: CharacterModelProject,
  expressionId: string,
  options: { cleanup?: boolean } = {},
): ExpressionOpResult<DeleteExpressionSuccess> {
  const document = project.document;
  const index = document.expressions.findIndex((item) => item.id === expressionId);
  const removed = index >= 0 ? document.expressions[index] : undefined;
  if (!removed) return fail(`表情「${expressionId}」不存在`);
  const refs = getExpressionReferences(document, expressionId);
  if (refs.motionEvents.length > 0 && options.cleanup !== true) {
    return fail(
      `表情「${removed.name || removed.id}」被 ${refs.motionEvents.length} 个动作事件引用，确认删除并清理这些事件`,
      true,
    );
  }
  const expressions = document.expressions.filter((item) => item.id !== expressionId);
  let removedEvents = 0;
  const motions = document.motions.map((motion) => {
    if (!motion.events || motion.events.length === 0) return motion;
    const events = motion.events.filter((event) => {
      const drop = event.type === 'expression' && event.expressionId === expressionId;
      if (drop) removedEvents += 1;
      return !drop;
    });
    if (events.length === motion.events.length) return motion;
    if (events.length > 0) return { ...motion, events };
    const { events: _removedEvents, ...rest } = motion;
    return rest;
  });
  const nextDocument: CharacterModelDocument = {
    ...document,
    expressions,
    motions: removedEvents > 0 ? motions : document.motions,
  };
  return {
    ok: true,
    project: mapDocument(project, () => nextDocument),
    removed,
    removedEvents,
  };
}

export function duplicateExpression(
  project: CharacterModelProject,
  expressionId: string,
): ExpressionOpResult<{ project: CharacterModelProject; expression: CharacterExpression }> {
  const document = project.document;
  if (document.expressions.length >= MAX_EXPRESSIONS) {
    return fail(`表情数量已达上限 ${MAX_EXPRESSIONS}`);
  }
  const source = document.expressions.find((item) => item.id === expressionId);
  if (!source) return fail(`表情「${expressionId}」不存在`);
  const usedIds = document.expressions.map((item) => item.id);
  const id = createUniqueModelId(`${source.id}_copy`, usedIds, 'expr');
  const name = `${source.name || source.id} 副本`;
  const expression: CharacterExpression = {
    ...source,
    id,
    name,
    parameters: { ...source.parameters },
  };
  const nextDocument: CharacterModelDocument = {
    ...document,
    expressions: [...document.expressions, expression],
  };
  return { ok: true, project: mapDocument(project, () => nextDocument), expression };
}

function validateSingleParameterValue(
  document: CharacterModelDocument,
  parameterId: string,
  value: number,
): string | null {
  const def = document.parameters.find((item) => item.id === parameterId);
  if (!def) return `参数「${parameterId}」未在模型中声明`;
  if (!isFiniteNumber(value)) return `参数「${parameterId}」取值必须是有限数字`;
  if (value < def.min || value > def.max) {
    return `参数「${parameterId}」取值 ${value} 超出范围 [${def.min}, ${def.max}]`;
  }
  return null;
}

export function setExpressionParameter(
  project: CharacterModelProject,
  expressionId: string,
  parameterId: string,
  value: number,
): ExpressionOpResult<{ project: CharacterModelProject }> {
  const document = project.document;
  const index = document.expressions.findIndex((item) => item.id === expressionId);
  const current = index >= 0 ? document.expressions[index] : undefined;
  if (!current) return fail(`表情「${expressionId}」不存在`);
  const error = validateSingleParameterValue(document, parameterId, value);
  if (error) return fail(error);
  const nextExpression: CharacterExpression = {
    ...current,
    parameters: { ...current.parameters, [parameterId]: value },
  };
  return {
    ok: true,
    project: mapDocument(project, () => replaceExpressionAt(document, index, nextExpression)),
  };
}

export function addExpressionParameter(
  project: CharacterModelProject,
  expressionId: string,
  parameterId: string,
): ExpressionOpResult<{ project: CharacterModelProject }> {
  const document = project.document;
  const index = document.expressions.findIndex((item) => item.id === expressionId);
  const current = index >= 0 ? document.expressions[index] : undefined;
  if (!current) return fail(`表情「${expressionId}」不存在`);
  const def = document.parameters.find((item) => item.id === parameterId);
  if (!def) return fail(`参数「${parameterId}」未在模型中声明`);
  if (Object.prototype.hasOwnProperty.call(current.parameters, parameterId)) {
    return fail(`表情已包含参数「${parameterId}」`);
  }
  const nextExpression: CharacterExpression = {
    ...current,
    parameters: { ...current.parameters, [parameterId]: def.default },
  };
  return {
    ok: true,
    project: mapDocument(project, () => replaceExpressionAt(document, index, nextExpression)),
  };
}

export function removeExpressionParameter(
  project: CharacterModelProject,
  expressionId: string,
  parameterId: string,
): ExpressionOpResult<{ project: CharacterModelProject }> {
  const document = project.document;
  const index = document.expressions.findIndex((item) => item.id === expressionId);
  const current = index >= 0 ? document.expressions[index] : undefined;
  if (!current) return fail(`表情「${expressionId}」不存在`);
  if (!Object.prototype.hasOwnProperty.call(current.parameters, parameterId)) {
    return fail(`表情不包含参数「${parameterId}」`);
  }
  if (Object.keys(current.parameters).length <= 1) {
    return fail('表情至少需要保留一个参数');
  }
  const parameters = { ...current.parameters };
  delete parameters[parameterId];
  const nextExpression: CharacterExpression = { ...current, parameters };
  return {
    ok: true,
    project: mapDocument(project, () => replaceExpressionAt(document, index, nextExpression)),
  };
}

export interface CaptureExpressionResult {
  ok: true;
  parameters: Record<string, number>;
}

/** 从当前参数滑杆覆盖值捕获表情参数（仅包含已声明参数，按范围夹取并保留 4 位小数） */
export function captureExpressionParameters(
  document: CharacterModelDocument,
  parameterValues: Readonly<Record<string, number>>,
): CaptureExpressionResult | ExpressionOpFailure {
  const defs = new Map(document.parameters.map((def) => [def.id, def]));
  const parameters: Record<string, number> = {};
  for (const [paramId, raw] of Object.entries(parameterValues)) {
    const def = defs.get(paramId);
    if (!def) continue;
    if (!isFiniteNumber(raw)) continue;
    parameters[paramId] = roundNumber(clamp(raw, def.min, def.max));
  }
  if (Object.keys(parameters).length === 0) {
    return fail('当前没有可捕获的参数滑杆值，请先调整参数滑杆');
  }
  return { ok: true, parameters };
}

/**
 * 计算表情在指定基底参数上的混合结果（与 core applyExpressionParameters 一致）；
 * 用于预览调试与黄金一致性测试。
 */
export function computeExpressionLayer(
  document: CharacterModelDocument,
  expression: CharacterExpression,
  baseParameters: Readonly<Record<string, number | undefined>> = {},
  weight = 1,
): Record<string, number> {
  const compiled = compileCharacterModel(document);
  const layer: Record<string, number> = {};
  for (const def of document.parameters) {
    const raw = baseParameters[def.id];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : def.default;
    layer[def.id] = clamp(value, def.min, def.max);
  }
  applyExpressionParameters(layer, expression, weight, compiled.parameters);
  return layer;
}

/** 供 UI 展示的参数标签 */
export function expressionParameterLabel(def: CharacterParameterDef): string {
  return `${def.label || def.id} (${def.id})`;
}
