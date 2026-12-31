import { describe, expect, it } from 'vitest';
import {
  EDITOR_FORMAT_VERSION,
  EXPORT_PATHS,
  addAmbientEntry,
  addClickEntry,
  addCommandRule,
  addQuickAction,
  buildExport,
  clonePerformanceContentConfig,
  createDefaultPerformanceContentConfig,
  createEmptyProject,
  exportPerformanceContentFile,
  parseProject,
  removeAmbientEntry,
  removeClickEntry,
  removeCommandRule,
  removeQuickAction,
  resetPerformanceContent,
  serializeProject,
  updateAmbientEntry,
  updateClickEntry,
  updateCommandContent,
  updateCommandRule,
  updateQuickAction,
  validatePerformanceContentFile,
  validateProject,
} from '../src/lib';
import type { PerformanceContentFile } from '@deskbuddy/types';
import { createValidProject } from './helpers';

describe('演出内容配置：默认值与工程初始化', () => {
  it('空工程自带完整内置默认内容且通过校验', () => {
    const project = createEmptyProject('内容测试', 1720000000000);
    const content = project.performanceContent;
    expect(content.ambient).toHaveLength(40);
    expect(content.clicks).toHaveLength(17);
    expect(content.commands.rules).toHaveLength(24);
    expect(content.quickActions).toHaveLength(10);
    expect(content.commands.genericActions.length).toBeGreaterThan(0);
    const contentIssues = validateProject(project).filter(
      (issue) => issue.path === 'performanceContent' || issue.path?.startsWith('performanceContent.'),
    );
    expect(contentIssues).toEqual([]);
  });

  it('createDefaultPerformanceContentConfig 每次返回独立深拷贝', () => {
    const a = createDefaultPerformanceContentConfig();
    const b = createDefaultPerformanceContentConfig();
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    expect(a.ambient).not.toBe(b.ambient);
    expect(a.commands.rules[0]?.patterns).not.toBe(b.commands.rules[0]?.patterns);

    const clone = clonePerformanceContentConfig(a);
    expect(clone).toEqual(a);
    if (a.ambient[0]) a.ambient[0].text = '被修改';
    if (a.commands.rules[0]) a.commands.rules[0].patterns.push('x');
    expect(b.ambient[0]?.text).not.toBe('被修改');
    expect(b.commands.rules[0]?.patterns).not.toContain('x');
  });
});

