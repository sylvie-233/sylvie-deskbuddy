import type {
  AffinityLevel,
  MoodLabel,
  PerformanceCommandContent,
  PerformanceCommandRule,
  PerformanceContentConfig,
  PerformanceContentFile,
  PerformanceQuickAction,
  PerformanceTimeOfDay as TimeOfDay,
  PetAction,
  PetEmotion,
} from '@deskbuddy/types';
import { AMBIENT_PERFORMANCES, CLICK_RESPONSES, type AmbientPerformance, type ClickResponse } from './ambient';
import { DEFAULT_COMMAND_CONTENT } from './commandIntent';
import type { ValidationIssue, ValidationResult } from './configValidation';
import {
  isAffinityLevel,
  isFiniteNumber,
  isMoodLabel,
  isNonEmptyString,
  isPetAction,
  isPetEmotion,
  isRecord,
} from './guards';

export type {
  PerformanceCommandContent,
  PerformanceCommandRule,
  PerformanceContentConfig,
  PerformanceContentFile,
  PerformanceQuickAction,
};

export interface LoadedPerformanceContent {
  content: PerformanceContentConfig;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  usedDefaults: boolean;
}

const TIME_OF_DAY_VALUES: readonly TimeOfDay[] = ['morning', 'noon', 'afternoon', 'evening', 'night'];

/** 内置聊天快捷指令（与桌面端聊天窗空状态一致） */
export const DEFAULT_QUICK_ACTIONS: readonly PerformanceQuickAction[] = [
  { id: 'quick_dance', label: '跳个舞', prompt: '跳个舞' },
  { id: 'quick_sing', label: '唱首歌', prompt: '唱首歌' },
  { id: 'quick_spin', label: '转个圈', prompt: '转个圈' },
  { id: 'quick_heart', label: '比个心', prompt: '比个心' },
  { id: 'quick_wave', label: '挥挥手', prompt: '挥挥手' },
  { id: 'quick_clap', label: '拍拍手', prompt: '拍拍手' },
  { id: 'quick_shy', label: '害羞一下', prompt: '害羞一下' },
  { id: 'quick_pose', label: '摆个pose', prompt: '摆个pose' },
  { id: 'quick_stretch', label: '伸个懒腰', prompt: '伸个懒腰' },
  { id: 'quick_praise', label: '夸夸我', prompt: '夸夸我今天很棒' },
];

function cloneAmbientEntry(entry: AmbientPerformance): AmbientPerformance {
  const copy: AmbientPerformance = {
    id: entry.id,
    text: entry.text,
    action: entry.action,
    emotion: entry.emotion,
  };
  if (entry.effect !== undefined) copy.effect = entry.effect;
  if (entry.minLevel !== undefined) copy.minLevel = entry.minLevel;
  if (Array.isArray(entry.moods)) copy.moods = [...entry.moods];
  if (Array.isArray(entry.times)) copy.times = [...entry.times];
  if (entry.weight !== undefined) copy.weight = entry.weight;
  return copy;
}

function cloneClickEntry(entry: ClickResponse): ClickResponse {
  const copy: ClickResponse = { id: entry.id, text: entry.text };
  if (entry.action !== undefined) copy.action = entry.action;
  if (entry.emotion !== undefined) copy.emotion = entry.emotion;
  if (entry.effect !== undefined) copy.effect = entry.effect;
  if (entry.minLevel !== undefined) copy.minLevel = entry.minLevel;
  return copy;
}

function cloneCommandRule(rule: PerformanceCommandRule): PerformanceCommandRule {
  const copy: PerformanceCommandRule = {
    id: rule.id,
    label: rule.label,
    action: rule.action,
    emotion: rule.emotion,
    line: rule.line,
    patterns: [...rule.patterns],
  };
  if (rule.effect !== undefined) copy.effect = rule.effect;
  if (rule.intensity !== undefined) copy.intensity = rule.intensity;
  return copy;
}

function cloneCommandContent(content: PerformanceCommandContent): PerformanceCommandContent {
  return {
    rules: content.rules.map(cloneCommandRule),
    genericActions: [...content.genericActions],
    taskDistractorPatterns: [...content.taskDistractorPatterns],
    negationPatterns: [...content.negationPatterns],
    requestMarkerPatterns: [...content.requestMarkerPatterns],
    genericPerformPatterns: [...content.genericPerformPatterns],
    maxShortCommandLength: content.maxShortCommandLength,
    maxGenericLength: content.maxGenericLength,
    maxCommandLength: content.maxCommandLength,
  };
}

