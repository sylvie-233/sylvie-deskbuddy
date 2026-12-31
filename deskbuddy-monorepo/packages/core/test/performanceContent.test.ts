import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COMMAND_CONTENT,
  DEFAULT_QUICK_ACTIONS,
  clonePerformanceContentConfig,
  createDefaultPerformanceContentConfig,
  detectPerformanceCommand,
  loadPerformanceContent,
  pickAmbientPerformance,
  pickClickResponse,
  validatePerformanceContent,
} from '../src';
import type { PerformanceContentConfig } from '../src';

function baseContent(): PerformanceContentConfig {
  return createDefaultPerformanceContentConfig();
}

describe('performanceContent: 默认内容与克隆', () => {
  it('默认内容覆盖内置待机演出、点击回应、表演指令与快捷指令', () => {
    const content = createDefaultPerformanceContentConfig();
    expect(content.ambient).toHaveLength(40);
    expect(content.clicks).toHaveLength(17);
    expect(content.commands.rules.length).toBeGreaterThanOrEqual(24);
    expect(content.quickActions).toHaveLength(10);
    expect(DEFAULT_QUICK_ACTIONS[0]).toEqual({ id: 'quick_dance', label: '跳个舞', prompt: '跳个舞' });
    expect(DEFAULT_COMMAND_CONTENT.rules.every((rule) => rule.patterns.length > 0)).toBe(true);
    expect(validatePerformanceContent(content)).toMatchObject({ ok: true, errors: [] });
  });

  it('克隆不共享嵌套对象与数组', () => {
    const a = createDefaultPerformanceContentConfig();
    const b = clonePerformanceContentConfig(a);
    a.ambient[0]!.text = '改动';
    a.ambient[0]!.times?.push('night');
    a.commands.rules[0]!.patterns.push('x');
    a.commands.genericActions.push('idle');
    a.quickActions[0]!.label = '改动';
    expect(b.ambient[0]!.text).not.toBe('改动');
    expect(b.ambient[0]!.times).not.toContain('night');
    expect(b.commands.rules[0]!.patterns).not.toContain('x');
    expect(b.commands.genericActions).not.toContain('idle');
    expect(b.quickActions[0]!.label).not.toBe('改动');
  });
});

describe('performanceContent: 校验', () => {
  it('重复 id、非法动作、非法正则与缺少字段会报错', () => {
    const content = baseContent();
    content.ambient.push({ ...content.ambient[0]! });
    content.clicks[0] = { ...content.clicks[0]!, action: 'not_action' as never };
    content.commands.rules[0]!.patterns = ['(未闭合'];
    content.commands.taskDistractorPatterns = ['['];
    content.quickActions[0]!.prompt = '  ';
    const result = validatePerformanceContent(content);
    expect(result.ok).toBe(false);
    expect(result.value).toBeUndefined();
    const paths = result.errors.map((item) => item.path);
    expect(paths).toContain('ambient[40].id');
    expect(paths).toContain('clicks[0].action');
    expect(paths).toContain('commands.rules[0].patterns[0]');
    expect(paths).toContain('commands.taskDistractorPatterns[0]');
    expect(paths).toContain('quickActions[0].prompt');
  });

  it('非对象、非数组与长度上限警告', () => {
    expect(validatePerformanceContent(null).ok).toBe(false);
    expect(validatePerformanceContent({ ambient: 'x' }).ok).toBe(false);

    const content = baseContent();
    content.commands.maxShortCommandLength = 40;
    content.commands.maxCommandLength = 30;
    const result = validatePerformanceContent(content);
    expect(result.ok).toBe(true);
    expect(result.warnings.some((item) => item.severity === 'warning')).toBe(true);
  });
});