describe('演出内容配置：纯逻辑编辑操作', () => {
  it('待机主动演出支持新增、修改、清除可选字段与删除，且不修改原工程', () => {
    const base = createEmptyProject('内容测试', 1720000000000);
    const originalCount = base.performanceContent.ambient.length;

    const added = addAmbientEntry(base, { text: '早安呀～', moods: ['happy'], times: ['morning'], weight: 2 });
    expect(base.performanceContent.ambient).toHaveLength(originalCount);
    expect(added.performanceContent.ambient).toHaveLength(originalCount + 1);
    const entry = added.performanceContent.ambient[originalCount];
    expect(entry).toBeDefined();
    if (!entry) return;
    expect(entry.id).toMatch(/^ambient_custom/);
    expect(entry.text).toBe('早安呀～');
    expect(entry.action).toBe('wave');
    expect(entry.emotion).toBe('happy');
    expect(entry.moods).toEqual(['happy']);
    expect(entry.times).toEqual(['morning']);
    expect(entry.weight).toBe(2);
    expect(added.performanceContent.ambient).not.toBe(base.performanceContent.ambient);

    const patched = updateAmbientEntry(added, entry.id, { text: '午安～', effect: 'sparkle', moods: undefined, weight: undefined });
    const patchedEntry = patched.performanceContent.ambient.find((item) => item.id === entry.id);
    expect(patchedEntry?.text).toBe('午安～');
    expect(patchedEntry?.effect).toBe('sparkle');
    expect(patchedEntry?.moods).toBeUndefined();
    expect('moods' in (patchedEntry ?? {})).toBe(false);
    expect('weight' in (patchedEntry ?? {})).toBe(false);
    expect(added.performanceContent.ambient[originalCount]?.text).toBe('早安呀～');
    expect(added.performanceContent.ambient[originalCount]?.moods).toEqual(['happy']);

    const removed = removeAmbientEntry(patched, entry.id);
    expect(removed.performanceContent.ambient).toHaveLength(originalCount);
    expect(removed.performanceContent.ambient.some((item) => item.id === entry.id)).toBe(false);
  });

  it('点击回应与快捷指令支持新增、修改、删除', () => {
    const base = createEmptyProject('内容测试', 1720000000000);

    const withClick = addClickEntry(base, { text: '别戳啦～', minLevel: 'familiar' });
    const click = withClick.performanceContent.clicks[base.performanceContent.clicks.length];
    expect(click?.id).toMatch(/^click_custom/);
    expect(click?.minLevel).toBe('familiar');
    expect(click?.action).toBe('wave');

    const clickPatched = updateClickEntry(withClick, click?.id ?? '', { effect: 'heart', action: undefined });
    const updatedClick = clickPatched.performanceContent.clicks.find((item) => item.id === click?.id);
    expect(updatedClick?.effect).toBe('heart');
    expect('action' in (updatedClick ?? {})).toBe(false);
    const clickRemoved = removeClickEntry(clickPatched, click?.id ?? '');
    expect(clickRemoved.performanceContent.clicks).toHaveLength(base.performanceContent.clicks.length);

    const withQuick = addQuickAction(base, { label: '问早安', prompt: '早上好呀' });
    const quick = withQuick.performanceContent.quickActions[base.performanceContent.quickActions.length];
    expect(quick?.id).toMatch(/^quick_custom/);
    const quickPatched = updateQuickAction(withQuick, quick?.id ?? '', { label: '问午安', prompt: '中午好呀' });
    const updatedQuick = quickPatched.performanceContent.quickActions.find((item) => item.id === quick?.id);
    expect(updatedQuick).toMatchObject({ label: '问午安', prompt: '中午好呀' });
    const quickRemoved = removeQuickAction(quickPatched, quick?.id ?? '');
    expect(quickRemoved.performanceContent.quickActions).toHaveLength(base.performanceContent.quickActions.length);
  });

  it('表演指令规则与全局配置支持新增、修改、清除可选字段与删除', () => {
    const base = createEmptyProject('内容测试', 1720000000000);
    const originalCount = base.performanceContent.commands.rules.length;

    const added = addCommandRule(base, {
      label: '太空步',
      action: 'dance',
      emotion: 'excited',
      line: '看我的太空步～',
      patterns: ['太空步'],
      effect: 'stars',
      intensity: 0.8,
    });
    expect(added.performanceContent.commands.rules).toHaveLength(originalCount + 1);
    const rule = added.performanceContent.commands.rules[originalCount];
    expect(rule?.id).toMatch(/^command_custom/);
    expect(rule?.patterns).toEqual(['太空步']);

    const patched = updateCommandRule(added, rule?.id ?? '', {
      patterns: ['太空步', '月球漫步'],
      effect: undefined,
      intensity: undefined,
    });
    const updatedRule = patched.performanceContent.commands.rules.find((item) => item.id === rule?.id);
    expect(updatedRule?.patterns).toEqual(['太空步', '月球漫步']);
    expect('effect' in (updatedRule ?? {})).toBe(false);
    expect('intensity' in (updatedRule ?? {})).toBe(false);
    expect(added.performanceContent.commands.rules[originalCount]?.patterns).toEqual(['太空步']);

    const commandsPatched = updateCommandContent(patched, {
      genericActions: ['dance'],
      maxCommandLength: 24,
    });
    expect(commandsPatched.performanceContent.commands.genericActions).toEqual(['dance']);
    expect(commandsPatched.performanceContent.commands.maxCommandLength).toBe(24);
    expect(commandsPatched.performanceContent.commands.rules).toHaveLength(originalCount + 1);
    expect(commandsPatched.performanceContent.commands.negationPatterns).toEqual(
      patched.performanceContent.commands.negationPatterns,
    );

    const removed = removeCommandRule(commandsPatched, rule?.id ?? '');
    expect(removed.performanceContent.commands.rules).toHaveLength(originalCount);
  });

  it('resetPerformanceContent 恢复内置默认', () => {
    let project = createEmptyProject('内容测试', 1720000000000);
    project = addQuickAction(project, { label: '临时', prompt: '临时指令' });
    project = updateCommandContent(project, { maxCommandLength: 12 });
    project = removeAmbientEntry(project, project.performanceContent.ambient[0]?.id ?? '');
    const reset = resetPerformanceContent(project);
    expect(reset.performanceContent).toEqual(createDefaultPerformanceContentConfig());
    expect(reset.performanceContent.ambient).toHaveLength(40);
    expect(reset.performanceContent.quickActions).toHaveLength(10);
    expect(reset.performanceContent.commands.maxCommandLength).toBe(
      createDefaultPerformanceContentConfig().commands.maxCommandLength,
    );
  });
});

