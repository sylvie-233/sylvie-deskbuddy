import type {
  AffinityLevel,
  LineTemplate,
  LineTemplateFile,
  MoodLabel,
  PerformanceContentFile,
  PerformanceEvent,
  PerformancePoolFile,
  PerformanceTuningFile,
  PetAction,
  PetEmotion,
} from '@deskbuddy/types';
import { isActionName, validatePerformanceContent } from '@deskbuddy/core';
import {
  AFFINITY_LEVELS,
  EDITOR_FORMAT_VERSION,
  MOOD_LABELS,
  PERFORMANCE_EVENTS,
  PET_ACTIONS,
  PET_EMOTIONS,
} from './constants';
import { rectsOverlap } from './imageOps';
import { getModelActionNameSet } from './character/modelActions';
import { validatePlaceholders } from './placeholders';
import type { EditorProject } from './project';

export type ValidationSeverity = 'error' | 'warn';

export interface ValidationIssue {
  severity: ValidationSeverity;
  code: string;
  message: string;
  path?: string;
}

const REQUIRED_FALLBACK_PATTERNS: readonly string[] = [
  '{kind}:{mood}:{name}',
  '{kind}:neutral:{name}',
  '{kind}:idle',
];

const FRAME_NAME_PATTERN = /^[A-Za-z0-9_\-\u4e00-\u9fa5]+$/;
const KNOWN_BEAT_FIELDS = ['lineDelayMs', 'actionStartMs', 'effectStartMs', 'holdMs'] as const;
const REQUIRED_TUNING_FILE_FIELDS = [
  'candidateCooldownWindow',
  'cooldownWeightFactor',
  'maxSegmentDurationMs',
  'progressIntervalMs',
  'idleLowFrequencyAfterMs',
  'failureEscalation',
  'defaultBeats',
  'assetFallbackChain',
  'fallbackLine',
  'bubbleDurationMs',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isMoodLabel(value: unknown): value is MoodLabel {
  return typeof value === 'string' && (MOOD_LABELS as readonly string[]).includes(value);
}

function isPerformanceEvent(value: unknown): value is PerformanceEvent {
  return typeof value === 'string' && (PERFORMANCE_EVENTS as readonly string[]).includes(value);
}

function isAffinityLevel(value: unknown): value is AffinityLevel {
  return typeof value === 'string' && (AFFINITY_LEVELS as readonly string[]).includes(value);
}

function isPetAction(value: unknown): value is PetAction {
  return typeof value === 'string' && (PET_ACTIONS as readonly string[]).includes(value);
}

function isPetEmotion(value: unknown): value is PetEmotion {
  return typeof value === 'string' && (PET_EMOTIONS as readonly string[]).includes(value);
}

function push(
  issues: ValidationIssue[],
  severity: ValidationSeverity,
  code: string,
  message: string,
  path?: string,
): void {
  const issue: ValidationIssue = { severity, code, message };
  if (path !== undefined) issue.path = path;
  issues.push(issue);
}

function hasOwnKey(table: Record<string, string> | undefined | null, key: string): boolean {
  return table !== undefined && table !== null && Object.prototype.hasOwnProperty.call(table, key);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

// ─────────────────────────────────────────────────────────────
// 通用字段校验器
// ─────────────────────────────────────────────────────────────

function validateAnimationTags(issues: ValidationIssue[], tags: unknown, path: string): void {
  if (!isRecord(tags)) {
    push(issues, 'error', 'ENUM_INVALID', '动画缺少有效的 tags 标签对象', path);
    return;
  }
  if (!isPerformanceEvent(tags.event)) {
    push(issues, 'error', 'ENUM_INVALID', `无效的演出事件标签：${String(tags.event)}`, `${path}.event`);
  }
  if (!isMoodLabel(tags.mood)) {
    push(issues, 'error', 'ENUM_INVALID', `无效的心情标签：${String(tags.mood)}`, `${path}.mood`);
  }
  if (!isAffinityLevel(tags.minLevel)) {
    push(issues, 'error', 'ENUM_INVALID', `无效的关系阶段标签：${String(tags.minLevel)}`, `${path}.minLevel`);
  }
  if (tags.action !== undefined && !isPetAction(tags.action)) {
    push(issues, 'error', 'ENUM_INVALID', `无效的动作标签：${String(tags.action)}`, `${path}.action`);
  }
  if (tags.emotion !== undefined && !isPetEmotion(tags.emotion)) {
    push(issues, 'error', 'ENUM_INVALID', `无效的情绪标签：${String(tags.emotion)}`, `${path}.emotion`);
  }
}

function validateCandidateStructure(
  issues: ValidationIssue[],
  raw: unknown,
  path: string,
  options: {
    checkRefs: boolean;
    availableActions?: ReadonlySet<string>;
    /** 当前角色模型 Motion 提供的动作集合（这些动作无需 assetMapping.actions 映射） */
    modelActions?: ReadonlySet<string>;
    actionsTable?: Record<string, string>;
    emotionsTable?: Record<string, string>;
    effectsTable?: Record<string, string>;
    templateById?: Map<string, LineTemplate>;
    seenIds: Set<string>;
    seenSignatures: Map<string, string>;
  },
): void {
  if (!isRecord(raw)) {
    push(issues, 'error', 'CANDIDATE_INVALID', '演出候选必须是对象', path);
    return;
  }

  // id 与唯一性
  if (!isNonEmptyString(raw.id)) {
    push(issues, 'error', 'CANDIDATE_ID_INVALID', '候选 id 不能为空', `${path}.id`);
  } else if (options.seenIds.has(raw.id)) {
    push(issues, 'error', 'CANDIDATE_ID_DUPLICATE', `候选 id 重复：${raw.id}`, `${path}.id`);
  } else {
    options.seenIds.add(raw.id);
  }

  // 枚举字段
  const eventValid = isPerformanceEvent(raw.event);
  if (!eventValid) {
    push(issues, 'error', 'ENUM_INVALID', `无效的候选事件：${String(raw.event)}`, `${path}.event`);
  }
  const actionValid = isActionName(raw.action);
  if (!actionValid) {
    push(issues, 'error', 'ENUM_INVALID', `无效的候选动作：${String(raw.action)}`, `${path}.action`);
  } else if (options.availableActions && !options.availableActions.has(raw.action as string)) {
    push(
      issues,
      'error',
      'CANDIDATE_ACTION_UNAVAILABLE',
      `候选「${String(raw.id ?? '')}」的动作「${raw.action as string}」不在可用动作集合中`,
      `${path}.action`,
    );
  }
  const emotionValid = isPetEmotion(raw.emotion);
  if (!emotionValid) {
    push(issues, 'error', 'ENUM_INVALID', `无效的候选情绪：${String(raw.emotion)}`, `${path}.emotion`);
  }
  if (!isAffinityLevel(raw.minLevel)) {
    push(issues, 'error', 'ENUM_INVALID', `无效的最低关系阶段：${String(raw.minLevel)}`, `${path}.minLevel`);
  }

  // 特效列表
  const effectNames: string[] = [];
  if (raw.effects !== undefined) {
    if (!Array.isArray(raw.effects)) {
      push(issues, 'error', 'CANDIDATE_EFFECTS_INVALID', '候选 effects 必须是字符串数组', `${path}.effects`);
    } else {
      raw.effects.forEach((effect, index) => {
        if (!isNonEmptyString(effect)) {
          push(
            issues,
            'error',
            'CANDIDATE_EFFECTS_INVALID',
            '特效名必须是非空字符串',
            `${path}.effects[${index}]`,
          );
        } else {
          effectNames.push(effect);
        }
      });
    }
  }

  // 数值与布尔字段
  if (!isFiniteNumber(raw.weight) || raw.weight <= 0) {
    push(issues, 'error', 'CANDIDATE_WEIGHT', '候选权重必须是大于 0 的有限数字', `${path}.weight`);
  }
  if (!isFiniteNumber(raw.durationMs) || raw.durationMs < 500 || raw.durationMs > 6000) {
    push(issues, 'error', 'CANDIDATE_DURATION', '候选时长必须在 500~6000ms 之间', `${path}.durationMs`);
  }
  if (typeof raw.interruptible !== 'boolean') {
    push(
      issues,
      'error',
      'CANDIDATE_INTERRUPTIBLE_INVALID',
      'interruptible 必须是布尔值',
      `${path}.interruptible`,
    );
  }
  if (!isNonEmptyString(raw.cooldownKey) || raw.cooldownKey.trim().length > 64) {
    push(
      issues,
      'error',
      'CANDIDATE_COOLDOWN_KEY_INVALID',
      'cooldownKey 必须是非空字符串且不超过 64 个字符',
      `${path}.cooldownKey`,
    );
  }

  // 心情限制：提供时必须是非空数组且每个标签合法
  if (raw.moods !== undefined) {
    if (!Array.isArray(raw.moods)) {
      push(issues, 'error', 'CANDIDATE_MOODS_EMPTY', 'moods 提供时必须是心情标签数组', `${path}.moods`);
    } else if (raw.moods.length === 0) {
      push(
        issues,
        'error',
        'CANDIDATE_MOODS_EMPTY',
        'moods 不可为空数组；如需适用任意心情请移除该字段',
        `${path}.moods`,
      );
    } else {
      raw.moods.forEach((mood, index) => {
        if (!isMoodLabel(mood)) {
          push(issues, 'error', 'ENUM_INVALID', `无效的心情标签：${String(mood)}`, `${path}.moods[${index}]`);
        }
      });
    }
  }

  // 标签
  if (raw.tags !== undefined) {
    if (!Array.isArray(raw.tags) || raw.tags.some((tag) => typeof tag !== 'string' || tag.trim().length === 0)) {
      push(issues, 'error', 'CANDIDATE_TAGS_INVALID', 'tags 必须是非空字符串数组', `${path}.tags`);
    }
  }

  // 台词模板字段类型与引用
  let lineTemplateId: string | undefined;
  if (raw.lineTemplateId !== undefined) {
    if (typeof raw.lineTemplateId !== 'string') {
      push(
        issues,
        'error',
        'CANDIDATE_LINE_INVALID',
        'lineTemplateId 必须是字符串',
        `${path}.lineTemplateId`,
      );
    } else if (raw.lineTemplateId.trim().length > 0) {
      lineTemplateId = raw.lineTemplateId;
    }
  }

  if (options.checkRefs) {
    if (lineTemplateId === undefined) {
      push(issues, 'warn', 'CANDIDATE_NO_LINE', '候选未绑定台词模板，将走通用气泡', `${path}.lineTemplateId`);
    } else if (options.templateById && !options.templateById.has(lineTemplateId)) {
      push(
        issues,
        'error',
        'DANGLING_LINE_TEMPLATE',
        `候选引用了不存在的台词模板：${lineTemplateId}`,
        `${path}.lineTemplateId`,
      );
    } else {
      const template = options.templateById?.get(lineTemplateId);
      if (template && eventValid && template.eventType !== raw.event) {
        push(
          issues,
          'warn',
          'LINE_EVENT_MISMATCH',
          `候选事件「${String(raw.event)}」与台词模板事件「${template.eventType}」不一致`,
          `${path}.lineTemplateId`,
        );
      }
    }

    if (
      actionValid &&
      !hasOwnKey(options.actionsTable, raw.action as string) &&
      !options.modelActions?.has(raw.action as string)
    ) {
      push(
        issues,
        'error',
        'DANGLING_ACTION',
        `候选动作「${String(raw.action)}」未在 assetMapping.actions 或角色模型 Motion 中提供`,
        `${path}.action`,
      );
    }
    if (emotionValid && !hasOwnKey(options.emotionsTable, raw.emotion as string)) {
      push(
        issues,
        'error',
        'DANGLING_EMOTION',
        `候选情绪「${String(raw.emotion)}」未在 assetMapping.emotions 中配置`,
        `${path}.emotion`,
      );
    }
    for (const effect of effectNames) {
      if (!hasOwnKey(options.effectsTable, effect)) {
        push(
          issues,
          'error',
          'DANGLING_EFFECT',
          `候选特效「${effect}」未在 assetMapping.effects 中配置`,
          `${path}.effects`,
        );
      }
    }

    // 事件 + 动作 + 情绪 完全相同的候选给 warning，方便排查重复配置
    if (typeof raw.event === 'string' && typeof raw.action === 'string' && typeof raw.emotion === 'string') {
      const signature = `${raw.event}|${raw.action}|${raw.emotion}`;
      const firstId = options.seenSignatures.get(signature);
      if (firstId !== undefined) {
        push(
          issues,
          'warn',
          'CANDIDATE_DUPLICATE_SIGNATURE',
          `候选与 ${firstId} 的 event/action/emotion 相同（${raw.event}/${raw.action}/${raw.emotion}）`,
          path,
        );
      } else {
        options.seenSignatures.set(signature, String(raw.id ?? path));
      }
    }
  }
}

function validateTemplateStructure(
  issues: ValidationIssue[],
  raw: unknown,
  path: string,
  seenIds: Set<string>,
): void {
  if (!isRecord(raw)) {
    push(issues, 'error', 'LINE_TEMPLATE_INVALID', '台词模板必须是对象', path);
    return;
  }

  if (!isNonEmptyString(raw.id)) {
    push(issues, 'error', 'LINE_TEMPLATE_ID_INVALID', '台词模板 id 不能为空', `${path}.id`);
  } else if (seenIds.has(raw.id)) {
    push(issues, 'error', 'LINE_TEMPLATE_ID_DUPLICATE', `台词模板 id 重复：${raw.id}`, `${path}.id`);
  } else {
    seenIds.add(raw.id);
  }

  if (!isPerformanceEvent(raw.eventType)) {
    push(issues, 'error', 'ENUM_INVALID', `无效的台词事件类型：${String(raw.eventType)}`, `${path}.eventType`);
  }
  if (!isMoodLabel(raw.mood)) {
    push(issues, 'error', 'ENUM_INVALID', `无效的台词心情：${String(raw.mood)}`, `${path}.mood`);
  }
  if (!isAffinityLevel(raw.minLevel)) {
    push(issues, 'error', 'ENUM_INVALID', `无效的台词最低关系阶段：${String(raw.minLevel)}`, `${path}.minLevel`);
  }

  if (raw.tags !== undefined) {
    if (!Array.isArray(raw.tags) || raw.tags.some((tag) => typeof tag !== 'string' || tag.trim().length === 0)) {
      push(issues, 'error', 'LINE_TEMPLATE_TAGS_INVALID', 'tags 必须是非空字符串数组', `${path}.tags`);
    }
  }

  // 空文本 / 缺失 text 与 core validateTemplateFields 保持同一口径：error（core 会丢弃该模板）
  if (raw.text === undefined || raw.text === null) {
    push(issues, 'error', 'LINE_TEMPLATE_EMPTY_TEXT', '台词模板文本不能为空', `${path}.text`);
    return;
  }
  if (typeof raw.text !== 'string') {
    push(issues, 'error', 'LINE_TEMPLATE_TEXT_INVALID', '台词模板 text 必须是字符串', `${path}.text`);
    return;
  }
  if (raw.text.trim().length === 0) {
    push(issues, 'error', 'LINE_TEMPLATE_EMPTY_TEXT', '台词模板文本不能为空', `${path}.text`);
    return;
  }
  const placeholderResult = validatePlaceholders(raw.text);
  for (const token of placeholderResult.unknown) {
    push(
      issues,
      'error',
      'PLACEHOLDER_UNKNOWN',
      `台词模板包含未知占位符 {${token}}`,
      `${path}.text`,
    );
  }
}

function validateFallbackChainPatterns(
  issues: ValidationIssue[],
  chain: unknown,
  path: string,
  code: string,
): void {
  if (!Array.isArray(chain) || chain.length === 0) {
    push(issues, 'error', code, '素材回退链必须是非空字符串数组', path);
    return;
  }
  const normalized: string[] = [];
  chain.forEach((pattern, index) => {
    if (!isNonEmptyString(pattern)) {
      push(issues, 'error', code, '回退链条目必须是非空字符串', `${path}[${index}]`);
    } else {
      normalized.push(pattern.trim());
    }
  });
  if (normalized.length !== chain.length) return;
  const missing = REQUIRED_FALLBACK_PATTERNS.filter((required) => !normalized.includes(required));
  if (missing.length > 0) {
    push(
      issues,
      'error',
      code,
      `素材回退链缺少必需的基础模式：${missing.join('、')}`,
      path,
    );
  }
}

function validateMoodPatch(
  issues: ValidationIssue[],
  raw: unknown,
  path: string,
  requireAll: boolean,
): void {
  if (!isRecord(raw)) {
    push(issues, 'error', 'TUNING_INVALID', 'mood 必须是对象', path);
    return;
  }
  const fields: Array<[string, number, number]> = [
    ['step', 0, 1],
    ['inertia', 0, 1],
    ['decayPerMinute', 0, 1],
    ['baselineIntensity', 0, 1],
  ];
  for (const [key, min, max] of fields) {
    const value = raw[key];
    if (value === undefined) {
      if (requireAll) push(issues, 'error', 'TUNING_INVALID', `mood.${key} 缺失`, `${path}.${key}`);
      continue;
    }
    if (!isFiniteNumber(value) || value < min || value > max) {
      push(issues, 'error', 'TUNING_INVALID', `mood.${key} 必须在 ${min}~${max} 之间`, `${path}.${key}`);
    }
  }
}

function validateBondPatch(
  issues: ValidationIssue[],
  raw: unknown,
  path: string,
  requireAll: boolean,
): void {
  if (!isRecord(raw)) {
    push(issues, 'error', 'TUNING_INVALID', 'bond 必须是对象', path);
    return;
  }
  if (raw.interactionGain === undefined) {
    if (requireAll) push(issues, 'error', 'TUNING_INVALID', 'bond.interactionGain 缺失', `${path}.interactionGain`);
  } else if (!isFiniteNumber(raw.interactionGain) || raw.interactionGain <= 0) {
    push(issues, 'error', 'TUNING_INVALID', 'bond.interactionGain 必须是大于 0 的有限数字', `${path}.interactionGain`);
  }
  if (raw.promoteCooldownMs === undefined) {
    if (requireAll) push(issues, 'error', 'TUNING_INVALID', 'bond.promoteCooldownMs 缺失', `${path}.promoteCooldownMs`);
  } else if (!isFiniteNumber(raw.promoteCooldownMs) || raw.promoteCooldownMs < 0) {
    push(issues, 'error', 'TUNING_INVALID', 'bond.promoteCooldownMs 必须是非负有限数字', `${path}.promoteCooldownMs`);
  }

  if (raw.thresholds === undefined) {
    if (requireAll) push(issues, 'error', 'TUNING_INVALID', 'bond.thresholds 缺失', `${path}.thresholds`);
    return;
  }
  if (!isRecord(raw.thresholds)) {
    push(issues, 'error', 'TUNING_INVALID', 'bond.thresholds 必须是对象', `${path}.thresholds`);
    return;
  }
  const familiar = raw.thresholds.familiar;
  const trusted = raw.thresholds.trusted;
  const close = raw.thresholds.close;
  let allValid = true;
  for (const [key, value] of [
    ['familiar', familiar],
    ['trusted', trusted],
    ['close', close],
  ] as const) {
    if (!isFiniteNumber(value) || value < 0 || value > 100) {
      push(issues, 'error', 'TUNING_INVALID', `bond.thresholds.${key} 必须在 0~100 之间`, `${path}.thresholds.${key}`);
      allValid = false;
    }
  }
  if (
    allValid &&
    isFiniteNumber(familiar) &&
    isFiniteNumber(trusted) &&
    isFiniteNumber(close) &&
    !(familiar < trusted && trusted < close)
  ) {
    push(
      issues,
      'error',
      'TUNING_INVALID',
      'bond.thresholds 必须满足 familiar < trusted < close',
      `${path}.thresholds`,
    );
  }
}

function validateBeats(
  issues: ValidationIssue[],
  raw: unknown,
  path: string,
  requireAllEvents: boolean,
): void {
  if (!isRecord(raw)) {
    push(issues, 'error', 'TUNING_INVALID', 'defaultBeats 必须是对象', path);
    return;
  }
  for (const key of Object.keys(raw)) {
    if (!isPerformanceEvent(key)) {
      push(issues, 'error', 'TUNING_INVALID', `defaultBeats 包含未知事件：${key}`, `${path}.${key}`);
    }
  }
  for (const event of PERFORMANCE_EVENTS) {
    const beat = raw[event];
    const beatPath = `${path}.${event}`;
    if (beat === undefined) {
      if (requireAllEvents) push(issues, 'error', 'TUNING_INVALID', `defaultBeats 缺少事件 ${event}`, beatPath);
      continue;
    }
    if (!isRecord(beat)) {
      push(issues, 'error', 'TUNING_INVALID', `defaultBeats.${event} 必须是对象`, beatPath);
      continue;
    }
    for (const field of KNOWN_BEAT_FIELDS) {
      const value = beat[field];
      if (value === undefined) {
        if (requireAllEvents) {
          push(issues, 'error', 'TUNING_INVALID', `defaultBeats.${event}.${field} 缺失`, `${beatPath}.${field}`);
        }
        continue;
      }
      if (!isFiniteNumber(value) || value < 0) {
        push(
          issues,
          'error',
          'TUNING_INVALID',
          `defaultBeats.${event}.${field} 必须是非负有限数字`,
          `${beatPath}.${field}`,
        );
      }
    }
  }
}

function validateTuningShape(
  issues: ValidationIssue[],
  raw: unknown,
  path: string,
  options: { requireAllTopLevel: boolean; requireBeatsForAllEvents: boolean },
): void {
  if (!isRecord(raw)) {
    if (raw === undefined || raw === null) {
      if (options.requireAllTopLevel) {
        push(issues, 'error', 'TUNING_INVALID', 'tuning 必须是对象', path);
      }
      return;
    }
    push(issues, 'error', 'TUNING_INVALID', '调优参数必须是对象', path);
    return;
  }

  if (raw.mood !== undefined) validateMoodPatch(issues, raw.mood, `${path}.mood`, false);
  if (raw.bond !== undefined) validateBondPatch(issues, raw.bond, `${path}.bond`, false);

  const requiredTopLevel =
    options.requireAllTopLevel
      ? REQUIRED_TUNING_FILE_FIELDS
      : ([] as readonly string[]);
  for (const field of requiredTopLevel) {
    if (raw[field] === undefined) {
      push(issues, 'error', 'TUNING_INVALID', `调优参数缺少 ${field}`, `${path}.${field}`);
    }
  }

  if (raw.candidateCooldownWindow !== undefined) {
    const value = raw.candidateCooldownWindow;
    if (!isFiniteNumber(value) || !Number.isInteger(value) || value < 0 || value > 200) {
      push(
        issues,
        'error',
        'TUNING_INVALID',
        'candidateCooldownWindow 必须是 0~200 的整数',
        `${path}.candidateCooldownWindow`,
      );
    }
  }
  if (raw.cooldownWeightFactor !== undefined) {
    const value = raw.cooldownWeightFactor;
    if (!isFiniteNumber(value) || value < 0 || value > 1) {
      push(issues, 'error', 'TUNING_INVALID', 'cooldownWeightFactor 必须在 0~1 之间', `${path}.cooldownWeightFactor`);
    }
  }
  if (raw.maxSegmentDurationMs !== undefined) {
    const value = raw.maxSegmentDurationMs;
    if (!isFiniteNumber(value) || value < 500) {
      push(issues, 'error', 'TUNING_INVALID', 'maxSegmentDurationMs 必须 >= 500', `${path}.maxSegmentDurationMs`);
    }
  }
  if (raw.progressIntervalMs !== undefined) {
    const value = raw.progressIntervalMs;
    if (!isFiniteNumber(value) || value < 1000) {
      push(issues, 'error', 'TUNING_INVALID', 'progressIntervalMs 必须 >= 1000', `${path}.progressIntervalMs`);
    }
  }
  if (raw.idleLowFrequencyAfterMs !== undefined) {
    const value = raw.idleLowFrequencyAfterMs;
    if (!isFiniteNumber(value) || value < 1000) {
      push(
        issues,
        'error',
        'TUNING_INVALID',
        'idleLowFrequencyAfterMs 必须 >= 1000',
        `${path}.idleLowFrequencyAfterMs`,
      );
    }
  }
  if (raw.bubbleDurationMs !== undefined) {
    const value = raw.bubbleDurationMs;
    if (!isFiniteNumber(value) || value <= 0) {
      push(issues, 'error', 'TUNING_INVALID', 'bubbleDurationMs 必须大于 0', `${path}.bubbleDurationMs`);
    }
  }
  if (raw.failureEscalation !== undefined) {
    const value = raw.failureEscalation;
    if (!Array.isArray(value) || value.length !== 3 || !value.every(isMoodLabel)) {
      push(
        issues,
        'error',
        'TUNING_INVALID',
        'failureEscalation 必须是长度 3 的合法心情标签数组',
        `${path}.failureEscalation`,
      );
    }
  }
  if (raw.defaultBeats !== undefined) {
    validateBeats(issues, raw.defaultBeats, `${path}.defaultBeats`, options.requireBeatsForAllEvents);
  }
  if (raw.assetFallbackChain !== undefined) {
    validateFallbackChainPatterns(issues, raw.assetFallbackChain, `${path}.assetFallbackChain`, 'TUNING_INVALID');
  }
  if (raw.fallbackLine !== undefined) {
    if (!isNonEmptyString(raw.fallbackLine)) {
      push(issues, 'error', 'TUNING_INVALID', 'fallbackLine 必须是非空字符串', `${path}.fallbackLine`);
    }
  }
}

// ─────────────────────────────────────────────────────────────
// 工程校验
// ─────────────────────────────────────────────────────────────

function validateProjectNameAndVersion(project: EditorProject, issues: ValidationIssue[]): void {
  if (typeof project.name !== 'string' || project.name.trim().length === 0) {
    push(issues, 'error', 'PROJECT_NAME_EMPTY', '工程名称不能为空', 'name');
  }
  if (typeof project.formatVersion !== 'string' || project.formatVersion.trim().length === 0) {
    push(issues, 'error', 'FORMAT_VERSION_MISMATCH', '工程缺少 formatVersion', 'formatVersion');
  } else if (project.formatVersion !== EDITOR_FORMAT_VERSION) {
    push(
      issues,
      'error',
      'FORMAT_VERSION_MISMATCH',
      `工程 formatVersion「${project.formatVersion}」与当前版本「${EDITOR_FORMAT_VERSION}」不匹配`,
      'formatVersion',
    );
  }
}

export function validateProject(project: EditorProject): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  validateProjectNameAndVersion(project, issues);

  const frames = Array.isArray(project.frames) ? project.frames : [];
  const sources = Array.isArray(project.sources) ? project.sources : [];
  const animations = Array.isArray(project.animations) ? project.animations : [];
  const candidates = Array.isArray(project.candidates) ? project.candidates : [];
  const templates = Array.isArray(project.lineTemplates) ? project.lineTemplates : [];

  void sources; // 原画存在性不作为本轮校验必需项，图集构建阶段给出 warning

  // ── 帧 ──
  if (frames.length === 0) {
    push(issues, 'error', 'NO_FRAMES', '工程没有任何帧，无法导出图集', 'frames');
  }
  const frameIds = new Set<string>();
  const frameNames = new Map<string, string>();
  const frameById = new Map<string, (typeof frames)[number]>();
  const globalSizes = new Set<string>();

  frames.forEach((frame, index) => {
    const path = `frames[${index}]`;
    if (isNonEmptyString(frame.id)) {
      if (frameIds.has(frame.id)) {
        push(issues, 'error', 'FRAME_ID_DUPLICATE', `帧 id 重复：${frame.id}`, `${path}.id`);
      } else {
        frameIds.add(frame.id);
        frameById.set(frame.id, frame);
      }
    } else {
      push(issues, 'error', 'FRAME_ID_INVALID', '帧 id 不能为空', `${path}.id`);
    }

    if (!isNonEmptyString(frame.name)) {
      push(issues, 'error', 'FRAME_NAME_EMPTY', '帧名不能为空', `${path}.name`);
    } else {
      const trimmedName = frame.name.trim();
      const firstId = frameNames.get(trimmedName);
      if (firstId !== undefined) {
        push(
          issues,
          'error',
          'FRAME_NAME_DUPLICATE',
          `帧名重复：「${trimmedName}」（与 ${firstId} 冲突）`,
          `${path}.name`,
        );
      } else {
        frameNames.set(trimmedName, String(frame.id ?? path));
      }
      if (!FRAME_NAME_PATTERN.test(frame.name)) {
        push(
          issues,
          'warn',
          'FRAME_NAME_INVALID',
          `帧名「${frame.name}」包含建议避免的字符（仅建议字母、数字、下划线、连字符与中文）`,
          `${path}.name`,
        );
      }
    }

    if (!isFiniteNumber(frame.w) || !isFiniteNumber(frame.h) || frame.w <= 0 || frame.h <= 0) {
      push(issues, 'error', 'FRAME_SIZE_INVALID', '帧宽高必须是大于 0 的有限数字', `${path}`);
    } else {
      globalSizes.add(`${frame.w}x${frame.h}`);
    }

    if (
      !isRecord(frame.anchor) ||
      !isFiniteNumber(frame.anchor.x) ||
      !isFiniteNumber(frame.anchor.y) ||
      frame.anchor.x < 0 ||
      frame.anchor.x > 1 ||
      frame.anchor.y < 0 ||
      frame.anchor.y > 1
    ) {
      push(issues, 'error', 'FRAME_ANCHOR_INVALID', '锚点 anchor 的 x/y 必须在 0~1 之间', `${path}.anchor`);
    }
  });

  // ── 动画 ──
  const referencedFrameIds = new Set<string>();
  const animationIds = new Set<string>();
  const animationNames = new Set<string>();
  let anyAnimationSizeError = false;
  const actionsTable = project.assetMapping?.actions;
  const emotionsTable = project.assetMapping?.emotions;

  animations.forEach((animation, index) => {
    const path = `animations[${index}]`;

    if (isNonEmptyString(animation.id)) {
      if (animationIds.has(animation.id)) {
        push(issues, 'error', 'ANIMATION_ID_DUPLICATE', `动画 id 重复：${animation.id}`, `${path}.id`);
      } else {
        animationIds.add(animation.id);
      }
    } else {
      push(issues, 'error', 'ANIMATION_ID_INVALID', '动画 id 不能为空', `${path}.id`);
    }

    if (!isNonEmptyString(animation.name)) {
      push(issues, 'error', 'ANIMATION_NAME_EMPTY', '动画名不能为空', `${path}.name`);
    } else {
      const trimmedName = animation.name.trim();
      if (animationNames.has(trimmedName)) {
        push(issues, 'error', 'ANIMATION_NAME_DUPLICATE', `动画名重复：${trimmedName}`, `${path}.name`);
      } else {
        animationNames.add(trimmedName);
      }
    }

    const frameIdList = Array.isArray(animation.frameIds) ? animation.frameIds : [];
    if (frameIdList.length === 0) {
      push(issues, 'error', 'ANIMATION_EMPTY', `动画「${animation.name || path}」没有包含任何帧`, `${path}.frameIds`);
    } else {
      const seenInAnimation = new Set<string>();
      const sizesInAnimation = new Set<string>();
      frameIdList.forEach((frameId, frameIndex) => {
        if (!isNonEmptyString(frameId)) {
          push(issues, 'error', 'ANIMATION_FRAME_MISSING', '动画帧引用 id 为空', `${path}.frameIds[${frameIndex}]`);
          return;
        }
        referencedFrameIds.add(frameId);
        if (seenInAnimation.has(frameId)) {
          push(
            issues,
            'warn',
            'ANIMATION_FRAME_DUPLICATE',
            `动画「${animation.name}」重复引用帧：${frameId}`,
            `${path}.frameIds[${frameIndex}]`,
          );
        }
        seenInAnimation.add(frameId);
        const frame = frameById.get(frameId);
        if (!frame) {
          push(
            issues,
            'error',
            'ANIMATION_FRAME_MISSING',
            `动画「${animation.name}」引用了不存在的帧：${frameId}`,
            `${path}.frameIds[${frameIndex}]`,
          );
        } else if (isFiniteNumber(frame.w) && isFiniteNumber(frame.h)) {
          sizesInAnimation.add(`${frame.w}x${frame.h}`);
        }
      });
      if (sizesInAnimation.size > 1) {
        push(
          issues,
          'error',
          'FRAME_SIZE_MISMATCH',
          `动画「${animation.name}」内的帧尺寸不一致：${Array.from(sizesInAnimation).join('、')}`,
          `${path}.frameIds`,
        );
        anyAnimationSizeError = true;
      }
    }

    if (!isFiniteNumber(animation.fps) || animation.fps <= 0 || animation.fps > 60) {
      push(issues, 'error', 'ANIMATION_FPS_INVALID', '动画 fps 必须在 (0, 60] 范围内', `${path}.fps`);
    }

    if (typeof animation.loop !== 'boolean') {
      push(issues, 'error', 'ANIMATION_LOOP_INVALID', '动画 loop 必须是布尔值', `${path}.loop`);
    }

    if (animation.loopCount !== undefined) {
      if (!isFiniteNumber(animation.loopCount) || !Number.isInteger(animation.loopCount) || animation.loopCount < 1) {
        push(
          issues,
          'error',
          'ANIMATION_LOOP_COUNT_INVALID',
          'loopCount 提供时必须是 >= 1 的整数',
          `${path}.loopCount`,
        );
      }
    }

    if (animation.frameDurations !== undefined) {
      if (!Array.isArray(animation.frameDurations)) {
        push(
          issues,
          'error',
          'FRAME_DURATIONS_MISMATCH',
          'frameDurations 提供时必须是数组',
          `${path}.frameDurations`,
        );
      } else {
        if (animation.frameDurations.length !== frameIdList.length) {
          push(
            issues,
            'error',
            'FRAME_DURATIONS_MISMATCH',
            'frameDurations 长度必须与 frameIds 一致',
            `${path}.frameDurations`,
          );
        }
        animation.frameDurations.forEach((duration, durationIndex) => {
          if (!isFiniteNumber(duration) || duration <= 0) {
            push(
              issues,
              'error',
              'FRAME_DURATIONS_INVALID',
              '单帧时长必须是大于 0 的有限数字',
              `${path}.frameDurations[${durationIndex}]`,
            );
          }
        });
      }
    }

    validateAnimationTags(issues, animation.tags, `${path}.tags`);

    const tags = isRecord(animation.tags) ? animation.tags : undefined;
    if (tags && isPetAction(tags.action) && actionsTable && !hasOwnKey(actionsTable, tags.action)) {
      push(
        issues,
        'warn',
        'ANIMATION_ACTION_UNMAPPED',
        `动画标签动作「${tags.action}」未在 assetMapping.actions 中配置`,
        `${path}.tags.action`,
      );
    }
    if (tags && isPetEmotion(tags.emotion) && emotionsTable && !hasOwnKey(emotionsTable, tags.emotion)) {
      push(
        issues,
        'warn',
        'ANIMATION_EMOTION_UNMAPPED',
        `动画标签情绪「${tags.emotion}」未在 assetMapping.emotions 中配置`,
        `${path}.tags.emotion`,
      );
    }
  });

  // 跨工程帧尺寸不一致：仅在没有同动画尺寸错误时给 warning，避免重复噪声
  if (!anyAnimationSizeError && globalSizes.size > 1) {
    push(
      issues,
      'warn',
      'FRAME_SIZE_MISMATCH',
      `工程内存在多种帧尺寸：${Array.from(globalSizes).join('、')}，请确认是否需要统一`,
      'frames',
    );
  }

  // 未使用帧
  frames.forEach((frame, index) => {
    if (isNonEmptyString(frame.id) && !referencedFrameIds.has(frame.id)) {
      push(
        issues,
        'warn',
        'FRAME_UNUSED',
        `帧「${frame.name || frame.id}」未被任何动画引用`,
        `frames[${index}]`,
      );
    }
  });

  // ── 台词模板 ──
  const templateSeenIds = new Set<string>();
  const templateById = new Map<string, LineTemplate>();
  templates.forEach((template, index) => {
    validateTemplateStructure(issues, template, `lineTemplates[${index}]`, templateSeenIds);
    if (isNonEmptyString(template.id) && !templateById.has(template.id)) {
      templateById.set(template.id, template);
    }
  });

  // ── 候选 ──
  const candidateSeenIds = new Set<string>();
  const candidateSeenSignatures = new Map<string, string>();
  const candidateEvents = new Set<PerformanceEvent>();
  // 合并动作目录：模型 Motion 提供的 action 可直接作为候选动作，无需素材映射
  const modelActions = getModelActionNameSet(project.characterModel?.document);
  candidates.forEach((candidate, index) => {
    validateCandidateStructure(issues, candidate, `candidates[${index}]`, {
      checkRefs: true,
      modelActions,
      actionsTable,
      emotionsTable,
      effectsTable: project.assetMapping?.effects,
      templateById,
      seenIds: candidateSeenIds,
      seenSignatures: candidateSeenSignatures,
    });
    if (isRecord(candidate) && isPerformanceEvent(candidate.event)) {
      candidateEvents.add(candidate.event);
    }
  });

  // 候选涉及的事件应至少有一条台词模板（否则只能走通用气泡）
  if (candidateEvents.size > 0) {
    const templateEvents = new Set(templates.map((template) => template.eventType).filter(isPerformanceEvent));
    for (const event of candidateEvents) {
      if (!templateEvents.has(event)) {
        push(
          issues,
          'warn',
          'LINE_TEMPLATE_EVENT_MISSING',
          `事件「${event}」已有候选但没有任何台词模板`,
          'lineTemplates',
        );
      }
    }
  }

  // ── 素材映射 ──
  validateAssetMapping(project, frames, animations, candidates, issues);

  // ── 调优覆盖 ──
  validateTuningShape(issues, project.tuningOverride, 'tuningOverride', {
    requireAllTopLevel: false,
    requireBeatsForAllEvents: false,
  });

  // ── 演出全外置内容 ──
  const contentResult = validatePerformanceContent(project.performanceContent);
  for (const item of contentResult.errors) {
    push(
      issues,
      'error',
      'PERFORMANCE_CONTENT_INVALID',
      item.message,
      item.path ? `performanceContent.${item.path}` : 'performanceContent',
    );
  }
  for (const item of contentResult.warnings) {
    push(
      issues,
      'warn',
      'PERFORMANCE_CONTENT_WARN',
      item.message,
      item.path ? `performanceContent.${item.path}` : 'performanceContent',
    );
  }

  // ── 分层变形（P2 预留） ──
  const deformRaw: unknown = project.deform;
  if (isRecord(deformRaw) && deformRaw.enabled === true) {
    push(
      issues,
      'warn',
      'DEFORM_RESERVED_DISABLED',
      '分层变形为 P2 预留，v1 导出与运行时不会使用；请保持 enabled 为 false',
      'deform.enabled',
    );
  }

  return issues;
}

function buildExpandedKeySet(
  kind: 'action' | 'emotion' | 'effect',
  names: readonly string[],
  moodsByIndex: ReadonlyArray<readonly MoodLabel[] | undefined>,
  chain: readonly string[],
): Set<string> {
  const used = new Set<string>();
  // 基础 idle 回退键始终视为可能被使用
  used.add(`${kind}:idle`);
  if (kind === 'action' || kind === 'emotion') used.add('idle');
  names.forEach((name, index) => {
    used.add(name);
    const moods = moodsByIndex[index] ?? MOOD_LABELS;
    for (const mood of moods) {
      for (const pattern of chain) {
        if (!isNonEmptyString(pattern)) continue;
        const expanded = pattern
          .split('{kind}')
          .join(kind)
          .split('{mood}')
          .join(mood)
          .split('{name}')
          .join(name);
        used.add(expanded);
      }
    }
    for (const pattern of chain) {
      if (!isNonEmptyString(pattern)) continue;
      const expanded = pattern.split('{kind}').join(kind).split('{name}').join(name);
      if (!expanded.includes('{mood}')) used.add(expanded);
    }
  });
  return used;
}

function validateAssetMapping(
  project: EditorProject,
  frames: EditorProject['frames'],
  animations: EditorProject['animations'],
  candidates: EditorProject['candidates'],
  issues: ValidationIssue[],
): void {
  void frames;
  const mapping: unknown = project.assetMapping;
  if (!isRecord(mapping)) {
    push(issues, 'error', 'MAPPING_INVALID', 'assetMapping 必须是对象', 'assetMapping');
    return;
  }

  const tables: Array<['actions' | 'emotions' | 'effects', string]> = [
    ['actions', '动作'],
    ['emotions', '情绪'],
    ['effects', '特效'],
  ];
  const validTables: Partial<Record<'actions' | 'emotions' | 'effects', Record<string, string>>> = {};

  for (const [kind, label] of tables) {
    const table = mapping[kind];
    if (!isRecord(table)) {
      push(issues, 'error', 'MAPPING_INVALID', `${label}映射表必须是对象`, `assetMapping.${kind}`);
      continue;
    }
    const normalized: Record<string, string> = {};
    for (const [key, value] of Object.entries(table)) {
      if (!isNonEmptyString(key)) {
        push(issues, 'error', 'MAPPING_INVALID', `${label}映射键不能为空`, `assetMapping.${kind}`);
        continue;
      }
      if (!isNonEmptyString(value)) {
        push(issues, 'error', 'MAPPING_VALUE_EMPTY', `${label}映射「${key}」的资源值不能为空`, `assetMapping.${kind}.${key}`);
      }
      normalized[key] = typeof value === 'string' ? value : '';
    }
    validTables[kind] = normalized;
  }

  validateFallbackChainPatterns(issues, mapping.fallbackChain, 'assetMapping.fallbackChain', 'FALLBACK_CHAIN_INVALID');
  const chain = Array.isArray(mapping.fallbackChain)
    ? mapping.fallbackChain.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];

  // 统计使用中的映射键
  const actionNames: string[] = [];
  const actionMoods: Array<readonly MoodLabel[] | undefined> = [];
  const emotionNames: string[] = [];
  const emotionMoods: Array<readonly MoodLabel[] | undefined> = [];
  const effectNames: string[] = [];
  const effectMoods: Array<readonly MoodLabel[] | undefined> = [];

  for (const candidate of candidates) {
    if (!isRecord(candidate)) continue;
    const candidateMoods = Array.isArray(candidate.moods) ? candidate.moods.filter(isMoodLabel) : undefined;
    if (isNonEmptyString(candidate.action)) {
      actionNames.push(candidate.action);
      actionMoods.push(candidateMoods && candidateMoods.length > 0 ? candidateMoods : undefined);
    }
    if (isNonEmptyString(candidate.emotion)) {
      emotionNames.push(candidate.emotion);
      emotionMoods.push(candidateMoods && candidateMoods.length > 0 ? candidateMoods : undefined);
    }
    if (Array.isArray(candidate.effects)) {
      for (const effect of candidate.effects) {
        if (isNonEmptyString(effect)) {
          effectNames.push(effect);
          effectMoods.push(candidateMoods && candidateMoods.length > 0 ? candidateMoods : undefined);
        }
      }
    }
  }
  for (const animation of animations) {
    if (!isRecord(animation) || !isRecord(animation.tags)) continue;
    const mood = isMoodLabel(animation.tags.mood) ? [animation.tags.mood] : undefined;
    if (isPetAction(animation.tags.action)) {
      actionNames.push(animation.tags.action);
      actionMoods.push(mood);
    }
    if (isPetEmotion(animation.tags.emotion)) {
      emotionNames.push(animation.tags.emotion);
      emotionMoods.push(mood);
    }
  }

  const usedActions = buildExpandedKeySet('action', actionNames, actionMoods, chain);
  const usedEmotions = buildExpandedKeySet('emotion', emotionNames, emotionMoods, chain);
  const usedEffects = buildExpandedKeySet('effect', effectNames, effectMoods, chain);

  const usedByKind: Record<'actions' | 'emotions' | 'effects', Set<string>> = {
    actions: usedActions,
    emotions: usedEmotions,
    effects: usedEffects,
  };
  for (const [kind] of tables) {
    const table = validTables[kind];
    if (!table) continue;
    for (const key of Object.keys(table)) {
      if (!usedByKind[kind].has(key)) {
        push(
          issues,
          'warn',
          'MAPPING_UNUSED',
          `映射键「${key}」未被任何候选、动画标签或回退链使用`,
          `assetMapping.${kind}.${key}`,
        );
      }
    }
  }
}

