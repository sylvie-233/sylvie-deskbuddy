import type {
  CharacterBinding,
  CharacterBlendMode,
  CharacterEasing,
  CharacterModelDocument,
  CharacterParameterDef,
  CharacterTrackKey,
} from '@deskbuddy/types';
import type { ValidationIssue, ValidationResult } from '../configValidation';
import {
  isAffinityLevel,
  isFiniteNumber,
  isMoodLabel,
  isNonEmptyString,
  isPerformanceEvent,
  isPetEmotion,
  isRecord,
} from '../guards';
import {
  CHARACTER_ACTION_PATTERN,
  CHARACTER_CANVAS_DEFAULT,
  CHARACTER_ID_PATTERN,
  CHARACTER_IMAGE_FILE_PATTERN,
  CHARACTER_MODEL_LIMITS as LIMITS,
} from './limits';
import { STANDARD_PARAMETER_MAP } from './standardParameters';

const EPSILON = 1e-6;

const BLEND_MODES: readonly CharacterBlendMode[] = ['normal', 'add', 'multiply', 'screen'];
const EASINGS: readonly CharacterEasing[] = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'step'];
const ROTATION_FIELDS = ['x', 'y', 'rotation', 'scaleX', 'scaleY'] as const;
const ROTATION_DEFAULTS = { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 } as const;

interface ValidationContext {
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

function pushIssue(ctx: ValidationContext, path: string, message: string, severity: 'error' | 'warning'): void {
  const target = severity === 'error' ? ctx.errors : ctx.warnings;
  target.push({ path, message, severity });
}

function err(ctx: ValidationContext, path: string, message: string): void {
  pushIssue(ctx, path, message, 'error');
}

function warn(ctx: ValidationContext, path: string, message: string): void {
  pushIssue(ctx, path, message, 'warning');
}

function joinPath(base: string, key: string | number): string {
  if (typeof key === 'number') return `${base}[${key}]`;
  return base ? `${base}.${key}` : key;
}

function checkUnknownKeys(
  raw: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  ctx: ValidationContext,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(raw)) {
    if (!allowedSet.has(key)) {
      err(ctx, joinPath(path, key), `未知字段「${key}」`);
    }
  }
}

function checkId(value: unknown, path: string, ctx: ValidationContext, label: string): string | null {
  if (typeof value !== 'string' || !CHARACTER_ID_PATTERN.test(value)) {
    err(ctx, path, `${label} 必须匹配 ${CHARACTER_ID_PATTERN.source}`);
    return null;
  }
  return value;
}

function checkFiniteRange(
  value: unknown,
  min: number,
  max: number,
  path: string,
  ctx: ValidationContext,
  label: string,
): value is number {
  if (!isFiniteNumber(value) || value < min || value > max) {
    err(ctx, path, `${label} 必须是 [${min}, ${max}] 内的有限数字`);
    return false;
  }
  return true;
}

function isNumberArray(value: unknown, expectedLength?: number, minLength = 0): value is number[] {
  if (!Array.isArray(value)) return false;
  if (expectedLength !== undefined && value.length !== expectedLength) return false;
  if (value.length < minLength) return false;
  return value.every((item) => isFiniteNumber(item));
}

function approxEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= EPSILON;
}

function arraysApproxEqual(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (left === undefined || right === undefined || !approxEqual(left, right)) return false;
  }
  return true;
}

// ─────────────────────────────────────────────────────────────
// 参数
// ─────────────────────────────────────────────────────────────

function validateParameters(raw: unknown, ctx: ValidationContext): Map<string, CharacterParameterDef> {
  const params = new Map<string, CharacterParameterDef>();
  const path = 'parameters';
  if (!Array.isArray(raw)) {
    err(ctx, path, 'parameters 必须是数组');
    return params;
  }
  if (raw.length > LIMITS.maxParameters) {
    err(ctx, path, `参数数量 ${raw.length} 超过上限 ${LIMITS.maxParameters}`);
  }
  raw.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(item)) {
      err(ctx, itemPath, '参数必须是对象');
      return;
    }
    checkUnknownKeys(item, ['id', 'label', 'min', 'max', 'default', 'standard'], itemPath, ctx);
    const id = checkId(item.id, `${itemPath}.id`, ctx, '参数 id');
    if (!id) return;
    if (params.has(id)) {
      err(ctx, `${itemPath}.id`, `重复的参数 id「${id}」`);
      return;
    }
    const label = typeof item.label === 'string' ? item.label.trim() : '';
    if (!label) {
      err(ctx, `${itemPath}.label`, 'label 必须是非空字符串');
    } else if (label.length > 32) {
      err(ctx, `${itemPath}.label`, 'label 长度不能超过 32 个字符');
    }
    const min = item.min;
    const max = item.max;
    const defaultValue = item.default;
    let rangeOk = true;
    if (!isFiniteNumber(min)) {
      err(ctx, `${itemPath}.min`, 'min 必须是有限数字');
      rangeOk = false;
    }
    if (!isFiniteNumber(max)) {
      err(ctx, `${itemPath}.max`, 'max 必须是有限数字');
      rangeOk = false;
    }
    if (isFiniteNumber(min) && isFiniteNumber(max) && min >= max) {
      err(ctx, `${itemPath}.min`, 'min 必须小于 max');
      rangeOk = false;
    }
    if (!isFiniteNumber(defaultValue)) {
      err(ctx, `${itemPath}.default`, 'default 必须是有限数字');
      rangeOk = false;
    } else if (isFiniteNumber(min) && isFiniteNumber(max) && (defaultValue < min || defaultValue > max)) {
      err(ctx, `${itemPath}.default`, 'default 必须在 [min, max] 内');
      rangeOk = false;
    }
    if (item.standard !== undefined && typeof item.standard !== 'boolean') {
      err(ctx, `${itemPath}.standard`, 'standard 必须是布尔值');
    }
    const standardSpec = STANDARD_PARAMETER_MAP.get(id);
    if (standardSpec) {
      if (item.standard !== true) {
        err(ctx, `${itemPath}.standard`, `标准参数「${id}」必须标记 standard: true`);
      }
      if (rangeOk) {
        if (!approxEqual(min as number, standardSpec.min)) {
          err(ctx, `${itemPath}.min`, `标准参数「${id}」的 min 必须为 ${standardSpec.min}`);
        }
        if (!approxEqual(max as number, standardSpec.max)) {
          err(ctx, `${itemPath}.max`, `标准参数「${id}」的 max 必须为 ${standardSpec.max}`);
        }
        if (!approxEqual(defaultValue as number, standardSpec.default)) {
          err(ctx, `${itemPath}.default`, `标准参数「${id}」的 default 必须为 ${standardSpec.default}`);
        }
      }
    } else if (item.standard === true) {
      err(ctx, `${itemPath}.standard`, `自定义参数「${id}」不能标记 standard: true`);
    }
    if (!id || !rangeOk || !label) return;
    const def: CharacterParameterDef = {
      id,
      label,
      min: min as number,
      max: max as number,
      default: defaultValue as number,
    };
    if (item.standard !== undefined) def.standard = item.standard as boolean;
    params.set(id, def);
  });
  return params;
}

// ─────────────────────────────────────────────────────────────
// 关键形绑定
// ─────────────────────────────────────────────────────────────

interface BindingInfo {
  bindings: CharacterBinding[];
  /** 所有需要的取值组合签名集合 */
  comboSignatures: Set<string>;
  defaultSignature: string;
}

function comboSignature(bindings: CharacterBinding[], values: Record<string, number>): string {
  return bindings.map((binding) => `${binding.parameter}=${String(values[binding.parameter])}`).join('|');
}

