import type {
  JsonSchema,
  PluginResult,
  ToolDefinition,
} from '@deskbuddy/types';
import type { ValidationIssue } from './configValidation';
import { isActionName } from './actionCatalog';
import { isErrorCode } from './errors';
import {
  isFiniteNumber,
  isNonEmptyString,
  isPetEmotion,
  isPetState,
  isRecord,
  isStringArray,
} from './guards';

function issue(path: string, message: string): ValidationIssue {
  return { path, message, severity: 'error' };
}

function normalizeTypes(rawType: unknown): string[] {
  if (Array.isArray(rawType)) {
    return rawType.filter((item): item is string => typeof item === 'string').map((item) => item.trim());
  }
  if (typeof rawType === 'string') {
    return rawType
      .split('|')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return [];
}

function matchesType(type: string, value: unknown): boolean {
  switch (type) {
    case 'object':
      return isRecord(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    default:
      // 未知类型关键字不做限制
      return true;
  }
}

function enumContains(enumValues: unknown[], value: unknown): boolean {
  for (const item of enumValues) {
    if (Object.is(item, value)) return true;
    if (typeof item === 'object' && item !== null && typeof value === 'object' && value !== null) {
      try {
        if (JSON.stringify(item) === JSON.stringify(value)) return true;
      } catch {
        // 忽略不可序列化值
      }
    }
  }
  return false;
}

/**
 * 最小集 JSON Schema 校验器（支持 object/array/string/number/integer/boolean/null，
 * 以及类型联合、required、properties、additionalProperties、items、enum 与数值/长度约束）。
 */
export function validateJsonSchema(schema: JsonSchema, value: unknown, path = '$'): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!isRecord(schema)) return issues;

  const rawSchema = schema as unknown as Record<string, unknown>;
  const types = normalizeTypes(rawSchema.type);
  if (types.length > 0 && !types.some((type) => matchesType(type, value))) {
    issues.push(issue(path, `类型不匹配：期望 ${types.join(' | ')}`));
    return issues;
  }

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    if (!enumContains(schema.enum, value)) {
      issues.push(issue(path, `取值必须是枚举之一：${schema.enum.map((item) => JSON.stringify(item)).join(', ')}`));
    }
  }

  if (isRecord(value)) {
    const properties = isRecord(schema.properties) ? schema.properties : undefined;

    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key !== 'string') continue;
        if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) {
          issues.push(issue(`${path}.${key}`, '缺少必填字段'));
        }
      }
    }

    if (properties) {
      for (const [key, propSchema] of Object.entries(properties)) {
        if (Object.prototype.hasOwnProperty.call(value, key) && value[key] !== undefined) {
          issues.push(...validateJsonSchema(propSchema, value[key], `${path}.${key}`));
        }
      }
    }

    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!properties || !Object.prototype.hasOwnProperty.call(properties, key)) {
          issues.push(issue(`${path}.${key}`, '不允许的字段'));
        }
      }
    } else if (isRecord(schema.additionalProperties)) {
      for (const [key, extraValue] of Object.entries(value)) {
        if (properties && Object.prototype.hasOwnProperty.call(properties, key)) continue;
        issues.push(...validateJsonSchema(schema.additionalProperties as JsonSchema, extraValue, `${path}.${key}`));
      }
    }
  }

  if (Array.isArray(value)) {
    if (isFiniteNumber(schema.minItems) && value.length < schema.minItems) {
      issues.push(issue(path, `数组长度不能小于 ${schema.minItems}`));
    }
    if (isFiniteNumber(schema.maxItems) && value.length > schema.maxItems) {
      issues.push(issue(path, `数组长度不能大于 ${schema.maxItems}`));
    }
    if (isRecord(schema.items)) {
      value.forEach((item, index) => {
        issues.push(...validateJsonSchema(schema.items as JsonSchema, item, `${path}[${index}]`));
      });
    }
  }

  if (typeof value === 'string') {
    if (isFiniteNumber(schema.minLength) && value.length < schema.minLength) {
      issues.push(issue(path, `字符串长度不能小于 ${schema.minLength}`));
    }
    if (isFiniteNumber(schema.maxLength) && value.length > schema.maxLength) {
      issues.push(issue(path, `字符串长度不能大于 ${schema.maxLength}`));
    }
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    if (isFiniteNumber(schema.minimum) && value < schema.minimum) {
      issues.push(issue(path, `数值不能小于 ${schema.minimum}`));
    }
    if (isFiniteNumber(schema.maximum) && value > schema.maximum) {
      issues.push(issue(path, `数值不能大于 ${schema.maximum}`));
    }
  }

  return issues;
}

