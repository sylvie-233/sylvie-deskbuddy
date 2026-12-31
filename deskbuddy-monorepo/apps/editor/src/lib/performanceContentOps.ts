/**
 * 演出全外置内容配置（待机主动演出 / 点击回应 / 表演指令 / 聊天快捷指令）的纯逻辑编辑操作。
 * 所有函数接收 EditorProject 并返回新工程，不修改原对象；默认值与校验复用 @deskbuddy/core。
 */
import type {
  PerformanceAmbientEntry,
  PerformanceClickEntry,
  PerformanceCommandContent,
  PerformanceCommandRule,
  PerformanceContentConfig,
  PerformanceQuickAction,
  PerformanceTimeOfDay,
} from '@deskbuddy/types';
import {
  clonePerformanceContentConfig,
  createDefaultPerformanceContentConfig,
} from '@deskbuddy/core';
import { createId, type EditorProject } from './project';

export { clonePerformanceContentConfig, createDefaultPerformanceContentConfig };

export type PerformanceContentListKind = 'ambient' | 'clicks' | 'quickActions' | 'commandRules';

export const PERFORMANCE_CONTENT_LIST_LABELS: Record<PerformanceContentListKind, string> = {
  ambient: '待机主动演出',
  clicks: '点击回应',
  quickActions: '聊天快捷指令',
  commandRules: '表演指令规则',
};

export const PERFORMANCE_TIME_OF_DAY_VALUES: readonly PerformanceTimeOfDay[] = [
  'morning',
  'noon',
  'afternoon',
  'evening',
  'night',
];

function uniqueId(prefix: string, exists: (id: string) => boolean): string {
  let id = createId(prefix);
  let guard = 0;
  while (exists(id) && guard < 1000) {
    id = createId(prefix);
    guard += 1;
  }
  return id;
}

function mergeOptional<T extends { id: string }>(base: T, patch: Partial<Omit<T, 'id'>>): T {
  const next: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  return next as T;
}

function withContent(
  project: EditorProject,
  updater: (content: PerformanceContentConfig) => PerformanceContentConfig,
): EditorProject {
  return { ...project, performanceContent: updater(project.performanceContent) };
}

/** 重置演出内容为内置默认 */
export function resetPerformanceContent(project: EditorProject): EditorProject {
  return { ...project, performanceContent: createDefaultPerformanceContentConfig() };
}

// ── 待机主动演出 ────────────────────────────────────────────

export function addAmbientEntry(
  project: EditorProject,
  overrides: Partial<Omit<PerformanceAmbientEntry, 'id'>> = {},
): EditorProject {
  return withContent(project, (content) => {
    const id = uniqueId('ambient_custom', (candidate) =>
      content.ambient.some((entry) => entry.id === candidate),
    );
    const entry: PerformanceAmbientEntry = {
      id,
      text: '新的待机演出～',
      action: 'wave',
      emotion: 'happy',
      ...overrides,
    };
    return { ...content, ambient: [...content.ambient, entry] };
  });
}

export function updateAmbientEntry(
  project: EditorProject,
  entryId: string,
  patch: Partial<Omit<PerformanceAmbientEntry, 'id'>>,
): EditorProject {
  return withContent(project, (content) => ({
    ...content,
    ambient: content.ambient.map((entry) =>
      entry.id === entryId ? mergeOptional<PerformanceAmbientEntry>(entry, patch) : entry,
    ),
  }));
}

export function removeAmbientEntry(project: EditorProject, entryId: string): EditorProject {
  return withContent(project, (content) => ({
    ...content,
    ambient: content.ambient.filter((entry) => entry.id !== entryId),
  }));
}

// ── 点击回应 ────────────────────────────────────────────────