/** 克隆演出内容配置（保证嵌套数组互不共享） */
export function clonePerformanceContentConfig(content: PerformanceContentConfig): PerformanceContentConfig {
  return {
    ambient: content.ambient.map(cloneAmbientEntry),
    clicks: content.clicks.map(cloneClickEntry),
    commands: cloneCommandContent(content.commands),
    quickActions: content.quickActions.map((action) => ({ ...action })),
  };
}

/** 内置默认演出内容配置（待机演出 40 条、点击回应 17 条、表演指令 24 条、快捷指令 10 条） */
export function createDefaultPerformanceContentConfig(): PerformanceContentConfig {
  return clonePerformanceContentConfig({
    ambient: AMBIENT_PERFORMANCES.map(cloneAmbientEntry),
    clicks: CLICK_RESPONSES.map(cloneClickEntry),
    commands: cloneCommandContent(DEFAULT_COMMAND_CONTENT),
    quickActions: DEFAULT_QUICK_ACTIONS.map((action) => ({ ...action })),
  });
}

// ─────────────────────────────────────────────────────────────
// 校验
// ─────────────────────────────────────────────────────────────

function issue(path: string, message: string, severity: 'error' | 'warning' = 'error'): ValidationIssue {
  return { path, message, severity };
}

function isValidTimeOfDay(value: unknown): value is TimeOfDay {
  return typeof value === 'string' && (TIME_OF_DAY_VALUES as readonly string[]).includes(value);
}

/** 判断字符串能否作为正则表达式源码（统一按 i 标志编译） */
export function isValidPatternSource(source: unknown): source is string {
  if (typeof source !== 'string' || source.length === 0) return false;
  try {
    RegExp(source, 'i');
    return true;
  } catch {
    return false;
  }
}

function validatePatternList(
  raw: unknown,
  path: string,
  errors: ValidationIssue[],
): string[] | null {
  if (!Array.isArray(raw)) {
    errors.push(issue(path, '必须是正则表达式字符串数组'));
    return null;
  }
  const list: string[] = [];
  raw.forEach((item, index) => {
    if (typeof item !== 'string' || item.length === 0) {
      errors.push(issue(`${path}[${index}]`, '正则表达式源码必须是非空字符串'));
      return;
    }
    if (!isValidPatternSource(item)) {
      errors.push(issue(`${path}[${index}]`, `无效的正则表达式：${item}`));
      return;
    }
    list.push(item);
  });
  return list;
}

function validateAmbientList(raw: unknown, errors: ValidationIssue[]): AmbientPerformance[] | null {
  if (!Array.isArray(raw)) {
    errors.push(issue('ambient', 'ambient 必须是数组'));
    return null;
  }
  const result: AmbientPerformance[] = [];
  const seenIds = new Set<string>();
  raw.forEach((item, index) => {
    const base = `ambient[${index}]`;
    if (!isRecord(item)) {
      errors.push(issue(base, '待机主动演出必须是对象'));
      return;
    }
    let valid = true;
    const id = isNonEmptyString(item.id) ? item.id.trim() : '';
    if (!id) {
      errors.push(issue(`${base}.id`, 'id 必须是非空字符串'));
      valid = false;
    } else if (seenIds.has(id)) {
      errors.push(issue(`${base}.id`, `id 重复：${id}`));
      valid = false;
    } else {
      seenIds.add(id);
    }
    if (!isNonEmptyString(item.text)) {
      errors.push(issue(`${base}.text`, 'text 必须是非空字符串'));
      valid = false;
    }
    if (!isPetAction(item.action)) {
      errors.push(issue(`${base}.action`, `无效的动作：${String(item.action)}`));
      valid = false;
    }
    if (!isPetEmotion(item.emotion)) {
      errors.push(issue(`${base}.emotion`, `无效的情绪：${String(item.emotion)}`));
      valid = false;
    }
    if (item.effect !== undefined && !isNonEmptyString(item.effect)) {
      errors.push(issue(`${base}.effect`, 'effect 提供时必须是非空字符串'));
      valid = false;
    }
    if (item.minLevel !== undefined && !isAffinityLevel(item.minLevel)) {
      errors.push(issue(`${base}.minLevel`, `无效的关系阶段：${String(item.minLevel)}`));
      valid = false;
    }
    if (item.moods !== undefined) {
      if (!Array.isArray(item.moods) || item.moods.length === 0) {
        errors.push(issue(`${base}.moods`, 'moods 提供时必须是非空的心情数组'));
        valid = false;
      } else {
        item.moods.forEach((mood, moodIndex) => {
          if (!isMoodLabel(mood)) {
            errors.push(issue(`${base}.moods[${moodIndex}]`, `无效的心情：${String(mood)}`));
            valid = false;
          }
        });
      }
    }
    if (item.times !== undefined) {
      if (!Array.isArray(item.times) || item.times.length === 0) {
        errors.push(issue(`${base}.times`, 'times 提供时必须是非空的时段数组'));
        valid = false;
      } else {
        item.times.forEach((time, timeIndex) => {
          if (!isValidTimeOfDay(time)) {
            errors.push(issue(`${base}.times[${timeIndex}]`, `无效的时段：${String(time)}`));
            valid = false;
          }
        });
      }
    }
    if (item.weight !== undefined && (!isFiniteNumber(item.weight) || item.weight <= 0)) {
      errors.push(issue(`${base}.weight`, 'weight 提供时必须是大于 0 的有限数字'));
      valid = false;
    }
    if (!valid) return;
    result.push({
      id,
      text: item.text as string,
      action: item.action as PetAction,
      emotion: item.emotion as PetEmotion,
      ...(item.effect !== undefined ? { effect: item.effect as string } : {}),
      ...(item.minLevel !== undefined ? { minLevel: item.minLevel as AffinityLevel } : {}),
      ...(Array.isArray(item.moods) ? { moods: [...(item.moods as MoodLabel[])] } : {}),
      ...(Array.isArray(item.times) ? { times: [...(item.times as TimeOfDay[])] } : {}),
      ...(item.weight !== undefined ? { weight: item.weight as number } : {}),
    });
  });
  return result;
}

