import type { JsonSchema, ToolDefinition } from '@deskbuddy/types';
import { describe, expect, it } from 'vitest';
import {
  isPluginResult,
  validateJsonSchema,
  validatePluginResult,
  validateToolArgs,
} from '../src';

const OBJECT_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    name: { type: 'string', minLength: 2, maxLength: 5 },
    age: { type: 'integer', minimum: 0, maximum: 120 },
    tags: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 },
    mode: { type: 'string', enum: ['a', 'b'] },
  },
  required: ['name'],
};

const TOOL: ToolDefinition = {
  name: 'read_file',
  description: '读取文件',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', minLength: 1 },
      encoding: { type: 'string', enum: ['utf8', 'gbk'] },
    },
    required: ['path'],
    additionalProperties: false,
  },
};

describe('validateJsonSchema', () => {
  it('accepts valid values and empty schemas', () => {
    expect(validateJsonSchema(OBJECT_SCHEMA, { name: 'abc', age: 18, tags: ['x'], mode: 'a' })).toEqual([]);
    expect(validateJsonSchema(OBJECT_SCHEMA, { name: 'abc' })).toEqual([]);
    expect(validateJsonSchema({} as JsonSchema, 'anything')).toEqual([]);
    expect(validateJsonSchema(OBJECT_SCHEMA, { name: 'abc', unknown: true })).toEqual([]);
  });

  it('reports required, type, length, range, enum and item errors with paths', () => {
    expect(validateJsonSchema(OBJECT_SCHEMA, {}).map((item) => item.path)).toEqual(['$.name']);

    const errors = validateJsonSchema(OBJECT_SCHEMA, {
      name: 'a',
      age: 1.5,
      tags: ['ok', 2],
      mode: 'c',
    });
    const paths = errors.map((item) => item.path);
    expect(paths).toContain('$.name');
    expect(paths).toContain('$.age');
    expect(paths).toContain('$.tags[1]');
    expect(paths).toContain('$.mode');
    expect(errors.every((item) => item.severity === 'error')).toBe(true);

    expect(validateJsonSchema(OBJECT_SCHEMA, { name: 'abcdef' }).map((item) => item.path)).toEqual(['$.name']);
    expect(validateJsonSchema(OBJECT_SCHEMA, { name: 'abc', age: -1 }).map((item) => item.path)).toEqual(['$.age']);
    expect(validateJsonSchema(OBJECT_SCHEMA, { name: 'abc', age: 121 }).map((item) => item.path)).toEqual(['$.age']);
    expect(validateJsonSchema(OBJECT_SCHEMA, { name: 'abc', age: '18' }).map((item) => item.path)).toEqual(['$.age']);
    expect(validateJsonSchema(OBJECT_SCHEMA, { name: 'abc', tags: [] }).map((item) => item.path)).toEqual(['$.tags']);
    expect(validateJsonSchema(OBJECT_SCHEMA, { name: 'abc', tags: ['a', 'b', 'c', 'd'] }).map((item) => item.path)).toEqual(
      ['$.tags'],
    );
    expect(validateJsonSchema(OBJECT_SCHEMA, { name: 123 }).map((item) => item.path)).toEqual(['$.name']);
  });

  it('treats undefined required values as missing', () => {
    const errors = validateJsonSchema(OBJECT_SCHEMA, { name: undefined });
    expect(errors.map((item) => item.path)).toEqual(['$.name']);
  });

  it('supports type unions and pipe/array type declarations', () => {
    expect(validateJsonSchema({ type: 'string|null' }, null)).toEqual([]);
    expect(validateJsonSchema({ type: 'string|null' }, 'x')).toEqual([]);
    expect(validateJsonSchema({ type: 'string|null' }, 5)).toHaveLength(1);
    const arrayTypeSchema = { type: ['number', 'boolean'] } as unknown as JsonSchema;
    expect(validateJsonSchema(arrayTypeSchema, 5)).toEqual([]);
    expect(validateJsonSchema(arrayTypeSchema, true)).toEqual([]);
    expect(validateJsonSchema(arrayTypeSchema, 'x')).toHaveLength(1);
    expect(validateJsonSchema({ type: 'number' }, Number.NaN)).toHaveLength(1);
    expect(validateJsonSchema({ type: 'number' }, Number.POSITIVE_INFINITY)).toHaveLength(1);
    expect(validateJsonSchema({ type: 'null' }, null)).toEqual([]);
    expect(validateJsonSchema({ type: 'null' }, undefined)).toHaveLength(1);
  });

  it('enforces additionalProperties false or schema', () => {
    const closed: JsonSchema = {
      type: 'object',
      properties: { a: { type: 'string' } },
      additionalProperties: false,
    };
    expect(validateJsonSchema(closed, { a: 'x' })).toEqual([]);
    const extra = validateJsonSchema(closed, { a: 'x', b: 1, c: 2 });
    expect(extra.map((item) => item.path)).toEqual(['$.b', '$.c']);

    const typedExtra: JsonSchema = {
      type: 'object',
      properties: { a: { type: 'string' } },
      additionalProperties: { type: 'number' },
    };
    expect(validateJsonSchema(typedExtra, { a: 'x', b: 1 })).toEqual([]);
    const badExtra = validateJsonSchema(typedExtra, { a: 'x', b: 'nope' });
    expect(badExtra.map((item) => item.path)).toEqual(['$.b']);
  });

  it('supports nested object paths and custom root path', () => {
    const nested: JsonSchema = {
      type: 'object',
      properties: {
        user: {
          type: 'object',
          properties: { email: { type: 'string' } },
          required: ['email'],
        },
      },
    };
    expect(validateJsonSchema(nested, { user: {} }, 'body').map((item) => item.path)).toEqual(['body.user.email']);
  });
});

