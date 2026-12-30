import { describe, expect, it } from 'vitest';
import { ALLOWED_PLACEHOLDERS } from '../src/lib/constants';
import {
  PLACEHOLDER_DOCS,
  extractPlaceholders,
  renderLineTemplate,
  validatePlaceholders,
} from '../src/lib/placeholders';

describe('placeholders', () => {
  it('按出现顺序提取占位符并去重', () => {
    expect(extractPlaceholders('{name} 查了 {query}，{fileName} 共 {count} 个；{name} 再说一次')).toEqual([
      'name',
      'query',
      'fileName',
      'count',
    ]);
    expect(extractPlaceholders('没有占位符')).toEqual([]);
    expect(extractPlaceholders('{a}{b_2}{a}')).toEqual(['a', 'b_2']);
  });

  it('多次调用不受全局正则 lastIndex 影响', () => {
    expect(extractPlaceholders('{name} {count}')).toEqual(['name', 'count']);
    expect(extractPlaceholders('{name} {count}')).toEqual(['name', 'count']);
  });

  it('区分已知与未知占位符（仅 4 个已知）', () => {
    expect(
      validatePlaceholders(
        '{name} 完成了 {count} 项，{query} {fileName}，用时 {time}，{reason} {emotion} {action}，{unknown} {nope}',
      ),
    ).toEqual({
      valid: ['name', 'count', 'query', 'fileName'],
      unknown: ['time', 'reason', 'emotion', 'action', 'unknown', 'nope'],
      unusedOk: true,
    });
    expect(validatePlaceholders('纯文本')).toEqual({ valid: [], unknown: [], unusedOk: true });
  });

  it('渲染占位符与 core 一致：变量替换、缺失值回退 fallback 或空串，不保留未知占位符字面量', () => {
    expect(
      renderLineTemplate('{name} 查了 {query}，共 {count} 条（{fileName}）', {
        name: 'Sylvie',
        query: '天气',
        count: 3,
        fileName: 'a.pdf',
      }),
    ).toBe('Sylvie 查了 天气，共 3 条（a.pdf）');

    expect(renderLineTemplate('{name} 完成了 {time}', { name: 'Sylvie' })).toBe('Sylvie 完成了 ');
    expect(renderLineTemplate('{name} 失败：{reason}', { name: 'Sylvie' }, '未知原因')).toBe(
      'Sylvie 失败：未知原因',
    );
    expect(renderLineTemplate('{name} 失败：{reason}', { name: 'Sylvie', reason: undefined }, '')).toBe(
      'Sylvie 失败：',
    );
    expect(renderLineTemplate('{name} 与 {notAllowed}', { name: 'Sylvie' })).toBe('Sylvie 与 ');
    expect(renderLineTemplate('{count}', { count: 0 })).toBe('0');
    expect(renderLineTemplate('{time}', { time: '' }, 'fallback')).toBe('');
    expect(renderLineTemplate(42 as unknown as string, { name: 'Sylvie' })).toBe('');
  });

  it('PLACEHOLDER_DOCS 覆盖全部允许占位符并有中文说明', () => {
    expect(PLACEHOLDER_DOCS.map((doc) => doc.name)).toEqual([...ALLOWED_PLACEHOLDERS]);
    expect(new Set(PLACEHOLDER_DOCS.map((doc) => doc.name))).toEqual(new Set(ALLOWED_PLACEHOLDERS));
    for (const doc of PLACEHOLDER_DOCS) {
      expect(doc.description.trim().length).toBeGreaterThan(0);
    }
  });
});
