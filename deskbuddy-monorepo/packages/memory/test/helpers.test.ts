import { describe, expect, it } from 'vitest';
import type { MemoryEntry, PersonalitySettings } from '@deskbuddy/types';
import {
  buildPersonalityFragment,
  extractRecallTokens,
  normalizeTags,
  personalityMemoryEntry,
  PERSONALITY_ENTRY_ID,
  recallMemoryEntries,
} from '../src/index';
import { makeEntry } from './helpers';

describe('normalizeTags', () => {
  it('去空白、去空串并按大小写不敏感去重，保留首次出现的写法与顺序', () => {
    expect(normalizeTags([' Vue ', 'react', 'VUE', '', '   ', 'React'])).toEqual(['Vue', 'react']);
  });

  it('单个标签截断为 32 字符，最多保留 12 个', () => {
    const result = normalizeTags([
      'a'.repeat(50),
      ...Array.from({ length: 20 }, (_, i) => `t${i}`),
    ]);
    expect(result).toHaveLength(12);
    expect(result[0]).toBe('a'.repeat(32));
    expect(result.slice(1)).toEqual(Array.from({ length: 11 }, (_, i) => `t${i}`));
  });

  it('空值与非数组、非字符串项容错处理', () => {
    expect(normalizeTags(undefined)).toEqual([]);
    expect(normalizeTags(null)).toEqual([]);
    expect(normalizeTags([])).toEqual([]);
    expect(normalizeTags('oops' as unknown as string[])).toEqual([]);
    expect(normalizeTags(['ok', 1 as unknown as string])).toEqual(['ok']);
  });
});

describe('buildPersonalityFragment', () => {
  it('按中文标签装配角色名、性格与口吻、问候语', () => {
    expect(
      buildPersonalityFragment({ name: ' Sylvie ', persona: ' 温柔 ', greeting: ' 你好呀 ' }),
    ).toBe('角色名：Sylvie\n性格与口吻：温柔\n问候语：你好呀');
  });

  it('跳过空字段并处理全空设定', () => {
    expect(buildPersonalityFragment({ name: 'Sylvie', persona: '', greeting: '你好' })).toBe(
      '角色名：Sylvie\n问候语：你好',
    );
    expect(buildPersonalityFragment({ name: '  ', persona: '  ', greeting: '' })).toBe('');
    expect(buildPersonalityFragment(null as unknown as PersonalitySettings)).toBe('');
  });
});

describe('personalityMemoryEntry', () => {
  it('新建时固定 id、标签与只读标志，createdAt=updatedAt', () => {
    const entry = personalityMemoryEntry(
      { name: 'Sylvie', persona: '温柔', greeting: '你好' },
      1000,
    );
    expect(entry).toEqual({
      id: PERSONALITY_ENTRY_ID,
      category: 'personality',
      content: '角色名：Sylvie\n性格与口吻：温柔\n问候语：你好',
      tags: ['personality'],
      createdAt: 1000,
      updatedAt: 1000,
      writable: false,
    });
  });

  it('更新时保留 createdAt 与 sourceSessionId，并刷新内容与 updatedAt', () => {
    const existing: MemoryEntry = {
      id: 'legacy',
      category: 'personality',
      content: '旧人格',
      tags: ['old'],
      sourceSessionId: 'sess-9',
      createdAt: 500,
      updatedAt: 600,
      writable: false,
    };
    const updated = personalityMemoryEntry(
      { name: 'Sylvie', persona: '活泼', greeting: '' },
      () => 2000,
      existing,
    );
    expect(updated).toMatchObject({
      id: PERSONALITY_ENTRY_ID,
      category: 'personality',
      content: '角色名：Sylvie\n性格与口吻：活泼',
      tags: ['personality'],
      sourceSessionId: 'sess-9',
      createdAt: 500,
      updatedAt: 2000,
      writable: false,
    });
  });
});

describe('extractRecallTokens', () => {
  it('按空白切分并转小写，忽略空 token', () => {
    expect(extractRecallTokens('  Hello   WORLD  ')).toEqual(['hello', 'world']);
    expect(extractRecallTokens('')).toEqual([]);
    expect(extractRecallTokens('   ')).toEqual([]);
    expect(extractRecallTokens(null as unknown as string)).toEqual([]);
  });

  it('含 CJK 的 token 追加全部 CJK 2-gram 并按首次出现顺序去重', () => {
    expect(extractRecallTokens('喜欢简洁回答')).toEqual([
      '喜欢简洁回答',
      '喜欢',
      '欢简',
      '简洁',
      '洁回',
      '回答',
    ]);
    expect(extractRecallTokens('喜欢 喜欢')).toEqual(['喜欢']);
    expect(extractRecallTokens('用React开发')).toEqual(['用react开发', '开发']);
  });
});