function collectBindings(
  raw: unknown,
  path: string,
  ctx: ValidationContext,
  params: Map<string, CharacterParameterDef>,
): BindingInfo | null {
  if (raw === undefined) return null;
  if (!Array.isArray(raw)) {
    err(ctx, path, 'bindings 必须是数组');
    return null;
  }
  if (raw.length === 0 || raw.length > LIMITS.maxBindings) {
    err(ctx, path, `bindings 数量必须在 1~${LIMITS.maxBindings} 之间`);
    return null;
  }
  const bindings: CharacterBinding[] = [];
  const seen = new Set<string>();
  let valid = true;
  raw.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(item)) {
      err(ctx, itemPath, '绑定必须是对象');
      valid = false;
      return;
    }
    checkUnknownKeys(item, ['parameter', 'keys'], itemPath, ctx);
    const parameter = typeof item.parameter === 'string' ? item.parameter : '';
    const paramDef = params.get(parameter);
    if (!paramDef) {
      err(ctx, `${itemPath}.parameter`, `引用了未声明的参数「${parameter}」`);
      valid = false;
      return;
    }
    if (seen.has(parameter)) {
      err(ctx, `${itemPath}.parameter`, `参数「${parameter}」被重复绑定`);
      valid = false;
      return;
    }
    seen.add(parameter);
    if (!Array.isArray(item.keys) || item.keys.length < LIMITS.minKeysPerAxis || item.keys.length > LIMITS.maxKeysPerAxis) {
      err(ctx, `${itemPath}.keys`, `keys 必须是 ${LIMITS.minKeysPerAxis}~${LIMITS.maxKeysPerAxis} 个数字的数组`);
      valid = false;
      return;
    }
    const keys = item.keys;
    let keysOk = true;
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (!isFiniteNumber(key)) {
        err(ctx, `${itemPath}.keys[${i}]`, 'key 必须是有限数字');
        keysOk = false;
        continue;
      }
      if (key < paramDef.min || key > paramDef.max) {
        err(ctx, `${itemPath}.keys[${i}]`, `key ${key} 超出参数「${parameter}」范围 [${paramDef.min}, ${paramDef.max}]`);
        keysOk = false;
      }
      if (i > 0 && isFiniteNumber(keys[i - 1]) && key <= (keys[i - 1] as number)) {
        err(ctx, `${itemPath}.keys[${i}]`, 'keys 必须严格递增');
        keysOk = false;
      }
    }
    if (!keys.some((key) => isFiniteNumber(key) && approxEqual(key, paramDef.default))) {
      err(ctx, `${itemPath}.keys`, `keys 必须包含参数「${parameter}」的默认值 ${paramDef.default}`);
      keysOk = false;
    }
    if (!keysOk) {
      valid = false;
      return;
    }
    bindings.push({ parameter, keys: [...(keys as number[])] });
  });
  if (!valid) return null;

  let comboCount = 1;
  for (const binding of bindings) comboCount *= binding.keys.length;
  if (comboCount > LIMITS.maxKeyforms) {
    err(ctx, path, `关键形组合数 ${comboCount} 超过上限 ${LIMITS.maxKeyforms}`);
    return null;
  }

  const combos: Array<Record<string, number>> = [{}];
  for (const binding of bindings) {
    const next: Array<Record<string, number>> = [];
    for (const combo of combos) {
      for (const key of binding.keys) {
        next.push({ ...combo, [binding.parameter]: key });
      }
    }
    combos.length = 0;
    combos.push(...next);
  }
  const comboSignatures = new Set<string>();
  for (const combo of combos) comboSignatures.add(comboSignature(bindings, combo));

  const defaults: Record<string, number> = {};
  for (const binding of bindings) {
    defaults[binding.parameter] = params.get(binding.parameter)?.default ?? 0;
  }
  return { bindings, comboSignatures, defaultSignature: comboSignature(bindings, defaults) };
}

interface KeyformSetResult {
  /** 默认组合的关键形形状（用于与静态数据对比）；缺失时为 undefined */
  defaultShape?: Record<string, unknown>;
  ok: boolean;
}

function validateKeyformSet(
  raw: unknown,
  path: string,
  ctx: ValidationContext,
  bindingInfo: BindingInfo | null,
  shapeField: string,
  validateShape: (shape: unknown, shapePath: string) => boolean,
): KeyformSetResult {
  if (!bindingInfo) {
    if (raw !== undefined) {
      err(ctx, path, '未声明 bindings 时不能携带 keyforms');
      return { ok: false };
    }
    return { ok: true };
  }
  if (!Array.isArray(raw)) {
    err(ctx, path, 'keyforms 必须是数组');
    return { ok: false };
  }
  const expectedCount = bindingInfo.comboSignatures.size;
  if (raw.length !== expectedCount) {
    err(ctx, path, `keyforms 数量 ${raw.length} 与绑定的参数组合数 ${expectedCount} 不一致`);
    return { ok: false };
  }
  const seen = new Set<string>();
  let ok = true;
  let defaultShape: Record<string, unknown> | undefined;
  raw.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(item)) {
      err(ctx, itemPath, '关键形必须是对象');
      ok = false;
      return;
    }
    checkUnknownKeys(item, ['values', shapeField], itemPath, ctx);
    if (!isRecord(item.values)) {
      err(ctx, `${itemPath}.values`, 'values 必须是对象');
      ok = false;
      return;
    }
    const values = item.values;
    const valueKeys = Object.keys(values);
    if (
      valueKeys.length !== bindingInfo.bindings.length ||
      !bindingInfo.bindings.every((binding) => typeof values[binding.parameter] === 'number')
    ) {
      err(ctx, `${itemPath}.values`, 'values 必须且只能包含全部已绑定参数');
      ok = false;
      return;
    }
    for (const binding of bindingInfo.bindings) {
      const variant = values[binding.parameter];
      if (!isFiniteNumber(variant) || !binding.keys.some((key) => approxEqual(key, variant))) {
        err(ctx, `${itemPath}.values.${binding.parameter}`, `取值 ${String(variant)} 不在 key 列表 [${binding.keys.join(', ')}] 内`);
        ok = false;
        return;
      }
    }
    const signature = comboSignature(bindingInfo.bindings, values as Record<string, number>);
    if (!bindingInfo.comboSignatures.has(signature)) {
      err(ctx, `${itemPath}.values`, 'values 不是合法的参数 key 组合');
      ok = false;
      return;
    }
    if (seen.has(signature)) {
      err(ctx, `${itemPath}.values`, '重复的关键形参数组合');
      ok = false;
      return;
    }
    seen.add(signature);
    const shape = item[shapeField];
    if (shape === undefined) {
      err(ctx, `${itemPath}.${shapeField}`, `缺少形状数据 ${shapeField}`);
      ok = false;
      return;
    }
    const shapeOk = validateShape(shape, `${itemPath}.${shapeField}`);
    if (!shapeOk) ok = false;
    if (signature === bindingInfo.defaultSignature) {
      defaultShape = { [shapeField]: shape };
    }
  });
  if (seen.size !== expectedCount) {
    err(ctx, path, `关键形参数组合不完整：缺少 ${expectedCount - seen.size} 个组合`);
    ok = false;
  }
  return { defaultShape, ok };
}

// ─────────────────────────────────────────────────────────────
// 旋转变形器变换
// ─────────────────────────────────────────────────────────────

interface NormalizedRotationTransform {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
}

function normalizeRotationTransform(
  raw: unknown,
  path: string,
  ctx: ValidationContext,
  allowEmpty: boolean,
): NormalizedRotationTransform | null {
  if (!isRecord(raw)) {
    err(ctx, path, `${allowEmpty ? 'transform' : 'restTransform'} 必须是对象`);
    return null;
  }
  checkUnknownKeys(raw, ROTATION_FIELDS, path, ctx);
  let ok = true;
  const result: NormalizedRotationTransform = { ...ROTATION_DEFAULTS };
  for (const field of ROTATION_FIELDS) {
    const value = raw[field];
    if (value === undefined) continue;
    if (!isFiniteNumber(value)) {
      err(ctx, `${path}.${field}`, `${field} 必须是有限数字`);
      ok = false;
      continue;
    }
    if ((field === 'scaleX' || field === 'scaleY') && (value < 0.1 || value > 10)) {
      err(ctx, `${path}.${field}`, `${field} 必须在 [0.1, 10] 内`);
      ok = false;
      continue;
    }
    result[field] = value;
  }
  return ok ? result : null;
}