// ─────────────────────────────────────────────────────────────
// 导出文件校验
// ─────────────────────────────────────────────────────────────

function validateFormatVersion(formatVersion: unknown, path: string, issues: ValidationIssue[]): void {
  if (typeof formatVersion !== 'string' || formatVersion !== EDITOR_FORMAT_VERSION) {
    push(
      issues,
      'error',
      'FORMAT_VERSION_MISMATCH',
      `formatVersion 必须为「${EDITOR_FORMAT_VERSION}」，实际为「${String(formatVersion)}」`,
      path,
    );
  }
}

export interface ValidatePerformancePoolOptions {
  /** 可用动作集合（含模型 Motion 动作）；缺省为内置动作集合 */
  availableActions?: Iterable<string>;
  /** 当前角色模型 Motion 提供的动作集合（用于区分悬空映射） */
  modelActions?: Iterable<string>;
}

export function validatePerformancePoolFile(
  file: PerformancePoolFile,
  options?: ValidatePerformancePoolOptions,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const raw: unknown = file;
  if (!isRecord(raw)) {
    push(issues, 'error', 'POOL_INVALID', '候选池文件必须是对象');
    return issues;
  }
  validateFormatVersion(raw.formatVersion, 'formatVersion', issues);
  if (!Array.isArray(raw.candidates)) {
    push(issues, 'error', 'POOL_CANDIDATES_INVALID', '候选池文件缺少 candidates 数组', 'candidates');
    return issues;
  }
  const seenIds = new Set<string>();
  const seenSignatures = new Map<string, string>();
  const modelActions = options?.modelActions ? new Set<string>(options.modelActions) : undefined;
  const availableActions = new Set<string>(
    options?.availableActions ?? [...PET_ACTIONS, ...(modelActions ?? [])],
  );
  raw.candidates.forEach((candidate, index) => {
    validateCandidateStructure(issues, candidate, `candidates[${index}]`, {
      checkRefs: false,
      availableActions,
      ...(modelActions ? { modelActions } : {}),
      seenIds,
      seenSignatures,
    });
  });
  return issues;
}