function validateClickList(raw: unknown, errors: ValidationIssue[]): ClickResponse[] | null {
  if (!Array.isArray(raw)) {
    errors.push(issue('clicks', 'clicks 必须是数组'));
    return null;
  }
  const result: ClickResponse[] = [];
  const seenIds = new Set<string>();
  raw.forEach((item, index) => {
    const base = `clicks[${index}]`;
    if (!isRecord(item)) {
      errors.push(issue(base, '点击回应必须是对象'));
      return;
    }
    let valid = true;
    const id = isNonEmptyString(item.id) ? item.id.trim() : '';
    if (!id) {
      errors.push(issue(`${base}.id`, 'id 必须是非空字符串'));
      valid = false;
    } else if (seenIds.has(id)) {
      errors.push(issue(`${base}.id`, `id 重复：${id}`));
      valid = false;
    } else {
      seenIds.add(id);
    }
    if (!isNonEmptyString(item.text)) {
      errors.push(issue(`${base}.text`, 'text 必须是非空字符串'));
      valid = false;
    }
    if (item.action !== undefined && !isPetAction(item.action)) {
      errors.push(issue(`${base}.action`, `无效的动作：${String(item.action)}`));
      valid = false;
    }
    if (item.emotion !== undefined && !isPetEmotion(item.emotion)) {
      errors.push(issue(`${base}.emotion`, `无效的情绪：${String(item.emotion)}`));
      valid = false;
    }
    if (item.effect !== undefined && !isNonEmptyString(item.effect)) {
      errors.push(issue(`${base}.effect`, 'effect 提供时必须是非空字符串'));
      valid = false;
    }
    if (item.minLevel !== undefined && !isAffinityLevel(item.minLevel)) {
      errors.push(issue(`${base}.minLevel`, `无效的关系阶段：${String(item.minLevel)}`));
      valid = false;
    }
    if (!valid) return;
    result.push({
      id,
      text: item.text as string,
      ...(item.action !== undefined ? { action: item.action as PetAction } : {}),
      ...(item.emotion !== undefined ? { emotion: item.emotion as PetEmotion } : {}),
      ...(item.effect !== undefined ? { effect: item.effect as string } : {}),
      ...(item.minLevel !== undefined ? { minLevel: item.minLevel as AffinityLevel } : {}),
    });
  });
  return result;
}

function validatePositiveInt(
  raw: unknown,
  path: string,
  errors: ValidationIssue[],
): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    errors.push(issue(path, '必须是大于 0 的整数'));
    return null;
  }
  return raw;
}