describe('validateToolArgs', () => {
  it('accepts valid args and reports missing required fields', () => {
    expect(validateToolArgs(TOOL, { path: 'C:/docs/a.txt', encoding: 'utf8' })).toEqual([]);
    const missing = validateToolArgs(TOOL, {});
    expect(missing.map((item) => item.path)).toContain('$.path');
    const bad = validateToolArgs(TOOL, { path: '', encoding: 'latin1', extra: true });
    const paths = bad.map((item) => item.path);
    expect(paths).toContain('$.path');
    expect(paths).toContain('$.encoding');
    expect(paths).toContain('$.extra');
  });

  it('requires an object payload when root schema is object', () => {
    const missing = validateToolArgs(TOOL, undefined);
    expect(missing[0]?.path).toBe('$');
    expect(missing.map((item) => item.path)).toContain('$.path');
    const nullArgs = validateToolArgs(TOOL, null);
    expect(nullArgs.length).toBeGreaterThan(0);
    const arrayArgs = validateToolArgs(TOOL, ['C:/a']);
    expect(arrayArgs).toHaveLength(1);
    expect(arrayArgs[0]?.path).toBe('$');
    const stringArgs = validateToolArgs(TOOL, 'C:/a');
    expect(stringArgs).toHaveLength(1);
  });

  it('validates non-object root schemas directly', () => {
    const textTool: ToolDefinition = {
      name: 'echo',
      description: '回显',
      parameters: { type: 'string', minLength: 1 },
    };
    expect(validateToolArgs(textTool, 'hello')).toEqual([]);
    expect(validateToolArgs(textTool, 123)).toHaveLength(1);
    expect(validateToolArgs(textTool, undefined)).toHaveLength(1);

    const nullableTool: ToolDefinition = {
      name: 'maybe',
      description: '可空',
      parameters: { type: 'object|null', properties: { a: { type: 'string' } } },
    };
    expect(validateToolArgs(nullableTool, null)).toEqual([]);
    expect(validateToolArgs(nullableTool, { a: 'x' })).toEqual([]);
    expect(validateToolArgs(nullableTool, undefined)).toHaveLength(1);
  });
});

describe('validatePluginResult / isPluginResult', () => {
  const valid = {
    ok: true,
    tool: 'read_file',
    data: { path: 'C:/a.txt', text: 'hello' },
    message: '读取成功',
    cardType: 'file',
    permissions: ['fs:read'],
    state: { state: 'success', emotion: 'happy', action: 'celebrate', intensity: 0.8 },
  };

  it('accepts well-formed plugin results', () => {
    expect(validatePluginResult(valid)).toEqual([]);
    expect(isPluginResult(valid)).toBe(true);
    expect(validatePluginResult({ ok: false, tool: 'read_file', data: null, message: '失败' })).toEqual([]);
    expect(
      validatePluginResult({
        ok: false,
        tool: 'read_file',
        data: null,
        message: '失败',
        error: { code: 'DOC_PARSE_FAILED', message: '解析失败', retriable: true, details: { line: 3 } },
      }),
    ).toEqual([]);
  });

  it('reports structural problems', () => {
    expect(validatePluginResult(null)).toEqual(['插件结果必须是对象']);
    expect(validatePluginResult([])).toEqual(['插件结果必须是对象']);
    const empty = validatePluginResult({});
    expect(empty.length).toBeGreaterThanOrEqual(3);
    expect(empty).toContain('tool 必须是非空字符串');
    expect(empty).toContain('message 必须是字符串');

    expect(validatePluginResult({ ...valid, ok: 'yes' }).join()).toContain('ok');
    expect(validatePluginResult({ ...valid, tool: '   ' }).join()).toContain('tool');
    expect(validatePluginResult({ ...valid, cardType: 1 }).join()).toContain('cardType');
    expect(validatePluginResult({ ...valid, permissions: ['a', 1] }).join()).toContain('permissions');
  });

  it('validates nested error objects', () => {
    const base = { ok: false, tool: 't', data: null, message: 'm' };
    expect(validatePluginResult({ ...base, error: 'boom' })).toContain('error 必须是对象');
    const bad = validatePluginResult({
      ...base,
      error: { code: 'NOPE', message: 5, retriable: 'yes', details: [1] },
    });
    expect(bad.join('|')).toContain('error.code');
    expect(bad.join('|')).toContain('error.message');
    expect(bad.join('|')).toContain('error.retriable');
    expect(bad.join('|')).toContain('error.details');
  });

  it('validates state hints', () => {
    const base = { ok: true, tool: 't', data: null, message: 'm' };
    expect(validatePluginResult({ ...base, state: 'idle' })).toContain('state 必须是对象');
    const bad = validatePluginResult({
      ...base,
      state: { state: 'running', emotion: 'angry', action: 'bad action!', intensity: 2 },
    });
    expect(bad.join('|')).toContain('state.state');
    expect(bad.join('|')).toContain('state.emotion');
    expect(bad.join('|')).toContain('state.action');
    expect(bad.join('|')).toContain('state.intensity');
    expect(validatePluginResult({ ...base, state: { state: 'thinking' } })).toEqual([]);
    expect(validatePluginResult({ ...base, state: { state: 'idle', intensity: -0.1 } })).toHaveLength(1);
  });

  it('isPluginResult narrows types', () => {
    const value: unknown = valid;
    expect(isPluginResult(value)).toBe(true);
    if (isPluginResult(value)) {
      expect(value.ok).toBe(true);
      expect(value.tool).toBe('read_file');
    }
    expect(isPluginResult({ ok: true })).toBe(false);
  });
});