/**
 * 校验插件工具调用入参：根 schema 为 object 时要求 args 为对象，
 * args 缺失时直接报告缺失（含 required 提示）。
 */
export function validateToolArgs(tool: ToolDefinition, args: unknown): ValidationIssue[] {
  const schema = tool?.parameters as JsonSchema | undefined;
  if (!isRecord(schema)) {
    return isRecord(tool) ? [] : [issue('$', '工具定义不合法')];
  }
  const types = normalizeTypes((schema as unknown as Record<string, unknown>).type);
  const expectsObject = types.includes('object') || (types.length === 0 && isRecord(schema.properties));
  const allowsNull = types.includes('null');

  if (args === undefined) {
    if (expectsObject || types.length > 0) {
      const issues = [issue('$', '缺少工具参数对象')];
      if (expectsObject && Array.isArray(schema.required)) {
        for (const key of schema.required) {
          if (typeof key === 'string') issues.push(issue(`$.${key}`, '缺少必填字段'));
        }
      }
      return issues;
    }
    return validateJsonSchema(schema, undefined, '$');
  }
  if (args === null && allowsNull) {
    return validateJsonSchema(schema, null, '$');
  }
  if (expectsObject && !isRecord(args)) {
    return [issue('$', '工具参数必须是对象')];
  }
  return validateJsonSchema(schema, args, '$');
}

/**
 * 校验插件结果结构，返回错误信息数组（空数组表示合法）。
 * 契约字段：{ ok, tool, data?, message, error?, state? ... }。
 */
export function validatePluginResult(value: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(value)) {
    return ['插件结果必须是对象'];
  }

  if (typeof value.ok !== 'boolean') {
    errors.push('ok 必须是布尔值');
  }
  if (!isNonEmptyString(value.tool)) {
    errors.push('tool 必须是非空字符串');
  }
  if (typeof value.message !== 'string') {
    errors.push('message 必须是字符串');
  }
  if (value.cardType !== undefined && typeof value.cardType !== 'string') {
    errors.push('cardType 必须是字符串');
  }
  if (value.permissions !== undefined && !isStringArray(value.permissions)) {
    errors.push('permissions 必须是字符串数组');
  }

  if (value.error !== undefined) {
    const error = value.error;
    if (!isRecord(error)) {
      errors.push('error 必须是对象');
    } else {
      if (!isErrorCode(error.code)) {
        errors.push(`error.code 不是合法错误码：${String(error.code)}`);
      }
      if (typeof error.message !== 'string') {
        errors.push('error.message 必须是字符串');
      }
      if (typeof error.retriable !== 'boolean') {
        errors.push('error.retriable 必须是布尔值');
      }
      if (error.details !== undefined && !isRecord(error.details)) {
        errors.push('error.details 必须是对象');
      }
    }
  }

  if (value.state !== undefined) {
    const state = value.state;
    if (!isRecord(state)) {
      errors.push('state 必须是对象');
    } else {
      if (!isPetState(state.state)) {
        errors.push(`state.state 不是合法状态：${String(state.state)}`);
      }
      if (state.emotion !== undefined && !isPetEmotion(state.emotion)) {
        errors.push(`state.emotion 不是合法情绪：${String(state.emotion)}`);
      }
      if (state.action !== undefined && !isActionName(state.action)) {
        errors.push(`state.action 不是合法动作名：${String(state.action)}`);
      }
      if (
        state.intensity !== undefined &&
        (!isFiniteNumber(state.intensity) || state.intensity < 0 || state.intensity > 1)
      ) {
        errors.push('state.intensity 必须是 0~1 的有限数字');
      }
    }
  }

  return errors;
}

/** 类型守卫：插件结果是否通过结构校验 */
export function isPluginResult(value: unknown): value is PluginResult {
  return validatePluginResult(value).length === 0;
}