function rotationTransformsEqual(a: NormalizedRotationTransform, b: NormalizedRotationTransform): boolean {
  return ROTATION_FIELDS.every((field) => approxEqual(a[field], b[field]));
}

function warpGrid(bounds: { x: number; y: number; width: number; height: number }, cols: number, rows: number): number[] {
  const points: number[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      points.push(bounds.x + (bounds.width * col) / (cols - 1));
      points.push(bounds.y + (bounds.height * row) / (rows - 1));
    }
  }
  return points;
}

// ─────────────────────────────────────────────────────────────
// 变形器
// ─────────────────────────────────────────────────────────────

function validateDeformers(
  raw: unknown,
  ctx: ValidationContext,
  params: Map<string, CharacterParameterDef>,
  stats: { controlPoints: number },
): Set<string> | null {
  const path = 'deformers';
  const ids = new Set<string>();
  if (!Array.isArray(raw)) {
    err(ctx, path, 'deformers 必须是数组');
    return null;
  }
  if (raw.length > LIMITS.maxDeformers) {
    err(ctx, path, `变形器数量 ${raw.length} 超过上限 ${LIMITS.maxDeformers}`);
  }
  interface RawDeformerRef {
    id: string;
    parent: unknown;
    path: string;
  }
  const refs: RawDeformerRef[] = [];

  raw.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(item)) {
      err(ctx, itemPath, '变形器必须是对象');
      return;
    }
    const type = item.type;
    if (type !== 'warp' && type !== 'rotation') {
      err(ctx, `${itemPath}.type`, 'type 必须是 "warp" 或 "rotation"');
      return;
    }
    const id = checkId(item.id, `${itemPath}.id`, ctx, '变形器 id');
    if (!id) return;
    if (ids.has(id)) {
      err(ctx, `${itemPath}.id`, `重复的变形器 id「${id}」`);
      return;
    }
    ids.add(id);
    refs.push({ id, parent: item.parent, path: itemPath });
    if (item.name !== undefined && !isNonEmptyString(item.name)) {
      err(ctx, `${itemPath}.name`, 'name 必须是非空字符串');
    }
    if (item.parent !== null && typeof item.parent !== 'string') {
      err(ctx, `${itemPath}.parent`, 'parent 必须是变形器 id 或 null');
    } else if (typeof item.parent === 'string' && item.parent === id) {
      err(ctx, `${itemPath}.parent`, 'parent 不能指向自身');
    }
    const bindings = collectBindings(item.bindings, `${itemPath}.bindings`, ctx, params);

    if (type === 'warp') {
      checkUnknownKeys(
        item,
        ['id', 'name', 'type', 'parent', 'bounds', 'cols', 'rows', 'bindings', 'keyforms'],
        itemPath,
        ctx,
      );
      const boundsRaw = item.bounds;
      let bounds: { x: number; y: number; width: number; height: number } | null = null;
      if (!isRecord(boundsRaw)) {
        err(ctx, `${itemPath}.bounds`, 'bounds 必须是对象');
      } else {
        checkUnknownKeys(boundsRaw, ['x', 'y', 'width', 'height'], `${itemPath}.bounds`, ctx);
        const { x, y, width, height } = boundsRaw;
        const fieldsOk =
          isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(width) && isFiniteNumber(height);
        if (!fieldsOk) {
          err(ctx, `${itemPath}.bounds`, 'bounds.x/y/width/height 必须是有限数字');
        } else if (width <= 0 || height <= 0) {
          err(ctx, `${itemPath}.bounds`, 'bounds.width/height 必须大于 0');
        } else {
          bounds = { x, y, width, height };
        }
      }
      const colsOk = Number.isInteger(item.cols) && (item.cols as number) >= 2 && (item.cols as number) <= LIMITS.maxWarpCols;
      if (!colsOk) {
        err(ctx, `${itemPath}.cols`, `cols 必须是 2~${LIMITS.maxWarpCols} 的整数`);
      }
      const rowsOk = Number.isInteger(item.rows) && (item.rows as number) >= 2 && (item.rows as number) <= LIMITS.maxWarpRows;
      if (!rowsOk) {
        err(ctx, `${itemPath}.rows`, `rows 必须是 2~${LIMITS.maxWarpRows} 的整数`);
      }
      const cols = colsOk ? (item.cols as number) : 0;
      const rows = rowsOk ? (item.rows as number) : 0;
      if (bounds && cols > 0 && rows > 0) {
        const expectedLength = cols * rows * 2;
        stats.controlPoints += cols * rows;
        if (stats.controlPoints > LIMITS.maxTotalControlPoints) {
          err(ctx, itemPath, `变形器控制点总数超过上限 ${LIMITS.maxTotalControlPoints}`);
        }
        const result = validateKeyformSet(item.keyforms, `${itemPath}.keyforms`, ctx, bindings, 'points', (shape, shapePath) => {
          if (!isNumberArray(shape, expectedLength)) {
            err(ctx, shapePath, `points 必须是长度 ${expectedLength} 的有限数字数组`);
            return false;
          }
          return true;
        });
        if (bindings && result.defaultShape) {
          const shape = result.defaultShape.points;
          const grid = warpGrid(bounds, cols, rows);
          if (!isNumberArray(shape) || !arraysApproxEqual(shape, grid)) {
            err(
              ctx,
              `${itemPath}.keyforms`,
              '默认参数组合的关键形控制点必须等于 bounds 内的规则网格（误差 ≤ 1e-6）',
            );
          }
        }
      } else if (item.keyforms !== undefined && !bindings) {
        err(ctx, `${itemPath}.keyforms`, '未声明 bindings 时不能携带 keyforms');
      }
    } else {
      checkUnknownKeys(
        item,
        ['id', 'name', 'type', 'parent', 'pivot', 'restTransform', 'bindings', 'keyforms'],
        itemPath,
        ctx,
      );
      const pivotRaw = item.pivot;
      let pivotOk = false;
      if (!isRecord(pivotRaw)) {
        err(ctx, `${itemPath}.pivot`, 'pivot 必须是对象 { x, y }');
      } else {
        checkUnknownKeys(pivotRaw, ['x', 'y'], `${itemPath}.pivot`, ctx);
        if (!isFiniteNumber(pivotRaw.x) || !isFiniteNumber(pivotRaw.y)) {
          err(ctx, `${itemPath}.pivot`, 'pivot.x/y 必须是有限数字');
        } else {
          pivotOk = true;
        }
      }
      let rest: NormalizedRotationTransform | null = null;
      if (item.restTransform !== undefined) {
        rest = normalizeRotationTransform(item.restTransform, `${itemPath}.restTransform`, ctx, false);
      } else {
        rest = { ...ROTATION_DEFAULTS };
      }
      if (!pivotOk || !rest) {
        return;
      }
      const result = validateKeyformSet(item.keyforms, `${itemPath}.keyforms`, ctx, bindings, 'transform', (shape, shapePath) => {
        return normalizeRotationTransform(shape, shapePath, ctx, true) !== null;
      });
      if (bindings && result.defaultShape) {
        const normalized = normalizeRotationTransform(result.defaultShape.transform, `${itemPath}.keyforms`, ctx, true);
        if (normalized && !rotationTransformsEqual(normalized, rest)) {
          err(ctx, `${itemPath}.keyforms`, '默认参数组合的关键形 transform 必须与 restTransform 一致（误差 ≤ 1e-6）');
        }
      }
    }
  });

  // 父引用、成环、深度
  for (const ref of refs) {
    if (typeof ref.parent === 'string' && ref.parent !== ref.id && !ids.has(ref.parent)) {
      err(ctx, `${ref.path}.parent`, `引用了不存在的变形器「${ref.parent}」`);
    }
  }
  const parentById = new Map<string, string | null>();
  for (const ref of refs) {
    parentById.set(ref.id, typeof ref.parent === 'string' ? ref.parent : null);
  }
  for (const ref of refs) {
    let depth = 0;
    let cursor: string | null | undefined = ref.id;
    const visited = new Set<string>();
    while (cursor) {
      if (visited.has(cursor)) {
        err(ctx, `${ref.path}.parent`, '变形器父子关系成环');
        depth = -1;
        break;
      }
      visited.add(cursor);
      const parent = parentById.get(cursor);
      if (!parent) break;
      if (!ids.has(parent)) break;
      depth += 1;
      cursor = parent;
    }
    if (depth > LIMITS.maxDeformerDepth) {
      err(ctx, `${ref.path}.parent`, `变形器层级深度 ${depth} 超过上限 ${LIMITS.maxDeformerDepth}`);
    }
  }
  return ids;
}

