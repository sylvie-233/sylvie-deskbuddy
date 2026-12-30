import { describe, expect, it } from 'vitest';
import {
  addAnimation,
  addCandidate,
  addFrame,
  addLineTemplate,
  addSource,
  createEmptyProject,
} from '../src/lib';
import {
  errorMessage,
  projectFileName,
  projectHasContent,
  sanitizeFileName,
} from '../src/store/editorUtils';
import { createValidProject, makeCandidate, makeTemplate, TEST_SOURCE } from './helpers';

describe('projectHasContent', () => {
  it('空工程返回 false', () => {
    expect(projectHasContent(createEmptyProject('空工程', 0))).toBe(false);
  });

  it('仅配置默认映射 / 调参 / 变形时不视为已有内容', () => {
    const base = createEmptyProject('空工程', 0);
    const project = {
      ...base,
      tuningOverride: { maxSegmentDurationMs: 5000 },
    };
    expect(projectHasContent(project)).toBe(false);
  });

  it('完整合法工程返回 true', () => {
    expect(projectHasContent(createValidProject())).toBe(true);
  });

  it('原画、帧、动画、候选、台词模板任一非空即为 true', () => {
    const empty = createEmptyProject('空工程', 0);
    expect(projectHasContent(addSource(empty, { ...TEST_SOURCE }))).toBe(true);
    expect(projectHasContent(addFrame(empty, { id: 'f', name: 'f', sourceId: 's', x: 0, y: 0, w: 1, h: 1, anchor: { x: 0.5, y: 1 } }))).toBe(true);
    expect(projectHasContent(addAnimation(empty))).toBe(true);
    expect(
      projectHasContent(
        addCandidate(empty, makeCandidate('cand_1', { lineTemplateId: 'line_x' })),
      ),
    ).toBe(true);
    expect(projectHasContent(addLineTemplate(empty, makeTemplate('line_1')))).toBe(true);
  });
});

describe('errorMessage', () => {
  it('提取 Error 的 message', () => {
    expect(errorMessage(new Error('出错啦'))).toBe('出错啦');
    expect(errorMessage(new TypeError('类型错误'))).toBe('类型错误');
  });

  it('空白 message 回退到未知错误', () => {
    expect(errorMessage(new Error('   '))).toBe('未知错误');
    expect(errorMessage(new Error(''))).toBe('未知错误');
  });

  it('字符串异常原样返回，空白字符串回退', () => {
    expect(errorMessage('字符串错误')).toBe('字符串错误');
    expect(errorMessage('   ')).toBe('未知错误');
  });

  it('其它类型回退到未知错误', () => {
    expect(errorMessage(null)).toBe('未知错误');
    expect(errorMessage(undefined)).toBe('未知错误');
    expect(errorMessage(42)).toBe('未知错误');
    expect(errorMessage({ message: '不是 Error' })).toBe('未知错误');
  });
});

describe('sanitizeFileName', () => {
  it('保留正常中英文与空格', () => {
    expect(sanitizeFileName('Sylvie 演出工程')).toBe('Sylvie 演出工程');
    expect(sanitizeFileName('demo-project_v2')).toBe('demo-project_v2');
  });

  it('移除控制字符（C0 与 DEL）', () => {
    expect(sanitizeFileName('a\u0000b\u001fc\u007fd')).toBe('abcd');
    expect(sanitizeFileName('a\tb\nc')).toBe('abc');
  });

  it('将 Windows / POSIX 非法文件名字符替换为下划线', () => {
    expect(sanitizeFileName('a/b\\c:d*e?f"g<h>i|j')).toBe('a_b_c_d_e_f_g_h_i_j');
  });

  it('折叠空白并去除首尾空白、末尾的点与空格', () => {
    expect(sanitizeFileName('  my   project  ')).toBe('my project');
    expect(sanitizeFileName('name...  ')).toBe('name');
    expect(sanitizeFileName(' .. ')).toBe('Sylvie-工程');
  });

  it('清理后为空时使用回退名', () => {
    expect(sanitizeFileName('')).toBe('Sylvie-工程');
    expect(sanitizeFileName('   ')).toBe('Sylvie-工程');
    expect(sanitizeFileName('...')).toBe('Sylvie-工程');
    expect(sanitizeFileName('\u0001\u0002')).toBe('Sylvie-工程');
    expect(sanitizeFileName('', '自定义回退')).toBe('自定义回退');
  });
});

describe('projectFileName', () => {
  it('使用清理后的工程名 + .dbproj.json', () => {
    const base = createEmptyProject('Sylvie 演出工程', 0);
    expect(projectFileName(base)).toBe('Sylvie 演出工程.dbproj.json');
    expect(projectFileName({ ...base, name: 'My/Project:V2' })).toBe('My_Project_V2.dbproj.json');
    expect(projectFileName({ ...base, name: '  ' })).toBe('Sylvie-工程.dbproj.json');
  });
});