describe('recallMemoryEntries', () => {
  it('空查询时所有条目同分 1，按 updatedAt、createdAt 倒序', () => {
    const entries = [
      makeEntry('a', 'fact', 'A', [], 100, 10),
      makeEntry('b', 'preference', 'B', [], 200, 20),
      makeEntry('c', 'fact', 'C', [], 100, 50),
      makeEntry('p', 'personality', '人格', [], 50, 5),
    ];
    const result = recallMemoryEntries(entries, '');
    expect(result.entries.map((entry) => entry.id)).toEqual(['b', 'c', 'a', 'p']);
    expect(result.truncated).toBe(false);
    expect(result.totalChars).toBe(5);
  });

  it('按标签完全匹配 +4、标签包含 +3、正文包含 +2 打分排序，无关条目剔除', () => {
    const entries = [
      makeEntry('exact', 'preference', '普通正文', ['work'], 100),
      makeEntry('tag-inc', 'preference', '普通正文', ['network'], 300),
      makeEntry('content', 'preference', 'work from home', [], 200),
      makeEntry('both', 'preference', 'work style', ['work'], 50),
      makeEntry('none', 'preference', '无关内容', [], 400),
    ];
    const ranked = recallMemoryEntries(entries, 'work');
    // both: 标签完全匹配 4 + 正文 2 = 6
    // exact: 4；tag-inc: 3；content: 2；none: 0 被剔除
    expect(ranked.entries.map((entry) => entry.id)).toEqual([
      'both',
      'exact',
      'tag-inc',
      'content',
    ]);
    expect(ranked.truncated).toBe(false);
  });

  it('关键词总分封顶 12，超出部分不参与排序', () => {
    const entries = [
      makeEntry('multi', 'fact', 'alpha beta gamma', ['alpha', 'beta', 'gamma'], 100),
      makeEntry('two', 'fact', 'alpha beta', ['alpha', 'beta'], 200),
    ];
    // multi 原始分 18 被压到 12，与 two（12）同分，再由 updatedAt 决定先后
    expect(recallMemoryEntries(entries, 'alpha beta gamma').entries.map((entry) => entry.id)).toEqual([
      'two',
      'multi',
    ]);
  });

  it('中文整句召回的 2-gram 可命中文中短记忆', () => {
    const entries = [
      makeEntry('short', 'preference', '喜欢简洁', ['回答风格'], 100),
      makeEntry('unrelated', 'fact', '周末去爬山', [], 200),
    ];
    const result = recallMemoryEntries(entries, '帮我用简洁的回答总结');
    expect(result.entries.map((entry) => entry.id)).toEqual(['short']);
  });

  it('人格条目始终以 0.5 基础分参与召回，命中时额外叠加关键词分', () => {
    const entries = [
      makeEntry('p', 'personality', '角色名：Sylvie', ['personality'], 100),
      makeEntry('f', 'fact', 'sylvie fan', [], 200),
      makeEntry('other', 'fact', '无关事实', [], 300),
    ];

    // 命中：p = 2 + 0.5 = 2.5，高于 f = 2
    expect(recallMemoryEntries(entries, 'sylvie').entries.map((entry) => entry.id)).toEqual([
      'p',
      'f',
    ]);
    // 完全未命中：仅人格条目以 0.5 基础分保留
    expect(recallMemoryEntries(entries, '不存在的关键词').entries.map((entry) => entry.id)).toEqual([
      'p',
    ]);
  });

  it('分类过滤先于打分执行，空分类数组返回空结果', () => {
    const entries = [
      makeEntry('p', 'personality', '人格', [], 100),
      makeEntry('pref', 'preference', '偏好 work', [], 200),
      makeEntry('fact', 'fact', '事实 work', [], 300),
    ];
    expect(recallMemoryEntries(entries, 'work', { categories: ['fact'] }).entries.map((e) => e.id)).toEqual([
      'fact',
    ]);
    expect(recallMemoryEntries(entries, '', { categories: ['preference', 'personality'] }).entries.map((e) => e.id)).toEqual([
      'pref',
      'p',
    ]);
    expect(recallMemoryEntries(entries, 'work', { categories: [] }).entries).toEqual([]);
  });

  it('maxChars 跳过超预算条目并继续尝试更短条目，同时标记 truncated', () => {
    const entries = [
      makeEntry('long', 'fact', 'x'.repeat(10), [], 300),
      makeEntry('mid', 'fact', 'y'.repeat(4), [], 200),
      makeEntry('short', 'fact', 'z'.repeat(2), [], 100),
    ];
    const result = recallMemoryEntries(entries, '', { limit: 5, maxChars: 6 });
    expect(result.entries.map((entry) => entry.id)).toEqual(['mid', 'short']);
    expect(result.totalChars).toBe(6);
    expect(result.truncated).toBe(true);
  });

  it('limit 截断时 truncated 为 true，恰好容纳时为 false', () => {
    const entries = makeEntry('a', 'fact', 'A');
    expect(recallMemoryEntries([entries], '', { limit: 1 }).truncated).toBe(false);
    expect(
      recallMemoryEntries([entries, makeEntry('b', 'fact', 'B')], '', { limit: 1 }).truncated,
    ).toBe(true);
    expect(recallMemoryEntries([entries], '', { limit: 0 })).toEqual({
      entries: [],
      truncated: true,
      totalChars: 0,
    });
    expect(recallMemoryEntries([], '', { limit: 0 })).toEqual({
      entries: [],
      truncated: false,
      totalChars: 0,
    });
  });

  it('返回独立副本，修改结果不会污染输入条目', () => {
    const original = makeEntry('x', 'fact', 'text', ['tag']);
    const result = recallMemoryEntries([original], 'text');
    result.entries[0]?.tags.push('changed');
    expect(original.tags).toEqual(['tag']);
    expect(result.entries[0]?.content).toBe('text');
  });

  it('防御性跳过结构损坏的条目', () => {
    const malformed = null as unknown as MemoryEntry;
    const noContent = { id: 'bad' } as unknown as MemoryEntry;
    const result = recallMemoryEntries([malformed, noContent, makeEntry('ok', 'fact', 'x')], '');
    expect(result.entries.map((entry) => entry.id)).toEqual(['ok']);
  });
});