// ─────────────────────────────────────────────────────────────
// 图层组（formatVersion 1.2+）
// ─────────────────────────────────────────────────────────────

function validateLayerGroups(raw: unknown, ctx: ValidationContext): Set<string> | null {
  if (raw === undefined) return null;
  const path = 'layerGroups';
  if (!Array.isArray(raw)) {
    err(ctx, path, 'layerGroups 必须是数组');
    return null;
  }
  if (raw.length > LIMITS.maxLayerGroups) {
    err(ctx, path, `图层组数量 ${raw.length} 超过上限 ${LIMITS.maxLayerGroups}`);
  }
  const ids = new Set<string>();
  const refs: { id: string; parent: unknown; path: string }[] = [];
  raw.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(item)) {
      err(ctx, itemPath, '图层组必须是对象');
      return;
    }
    checkUnknownKeys(item, ['id', 'name', 'parent', 'zIndex', 'opacity'], itemPath, ctx);
    const id = checkId(item.id, `${itemPath}.id`, ctx, '图层组 id');
    if (id) {
      if (ids.has(id)) err(ctx, `${itemPath}.id`, `重复的图层组 id「${id}」`);
      ids.add(id);
      refs.push({ id, parent: item.parent, path: itemPath });
    }
    if (item.name !== undefined && !isNonEmptyString(item.name)) {
      err(ctx, `${itemPath}.name`, 'name 必须是非空字符串');
    }
    if (item.parent !== null && typeof item.parent !== 'string') {
      err(ctx, `${itemPath}.parent`, 'parent 必须是图层组 id 或 null');
    }
    if (
      !Number.isInteger(item.zIndex) ||
      (item.zIndex as number) < -1000 ||
      (item.zIndex as number) > 1000
    ) {
      err(ctx, `${itemPath}.zIndex`, 'zIndex 必须是 [-1000, 1000] 内的整数');
    }
    checkFiniteRange(item.opacity, 0, 1, `${itemPath}.opacity`, ctx, 'opacity');
  });

  for (const ref of refs) {
    if (typeof ref.parent !== 'string') continue;
    if (ref.parent === ref.id) {
      err(ctx, `${ref.path}.parent`, '图层组不能以自身为父级');
    } else if (!ids.has(ref.parent)) {
      err(ctx, `${ref.path}.parent`, `引用了不存在的图层组「${ref.parent}」`);
    }
  }
  const parentById = new Map<string, string | null>();
  for (const ref of refs) {
    parentById.set(ref.id, typeof ref.parent === 'string' ? ref.parent : null);
  }
  for (const ref of refs) {
    let depth = 0;
    let cursor: string | null | undefined = ref.id;
    const visited = new Set<string>();
    while (cursor) {
      if (visited.has(cursor)) {
        err(ctx, `${ref.path}.parent`, '图层组父子关系成环');
        depth = -1;
        break;
      }
      visited.add(cursor);
      const parent = parentById.get(cursor);
      if (!parent) break;
      if (!ids.has(parent)) break;
      depth += 1;
      cursor = parent;
    }
    if (depth > LIMITS.maxLayerGroupDepth) {
      err(ctx, `${ref.path}.parent`, `图层组层级深度 ${depth} 超过上限 ${LIMITS.maxLayerGroupDepth}`);
    }
  }
  return ids;
}

// ─────────────────────────────────────────────────────────────
// ArtMesh
// ─────────────────────────────────────────────────────────────

