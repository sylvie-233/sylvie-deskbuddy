import { describe, expect, it } from 'vitest';
import { createActionCatalog } from '@deskbuddy/core';
import {
  DEFAULT_SYSTEM_RULES,
  buildMemorySection,
  buildSystemPrompt,
  buildToolSection,
} from '../src/systemPrompt';
import { TEST_API_KEY, createSettings, makeMemoryEntry } from './helpers';

const NOW = new Date(2025, 0, 2, 3, 4).getTime();

describe('buildSystemPrompt', () => {
  it('包含人格、回复风格、工具规则、文件边界、禁编造与时间，且不含 apiKey', () => {
    const settings = createSettings({
      authorizedDirs: ['D:/docs/allowed', 'E:/notes'],
    });
    const memories = [
      makeMemoryEntry('m1', 'preference', '用户喜欢简洁回答'),
      makeMemoryEntry('m2', 'fact', '用户养了一只猫'),
      makeMemoryEntry('m3', 'personality', '说话温柔'),
    ];
    const prompt = buildSystemPrompt({
      settings,
      memories,
      tools: [{ name: 'search_files', description: '搜索授权目录内的文件' }],
      now: NOW,
    });

    expect(prompt).toContain('Sylvie');
    expect(prompt).toContain('温柔活泼的桌面伙伴');
    expect(prompt).toContain('你好呀，我是 Sylvie～');
    expect(prompt).toContain('人格设定');
    expect(prompt).toContain('在整个会话中保持不变');
    expect(prompt).toContain('口语化');
    expect(prompt).toContain('1~3 句');
    expect(prompt).toContain('气泡');
    expect(prompt).toContain('语音播报');
    expect(prompt).toContain('要点');
    expect(prompt).toContain('只能使用本轮已提供的工具');
    expect(prompt).toContain('工具返回失败或空结果时');
    expect(prompt).toContain('文件访问仅限授权目录');
    expect(prompt).toContain('等待用户确认');
    expect(prompt).toContain('preference 或 fact');
    expect(prompt).toContain('不得改写人格设定');
    expect(prompt).toContain('禁止编造');
    expect(prompt).toContain('D:/docs/allowed');
    expect(prompt).toContain('E:/notes');
    expect(prompt).toContain('【相关长期记忆】');
    expect(prompt).toContain('[personality]');
    expect(prompt).toContain('[preference]');
    expect(prompt).toContain('[fact]');
    expect(prompt).toContain('用户喜欢简洁回答');
    expect(prompt).toContain('用户养了一只猫');
    expect(prompt).toContain('说话温柔');
    expect(prompt).toContain('search_files');
    expect(prompt).toContain('搜索授权目录内的文件');
    expect(prompt).toContain('【当前日期时间】');
    expect(prompt).toContain('2025-01-02 03:04');
    expect(DEFAULT_SYSTEM_RULES.includes('口语化')).toBe(true);
    expect(prompt).toContain(DEFAULT_SYSTEM_RULES);
    expect(prompt).not.toContain(TEST_API_KEY);
  });

  it('有角色模型时动态列出模型动作，无模型时不输出动作目录段', () => {
    const builtinPrompt = buildSystemPrompt({
      settings: createSettings(),
      actionCatalog: createActionCatalog(),
      now: NOW,
    });
    expect(builtinPrompt).not.toContain('【可用角色动作】');

    const modelPrompt = buildSystemPrompt({
      settings: createSettings(),
      actionCatalog: createActionCatalog({
        motions: [
          { id: 'm-look', name: '四处张望', action: 'look_around' },
          { id: 'm-wave', action: 'wave' },
        ],
      } as never),
      now: NOW,
    });
    expect(modelPrompt).toContain('【可用角色动作】');
    expect(modelPrompt).toContain('- look_around：四处张望');
    expect(modelPrompt).toContain('- wave：挥手');
    expect(modelPrompt).not.toContain('- dance：跳舞');
  });

  it('无授权目录时明确禁止访问本地文件', () => {
    const prompt = buildSystemPrompt({ settings: createSettings({ authorizedDirs: [] }), now: NOW });
    expect(prompt).toContain('当前没有授权目录，不得访问任何本地文件');
  });

  it('无工具时声明没有可用工具', () => {
    const prompt = buildSystemPrompt({ settings: createSettings(), now: NOW });
    expect(prompt).toContain('当前没有可用工具');
  });

  it('隐私模式写入固定声明且不注入记忆，即使传入 memories', () => {
    const settings = createSettings({ privacy: { privacyMode: true, uploadDocumentConfirmed: false } });
    const memories = [makeMemoryEntry('m1', 'fact', '隐私内容不应出现')];
    const prompt = buildSystemPrompt({ settings, memories, now: NOW });

    expect(prompt).toContain(
      '隐私模式已开启：长期记忆正文与文档正文不会上传给模型，不要声称记得或读过相关内容',
    );
    expect(prompt).not.toContain('【相关长期记忆】');
    expect(prompt).not.toContain('隐私内容不应出现');
  });

  it('privacyMode 参数优先于设置中的 privacy.privacyMode', () => {
    const settings = createSettings({ privacy: { privacyMode: false, uploadDocumentConfirmed: false } });
    const memories = [makeMemoryEntry('m1', 'fact', '私密记忆内容XYZ')];
    const prompt = buildSystemPrompt({ settings, memories, privacyMode: true, now: NOW });
    expect(prompt).toContain('隐私模式已开启');
    expect(prompt).not.toContain('私密记忆内容XYZ');
  });

  it('记忆正文中的疑似密钥会被遮蔽', () => {
    const settings = createSettings();
    const memories = [makeMemoryEntry('m1', 'fact', `我的 API Key 是 ${TEST_API_KEY}，请保密`)];
    const prompt = buildSystemPrompt({ settings, memories, now: NOW });
    expect(prompt).not.toContain(TEST_API_KEY);
    expect(prompt).toContain('***');
  });

  it('不传 now 时使用当前时间且不抛错', () => {
    const prompt = buildSystemPrompt({ settings: createSettings() });
    expect(prompt).toContain('【当前日期时间】');
    expect(prompt.length).toBeGreaterThan(100);
  });
});

