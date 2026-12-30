import { describe, expect, it } from 'vitest';
import { buildChatCompletionsUrl } from '../src';

describe('buildChatCompletionsUrl', () => {
  it('在 Base URL 后追加 /chat/completions', () => {
    expect(buildChatCompletionsUrl('https://api.openai.com/v1')).toBe(
      'https://api.openai.com/v1/chat/completions',
    );
  });

  it('去除首尾空白与末尾多余斜杠', () => {
    expect(buildChatCompletionsUrl('  https://api.example.com/v1///  ')).toBe(
      'https://api.example.com/v1/chat/completions',
    );
  });

  it('已包含 /chat/completions 时不再重复追加', () => {
    expect(buildChatCompletionsUrl('https://api.example.com/v1/chat/completions')).toBe(
      'https://api.example.com/v1/chat/completions',
    );
    expect(buildChatCompletionsUrl('https://api.example.com/v1/chat/completions/')).toBe(
      'https://api.example.com/v1/chat/completions',
    );
  });

  it('不自动补 /v1 前缀', () => {
    expect(buildChatCompletionsUrl('https://api.example.com')).toBe(
      'https://api.example.com/chat/completions',
    );
    expect(buildChatCompletionsUrl('https://api.example.com/v2')).toBe(
      'https://api.example.com/v2/chat/completions',
    );
  });

  it('空字符串返回兜底路径', () => {
    expect(buildChatCompletionsUrl('   ')).toBe('/chat/completions');
  });
});