export function validateLineTemplatesFile(file: LineTemplateFile): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const raw: unknown = file;
  if (!isRecord(raw)) {
    push(issues, 'error', 'LINE_TEMPLATES_INVALID', '台词模板文件必须是对象');
    return issues;
  }
  validateFormatVersion(raw.formatVersion, 'formatVersion', issues);
  if (!Array.isArray(raw.templates)) {
    push(issues, 'error', 'LINE_TEMPLATES_ARRAY_INVALID', '台词模板文件缺少 templates 数组', 'templates');
    return issues;
  }
  const seenIds = new Set<string>();
  raw.templates.forEach((template, index) => {
    validateTemplateStructure(issues, template, `templates[${index}]`, seenIds);
  });
  return issues;
}

export function validateTuningFile(file: PerformanceTuningFile): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const raw: unknown = file;
  if (!isRecord(raw)) {
    push(issues, 'error', 'TUNING_INVALID', '调优文件必须是对象');
    return issues;
  }
  validateFormatVersion(raw.formatVersion, 'formatVersion', issues);
  if (!isRecord(raw.tuning)) {
    push(issues, 'error', 'TUNING_INVALID', '调优文件缺少 tuning 对象', 'tuning');
    return issues;
  }
  validateTuningShape(issues, raw.tuning, 'tuning', {
    requireAllTopLevel: true,
    requireBeatsForAllEvents: true,
  });
  return issues;
}