export function addClickEntry(
  project: EditorProject,
  overrides: Partial<Omit<PerformanceClickEntry, 'id'>> = {},
): EditorProject {
  return withContent(project, (content) => {
    const id = uniqueId('click_custom', (candidate) =>
      content.clicks.some((entry) => entry.id === candidate),
    );
    const entry: PerformanceClickEntry = {
      id,
      text: '戳我干嘛呀～',
      action: 'wave',
      emotion: 'happy',
      ...overrides,
    };
    return { ...content, clicks: [...content.clicks, entry] };
  });
}

export function updateClickEntry(
  project: EditorProject,
  entryId: string,
  patch: Partial<Omit<PerformanceClickEntry, 'id'>>,
): EditorProject {
  return withContent(project, (content) => ({
    ...content,
    clicks: content.clicks.map((entry) =>
      entry.id === entryId ? mergeOptional<PerformanceClickEntry>(entry, patch) : entry,
    ),
  }));
}

export function removeClickEntry(project: EditorProject, entryId: string): EditorProject {
  return withContent(project, (content) => ({
    ...content,
    clicks: content.clicks.filter((entry) => entry.id !== entryId),
  }));
}

// ── 聊天快捷指令 ────────────────────────────────────────────

export function addQuickAction(
  project: EditorProject,
  overrides: Partial<Omit<PerformanceQuickAction, 'id'>> = {},
): EditorProject {
  return withContent(project, (content) => {
    const id = uniqueId('quick_custom', (candidate) =>
      content.quickActions.some((entry) => entry.id === candidate),
    );
    const entry: PerformanceQuickAction = {
      id,
      label: '新快捷指令',
      prompt: '挥挥手',
      ...overrides,
    };
    return { ...content, quickActions: [...content.quickActions, entry] };
  });
}

export function updateQuickAction(
  project: EditorProject,
  actionId: string,
  patch: Partial<Omit<PerformanceQuickAction, 'id'>>,
): EditorProject {
  return withContent(project, (content) => ({
    ...content,
    quickActions: content.quickActions.map((entry) =>
      entry.id === actionId ? { ...entry, ...patch } : entry,
    ),
  }));
}

export function removeQuickAction(project: EditorProject, actionId: string): EditorProject {
  return withContent(project, (content) => ({
    ...content,
    quickActions: content.quickActions.filter((entry) => entry.id !== actionId),
  }));
}

// ── 表演指令规则 ────────────────────────────────────────────

export function addCommandRule(
  project: EditorProject,
  overrides: Partial<Omit<PerformanceCommandRule, 'id'>> = {},
): EditorProject {
  return withContent(project, (content) => {
    const id = uniqueId('command_custom', (candidate) =>
      content.commands.rules.some((rule) => rule.id === candidate),
    );
    const rule: PerformanceCommandRule = {
      id,
      label: '新指令',
      action: 'wave',
      emotion: 'happy',
      line: '收到收到～',
      patterns: ['自定义指令'],
      ...overrides,
    };
    return {
      ...content,
      commands: { ...content.commands, rules: [...content.commands.rules, rule] },
    };
  });
}

export function updateCommandRule(
  project: EditorProject,
  ruleId: string,
  patch: Partial<Omit<PerformanceCommandRule, 'id'>>,
): EditorProject {
  return withContent(project, (content) => ({
    ...content,
    commands: {
      ...content.commands,
      rules: content.commands.rules.map((rule) =>
        rule.id === ruleId ? mergeOptional<PerformanceCommandRule>(rule, patch) : rule,
      ),
    },
  }));
}

export function removeCommandRule(project: EditorProject, ruleId: string): EditorProject {
  return withContent(project, (content) => ({
    ...content,
    commands: {
      ...content.commands,
      rules: content.commands.rules.filter((rule) => rule.id !== ruleId),
    },
  }));
}

/** 更新表演指令的全局配置（泛化动作、关键词列表与长度上限） */
export function updateCommandContent(
  project: EditorProject,
  patch: Partial<PerformanceCommandContent>,
): EditorProject {
  return withContent(project, (content) => ({
    ...content,
    commands: { ...content.commands, ...patch },
  }));
}