function validateCommandContent(
  raw: unknown,
  errors: ValidationIssue[],
  warnings: ValidationIssue[],
): PerformanceCommandContent | null {
  if (!isRecord(raw)) {
    errors.push(issue('commands', 'commands 必须是对象'));
    return null;
  }
  const rules: PerformanceCommandRule[] = [];
  let rulesValid = true;
  if (!Array.isArray(raw.rules)) {
    errors.push(issue('commands.rules', 'rules 必须是数组'));
    rulesValid = false;
  } else {
    const seenIds = new Set<string>();
    raw.rules.forEach((item, index) => {
      const base = `commands.rules[${index}]`;
      if (!isRecord(item)) {
        errors.push(issue(base, '指令规则必须是对象'));
        rulesValid = false;
        return;
      }
      let valid = true;
      const id = isNonEmptyString(item.id) ? item.id.trim() : '';
      if (!id) {
        errors.push(issue(`${base}.id`, 'id 必须是非空字符串'));
        valid = false;
      } else if (seenIds.has(id)) {
        errors.push(issue(`${base}.id`, `id 重复：${id}`));
        valid = false;
      } else {
        seenIds.add(id);
      }
      if (!isNonEmptyString(item.label)) {
        errors.push(issue(`${base}.label`, 'label 必须是非空字符串'));
        valid = false;
      }
      if (!isPetAction(item.action)) {
        errors.push(issue(`${base}.action`, `无效的动作：${String(item.action)}`));
        valid = false;
      }
      if (!isPetEmotion(item.emotion)) {
        errors.push(issue(`${base}.emotion`, `无效的情绪：${String(item.emotion)}`));
        valid = false;
      }
      if (!isNonEmptyString(item.line)) {
        errors.push(issue(`${base}.line`, 'line 必须是非空字符串'));
        valid = false;
      }
      if (item.effect !== undefined && !isNonEmptyString(item.effect)) {
        errors.push(issue(`${base}.effect`, 'effect 提供时必须是非空字符串'));
        valid = false;
      }
      if (
        item.intensity !== undefined &&
        (!isFiniteNumber(item.intensity) || item.intensity < 0 || item.intensity > 1)
      ) {
        errors.push(issue(`${base}.intensity`, 'intensity 提供时必须是 0~1 的有限数字'));
        valid = false;
      }
      let patterns: string[] | null = null;
      if (!Array.isArray(item.patterns) || item.patterns.length === 0) {
        errors.push(issue(`${base}.patterns`, 'patterns 必须是非空的正则表达式字符串数组'));
        valid = false;
      } else {
        patterns = validatePatternList(item.patterns, `${base}.patterns`, errors);
        if (patterns === null) valid = false;
      }
      if (!valid || patterns === null) {
        rulesValid = false;
        return;
      }
      rules.push({
        id,
        label: item.label as string,
        action: item.action as PetAction,
        emotion: item.emotion as PetEmotion,
        line: item.line as string,
        patterns,
        ...(item.effect !== undefined ? { effect: item.effect as string } : {}),
        ...(item.intensity !== undefined ? { intensity: item.intensity as number } : {}),
      });
    });
  }

  let genericActions: PetAction[] | null = null;
  if (!Array.isArray(raw.genericActions)) {
    errors.push(issue('commands.genericActions', 'genericActions 必须是动作数组'));
  } else {
    genericActions = [];
    raw.genericActions.forEach((item, index) => {
      if (!isPetAction(item)) {
        errors.push(issue(`commands.genericActions[${index}]`, `无效的动作：${String(item)}`));
      } else {
        genericActions?.push(item);
      }
    });
  }

  const patternField = (
    key: 'taskDistractorPatterns' | 'negationPatterns' | 'requestMarkerPatterns' | 'genericPerformPatterns',
  ): string[] | null => validatePatternList(raw[key], `commands.${key}`, errors);
  const taskDistractorPatterns = patternField('taskDistractorPatterns');
  const negationPatterns = patternField('negationPatterns');
  const requestMarkerPatterns = patternField('requestMarkerPatterns');
  const genericPerformPatterns = patternField('genericPerformPatterns');

  const maxShortCommandLength = validatePositiveInt(
    raw.maxShortCommandLength,
    'commands.maxShortCommandLength',
    errors,
  );
  const maxGenericLength = validatePositiveInt(raw.maxGenericLength, 'commands.maxGenericLength', errors);
  const maxCommandLength = validatePositiveInt(raw.maxCommandLength, 'commands.maxCommandLength', errors);
  if (
    maxShortCommandLength !== null &&
    maxGenericLength !== null &&
    maxCommandLength !== null &&
    (maxShortCommandLength > maxCommandLength || maxGenericLength > maxCommandLength)
  ) {
    warnings.push(
      issue(
        'commands',
        '短句/泛化长度上限大于指令总长度上限，超出部分不会生效',
        'warning',
      ),
    );
  }

  if (
    !rulesValid ||
    genericActions === null ||
    taskDistractorPatterns === null ||
    negationPatterns === null ||
    requestMarkerPatterns === null ||
    genericPerformPatterns === null ||
    maxShortCommandLength === null ||
    maxGenericLength === null ||
    maxCommandLength === null
  ) {
    return null;
  }
  return {
    rules,
    genericActions,
    taskDistractorPatterns,
    negationPatterns,
    requestMarkerPatterns,
    genericPerformPatterns,
    maxShortCommandLength,
    maxGenericLength,
    maxCommandLength,
  };
}