function validateArtMeshes(
  raw: unknown,
  ctx: ValidationContext,
  params: Map<string, CharacterParameterDef>,
  imageNames: Set<string>,
  deformerIds: Set<string> | null,
  groupIds: Set<string> | null,
  stats: { vertices: number; triangles: number },
): void {
  const path = 'artMeshes';
  if (!Array.isArray(raw)) {
    err(ctx, path, 'artMeshes 必须是数组');
    return;
  }
  if (raw.length > LIMITS.maxArtMeshes) {
    err(ctx, path, `ArtMesh 数量 ${raw.length} 超过上限 ${LIMITS.maxArtMeshes}`);
  }
  const seenIds = new Set<string>();
  // 预收集所有网格 id 与遮罩网格 id，供 mask.meshId 交叉引用校验（1.1+）
  const declaredMeshIds = new Set<string>();
  const declaredMaskIds = new Set<string>();
  for (const item of raw) {
    if (!isRecord(item) || typeof item.id !== 'string' || item.id.length === 0) continue;
    declaredMeshIds.add(item.id);
    if (item.isMask === true) declaredMaskIds.add(item.id);
  }
  raw.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(item)) {
      err(ctx, itemPath, 'ArtMesh 必须是对象');
      return;
    }
    checkUnknownKeys(
      item,
      [
        'id',
        'name',
        'image',
        'zIndex',
        'opacity',
        'blendMode',
        'parent',
        'vertices',
        'uv',
        'indices',
        'bindings',
        'keyforms',
        'isMask',
        'mask',
        'group',
      ],
      itemPath,
      ctx,
    );
    const id = checkId(item.id, `${itemPath}.id`, ctx, 'ArtMesh id');
    if (id) {
      if (seenIds.has(id)) err(ctx, `${itemPath}.id`, `重复的 ArtMesh id「${id}」`);
      seenIds.add(id);
    }
    if (item.name !== undefined && !isNonEmptyString(item.name)) {
      err(ctx, `${itemPath}.name`, 'name 必须是非空字符串');
    }
    if (typeof item.image !== 'string' || !imageNames.has(item.image)) {
      err(ctx, `${itemPath}.image`, `引用了不存在的图片「${String(item.image)}」`);
    }
    if (!Number.isInteger(item.zIndex) || (item.zIndex as number) < -1000 || (item.zIndex as number) > 1000) {
      err(ctx, `${itemPath}.zIndex`, 'zIndex 必须是 [-1000, 1000] 内的整数');
    }
    checkFiniteRange(item.opacity, 0, 1, `${itemPath}.opacity`, ctx, 'opacity');
    if (typeof item.blendMode !== 'string' || !BLEND_MODES.includes(item.blendMode as CharacterBlendMode)) {
      err(ctx, `${itemPath}.blendMode`, `blendMode 必须是 ${BLEND_MODES.join('/')} 之一`);
    }
    if (item.parent === null) {
      // 根空间
    } else if (typeof item.parent !== 'string') {
      err(ctx, `${itemPath}.parent`, 'parent 必须是变形器 id 或 null');
    } else if (deformerIds && !deformerIds.has(item.parent)) {
      err(ctx, `${itemPath}.parent`, `引用了不存在的变形器「${item.parent}」`);
    }

    if (item.group !== undefined && item.group !== null) {
      if (typeof item.group !== 'string') {
        err(ctx, `${itemPath}.group`, 'group 必须是图层组 id 或 null');
      } else if (!groupIds || !groupIds.has(item.group)) {
        err(ctx, `${itemPath}.group`, `引用了不存在的图层组「${item.group}」`);
      }
    }

    if (item.isMask !== undefined && typeof item.isMask !== 'boolean') {
      err(ctx, `${itemPath}.isMask`, 'isMask 必须是布尔值');
    }
    const isMask = item.isMask === true;
    let maskMeshId: string | null = null;
    if (item.mask !== undefined && item.mask !== null) {
      if (!isRecord(item.mask)) {
        err(ctx, `${itemPath}.mask`, 'mask 必须是 { meshId } 对象或 null');
      } else {
        checkUnknownKeys(item.mask, ['meshId'], `${itemPath}.mask`, ctx);
        if (typeof item.mask.meshId !== 'string' || item.mask.meshId.length === 0) {
          err(ctx, `${itemPath}.mask.meshId`, 'mask.meshId 必须是非空字符串');
        } else {
          maskMeshId = item.mask.meshId;
          if (isMask) {
            err(ctx, `${itemPath}.mask`, '遮罩网格（isMask: true）不能同时引用其他遮罩');
          } else if (maskMeshId === item.id) {
            err(ctx, `${itemPath}.mask.meshId`, '遮罩不能引用自身');
          } else if (!declaredMeshIds.has(maskMeshId)) {
            err(ctx, `${itemPath}.mask.meshId`, `引用了不存在的遮罩网格「${maskMeshId}」`);
          } else if (!declaredMaskIds.has(maskMeshId)) {
            err(ctx, `${itemPath}.mask.meshId`, `目标网格「${maskMeshId}」不是遮罩网格（需设置 isMask: true）`);
          }
        }
      }
    }

    const vertices = item.vertices;
    let vertexCount = 0;
    if (!isNumberArray(vertices) || vertices.length % 2 !== 0) {
      err(ctx, `${itemPath}.vertices`, 'vertices 必须是长度为偶数的有限数字数组');
    } else {
      vertexCount = vertices.length / 2;
      if (vertexCount < 3 || vertexCount > LIMITS.maxVerticesPerMesh) {
        err(ctx, `${itemPath}.vertices`, `顶点数必须在 3~${LIMITS.maxVerticesPerMesh} 之间`);
      }
      stats.vertices += vertexCount;
      if (stats.vertices > LIMITS.maxTotalVertices) {
        err(ctx, itemPath, `ArtMesh 总顶点数超过上限 ${LIMITS.maxTotalVertices}`);
      }
    }

    if (!isNumberArray(item.uv, Array.isArray(vertices) ? vertices.length : undefined)) {
      err(ctx, `${itemPath}.uv`, 'uv 必须是与 vertices 等长的有限数字数组');
    } else {
      for (let i = 0; i < item.uv.length; i += 1) {
        const value = item.uv[i];
        if (value === undefined || value < 0 || value > 1) {
          err(ctx, `${itemPath}.uv[${i}]`, 'uv 必须在 [0, 1] 内');
          break;
        }
      }
    }

    const indices = item.indices;
    if (!Array.isArray(indices) || indices.length < 3 || indices.length % 3 !== 0) {
      err(ctx, `${itemPath}.indices`, 'indices 长度必须是不小于 3 的 3 的倍数');
    } else if (vertexCount > 0) {
      let indicesOk = true;
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i];
        const b = indices[i + 1];
        const c = indices[i + 2];
        if (
          !Number.isInteger(a) ||
          !Number.isInteger(b) ||
          !Number.isInteger(c) ||
          (a as number) < 0 ||
          (b as number) < 0 ||
          (c as number) < 0 ||
          (a as number) >= vertexCount ||
          (b as number) >= vertexCount ||
          (c as number) >= vertexCount
        ) {
          err(ctx, `${itemPath}.indices[${i}]`, '三角形索引必须是合法顶点下标');
          indicesOk = false;
          break;
        }
        if (a === b || a === c || b === c) {
          err(ctx, `${itemPath}.indices[${i}]`, '禁止退化三角形（重复顶点）');
          indicesOk = false;
          break;
        }
      }
      if (indicesOk) {
        stats.triangles += indices.length / 3;
        if (stats.triangles > LIMITS.maxTotalTriangles) {
          err(ctx, itemPath, `ArtMesh 总三角形数超过上限 ${LIMITS.maxTotalTriangles}`);
        }
      }
    }

    const bindings = collectBindings(item.bindings, `${itemPath}.bindings`, ctx, params);
    const result = validateKeyformSet(item.keyforms, `${itemPath}.keyforms`, ctx, bindings, 'vertices', (shape, shapePath) => {
      if (!isNumberArray(shape, Array.isArray(vertices) ? vertices.length : undefined)) {
        err(
          ctx,
          shapePath,
          `关键形 vertices 必须是与静止 vertices 等长的有限数字数组`,
        );
        return false;
      }
      return true;
    });
    if (bindings && result.defaultShape && isNumberArray(vertices)) {
      const shape = result.defaultShape.vertices;
      if (!isNumberArray(shape) || !arraysApproxEqual(shape, vertices)) {
        err(ctx, `${itemPath}.keyforms`, '默认参数组合的关键形 vertices 必须与静止 vertices 一致（误差 ≤ 1e-6）');
      }
    }
  });
}

// ─────────────────────────────────────────────────────────────
// 表情
// ─────────────────────────────────────────────────────────────

function validateExpressions(
  raw: unknown,
  ctx: ValidationContext,
  params: Map<string, CharacterParameterDef>,
): Set<string> {
  const path = 'expressions';
  const ids = new Set<string>();
  if (!Array.isArray(raw)) {
    err(ctx, path, 'expressions 必须是数组');
    return ids;
  }
  if (raw.length > LIMITS.maxExpressions) {
    err(ctx, path, `表情数量 ${raw.length} 超过上限 ${LIMITS.maxExpressions}`);
  }
  raw.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(item)) {
      err(ctx, itemPath, '表情必须是对象');
      return;
    }
    checkUnknownKeys(item, ['id', 'name', 'emotion', 'parameters', 'mode', 'fadeInMs', 'fadeOutMs'], itemPath, ctx);
    const id = checkId(item.id, `${itemPath}.id`, ctx, '表情 id');
    if (id) {
      if (ids.has(id)) err(ctx, `${itemPath}.id`, `重复的表情 id「${id}」`);
      ids.add(id);
    }
    if (item.name !== undefined && !isNonEmptyString(item.name)) {
      err(ctx, `${itemPath}.name`, 'name 必须是非空字符串');
    }
    if (item.emotion !== undefined && !isPetEmotion(item.emotion)) {
      err(ctx, `${itemPath}.emotion`, `emotion 不是合法的角色情绪：${String(item.emotion)}`);
    }
    if (!isRecord(item.parameters)) {
      err(ctx, `${itemPath}.parameters`, 'parameters 必须是对象');
    } else {
      const keys = Object.keys(item.parameters);
      if (keys.length === 0) {
        err(ctx, `${itemPath}.parameters`, 'parameters 至少需要包含一个参数');
      }
      for (const [paramId, value] of Object.entries(item.parameters)) {
        const paramDef = params.get(paramId);
        if (!paramDef) {
          err(ctx, `${itemPath}.parameters.${paramId}`, `引用了未声明的参数「${paramId}」`);
          continue;
        }
        if (!isFiniteNumber(value) || value < paramDef.min || value > paramDef.max) {
          err(
            ctx,
            `${itemPath}.parameters.${paramId}`,
            `取值必须是 [${paramDef.min}, ${paramDef.max}] 内的有限数字`,
          );
        }
      }
    }
    if (item.mode !== undefined && item.mode !== 'override' && item.mode !== 'add') {
      err(ctx, `${itemPath}.mode`, 'mode 必须是 override 或 add');
    }
    for (const field of ['fadeInMs', 'fadeOutMs'] as const) {
      if (item[field] !== undefined) {
        checkFiniteRange(item[field], 0, 5000, `${itemPath}.${field}`, ctx, field);
      }
    }
  });
  return ids;
}

// ─────────────────────────────────────────────────────────────
// 动作
// ─────────────────────────────────────────────────────────────