describe('performanceContent: 加载与内置回退', () => {
  it('缺省返回内置默认并标记 usedDefaults', () => {
    const loaded = loadPerformanceContent(undefined);
    expect(loaded.usedDefaults).toBe(true);
    expect(loaded.errors).toEqual([]);
    expect(loaded.content.ambient).toHaveLength(40);
  });

  it('接受 { formatVersion, content } 与裸内容对象', () => {
    const content = baseContent();
    content.quickActions = [{ id: 'q1', label: '打招呼', prompt: '挥挥手' }];
    const wrapped = loadPerformanceContent({ formatVersion: '1.0.0', content });
    expect(wrapped.usedDefaults).toBe(false);
    expect(wrapped.content.quickActions).toEqual([{ id: 'q1', label: '打招呼', prompt: '挥挥手' }]);
    const bare = loadPerformanceContent(content);
    expect(bare.usedDefaults).toBe(false);
    expect(bare.content.quickActions[0]!.id).toBe('q1');
  });

  it('格式版本不兼容或校验失败时回退默认并保留错误', () => {
    const badVersion = loadPerformanceContent({ formatVersion: '2.0.0', content: baseContent() });
    expect(badVersion.usedDefaults).toBe(true);
    expect(badVersion.errors[0]!.path).toBe('formatVersion');
    expect(badVersion.content.ambient).toHaveLength(40);

    const broken = baseContent();
    broken.commands.rules[0]!.patterns = ['['];
    const fallback = loadPerformanceContent({ formatVersion: '1.0.0', content: broken });
    expect(fallback.usedDefaults).toBe(true);
    expect(fallback.errors.length).toBeGreaterThan(0);
    expect(fallback.content.commands.rules).toEqual(DEFAULT_COMMAND_CONTENT.rules);
  });
});

describe('performanceContent: 规则接入运行时', () => {
  it('detectPerformanceCommand 使用外部配置的规则、干扰词与否定词', () => {
    const content = baseContent();
    content.commands.rules.unshift({
      id: 'custom_moonwalk',
      label: '太空步',
      action: 'dance',
      emotion: 'excited',
      effect: 'stars',
      intensity: 0.9,
      line: '看我的太空步！',
      patterns: ['太空步', 'moonwalk'],
    });
    content.commands.taskDistractorPatterns = ['代码'];
    const hit = detectPerformanceCommand('来个太空步', () => 0, content.commands);
    expect(hit).toMatchObject({ action: 'dance', label: '太空步', line: '看我的太空步！', effect: 'stars' });
    expect(detectPerformanceCommand('写一段代码', () => 0, content.commands)).toBeNull();
    // 内置配置不认识该自定义关键词
    expect(detectPerformanceCommand('来个太空步', () => 0)).toBeNull();
    content.commands.negationPatterns = ['太空步'];
    expect(detectPerformanceCommand('来个太空步', () => 0, content.commands)).toBeNull();
  });

  it('detectPerformanceCommand 泛化动作从配置候选抽取', () => {
    const content = baseContent();
    content.commands.genericPerformPatterns = ['来段才艺'];
    content.commands.genericActions = ['sing'];
    const hit = detectPerformanceCommand('来段才艺', () => 0, content.commands);
    expect(hit?.action).toBe('sing');
    expect(hit?.label).toBe('唱歌');
  });

  it('pickAmbientPerformance / pickClickResponse 支持传入外部条目', () => {
    const ambient = [
      { id: 'a1', text: '早安', action: 'wave' as const, emotion: 'happy' as const, times: ['morning' as const] },
      { id: 'a2', text: '晚安', action: 'sleep' as const, emotion: 'calm' as const, times: ['night' as const] },
    ];
    const picked = pickAmbientPerformance({ timeOfDay: 'morning', random: () => 0 }, ambient);
    expect(picked?.id).toBe('a1');
    expect(pickAmbientPerformance({ timeOfDay: 'noon', random: () => 0 }, ambient)).toBeNull();

    const clicks = [
      { id: 'c1', text: '你好', minLevel: 'stranger' as const },
      { id: 'c2', text: '抱抱', minLevel: 'close' as const },
    ];
    expect(pickClickResponse({ bondLevel: 'stranger', random: () => 0 }, clicks)?.id).toBe('c1');
    expect(pickClickResponse({ bondLevel: 'close', recentIds: ['c1'], random: () => 0 }, clicks)?.id).toBe('c2');
  });
});