describe('演出内容配置：工程校验', () => {
  it('非法内容产生带 performanceContent 前缀的校验问题，合法内容无问题', () => {
    let project = createValidProject();
    project = addAmbientEntry(project, { text: '合法条目' });
    expect(validateProject(project)).toEqual([]);

    project = addAmbientEntry(project, { text: '非法条目', action: 'not_an_action' as never });
    project = addCommandRule(project, { patterns: ['[unclosed'] });
    project = addQuickAction(project, { label: '', prompt: '' });
    const issues = validateProject(project);
    expect(issues.some((issue) => issue.code === 'PERFORMANCE_CONTENT_INVALID')).toBe(true);
    const contentIssues = issues.filter(
      (issue) => issue.path === 'performanceContent' || issue.path?.startsWith('performanceContent.'),
    );
    expect(contentIssues.length).toBeGreaterThanOrEqual(4);
    expect(contentIssues.some((issue) => issue.path?.includes('ambient[') && issue.message.includes('动作'))).toBe(
      true,
    );
    expect(contentIssues.some((issue) => issue.path?.includes('commands.rules[') && issue.message.includes('正则'))).toBe(
      true,
    );
    expect(contentIssues.some((issue) => issue.path?.includes('quickActions[') && issue.message.includes('label'))).toBe(
      true,
    );
    for (const issue of contentIssues) {
      expect(issue.path === 'performanceContent' || issue.path?.startsWith('performanceContent.')).toBe(true);
    }
  });

  it('长度上限关系异常只产生告警不阻断导出', () => {
    let project = createValidProject();
    project = updateCommandContent(project, { maxShortCommandLength: 100, maxCommandLength: 20 });
    const issues = validateProject(project);
    const warnings = issues.filter((issue) => issue.code === 'PERFORMANCE_CONTENT_WARN');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.severity).toBe('warn');
    expect(warnings[0]?.path).toBe('performanceContent.commands');
    expect(issues.some((issue) => issue.severity === 'error')).toBe(false);

    project = updateCommandRule(project, project.performanceContent.commands.rules[0]?.id ?? '', {
      patterns: ['^跳舞$', '跳个舞'],
    });
    expect(validateProject(project).filter((issue) => issue.path?.startsWith('performanceContent.'))).toHaveLength(1);
  });
});