function validateMotionEvents(
  raw: unknown,
  path: string,
  ctx: ValidationContext,
  durationMs: number,
  expressionIds: Set<string>,
): void {
  if (raw === undefined) return;
  if (!Array.isArray(raw)) {
    err(ctx, path, 'events 必须是数组');
    return;
  }
  if (raw.length > LIMITS.maxEventsPerMotion) {
    err(ctx, path, `事件数量 ${raw.length} 超过上限 ${LIMITS.maxEventsPerMotion}`);
  }
  let previousTime = -Infinity;
  raw.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(item)) {
      err(ctx, itemPath, '事件必须是对象');
      return;
    }
    const type = item.type;
    if (type !== 'effect' && type !== 'expression') {
      err(ctx, `${itemPath}.type`, '事件 type 必须是 effect 或 expression');
      return;
    }
    const timeMs = item.timeMs;
    if (!isFiniteNumber(timeMs) || timeMs < 0 || timeMs > durationMs) {
      err(ctx, `${itemPath}.timeMs`, `timeMs 必须是 [0, ${durationMs}] 内的有限数字`);
    } else {
      if (timeMs < previousTime) {
        err(ctx, `${itemPath}.timeMs`, 'events 必须按 timeMs 升序排列');
      }
      previousTime = timeMs;
    }
    if (type === 'effect') {
      checkUnknownKeys(item, ['timeMs', 'type', 'effect'], itemPath, ctx);
      if (!isNonEmptyString(item.effect)) {
        err(ctx, `${itemPath}.effect`, 'effect 必须是非空字符串');
      }
    } else {
      checkUnknownKeys(item, ['timeMs', 'type', 'expressionId'], itemPath, ctx);
      if (typeof item.expressionId !== 'string' || !expressionIds.has(item.expressionId)) {
        err(ctx, `${itemPath}.expressionId`, `引用了不存在的表情「${String(item.expressionId)}」`);
      }
    }
  });
}

function validateMotionTracks(
  raw: unknown,
  path: string,
  ctx: ValidationContext,
  params: Map<string, CharacterParameterDef>,
  durationMs: number,
): string[] {
  const trackParams: string[] = [];
  if (!Array.isArray(raw)) {
    err(ctx, path, 'tracks 必须是数组');
    return trackParams;
  }
  if (raw.length > LIMITS.maxTracksPerMotion) {
    err(ctx, path, `轨道数量 ${raw.length} 超过上限 ${LIMITS.maxTracksPerMotion}`);
  }
  const seen = new Set<string>();
  raw.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(item)) {
      err(ctx, itemPath, '轨道必须是对象');
      return;
    }
    checkUnknownKeys(item, ['parameter', 'mode', 'keys'], itemPath, ctx);
    const parameter = typeof item.parameter === 'string' ? item.parameter : '';
    const paramDef = params.get(parameter);
    if (!paramDef) {
      err(ctx, `${itemPath}.parameter`, `引用了未声明的参数「${parameter}」`);
    } else {
      trackParams.push(parameter);
      if (seen.has(parameter)) {
        err(ctx, `${itemPath}.parameter`, `同一动作内参数「${parameter}」被重复绑定轨道`);
      }
      seen.add(parameter);
    }
    if (item.mode !== undefined && item.mode !== 'override' && item.mode !== 'add') {
      err(ctx, `${itemPath}.mode`, 'mode 必须是 override 或 add');
    }
    if (!Array.isArray(item.keys) || item.keys.length === 0 || item.keys.length > LIMITS.maxKeysPerTrack) {
      err(ctx, `${itemPath}.keys`, `keys 必须是 1~${LIMITS.maxKeysPerTrack} 个关键帧的数组`);
      return;
    }
    let previousT = -Infinity;
    item.keys.forEach((keyRaw, keyIndex) => {
      const keyPath = `${itemPath}.keys[${keyIndex}]`;
      if (!isRecord(keyRaw)) {
        err(ctx, keyPath, '关键帧必须是对象');
        return;
      }
      checkUnknownKeys(keyRaw, ['t', 'value', 'easing'], keyPath, ctx);
      const key = keyRaw as Partial<CharacterTrackKey>;
      const t = key.t;
      if (!isFiniteNumber(t) || t < 0 || t > durationMs) {
        err(ctx, `${keyPath}.t`, `t 必须是 [0, ${durationMs}] 内的有限数字`);
      } else {
        if (t <= previousT) {
          err(ctx, `${keyPath}.t`, 't 必须严格递增');
        }
        previousT = t;
      }
      if (!isFiniteNumber(key.value)) {
        err(ctx, `${keyPath}.value`, 'value 必须是有限数字');
      } else if (paramDef && (key.value < paramDef.min || key.value > paramDef.max)) {
        err(
          ctx,
          `${keyPath}.value`,
          `value ${key.value} 超出参数「${parameter}」范围 [${paramDef.min}, ${paramDef.max}]`,
        );
      }
      if (key.easing !== undefined && !EASINGS.includes(key.easing as CharacterEasing)) {
        err(ctx, `${keyPath}.easing`, `easing 必须是 ${EASINGS.join('/')} 之一`);
      }
    });
  });
  return trackParams;
}

interface MotionValidationResult {
  ids: Set<string>;
  idleMotionIds: Set<string>;
  trackParamPaths: Array<{ path: string; parameter: string }>;
}

function validateMotionTags(raw: unknown, path: string, ctx: ValidationContext): void {
  if (raw === undefined) return;
  if (!isRecord(raw)) {
    err(ctx, path, 'tags 必须是对象');
    return;
  }
  checkUnknownKeys(raw, ['moods', 'events', 'minLevel'], path, ctx);
  if (raw.moods !== undefined) {
    if (!Array.isArray(raw.moods) || !raw.moods.every(isMoodLabel)) {
      err(ctx, `${path}.moods`, 'moods 必须是合法心情标签数组');
    }
  }
  if (raw.events !== undefined) {
    if (!Array.isArray(raw.events) || !raw.events.every(isPerformanceEvent)) {
      err(ctx, `${path}.events`, 'events 必须是合法演出事件数组');
    }
  }
  if (raw.minLevel !== undefined && !isAffinityLevel(raw.minLevel)) {
    err(ctx, `${path}.minLevel`, `minLevel 不是合法关系阶段：${String(raw.minLevel)}`);
  }
}

function validateMotions(
  raw: unknown,
  ctx: ValidationContext,
  params: Map<string, CharacterParameterDef>,
  expressionIds: Set<string>,
): MotionValidationResult {
  const path = 'motions';
  const ids = new Set<string>();
  const idleMotionIds = new Set<string>();
  const trackParamPaths: Array<{ path: string; parameter: string }> = [];
  if (!Array.isArray(raw)) {
    err(ctx, path, 'motions 必须是数组');
    return { ids, idleMotionIds, trackParamPaths };
  }
  if (raw.length > LIMITS.maxMotions) {
    err(ctx, path, `动作数量 ${raw.length} 超过上限 ${LIMITS.maxMotions}`);
  }
  raw.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(item)) {
      err(ctx, itemPath, '动作必须是对象');
      return;
    }
    checkUnknownKeys(
      item,
      ['id', 'name', 'action', 'durationMs', 'loop', 'loopCount', 'weight', 'fadeInMs', 'fadeOutMs', 'tags', 'events', 'tracks'],
      itemPath,
      ctx,
    );
    const id = checkId(item.id, `${itemPath}.id`, ctx, '动作 id');
    if (id) {
      if (ids.has(id)) err(ctx, `${itemPath}.id`, `重复的动作 id「${id}」`);
      ids.add(id);
    }
    if (item.name !== undefined && !isNonEmptyString(item.name)) {
      err(ctx, `${itemPath}.name`, 'name 必须是非空字符串');
    }
    let action: string | null = null;
    if (typeof item.action !== 'string' || !CHARACTER_ACTION_PATTERN.test(item.action)) {
      err(ctx, `${itemPath}.action`, `action 必须匹配 ${CHARACTER_ACTION_PATTERN.source}`);
    } else {
      action = item.action;
      if (action === 'idle' && id) idleMotionIds.add(id);
    }
    const durationOk = isFiniteNumber(item.durationMs) && item.durationMs >= 100 && item.durationMs <= 30000;
    if (!durationOk) {
      err(ctx, `${itemPath}.durationMs`, 'durationMs 必须是 [100, 30000] 内的有限数字');
    }
    const durationMs = durationOk ? (item.durationMs as number) : 0;
    const loop = item.loop === undefined ? false : item.loop;
    if (typeof loop !== 'boolean') {
      err(ctx, `${itemPath}.loop`, 'loop 必须是布尔值');
    }
    if (item.loopCount !== undefined) {
      if (!Number.isInteger(item.loopCount) || (item.loopCount as number) < 0 || (item.loopCount as number) > 99) {
        err(ctx, `${itemPath}.loopCount`, 'loopCount 必须是 0~99 的整数');
      } else if (loop !== true && item.loopCount !== 1) {
        err(ctx, `${itemPath}.loopCount`, '非循环动作的 loopCount 必须为 1 或省略');
      }
    }
    if (item.weight !== undefined) {
      checkFiniteRange(item.weight, 1, 100, `${itemPath}.weight`, ctx, 'weight');
    }
    for (const field of ['fadeInMs', 'fadeOutMs'] as const) {
      if (item[field] !== undefined) {
        checkFiniteRange(item[field], 0, 5000, `${itemPath}.${field}`, ctx, field);
      }
    }
    validateMotionTags(item.tags, `${itemPath}.tags`, ctx);
    validateMotionEvents(item.events, `${itemPath}.events`, ctx, durationMs, expressionIds);
    const trackParams = validateMotionTracks(item.tracks, `${itemPath}.tracks`, ctx, params, durationMs);
    for (const parameter of trackParams) {
      trackParamPaths.push({ path: `${itemPath}.tracks`, parameter });
    }
  });
  return { ids, idleMotionIds, trackParamPaths };
}