export function validatePerformanceContentFile(file: PerformanceContentFile): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const raw: unknown = file;
  if (!isRecord(raw)) {
    push(issues, 'error', 'PERFORMANCE_CONTENT_INVALID', '演出内容文件必须是对象');
    return issues;
  }
  validateFormatVersion(raw.formatVersion, 'formatVersion', issues);
  if (!isRecord(raw.content)) {
    push(issues, 'error', 'PERFORMANCE_CONTENT_INVALID', '演出内容文件缺少 content 对象', 'content');
    return issues;
  }
  const result = validatePerformanceContent(raw.content);
  for (const item of result.errors) {
    push(
      issues,
      'error',
      'PERFORMANCE_CONTENT_INVALID',
      item.message,
      item.path ? `content.${item.path}` : 'content',
    );
  }
  for (const item of result.warnings) {
    push(
      issues,
      'warn',
      'PERFORMANCE_CONTENT_WARN',
      item.message,
      item.path ? `content.${item.path}` : 'content',
    );
  }
  return issues;
}

export function validateAtlasDocument(doc: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!isRecord(doc)) {
    push(issues, 'error', 'ATLAS_INVALID', '图集文档必须是对象');
    return issues;
  }

  // meta
  let metaWidth = 0;
  let metaHeight = 0;
  if (!isRecord(doc.meta)) {
    push(issues, 'error', 'ATLAS_META_INVALID', '图集缺少 meta 对象', 'meta');
  } else {
    const meta = doc.meta;
    if (!isNonEmptyString(meta.image)) {
      push(issues, 'error', 'ATLAS_META_INVALID', 'meta.image 必须是非空字符串', 'meta.image');
    }
    if (!isFiniteNumber(meta.width) || meta.width <= 0) {
      push(issues, 'error', 'ATLAS_META_INVALID', 'meta.width 必须是大于 0 的有限数字', 'meta.width');
    } else {
      metaWidth = meta.width;
    }
    if (!isFiniteNumber(meta.height) || meta.height <= 0) {
      push(issues, 'error', 'ATLAS_META_INVALID', 'meta.height 必须是大于 0 的有限数字', 'meta.height');
    } else {
      metaHeight = meta.height;
    }
    if (typeof meta.version !== 'string' || meta.version.trim().length === 0) {
      push(issues, 'error', 'FORMAT_VERSION_MISMATCH', 'meta.version 必须是非空版本字符串', 'meta.version');
    } else if (!meta.version.startsWith('1.')) {
      push(
        issues,
        'error',
        'FORMAT_VERSION_MISMATCH',
        `图集格式主版本不受支持：${meta.version}`,
        'meta.version',
      );
    }
  }

  // frames
  const frameNames = new Set<string>();
  const frameRects: Array<{ name: string; rect: { x: number; y: number; w: number; h: number } }> = [];
  if (!Array.isArray(doc.frames)) {
    push(issues, 'error', 'ATLAS_FRAMES_INVALID', '图集缺少 frames 数组', 'frames');
  } else {
    if (doc.frames.length === 0) {
      push(issues, 'error', 'NO_FRAMES', '图集中没有任何帧', 'frames');
    }
    doc.frames.forEach((rawFrame, index) => {
      const path = `frames[${index}]`;
      if (!isRecord(rawFrame)) {
        push(issues, 'error', 'ATLAS_FRAME_INVALID', '图集帧必须是对象', path);
        return;
      }
      const name = rawFrame.name;
      if (!isNonEmptyString(name)) {
        push(issues, 'error', 'ATLAS_FRAME_INVALID', '图集帧名必须是非空字符串', `${path}.name`);
      } else if (frameNames.has(name)) {
        push(issues, 'error', 'FRAME_NAME_DUPLICATE', `图集帧名重复：${name}`, `${path}.name`);
      } else {
        frameNames.add(name);
      }

      const x = rawFrame.x;
      const y = rawFrame.y;
      const w = rawFrame.w;
      const h = rawFrame.h;
      const geometryValid =
        isFiniteNumber(x) && isFiniteNumber(y) && isFiniteNumber(w) && isFiniteNumber(h) && w > 0 && h > 0;
      if (!geometryValid) {
        push(issues, 'error', 'ATLAS_FRAME_INVALID', '图集帧坐标与宽高必须为有效数字且宽高大于 0', path);
      } else {
        if (x < 0 || y < 0 || (metaWidth > 0 && x + w > metaWidth) || (metaHeight > 0 && y + h > metaHeight)) {
          push(
            issues,
            'error',
            'ATLAS_FRAME_OUT_OF_BOUNDS',
            `图集帧「${String(name)}」超出图集范围 ${metaWidth}x${metaHeight}`,
            path,
          );
        }
        if (isNonEmptyString(name)) {
          frameRects.push({ name, rect: { x, y, w, h } });
        }
      }

      if (rawFrame.anchor !== undefined) {
        const anchor = rawFrame.anchor;
        if (
          !isRecord(anchor) ||
          !isFiniteNumber(anchor.x) ||
          !isFiniteNumber(anchor.y) ||
          anchor.x < 0 ||
          anchor.x > 1 ||
          anchor.y < 0 ||
          anchor.y > 1
        ) {
          push(issues, 'error', 'FRAME_ANCHOR_INVALID', '锚点 anchor 的 x/y 必须在 0~1 之间', `${path}.anchor`);
        }
      }
      if (rawFrame.source !== undefined && !isNonEmptyString(rawFrame.source)) {
        push(issues, 'error', 'ATLAS_FRAME_INVALID', 'source 提供时必须是非空字符串', `${path}.source`);
      }
    });
  }

  // 重叠检查（warning）
  for (let i = 0; i < frameRects.length; i += 1) {
    const a = frameRects[i];
    if (!a) continue;
    for (let j = i + 1; j < frameRects.length; j += 1) {
      const b = frameRects[j];
      if (!b) continue;
      if (rectsOverlap(a.rect, b.rect)) {
        push(
          issues,
          'warn',
          'ATLAS_FRAME_OVERLAP',
          `图集帧「${a.name}」与「${b.name}」区域重叠`,
          'frames',
        );
      }
    }
  }

  // animations
  const animationNames = new Set<string>();
  if (!Array.isArray(doc.animations)) {
    push(issues, 'error', 'ATLAS_ANIMATIONS_INVALID', '图集缺少 animations 数组', 'animations');
  } else {
    doc.animations.forEach((rawAnimation, index) => {
      const path = `animations[${index}]`;
      if (!isRecord(rawAnimation)) {
        push(issues, 'error', 'ATLAS_ANIMATION_INVALID', '图集动画必须是对象', path);
        return;
      }
      if (!isNonEmptyString(rawAnimation.name)) {
        push(issues, 'error', 'ANIMATION_NAME_EMPTY', '图集动画名不能为空', `${path}.name`);
      } else if (animationNames.has(rawAnimation.name.trim())) {
        push(issues, 'error', 'ANIMATION_NAME_DUPLICATE', `图集动画名重复：${rawAnimation.name}`, `${path}.name`);
      } else {
        animationNames.add(rawAnimation.name.trim());
      }

      const frames = rawAnimation.frames;
      if (!Array.isArray(frames) || frames.length === 0) {
        push(issues, 'error', 'ANIMATION_EMPTY', `图集动画「${String(rawAnimation.name)}」没有帧`, `${path}.frames`);
      } else {
        const seenFrames = new Set<string>();
        frames.forEach((frameName, frameIndex) => {
          if (!isNonEmptyString(frameName)) {
            push(issues, 'error', 'ATLAS_FRAME_INVALID', '动画帧引用必须是非空字符串', `${path}.frames[${frameIndex}]`);
            return;
          }
          if (!frameNames.has(frameName)) {
            push(
              issues,
              'error',
              'ANIMATION_FRAME_MISSING',
              `图集动画「${String(rawAnimation.name)}」引用了不存在的帧：${frameName}`,
              `${path}.frames[${frameIndex}]`,
            );
          }
          if (seenFrames.has(frameName)) {
            push(
              issues,
              'warn',
              'ANIMATION_FRAME_DUPLICATE',
              `图集动画「${String(rawAnimation.name)}」重复引用帧：${frameName}`,
              `${path}.frames[${frameIndex}]`,
            );
          }
          seenFrames.add(frameName);
        });
      }

      if (!isFiniteNumber(rawAnimation.fps) || rawAnimation.fps <= 0 || rawAnimation.fps > 60) {
        push(issues, 'error', 'ANIMATION_FPS_INVALID', '动画 fps 必须在 (0, 60] 范围内', `${path}.fps`);
      }
      if (typeof rawAnimation.loop !== 'boolean') {
        push(issues, 'error', 'ANIMATION_LOOP_INVALID', '动画 loop 必须是布尔值', `${path}.loop`);
      }
      if (rawAnimation.loopCount !== undefined) {
        const loopCount = rawAnimation.loopCount;
        if (!isFiniteNumber(loopCount) || !Number.isInteger(loopCount) || loopCount < 1) {
          push(issues, 'error', 'ANIMATION_LOOP_COUNT_INVALID', 'loopCount 必须是 >= 1 的整数', `${path}.loopCount`);
        }
      }
      if (rawAnimation.frameDurations !== undefined) {
        const durations = rawAnimation.frameDurations;
        if (!Array.isArray(durations)) {
          push(
            issues,
            'error',
            'FRAME_DURATIONS_MISMATCH',
            'frameDurations 必须是数组',
            `${path}.frameDurations`,
          );
        } else {
          if (Array.isArray(frames) && durations.length !== frames.length) {
            push(
              issues,
              'error',
              'FRAME_DURATIONS_MISMATCH',
              'frameDurations 长度必须与 frames 一致',
              `${path}.frameDurations`,
            );
          }
          durations.forEach((duration, durationIndex) => {
            if (!isFiniteNumber(duration) || duration <= 0) {
              push(
                issues,
                'error',
                'FRAME_DURATIONS_INVALID',
                '单帧时长必须是大于 0 的有限数字',
                `${path}.frameDurations[${durationIndex}]`,
              );
            }
          });
        }
      }

      validateAnimationTags(issues, rawAnimation.tags, `${path}.tags`);
    });
  }

  return issues;
}

// ─────────────────────────────────────────────────────────────
// 汇总工具
// ─────────────────────────────────────────────────────────────

export function hasErrors(issues: readonly ValidationIssue[]): boolean {
  return issues.some((issue) => issue.severity === 'error');
}

export function summarizeIssues(issues: readonly ValidationIssue[]): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  for (const issue of issues) {
    if (issue.severity === 'error') errors += 1;
    else warnings += 1;
  }
  return { errors, warnings };
}