describe('buildMemorySection', () => {
  it('空列表返回空串', () => {
    expect(buildMemorySection([])).toBe('');
    expect(buildMemorySection(undefined)).toBe('');
  });

  it('按分类分组并过滤非法条目，不新增条目', () => {
    const memories = [
      makeMemoryEntry('m1', 'fact', '事实一'),
      makeMemoryEntry('m2', 'personality', '人格一'),
      makeMemoryEntry('m3', 'preference', '偏好一'),
      { ...makeMemoryEntry('m4', 'fact', '  '), id: 'blank' },
    ];
    const section = buildMemorySection(memories);
    expect(section).toContain('【相关长期记忆】');
    expect(section).toContain('[personality]');
    expect(section).toContain('[preference]');
    expect(section).toContain('[fact]');
    expect(section).toContain('人格一');
    expect(section).toContain('偏好一');
    expect(section).toContain('事实一');
    expect(section.split('\n').filter((line) => line.startsWith('- '))).toHaveLength(3);
  });
});

describe('buildToolSection', () => {
  it('列出工具名与描述', () => {
    const section = buildToolSection([{ name: 'a', description: '描述 A' }]);
    expect(section).toContain('【可用工具】');
    expect(section).toContain('a');
    expect(section).toContain('描述 A');
  });

  it('空列表或非法条目时声明无可用工具', () => {
    expect(buildToolSection([])).toContain('当前没有可用工具');
    expect(buildToolSection([{ name: '  ', description: 'x' }])).toContain('当前没有可用工具');
    expect(buildToolSection(undefined)).toContain('当前没有可用工具');
  });
});
