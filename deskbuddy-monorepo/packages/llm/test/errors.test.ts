import { describe, expect, it } from 'vitest';
import { BuddyError } from '@deskbuddy/core';
import { classifyHttpError, mapLlmError } from '../src';

describe('classifyHttpError', () => {
  it('401/403 映射为 AUTH_INVALID_KEY 且不可重试', () => {
    for (const status of [401, 403]) {
      const error = classifyHttpError(status, '{"error":{"message":"invalid key"}}');
      expect(error).toMatchObject({ code: 'AUTH_INVALID_KEY', retriable: false });
      expect(error.message).toContain(`HTTP ${status}`);
      expect(error.message).toContain('invalid key');
    }
  });

  it('402 映射为 AUTH_QUOTA 且不可重试', () => {
    const error = classifyHttpError(402, 'payment required');
    expect(error).toMatchObject({ code: 'AUTH_QUOTA', retriable: false });
    expect(error.message).toContain('HTTP 402');
    expect(error.message).toContain('payment required');
  });

  it('429 响应体提及 quota/billing 时归为 AUTH_QUOTA', () => {
    const error = classifyHttpError(
      429,
      '{"error":{"message":"You exceeded your current quota, please check billing"}}',
    );
    expect(error).toMatchObject({ code: 'AUTH_QUOTA', retriable: false });
    expect(error.message).toContain('HTTP 429');
    expect(error.message).toContain('quota');
  });

  it('429 普通限流归为 AUTH_RATE_LIMIT 且可重试', () => {
    const error = classifyHttpError(429, 'Rate limit reached, please retry later');
    expect(error).toMatchObject({ code: 'AUTH_RATE_LIMIT', retriable: true });
    expect(error.message).toContain('HTTP 429');
    expect(error.message).toContain('Rate limit reached');
  });

  it('429 附带数字 Retry-After 时在提示中给出建议等待秒数', () => {
    const headers = new Headers({ 'retry-after': '5' });
    const error = classifyHttpError(429, 'too many requests', headers);
    expect(error).toMatchObject({ code: 'AUTH_RATE_LIMIT', retriable: true });
    expect(error.message).toContain('5 秒');
  });

  it('400/404/422 映射为 INTERNAL_ERROR 且不可重试', () => {
    for (const status of [400, 404, 422]) {
      const error = classifyHttpError(status, 'bad request body');
      expect(error).toMatchObject({ code: 'INTERNAL_ERROR', retriable: false });
      expect(error.message).toContain(`HTTP ${status}`);
    }
  });

  it('5xx 映射为 AUTH_NETWORK 且可重试', () => {
    for (const status of [500, 502, 503]) {
      const error = classifyHttpError(status, 'upstream error');
      expect(error).toMatchObject({ code: 'AUTH_NETWORK', retriable: true });
      expect(error.message).toContain(`HTTP ${status}`);
    }
  });

  it('408 映射为可重试的网络错误，其余 4xx 为不可重试 INTERNAL_ERROR', () => {
    expect(classifyHttpError(408, 'timeout')).toMatchObject({
      code: 'AUTH_NETWORK',
      retriable: true,
    });
    expect(classifyHttpError(418, 'teapot')).toMatchObject({
      code: 'INTERNAL_ERROR',
      retriable: false,
    });
  });

  it('消息中包含截断后的响应体片段，空响应体给出占位说明', () => {
    const longBody = 'x'.repeat(400);
    const truncated = classifyHttpError(500, longBody);
    expect(truncated.message).toContain(`${'x'.repeat(240)}…`);
    expect(truncated.message).not.toContain('x'.repeat(241));

    const empty = classifyHttpError(500, '   ');
    expect(empty.message).toContain('HTTP 500');
    expect(empty.message).toContain('无响应内容');
  });
});

describe('mapLlmError', () => {
  it('BuddyError 转为等价 AppError 结构', () => {
    const original = new BuddyError('AUTH_QUOTA', '额度不足', { retriable: false });
    const mapped = mapLlmError(original);
    expect(mapped).toEqual({ code: 'AUTH_QUOTA', message: '额度不足', retriable: false });
  });

  it('AbortError 映射为 CHAT_CANCELLED 且不可重试', () => {
    const abortError = new DOMException('The operation was aborted.', 'AbortError');
    const mapped = mapLlmError(abortError);
    expect(mapped).toMatchObject({ code: 'CHAT_CANCELLED', retriable: false });
  });

  it('TypeError 网络失败映射为 AUTH_NETWORK 且可重试', () => {
    const mapped = mapLlmError(new TypeError('fetch failed'));
    expect(mapped).toMatchObject({ code: 'AUTH_NETWORK', retriable: true });
    expect(mapped.message).toContain('fetch failed');
  });

  it('AppError 结构对象保留错误码与可重试标记', () => {
    const mapped = mapLlmError({ code: 'AUTH_RATE_LIMIT', message: '限流', retriable: true });
    expect(mapped).toMatchObject({ code: 'AUTH_RATE_LIMIT', message: '限流', retriable: true });
  });

  it('其他未知错误映射为 INTERNAL_ERROR 且不可重试', () => {
    const mapped = mapLlmError(new Error('boom'));
    expect(mapped).toMatchObject({ code: 'INTERNAL_ERROR', retriable: false });
    expect(mapped.message).toContain('boom');

    const fromString = mapLlmError('something odd');
    expect(fromString).toMatchObject({ code: 'INTERNAL_ERROR', retriable: false });
    expect(fromString.message).toContain('something odd');
  });
});
