import { describe, expect, it } from 'vitest';
import {
  bubbleDurationForText,
  estimateSpeechDurationMs,
  mapSpeechProgressToRevealChars,
  mapSpokenToRevealChars,
  stripTextForSpeech,
} from '../src';

describe('stripTextForSpeech: 朗读文本清洗', () => {
  it('去除代码块、Markdown 标记与链接地址', () => {
    const markdown = [
      '# 标题',
      '**重点**内容，见 [文档](https://example.com/doc)。',
      '- 第一项',
      '- 第二项',
      '```ts',
      'const a = 1;',
      '```',
      '访问 https://example.com 获取更多。',
    ].join('\n');
    const result = stripTextForSpeech(markdown);
    expect(result).not.toContain('```');
    expect(result).not.toContain('const a');
    expect(result).not.toContain('**');
    expect(result).not.toContain('https://');
    expect(result).toContain('标题');
    expect(result).toContain('重点内容，见 文档。');
    expect(result).toContain('第一项');
    expect(result).toContain('第二项');
  });

  it('清理 HTML 标签、表格分隔线与多余空白', () => {
    const text = '你好 <b>世界</b>\n\n\n  多个   空格  \n| --- | --- |\n| A | B |';
    const result = stripTextForSpeech(text);
    expect(result).not.toContain('<b>');
    expect(result).not.toContain('---');
    expect(result).not.toMatch(/[ \t]{2,}/);
    expect(result).toContain('你好 世界');
  });

  it('处理非法输入与纯标记文本', () => {
    expect(stripTextForSpeech('')).toBe('');
    expect(stripTextForSpeech(undefined as unknown as string)).toBe('');
    expect(stripTextForSpeech('```\ncode\n```')).toBe('');
    expect(stripTextForSpeech('***')).toBe('');
  });

  it('超长文本在句末截断并加省略号', () => {
    const long = '第一句话很长很长。第二句话也很长很长。第三句话更长更长更长。';
    const result = stripTextForSpeech(long, { maxChars: 20 });
    expect(result.endsWith('…')).toBe(true);
    expect(result).toContain('。');
    expect(result.length).toBeLessThanOrEqual(21);
    expect(stripTextForSpeech('短句不变。', { maxChars: 50 })).toBe('短句不变。');
  });
});

describe('bubbleDurationForText: 气泡时长估算', () => {
  it('短句取下限，长句按字数增长并封顶', () => {
    expect(bubbleDurationForText('嗯')).toBe(2800);
    expect(bubbleDurationForText('这是一段中等长度的回复内容')).toBeGreaterThan(3200);
    expect(bubbleDurationForText('很长'.repeat(500))).toBe(16000);
    expect(bubbleDurationForText('')).toBe(2800);
  });

  it('支持自定义参数', () => {
    const value = bubbleDurationForText('abcdefghij', { baseMs: 1000, perCharMs: 100, minMs: 500, maxMs: 5000 });
    expect(value).toBe(1400);
    expect(bubbleDurationForText('abcdefghij', { baseMs: 1000, perCharMs: 1000, minMs: 500, maxMs: 5000 })).toBe(5000);
  });
});


describe('estimateSpeechDurationMs: 朗读时长估算', () => {
  it('空文本返回 0，短文本取最短时长', () => {
    expect(estimateSpeechDurationMs('')).toBe(0);
    expect(estimateSpeechDurationMs('   ')).toBe(0);
    expect(estimateSpeechDurationMs(undefined as unknown as string)).toBe(0);
    expect(estimateSpeechDurationMs('你好')).toBe(700);
    expect(estimateSpeechDurationMs('你好', { minMs: 0 })).toBe(420);
  });

  it('按字数与标点停顿累加时长，并支持语速倍率', () => {
    expect(estimateSpeechDurationMs('这是一段测试文本', { minMs: 0 })).toBe(8 * 210);
    expect(estimateSpeechDurationMs('你好，世界！', { minMs: 0 })).toBe(4 * 210 + 120 + 260);
    expect(estimateSpeechDurationMs('这是一段测试文本', { minMs: 0, rate: 2 })).toBe(840);
    expect(estimateSpeechDurationMs('你好', { minMs: 0, rate: 0 })).toBe(420);
    expect(estimateSpeechDurationMs('你好', { minMs: 0, rate: Number.NaN })).toBe(420);
  });

  it('受最短/最长时长与自定义参数约束', () => {
    expect(estimateSpeechDurationMs('嗯', { minMs: 500, maxMs: 900 })).toBe(500);
    expect(estimateSpeechDurationMs('很长的句子'.repeat(50), { maxMs: 1234 })).toBe(1234);
    expect(
      estimateSpeechDurationMs('abc', {
        minMs: 0,
        perCharMs: 100,
        commaPauseMs: 0,
        sentencePauseMs: 0,
      }),
    ).toBe(300);
  });
});

describe('气泡逐字显示进度映射', () => {
  it('将 0~1 的播报进度换算为显示字符数', () => {
    expect(mapSpeechProgressToRevealChars(0, 10)).toBe(0);
    expect(mapSpeechProgressToRevealChars(0.01, 10)).toBe(1);
    expect(mapSpeechProgressToRevealChars(0.5, 10)).toBe(5);
    expect(mapSpeechProgressToRevealChars(0.55, 10)).toBe(6);
    expect(mapSpeechProgressToRevealChars(1, 10)).toBe(10);
    expect(mapSpeechProgressToRevealChars(2, 10)).toBe(10);
    expect(mapSpeechProgressToRevealChars(-1, 10)).toBe(0);
    expect(mapSpeechProgressToRevealChars(Number.NaN, 10)).toBe(0);
    expect(mapSpeechProgressToRevealChars(0.5, 0)).toBe(0);
    expect(mapSpeechProgressToRevealChars(0.5, -3)).toBe(0);
    expect(mapSpeechProgressToRevealChars(0.5, Number.NaN)).toBe(0);
    expect(mapSpeechProgressToRevealChars(0.5, 3.9)).toBe(2);
  });

  it('将朗读字符进度按比例映射到展示文本（兼容清洗后的文本长度差异）', () => {
    expect(mapSpokenToRevealChars(0, 10, 20)).toBe(0);
    expect(mapSpokenToRevealChars(5, 10, 20)).toBe(10);
    expect(mapSpokenToRevealChars(6, 10, 20)).toBe(12);
    expect(mapSpokenToRevealChars(10, 10, 20)).toBe(20);
    expect(mapSpokenToRevealChars(20, 10, 20)).toBe(20);
    expect(mapSpokenToRevealChars(2, 5, 8)).toBe(4);
    expect(mapSpokenToRevealChars(1, 0, 20)).toBe(0);
    expect(mapSpokenToRevealChars(1, 10, 0)).toBe(0);
    expect(mapSpokenToRevealChars(Number.NaN, 10, 20)).toBe(0);
    expect(mapSpokenToRevealChars(5, Number.NaN, 20)).toBe(0);
    expect(mapSpokenToRevealChars(-5, 10, 20)).toBe(0);
  });
});