// ─────────────────────────────────────────────────────────────
// 物理
// ─────────────────────────────────────────────────────────────

function validatePhysics(
  raw: unknown,
  ctx: ValidationContext,
  params: Map<string, CharacterParameterDef>,
  trackParamPaths: Array<{ path: string; parameter: string }>,
): void {
  const path = 'physics';
  if (!Array.isArray(raw)) {
    err(ctx, path, 'physics 必须是数组');
    return;
  }
  if (raw.length > LIMITS.maxPhysics) {
    err(ctx, path, `物理项数量 ${raw.length} 超过上限 ${LIMITS.maxPhysics}`);
  }
  const seenIds = new Set<string>();
  const outputSet = new Set<string>();
  const inputRefs: Array<{ path: string; parameter: string }> = [];

  raw.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(item)) {
      err(ctx, itemPath, '物理项必须是对象');
      return;
    }
    checkUnknownKeys(
      item,
      ['id', 'name', 'inputs', 'output', 'stiffness', 'damping', 'gravity', 'wind', 'maxSpeed'],
      itemPath,
      ctx,
    );
    const id = checkId(item.id, `${itemPath}.id`, ctx, '物理项 id');
    if (id) {
      if (seenIds.has(id)) err(ctx, `${itemPath}.id`, `重复的物理项 id「${id}」`);
      seenIds.add(id);
    }
    if (item.name !== undefined && !isNonEmptyString(item.name)) {
      err(ctx, `${itemPath}.name`, 'name 必须是非空字符串');
    }
    const output = typeof item.output === 'string' ? item.output : '';
    const outputDef = params.get(output);
    if (!outputDef) {
      err(ctx, `${itemPath}.output`, `引用了未声明的输出参数「${output}」`);
    } else {
      if (outputSet.has(output)) {
        err(ctx, `${itemPath}.output`, `输出参数「${output}」被多个物理项使用`);
      }
      outputSet.add(output);
      const mid = (outputDef.min + outputDef.max) / 2;
      if (!approxEqual(outputDef.default, mid)) {
        warn(ctx, `${itemPath}.output`, `输出参数「${output}」默认值不在区间中点，静止平衡点将为区间中点 ${mid}`);
      }
    }
    if (!Array.isArray(item.inputs) || item.inputs.length === 0 || item.inputs.length > LIMITS.maxPhysicsInputs) {
      err(ctx, `${itemPath}.inputs`, `inputs 必须是 1~${LIMITS.maxPhysicsInputs} 个输入的数组`);
    } else {
      const seenInputs = new Set<string>();
      item.inputs.forEach((inputRaw, inputIndex) => {
        const inputPath = `${itemPath}.inputs[${inputIndex}]`;
        if (!isRecord(inputRaw)) {
          err(ctx, inputPath, '物理输入必须是对象');
          return;
        }
        checkUnknownKeys(inputRaw, ['parameter', 'weight'], inputPath, ctx);
        const parameter = typeof inputRaw.parameter === 'string' ? inputRaw.parameter : '';
        if (!params.has(parameter)) {
          err(ctx, `${inputPath}.parameter`, `引用了未声明的参数「${parameter}」`);
        } else {
          if (seenInputs.has(parameter)) {
            err(ctx, `${inputPath}.parameter`, `输入参数「${parameter}」重复`);
          }
          seenInputs.add(parameter);
          if (parameter === output) {
            err(ctx, `${inputPath}.parameter`, '物理输入参数不能与输出参数相同');
          }
          inputRefs.push({ path: `${inputPath}.parameter`, parameter });
        }
        if (!isFiniteNumber(inputRaw.weight) || inputRaw.weight === 0 || inputRaw.weight < -2 || inputRaw.weight > 2) {
          err(ctx, `${inputPath}.weight`, 'weight 必须是 [-2, 2] 内且非 0 的有限数字');
        }
      });
    }
    checkFiniteRange(item.stiffness, 0.1, 50, `${itemPath}.stiffness`, ctx, 'stiffness');
    checkFiniteRange(item.damping, 0.5, 20, `${itemPath}.damping`, ctx, 'damping');
    if (item.gravity !== undefined) {
      checkFiniteRange(item.gravity, -1, 1, `${itemPath}.gravity`, ctx, 'gravity');
    }
    if (item.wind !== undefined) {
      checkFiniteRange(item.wind, -1, 1, `${itemPath}.wind`, ctx, 'wind');
    }
    if (item.maxSpeed !== undefined) {
      checkFiniteRange(item.maxSpeed, 0.1, 20, `${itemPath}.maxSpeed`, ctx, 'maxSpeed');
    }
  });

  for (const ref of inputRefs) {
    if (outputSet.has(ref.parameter)) {
      err(ctx, ref.path, `物理输出参数「${ref.parameter}」不能再作为任何物理项的输入`);
    }
  }
  for (const track of trackParamPaths) {
    if (outputSet.has(track.parameter)) {
      warn(ctx, track.path, `动作轨道驱动了物理输出参数「${track.parameter}」，运行时会被物理输出覆盖`);
    }
  }
}

// ─────────────────────────────────────────────────────────────
// 默认配置
// ─────────────────────────────────────────────────────────────

