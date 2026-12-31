import { describe, expect, it } from 'vitest';
import {
  capBubbleRevealTarget,
  createBubbleRevealPacer,
  recordBubbleRevealBoundary,
  resolveBubbleRevealTarget,
} from '../src/renderer/lib/bubbleReveal';

describe('bubbleReveal 逐字显示进度', () => {
  it('无有效展示字数或朗读文本时返回 null', () => {
    expect(createBubbleRevealPacer({ displayLength: 0, speechContent: '你好' })).toBeNull();
    expect(createBubbleRevealPacer({ displayLength: 3, speechContent: '' })).toBeNull();
    expect(createBubbleRevealPacer({ displayLength: 3, speechContent: '   ' })).not.toBeNull();
  });

  it('未收到真实边界时按估算总时长推进，并保留最后一个字符', () => {
    const pacer = createBubbleRevealPacer({
      displayLength: 100,
      speechContent: '一'.repeat(100),
      rate: 1,
    });
    expect(pacer).not.toBeNull();
    if (!pacer) return;
    expect(pacer.durationMs).toBe(21000);
    expect(pacer.msPerChar).toBeCloseTo(210, 5);

    const startedAt = 1000;
    expect(resolveBubbleRevealTarget(pacer, startedAt, startedAt)).toBe(0);
    expect(resolveBubbleRevealTarget(pacer, startedAt + 2100, startedAt)).toBe(10);
    expect(resolveBubbleRevealTarget(pacer, startedAt + 21000, startedAt)).toBe(100);
    expect(capBubbleRevealTarget(100, 100)).toBe(99);
    expect(capBubbleRevealTarget(5, 1)).toBe(1);
    expect(capBubbleRevealTarget(Number.NaN, 100)).toBe(0);
  });

  it('首个真实边界到达后以真实进度为锚点，估算定时器不再独自领先', () => {
    const pacer = createBubbleRevealPacer({
      displayLength: 100,
      speechContent: '一'.repeat(100),
      rate: 1,
    });
    expect(pacer).not.toBeNull();
    if (!pacer) return;

    const startedAt = 1000;
    // 仅按估算，播报进行 2 秒时已推进到第 10 个字符
    expect(resolveBubbleRevealTarget(pacer, 3000, startedAt)).toBe(10);

    // 真实语音 2 秒时只读到第 2 个字，后续从真实进度按估算字速平滑推进
    expect(recordBubbleRevealBoundary(pacer, 2, 3000)).toBe(2);
    expect(resolveBubbleRevealTarget(pacer, 3000, startedAt)).toBe(2);
    expect(resolveBubbleRevealTarget(pacer, 3200, startedAt)).toBe(2);
    expect(resolveBubbleRevealTarget(pacer, 3210, startedAt)).toBe(3);
  });

  it('按相邻真实进度的耗时校准每字时长', () => {
    const pacer = createBubbleRevealPacer({
      displayLength: 100,
      speechContent: '一'.repeat(100),
      rate: 1,
    });
    expect(pacer).not.toBeNull();
    if (!pacer) return;

    recordBubbleRevealBoundary(pacer, 10, 3000);
    recordBubbleRevealBoundary(pacer, 20, 6000);
    expect(pacer.msPerChar).toBe(300);

    // 实际比估算慢时，插值跟随实测 300ms/字，不再按初始 210ms/字抢跑
    expect(resolveBubbleRevealTarget(pacer, 6000, 1000)).toBe(20);
    expect(resolveBubbleRevealTarget(pacer, 6299, 1000)).toBe(20);
    expect(resolveBubbleRevealTarget(pacer, 6300, 1000)).toBe(21);
  });

  it('重复同一进度的边界不重置计时锚点，并限制异常采样范围', () => {
    const pacer = createBubbleRevealPacer({
      displayLength: 100,
      speechContent: '一'.repeat(100),
      rate: 1,
    });
    expect(pacer).not.toBeNull();
    if (!pacer) return;

    recordBubbleRevealBoundary(pacer, 1, 300);
    expect(recordBubbleRevealBoundary(pacer, 1, 600)).toBe(1);
    recordBubbleRevealBoundary(pacer, 2, 1300);
    // 从 300ms 的真实进度起算 1000ms/字，而不是被 600ms 的重复边界压缩
    expect(pacer.msPerChar).toBe(1000);

    const fast = createBubbleRevealPacer({
      displayLength: 100,
      speechContent: '一'.repeat(100),
      rate: 1,
    });
    expect(fast).not.toBeNull();
    if (!fast) return;
    recordBubbleRevealBoundary(fast, 1, 300);
    recordBubbleRevealBoundary(fast, 11, 350);
    expect(fast.msPerChar).toBe(20);

    const slow = createBubbleRevealPacer({
      displayLength: 100,
      speechContent: '一'.repeat(100),
      rate: 1,
    });
    expect(slow).not.toBeNull();
    if (!slow) return;
    recordBubbleRevealBoundary(slow, 1, 300);
    recordBubbleRevealBoundary(slow, 2, 10300);
    expect(slow.msPerChar).toBe(2000);
  });
});