function validateQuickActions(raw: unknown, errors: ValidationIssue[]): PerformanceQuickAction[] | null {
  if (!Array.isArray(raw)) {
    errors.push(issue('quickActions', 'quickActions 必须是数组'));
    return null;
  }
  const result: PerformanceQuickAction[] = [];
  const seenIds = new Set<string>();
  raw.forEach((item, index) => {
    const base = `quickActions[${index}]`;
    if (!isRecord(item)) {
      errors.push(issue(base, '快捷指令必须是对象'));
      return;
    }
    let valid = true;
    const id = isNonEmptyString(item.id) ? item.id.trim() : '';
    if (!id) {
      errors.push(issue(`${base}.id`, 'id 必须是非空字符串'));
      valid = false;
    } else if (seenIds.has(id)) {
      errors.push(issue(`${base}.id`, `id 重复：${id}`));
      valid = false;
    } else {
      seenIds.add(id);
    }
    if (!isNonEmptyString(item.label)) {
      errors.push(issue(`${base}.label`, 'label 必须是非空字符串'));
      valid = false;
    }
    if (!isNonEmptyString(item.prompt)) {
      errors.push(issue(`${base}.prompt`, 'prompt 必须是非空字符串'));
      valid = false;
    }
    if (!valid) return;
    result.push({ id, label: item.label as string, prompt: item.prompt as string });
  });
  return result;
}

/**
 * 校验演出内容配置（纯函数）：
 * - 所有正则按 i 标志试编译，非法表达式报错；
 * - id 在各自列表内唯一；
 * - 存在任何 error 时 value 为空（调用方回退内置默认）。
 */
export function validatePerformanceContent(raw: unknown): ValidationResult<PerformanceContentConfig> {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  if (!isRecord(raw)) {
    errors.push(issue('', '演出内容配置必须是对象'));
    return { ok: false, errors, warnings };
  }
  const ambient = validateAmbientList(raw.ambient, errors);
  const clicks = validateClickList(raw.clicks, errors);
  const commands = validateCommandContent(raw.commands, errors, warnings);
  const quickActions = validateQuickActions(raw.quickActions, errors);
  if (
    errors.length > 0 ||
    ambient === null ||
    clicks === null ||
    commands === null ||
    quickActions === null
  ) {
    return { ok: false, errors, warnings };
  }
  return { ok: true, errors, warnings, value: { ambient, clicks, commands, quickActions } };
}

const CONTENT_FORMAT_VERSION_PATTERN = /^1\./;

/**
 * 加载演出内容配置（config/performance/content.json 或裸内容对象）：
 * - 兼容 `{ formatVersion, content }` 与直接的内容对象；
 * - 校验存在 error 或结构缺失时整体回退内置默认，并保留错误信息；
 * - 任何情况下不抛出异常。
 */
export function loadPerformanceContent(raw: unknown): LoadedPerformanceContent {
  const fallback = createDefaultPerformanceContentConfig();
  if (raw === undefined || raw === null) {
    return { content: fallback, errors: [], warnings: [], usedDefaults: true };
  }
  try {
    if (!isRecord(raw)) {
      return {
        content: fallback,
        errors: [issue('', '演出内容配置必须是对象，已回退内置默认')],
        warnings: [],
        usedDefaults: true,
      };
    }
    let candidate: unknown = raw;
    if (raw.content !== undefined) {
      if (
        raw.formatVersion !== undefined &&
        (typeof raw.formatVersion !== 'string' || !CONTENT_FORMAT_VERSION_PATTERN.test(raw.formatVersion))
      ) {
        return {
          content: fallback,
          errors: [issue('formatVersion', `不支持的演出内容格式版本：${String(raw.formatVersion)}，已回退内置默认`)],
          warnings: [],
          usedDefaults: true,
        };
      }
      candidate = raw.content;
    }
    const result = validatePerformanceContent(candidate);
    if (!result.ok || !result.value) {
      return {
        content: fallback,
        errors: result.errors,
        warnings: result.warnings,
        usedDefaults: true,
      };
    }
    return {
      content: clonePerformanceContentConfig(result.value),
      errors: result.errors,
      warnings: result.warnings,
      usedDefaults: false,
    };
  } catch (error) {
    return {
      content: fallback,
      errors: [issue('', `演出内容配置解析失败：${error instanceof Error ? error.message : String(error)}，已回退内置默认`)],
      warnings: [],
      usedDefaults: true,
    };
  }
}
