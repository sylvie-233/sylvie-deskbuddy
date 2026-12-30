import { describe, expect, it } from 'vitest';
import type { PluginResult } from '@deskbuddy/types';
import {
  redactSecrets,
  scrubSensitiveText,
  summarizeArgs,
  summarizeResult,
  truncateForTrace,
} from '../src/trace';
import { TEST_API_KEY } from './helpers';

describe('redactSecrets', () => {
  it('遮蔽常见敏感键，且保留普通字段', () => {
    const input = {
      apiKey: 'sk-1',
      api_key: 'sk-2',
      Authorization: 'Bearer abc',
      token: 't',
      nested: {
        clientSecret: 's',
        password: 'p',
        name: '可见',
      },
      safe: 'ok',
    };
    const output = redactSecrets(input) as Record<string, unknown>;
    expect(output.apiKey).toBe('***');
    expect(output.api_key).toBe('***');
    expect(output.Authorization).toBe('***');
    expect(output.token).toBe('***');
    expect(output.nested).toEqual({ clientSecret: '***', password: '***', name: '可见' });
    expect(output.safe).toBe('ok');
    expect(input.apiKey).toBe('sk-1');
  });

  it('递归处理数组与 Error', () => {
    const error = Object.assign(new Error('boom'), { token: 'secret-token', code: 'E' });
    const input = { items: [{ password: 'p' }, 'plain'], error };
    const output = redactSecrets(input) as {
      items: unknown[];
      error: Record<string, unknown>;
    };
    expect(output.items).toEqual([{ password: '***' }, 'plain']);
    expect(output.error.token).toBe('***');
    expect(output.error.message).toBe('boom');
    expect(output.error.code).toBe('E');
  });

  it('深度超过上限时截断，不暴露深层敏感值', () => {
    let node: Record<string, unknown> = { secret: 'deep-secret' };
    for (let index = 0; index < 10; index += 1) {
      node = { child: node };
    }
    const output = redactSecrets(node);
    expect(JSON.stringify(output)).not.toContain('deep-secret');
    expect(JSON.stringify(output)).toContain('[max-depth]');
  });

  it('处理 null、原始值、Date 与 BigInt', () => {
    expect(redactSecrets(null)).toBeNull();
    expect(redactSecrets('x')).toBe('x');
    expect(redactSecrets(3)).toBe(3);
    expect(redactSecrets(4n)).toBe('4');
    expect(redactSecrets(new Date(0))).toBe('1970-01-01T00:00:00.000Z');
  });
});

describe('truncateForTrace', () => {
  it('超长字符串截断并追加 …[truncated]', () => {
    const long = 'a'.repeat(1005);
    const output = truncateForTrace({ text: long }) as { text: string };
    expect(output.text.endsWith('…[truncated]')).toBe(true);
    expect(output.text.length).toBeLessThan(long.length + 20);
    expect(long.length).toBe(1005);
  });

  it('支持自定义 maxString 与 maxItems', () => {
    const output = truncateForTrace({ text: 'abcdef', list: [1, 2, 3, 4] }, 3, 2) as {
      text: string;
      list: unknown[];
    };
    expect(output.text).toBe('abc…[truncated]');
    expect(output.list).toEqual([1, 2, '…[truncated 2 items]']);
  });

  it('默认数组超过 12 项时保留前 12 项并追加标记', () => {
    const list = Array.from({ length: 15 }, (_, index) => index);
    const output = truncateForTrace({ list }) as { list: unknown[] };
    expect(output.list).toHaveLength(13);
    expect(output.list[11]).toBe(11);
    expect(output.list[12]).toBe('…[truncated 3 items]');
    expect(list).toHaveLength(15);
  });

  it('对象最多保留 30 个键', () => {
    const input: Record<string, number> = {};
    for (let index = 0; index < 35; index += 1) input[`k${index}`] = index;
    const output = truncateForTrace(input) as Record<string, number>;
    expect(Object.keys(output)).toHaveLength(30);
    expect(output.k29).toBe(29);
    expect(output.k30).toBeUndefined();
  });

  it('递归处理嵌套数组、Error 与 Date', () => {
    const error = Object.assign(new Error('失败'), { code: 'X' });
    const output = truncateForTrace({ error, date: new Date(0), list: ['abcdef'] }, 2, 1) as {
      error: Record<string, unknown>;
      date: string;
      list: string[];
    };
    expect(output.error.message).toBe('失败');
    expect(output.date).toBe('1970-01-01T00:00:00.000Z');
    expect(output.list).toEqual(['ab…[truncated]']);
  });
});

describe('summarizeArgs', () => {
  it('按稳定键序输出、脱敏并限制 300 字符', () => {
    const summary = summarizeArgs({ b: 1, a: 2, apiKey: 'sk-secret-value' });
    expect(summary).toBe('{"a":2,"apiKey":"***","b":1}');
    expect(summary.length).toBeLessThanOrEqual(300);
  });

  it('超长参数不超过 300 字符并以省略号截断', () => {
    const summary = summarizeArgs({ text: 'x'.repeat(500) });
    expect(summary.length).toBeLessThanOrEqual(300);
    expect(summary.endsWith('…')).toBe(true);
  });

  it('undefined 序列化为 {}', () => {
    expect(summarizeArgs(undefined)).toBe('{}');
  });
});

describe('summarizeResult', () => {
  it('成功结果为 ok: message', () => {
    const result: PluginResult = { ok: true, tool: 'echo', data: null, message: '完成' };
    expect(summarizeResult(result)).toBe('ok: 完成');
  });

  it('成功但无 message 时为 ok', () => {
    const result: PluginResult = { ok: true, tool: 'echo', data: null, message: '' };
    expect(summarizeResult(result)).toBe('ok');
  });

  it('失败结果为 error[CODE]: message', () => {
    const result: PluginResult = {
      ok: false,
      tool: 'echo',
      data: null,
      message: '外层',
      error: { code: 'PLUGIN_FAILED', message: '内部错误', retriable: false },
    };
    expect(summarizeResult(result)).toBe('error[PLUGIN_FAILED]: 内部错误');
  });

  it('缺少 error 时回退 code 与 message', () => {
    const result: PluginResult = { ok: false, tool: 'echo', data: null, message: '失败了' };
    expect(summarizeResult(result)).toBe('error[PLUGIN_FAILED]: 失败了');
  });

  it('摘要不超过 300 字符', () => {
    const result: PluginResult = { ok: true, tool: 'echo', data: null, message: 'm'.repeat(500) };
    const summary = summarizeResult(result);
    expect(summary.length).toBeLessThanOrEqual(300);
    expect(summary.endsWith('…')).toBe(true);
  });
});

describe('scrubSensitiveText', () => {
  it('遮蔽设置中的真实 apiKey、sk- 形式、Bearer 与 key:value 形式', () => {
    const text = `key=${TEST_API_KEY} other=sk-abcdef123456 Bearer abc.def api_key: "plain-secret" password=123`;
    const scrubbed = scrubSensitiveText(text, TEST_API_KEY);
    expect(scrubbed).not.toContain(TEST_API_KEY);
    expect(scrubbed).not.toContain('sk-abcdef123456');
    expect(scrubbed).not.toContain('Bearer abc.def');
    expect(scrubbed).not.toContain('plain-secret');
    expect(scrubbed).not.toContain('123');
    expect(scrubbed).toContain('***');
  });
});