function validateDefaults(
  raw: unknown,
  ctx: ValidationContext,
  motionIds: Set<string>,
  idleMotionIds: Set<string>,
  params: Map<string, CharacterParameterDef>,
  motionsRaw: unknown,
): void {
  const path = 'defaults';
  let idleMotionId: string | null | undefined;
  let autoBlink = true;
  if (raw !== undefined) {
    if (!isRecord(raw)) {
      err(ctx, path, 'defaults 必须是对象');
    } else {
      checkUnknownKeys(
        raw,
        ['idleMotionId', 'autoBlink', 'blinkMinIntervalMs', 'blinkMaxIntervalMs', 'blinkDurationMs'],
        path,
        ctx,
      );
      if (raw.idleMotionId !== undefined) {
        if (raw.idleMotionId === null) {
          idleMotionId = null;
        } else if (typeof raw.idleMotionId !== 'string') {
          err(ctx, `${path}.idleMotionId`, 'idleMotionId 必须是动作 id 或 null');
        } else if (!motionIds.has(raw.idleMotionId)) {
          err(ctx, `${path}.idleMotionId`, `引用了不存在的动作「${raw.idleMotionId}」`);
        } else {
          idleMotionId = raw.idleMotionId;
        }
      }
      if (raw.autoBlink !== undefined) {
        if (typeof raw.autoBlink !== 'boolean') {
          err(ctx, `${path}.autoBlink`, 'autoBlink 必须是布尔值');
        } else {
          autoBlink = raw.autoBlink;
        }
      }
      let minInterval = 2200;
      let maxInterval = 5000;
      if (raw.blinkMinIntervalMs !== undefined) {
        if (checkFiniteRange(raw.blinkMinIntervalMs, 1500, 10000, `${path}.blinkMinIntervalMs`, ctx, 'blinkMinIntervalMs')) {
          minInterval = raw.blinkMinIntervalMs;
        }
      }
      if (raw.blinkMaxIntervalMs !== undefined) {
        if (checkFiniteRange(raw.blinkMaxIntervalMs, 1500, 10000, `${path}.blinkMaxIntervalMs`, ctx, 'blinkMaxIntervalMs')) {
          maxInterval = raw.blinkMaxIntervalMs;
        }
      }
      if (minInterval > maxInterval) {
        err(ctx, `${path}.blinkMinIntervalMs`, 'blinkMinIntervalMs 不能大于 blinkMaxIntervalMs');
      }
      if (raw.blinkDurationMs !== undefined) {
        checkFiniteRange(raw.blinkDurationMs, 60, 400, `${path}.blinkDurationMs`, ctx, 'blinkDurationMs');
      }
    }
  }

  // 待机动作提示
  const effectiveIdleId = idleMotionId === undefined ? null : idleMotionId;
  if (effectiveIdleId === null) {
    if (idleMotionIds.size === 0) {
      if (Array.isArray(motionsRaw) && motionsRaw.length > 0) {
        warn(ctx, 'motions', '没有 action 为 "idle" 的动作，模型加载后将保持参数默认值');
      }
    }
  } else if (!idleMotionIds.has(effectiveIdleId)) {
    warn(ctx, `${path}.idleMotionId`, `待机动作「${effectiveIdleId}」的 action 不是 "idle"`);
  }
  if (autoBlink && !params.has('eyeOpenLeft') && !params.has('eyeOpenRight')) {
    warn(ctx, path, '启用了 autoBlink 但模型未声明 eyeOpenLeft/eyeOpenRight，自动眨眼将被跳过');
  }
}

// ─────────────────────────────────────────────────────────────
// 顶层校验
// ─────────────────────────────────────────────────────────────

function validateCanvas(raw: unknown, ctx: ValidationContext): void {
  const path = 'canvas';
  if (!isRecord(raw)) {
    err(ctx, path, 'canvas 必须是对象');
    return;
  }
  checkUnknownKeys(raw, ['width', 'height', 'originX', 'originY'], path, ctx);
  const { width, height, originX, originY } = raw;
  if (!isFiniteNumber(width) || width <= 0 || width > 4096) {
    err(ctx, `${path}.width`, 'width 必须是 (0, 4096] 内的有限数字');
  }
  if (!isFiniteNumber(height) || height <= 0 || height > 4096) {
    err(ctx, `${path}.height`, 'height 必须是 (0, 4096] 内的有限数字');
  }
  if (!isFiniteNumber(originX) || (isFiniteNumber(width) && (originX < 0 || originX > width))) {
    err(ctx, `${path}.originX`, 'originX 必须在 [0, width] 内');
  }
  if (!isFiniteNumber(originY) || (isFiniteNumber(height) && (originY < 0 || originY > height))) {
    err(ctx, `${path}.originY`, 'originY 必须在 [0, height] 内');
  }
}

function validateImages(raw: unknown, ctx: ValidationContext): Set<string> {
  const path = 'images';
  const names = new Set<string>();
  if (!Array.isArray(raw)) {
    err(ctx, path, 'images 必须是数组');
    return names;
  }
  if (raw.length > LIMITS.imageCount) {
    err(ctx, path, `图片数量 ${raw.length} 超过上限 ${LIMITS.imageCount}`);
  }
  raw.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(item)) {
      err(ctx, itemPath, '图片项必须是对象');
      return;
    }
    checkUnknownKeys(item, ['name', 'file', 'width', 'height'], itemPath, ctx);
    const name = typeof item.name === 'string' ? item.name : '';
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(name)) {
      err(ctx, `${itemPath}.name`, '图片 name 必须匹配 ^[a-zA-Z][a-zA-Z0-9_-]{0,31}$');
    } else if (names.has(name)) {
      err(ctx, `${itemPath}.name`, `重复的图片 name「${name}」`);
    } else {
      names.add(name);
    }
    if (typeof item.file !== 'string' || !CHARACTER_IMAGE_FILE_PATTERN.test(item.file)) {
      err(ctx, `${itemPath}.file`, 'file 必须是 textures/<文件名>.(png|webp|jpg|jpeg)');
    }
    if (!Number.isInteger(item.width) || (item.width as number) < 1 || (item.width as number) > 8192) {
      err(ctx, `${itemPath}.width`, 'width 必须是 1~8192 的整数');
    }
    if (!Number.isInteger(item.height) || (item.height as number) < 1 || (item.height as number) > 8192) {
      err(ctx, `${itemPath}.height`, 'height 必须是 1~8192 的整数');
    }
  });
  return names;
}

/**
 * 校验角色模型文档（严格字段、引用、范围、关键形完整度、默认值一致性、上限、层级环）。
 * 返回的 value 仅在无 error 时存在；warning 不阻断加载。
 */
export function validateCharacterModel(raw: unknown): ValidationResult<CharacterModelDocument> {
  const ctx: ValidationContext = { errors: [], warnings: [] };
  if (!isRecord(raw)) {
    err(ctx, '', '模型文档必须是对象');
    return { ok: false, errors: ctx.errors, warnings: ctx.warnings };
  }
  checkUnknownKeys(
    raw,
    [
      'formatVersion',
      'modelId',
      'name',
      'version',
      'author',
      'notes',
      'canvas',
      'images',
      'parameters',
      'deformers',
      'artMeshes',
      'layerGroups',
      'expressions',
      'motions',
      'physics',
      'defaults',
    ],
    '',
    ctx,
  );
  if (typeof raw.formatVersion !== 'string' || !raw.formatVersion.startsWith(`${LIMITS.formatMajor}.`)) {
    err(ctx, 'formatVersion', `不支持的格式版本：${String(raw.formatVersion)}（仅支持 ${LIMITS.formatMajor}.x）`);
  }
  if (typeof raw.modelId !== 'string' || !CHARACTER_ID_PATTERN.test(raw.modelId)) {
    err(ctx, 'modelId', `modelId 必须匹配 ${CHARACTER_ID_PATTERN.source}`);
  }
  if (!isNonEmptyString(raw.name)) {
    err(ctx, 'name', 'name 必须是非空字符串');
  }
  for (const field of ['version', 'author', 'notes'] as const) {
    if (raw[field] !== undefined && typeof raw[field] !== 'string') {
      err(ctx, field, `${field} 必须是字符串`);
    }
  }

  validateCanvas(raw.canvas, ctx);
  const imageNames = validateImages(raw.images, ctx);
  const params = validateParameters(raw.parameters, ctx);
  const deformerStats = { controlPoints: 0 };
  const deformerIds = validateDeformers(raw.deformers, ctx, params, deformerStats);
  const layerGroupIds = validateLayerGroups(raw.layerGroups, ctx);
  const meshStats = { vertices: 0, triangles: 0 };
  validateArtMeshes(raw.artMeshes, ctx, params, imageNames, deformerIds, layerGroupIds, meshStats);
  const expressionIds = validateExpressions(raw.expressions, ctx, params);
  const motionResult = validateMotions(raw.motions, ctx, params, expressionIds);
  validatePhysics(raw.physics, ctx, params, motionResult.trackParamPaths);
  validateDefaults(raw.defaults, ctx, motionResult.ids, motionResult.idleMotionIds, params, raw.motions);

  const ok = ctx.errors.length === 0;
  const result: ValidationResult<CharacterModelDocument> = {
    ok,
    errors: ctx.errors,
    warnings: ctx.warnings,
  };
  if (ok) result.value = raw as unknown as CharacterModelDocument;
  return result;
}

/** 仅做结构校验并返回文档的便捷入口（失败抛错或返回 null） */
export function parseCharacterModel(raw: unknown): {
  document: CharacterModelDocument | null;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
} {
  const result = validateCharacterModel(raw);
  return {
    document: result.ok && result.value ? result.value : null,
    errors: result.errors,
    warnings: result.warnings,
  };
}

export { CHARACTER_CANVAS_DEFAULT };