describe('演出内容配置：导出、解析与产物校验', () => {
  it('exportPerformanceContentFile 输出深拷贝并附 formatVersion', () => {
    let project = createValidProject();
    project = addQuickAction(project, { label: '新指令', prompt: '跳个舞' });
    const file = exportPerformanceContentFile(project);
    expect(file.formatVersion).toBe(EDITOR_FORMAT_VERSION);
    expect(file.content).toEqual(project.performanceContent);
    expect(file.content).not.toBe(project.performanceContent);
    expect(file.content.quickActions).not.toBe(project.performanceContent.quickActions);
    if (file.content.ambient[0]) file.content.ambient[0].text = '导出后被修改';
    expect(project.performanceContent.ambient[0]?.text).not.toBe('导出后被修改');
  });

  it('buildExport 包含演出内容文件且内容可通过 validatePerformanceContentFile', () => {
    let project = createValidProject();
    project = addAmbientEntry(project, { text: '导出测试待机', moods: ['happy'], times: ['night'] });
    const result = buildExport(project);
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    const file = result.files.find((item) => item.path === EXPORT_PATHS.performanceContent);
    expect(file).toBeDefined();
    expect(file?.kind).toBe('json');
    const parsed = JSON.parse(String(file?.content)) as PerformanceContentFile;
    expect(parsed).toEqual(exportPerformanceContentFile(project));
    expect(validatePerformanceContentFile(parsed)).toEqual([]);
  });

  it('工程序列化/解析往返保留演出内容；缺省时回退内置默认', () => {
    let project = createValidProject();
    project = addClickEntry(project, { text: '往返点击', effect: 'heart' });
    project = removeAmbientEntry(project, project.performanceContent.ambient[0]?.id ?? '');
    const parsed = parseProject(serializeProject(project));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.project.performanceContent).toEqual(project.performanceContent);

    const raw = JSON.parse(serializeProject(project)) as Record<string, unknown>;
    delete raw.performanceContent;
    const legacy = parseProject(JSON.stringify(raw));
    expect(legacy.ok).toBe(true);
    if (!legacy.ok) return;
    expect(legacy.project.performanceContent).toEqual(createDefaultPerformanceContentConfig());

    raw.performanceContent = 'invalid';
    const bad = parseProject(JSON.stringify(raw));
    expect(bad.ok).toBe(true);
    if (!bad.ok) return;
    expect(bad.project.performanceContent).toEqual(createDefaultPerformanceContentConfig());
  });

  it('validatePerformanceContentFile 校验文件结构与内容并定位问题', () => {
    const base = exportPerformanceContentFile(createValidProject());
    expect(validatePerformanceContentFile(base)).toEqual([]);

    const notObject = validatePerformanceContentFile('x' as unknown as PerformanceContentFile);
    expect(notObject).toHaveLength(1);
    expect(notObject[0]?.severity).toBe('error');
    expect(notObject[0]?.path).toBeUndefined();

    const badVersion = validatePerformanceContentFile({ ...base, formatVersion: '2.0.0' });
    expect(badVersion.some((issue) => issue.path === 'formatVersion' && issue.severity === 'error')).toBe(true);

    const badContent = validatePerformanceContentFile({ ...base, content: null } as unknown as PerformanceContentFile);
    expect(badContent.some((issue) => issue.path === 'content' && issue.severity === 'error')).toBe(true);

    const broken: PerformanceContentFile = {
      formatVersion: EDITOR_FORMAT_VERSION,
      content: {
        ...base.content,
        quickActions: [{ id: 'q', label: '', prompt: 'x' }],
        commands: { ...base.content.commands, genericPerformPatterns: ['('] },
      },
    };
    const issues = validatePerformanceContentFile(broken);
    const errors = issues.filter((issue) => issue.severity === 'error');
    expect(errors.length).toBeGreaterThanOrEqual(2);
    expect(errors.every((issue) => issue.code === 'PERFORMANCE_CONTENT_INVALID')).toBe(true);
    expect(errors.every((issue) => issue.path?.startsWith('content.'))).toBe(true);
    expect(errors.some((issue) => issue.path === 'content.quickActions[0].label')).toBe(true);
    expect(errors.some((issue) => issue.path === 'content.commands.genericPerformPatterns[0]')).toBe(true);

    const warned = validatePerformanceContentFile({
      formatVersion: EDITOR_FORMAT_VERSION,
      content: {
        ...base.content,
        commands: { ...base.content.commands, maxShortCommandLength: 9999 },
      },
    });
    const warnIssues = warned.filter((issue) => issue.severity === 'warn');
    expect(warnIssues).toHaveLength(1);
    expect(warnIssues[0]?.code).toBe('PERFORMANCE_CONTENT_WARN');
    expect(warnIssues[0]?.path).toBe('content.commands');
  });
});
