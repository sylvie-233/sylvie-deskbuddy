import type {
  AffinityLevel,
  AtlasAnimation,
  AtlasDocument,
  AtlasFrame,
  BondTuning,
  LineTemplate,
  LineTemplateFile,
  MoodLabel,
  MoodTuning,
  PerformanceBeat,
  PerformanceCandidate,
  PerformanceEvent,
  PerformancePool as PerformancePoolData,
  PerformanceTuning,
  PerformanceTuningFile,
  PerformanceTuningOverride,
  PetAction,
  PetEmotion,
} from '@deskbuddy/types';
import { CONFIG_FORMAT_VERSION, mergePerformanceTuning } from './constants';
import {
  type ActionCatalog,
  isActionName,
  resolveAvailableActionSet,
} from './actionCatalog';
import { DEFAULT_LINE_TEMPLATES } from './defaults/lines';
import { DEFAULT_PERFORMANCE_POOL } from './defaults/pool';
import {
  isAffinityLevel,
  isFiniteNumber,
  isMoodLabel,
  isNonEmptyString,
  isPerformanceEvent,
  isPetAction,
  isPetEmotion,
  isRecord,
  isStringArray,
} from './guards';

export interface ValidationIssue {
  path: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface ValidationResult<T> {
  ok: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  value?: T;
}

function issue(path: string, message: string, severity: 'error' | 'warning' = 'error'): ValidationIssue {
  return { path, message, severity };
}

function isSuccessFormatVersion(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('1.');
}

const KNOWN_PLACEHOLDERS: ReadonlySet<string> = new Set(['name', 'count', 'query', 'fileName']);
const PLACEHOLDER_PATTERN = /\{([a-zA-Z0-9_]+)\}/g;

function findUnknownPlaceholders(text: string): string[] {
  const unknown = new Set<string>();
  let match: RegExpExecArray | null;
  PLACEHOLDER_PATTERN.lastIndex = 0;
  while ((match = PLACEHOLDER_PATTERN.exec(text)) !== null) {
    const key = match[1];
    if (key && !KNOWN_PLACEHOLDERS.has(key)) {
      unknown.add(key);
    }
  }
  return Array.from(unknown);
}

// ─────────────────────────────────────────────────────────────
// 候选池
// ─────────────────────────────────────────────────────────────

interface CandidateFieldResult {
  candidate?: PerformanceCandidate;
  issues: ValidationIssue[];
}

export interface CandidateValidationOptions {
  /** 可用动作集合；缺省为内置 26 动作。可传 ActionCatalog（使用其并集 actions）或可迭代动作名 */
  availableActions?: Iterable<string> | ActionCatalog | null;
}

function resolveCandidateActionSet(options?: CandidateValidationOptions): Set<string> {
  const input = options?.availableActions;
  if (input && typeof input === 'object' && 'entries' in input && 'actions' in input) {
    // 配置校验使用宽松并集（内置 + 模型动作），候选是否实际可播由演出导演再筛选
    return new Set((input as ActionCatalog).actions);
  }
  return resolveAvailableActionSet(input);
}

function validateCandidateFields(
  raw: unknown,
  path: string,
  allowedActions: ReadonlySet<string>,
): CandidateFieldResult {
  const issues: ValidationIssue[] = [];
  if (!isRecord(raw)) {
    issues.push(issue(path, '候选必须是对象'));
    return { issues };
  }

  let invalid = false;
  const fail = (field: string, message: string): void => {
    invalid = true;
    issues.push(issue(`${path}.${field}`, message));
  };

  const id = isNonEmptyString(raw.id) ? raw.id.trim() : '';
  if (!id) fail('id', 'id 必须是非空字符串');

  const event = raw.event;
  if (!isPerformanceEvent(event)) {
    fail('event', `event 不是合法的演出事件：${String(event)}`);
  }

  const action = raw.action;
  if (!isActionName(action)) {
    fail('action', `action 不是合法的动作名：${String(action)}`);
  } else if (!allowedActions.has(action)) {
    fail(
      'action',
      `候选${id ? `「${id}」` : ''}的动作「${action}」不在可用动作目录中`,
    );
  }

  const emotion = raw.emotion;
  if (!isPetEmotion(emotion)) {
    fail('emotion', `emotion 不是合法的角色情绪：${String(emotion)}`);
  }

  let effects: string[] | undefined;
  if (raw.effects !== undefined) {
    if (!isStringArray(raw.effects)) {
      fail('effects', 'effects 必须是字符串数组');
    } else {
      effects = (raw.effects as string[]).map((item) => item.trim());
    }
  }

  let lineTemplateId: string | undefined;
  if (raw.lineTemplateId !== undefined) {
    if (!isNonEmptyString(raw.lineTemplateId)) {
      fail('lineTemplateId', 'lineTemplateId 必须是非空字符串');
    } else {
      lineTemplateId = raw.lineTemplateId.trim();
    }
  }

  let durationMs = 0;
  if (!isFiniteNumber(raw.durationMs) || raw.durationMs <= 0) {
    fail('durationMs', 'durationMs 必须是大于 0 的有限数字');
  } else {
    durationMs = raw.durationMs;
    if (durationMs > 60000) {
      issues.push(
        issue(`${path}.durationMs`, `演出时长 ${durationMs}ms 超过 60000ms，请确认是否符合预期`, 'warning'),
      );
    }
  }

  let weight = 0;
  if (!isFiniteNumber(raw.weight) || raw.weight <= 0) {
    fail('weight', 'weight 必须是大于 0 的有限数字');
  } else {
    weight = raw.weight;
  }

  const minLevel = raw.minLevel;
  if (!isAffinityLevel(minLevel)) {
    fail('minLevel', `minLevel 不是合法的关系阶段：${String(minLevel)}`);
  }

  const cooldownKey = isNonEmptyString(raw.cooldownKey) ? raw.cooldownKey.trim() : '';
  if (!cooldownKey) fail('cooldownKey', 'cooldownKey 必须是非空字符串');

  if (typeof raw.interruptible !== 'boolean') {
    fail('interruptible', 'interruptible 必须是布尔值');
  }

  let moods: MoodLabel[] | undefined;
  if (raw.moods !== undefined) {
    if (!Array.isArray(raw.moods) || !raw.moods.every(isMoodLabel)) {
      fail('moods', 'moods 必须是合法心情标签数组');
    } else {
      moods = Array.from(new Set(raw.moods as MoodLabel[]));
    }
  }

  let tags: string[] | undefined;
  if (raw.tags !== undefined) {
    if (!isStringArray(raw.tags)) {
      fail('tags', 'tags 必须是字符串数组');
    } else {
      tags = (raw.tags as string[]).map((item) => item.trim());
    }
  }

  if (invalid) {
    return { issues };
  }

  const candidate: PerformanceCandidate = {
    id,
    event: event as PerformanceEvent,
    action: action as string,
    emotion: emotion as PetEmotion,
    durationMs,
    weight,
    minLevel: minLevel as AffinityLevel,
    cooldownKey,
    interruptible: raw.interruptible === true,
  };
  if (effects !== undefined) candidate.effects = effects;
  if (lineTemplateId !== undefined) candidate.lineTemplateId = lineTemplateId;
  if (moods !== undefined) candidate.moods = moods;
  if (tags !== undefined) candidate.tags = tags;
  return { candidate, issues };
}

export interface FilterValidCandidatesResult {
  candidates: PerformanceCandidate[];
  issues: ValidationIssue[];
}

export type FilterValidCandidatesOptions = CandidateValidationOptions;

/**
 * 逐项校验候选并过滤非法项：
 * - 必填字段/枚举/数值/布尔校验；
 * - action 必须是合法动作标识且位于可用动作集合内（缺省为内置 26 动作）；
 * - 重复 id 仅保留第一条；
 * - 若提供 templateIds，则 lineTemplateId 指向不存在模板的候选视为悬空引用并跳过。
 * 返回的问题路径形如 "candidates[2].event"（未带 pool. 前缀）。
 */
export function filterValidCandidates(
  rawCandidates: unknown[],
  templateIds?: ReadonlySet<string>,
  options: FilterValidCandidatesOptions = {},
): FilterValidCandidatesResult {
  const candidates: PerformanceCandidate[] = [];
  const issues: ValidationIssue[] = [];
  if (!Array.isArray(rawCandidates)) return { candidates, issues };

  const allowedActions = resolveCandidateActionSet(options);
  const seenIds = new Set<string>();
  rawCandidates.forEach((raw, index) => {
    const path = `candidates[${index}]`;
    const result = validateCandidateFields(raw, path, allowedActions);
    issues.push(...result.issues);
    const candidate = result.candidate;
    if (!candidate) return;

    if (seenIds.has(candidate.id)) {
      issues.push(issue(`${path}.id`, `重复的候选 id「${candidate.id}」，已跳过`));
      return;
    }
    if (candidate.lineTemplateId !== undefined && templateIds && !templateIds.has(candidate.lineTemplateId)) {
      issues.push(
        issue(`${path}.lineTemplateId`, `悬空引用：台词模板「${candidate.lineTemplateId}」不存在，已跳过`),
      );
      return;
    }
    seenIds.add(candidate.id);
    candidates.push(candidate);
  });

  return { candidates, issues };
}

function parsePoolEnvelope(
  raw: unknown,
): { candidates: unknown[]; formatVersion?: string; formatVersionInvalid: boolean } | null {
  if (Array.isArray(raw)) {
    return { candidates: raw, formatVersionInvalid: false };
  }
  if (!isRecord(raw)) return null;
  let formatVersion: string | undefined;
  let formatVersionInvalid = false;
  if (raw.formatVersion !== undefined) {
    if (isSuccessFormatVersion(raw.formatVersion)) {
      formatVersion = raw.formatVersion;
    } else {
      formatVersionInvalid = true;
    }
  }
  if (!Array.isArray(raw.candidates)) return null;
  return { candidates: raw.candidates, formatVersion, formatVersionInvalid };
}

/**
 * 校验演出候选池：接受 PerformancePoolFile / PerformancePool 包装对象或裸候选数组。
 * 未知/非法候选会被报告并跳过；formatVersion 若存在必须以 "1." 开头。
 */
export function validatePerformancePool(
  raw: unknown,
  options: FilterValidCandidatesOptions = {},
): ValidationResult<PerformancePoolData> {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (raw === null || raw === undefined) {
    errors.push(issue('', '候选池不能为空'));
    return { ok: false, errors, warnings };
  }

  const envelope = parsePoolEnvelope(raw);
  if (!envelope) {
    errors.push(issue('', '候选池必须是对象 { candidates: [...] } 或候选数组'));
    return { ok: false, errors, warnings };
  }
  if (envelope.formatVersionInvalid) {
    errors.push(issue('formatVersion', `不支持的格式版本：${String((raw as Record<string, unknown>).formatVersion)}`));
  }

  const filtered = filterValidCandidates(envelope.candidates, undefined, options);
  for (const item of filtered.issues) {
    if (item.severity === 'error') errors.push(item);
    else warnings.push(item);
  }

  const value: PerformancePoolData = { candidates: filtered.candidates };
  if (envelope.formatVersion) value.formatVersion = envelope.formatVersion;

  return { ok: errors.length === 0, errors, warnings, value };
}

// ─────────────────────────────────────────────────────────────
// 台词模板
// ─────────────────────────────────────────────────────────────

interface TemplateFieldResult {
  template?: LineTemplate;
  issues: ValidationIssue[];
}

function validateTemplateFields(raw: unknown, path: string): TemplateFieldResult {
  const issues: ValidationIssue[] = [];
  if (!isRecord(raw)) {
    issues.push(issue(path, '台词模板必须是对象'));
    return { issues };
  }

  let invalid = false;
  const fail = (field: string, message: string): void => {
    invalid = true;
    issues.push(issue(`${path}.${field}`, message));
  };

  const id = isNonEmptyString(raw.id) ? raw.id.trim() : '';
  if (!id) fail('id', 'id 必须是非空字符串');

  const eventType = raw.eventType;
  if (!isPerformanceEvent(eventType)) {
    fail('eventType', `eventType 不是合法的演出事件：${String(eventType)}`);
  }

  const mood = raw.mood;
  if (!isMoodLabel(mood)) {
    fail('mood', `mood 不是合法心情标签：${String(mood)}`);
  }

  const minLevel = raw.minLevel;
  if (!isAffinityLevel(minLevel)) {
    fail('minLevel', `minLevel 不是合法关系阶段：${String(minLevel)}`);
  }

  const text = typeof raw.text === 'string' ? raw.text : '';
  if (text.trim().length === 0) {
    fail('text', 'text 必须是非空字符串');
  }

  let tags: string[] | undefined;
  if (raw.tags !== undefined) {
    if (!isStringArray(raw.tags)) {
      fail('tags', 'tags 必须是字符串数组');
    } else {
      tags = (raw.tags as string[]).map((item) => item.trim());
    }
  }

  if (text.length > 0) {
    for (const placeholder of findUnknownPlaceholders(text)) {
      issues.push(issue(`${path}.text`, `未知占位符 {${placeholder}}（已知：name/count/query/fileName）`, 'warning'));
    }
  }

  if (invalid) return { issues };

  const template: LineTemplate = {
    id,
    eventType: eventType as PerformanceEvent,
    mood: mood as MoodLabel,
    minLevel: minLevel as AffinityLevel,
    text,
  };
  if (tags !== undefined) template.tags = tags;
  return { template, issues };
}

export interface FilterValidTemplatesResult {
  templates: LineTemplate[];
  issues: ValidationIssue[];
}

export function filterValidTemplates(rawTemplates: unknown[]): FilterValidTemplatesResult {
  const templates: LineTemplate[] = [];
  const issues: ValidationIssue[] = [];
  if (!Array.isArray(rawTemplates)) return { templates, issues };

  const seenIds = new Set<string>();
  rawTemplates.forEach((raw, index) => {
    const path = `templates[${index}]`;
    const result = validateTemplateFields(raw, path);
    issues.push(...result.issues);
    const template = result.template;
    if (!template) return;
    if (seenIds.has(template.id)) {
      issues.push(issue(`${path}.id`, `重复的台词模板 id「${template.id}」，已跳过`));
      return;
    }
    seenIds.add(template.id);
    templates.push(template);
  });

  return { templates, issues };
}

/**
 * 校验台词模板：接受 LineTemplateFile { formatVersion, templates } 或裸数组。
 * 未知占位符只产生 warning；结构/字段问题产生 error 并跳过该项。
 */
export function validateLineTemplates(raw: unknown): ValidationResult<LineTemplateFile | LineTemplate[]> {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const pushAll = (issues: ValidationIssue[]): void => {
    for (const item of issues) {
      if (item.severity === 'error') errors.push(item);
      else warnings.push(item);
    }
  };

  if (raw === null || raw === undefined) {
    errors.push(issue('', '台词模板不能为空'));
    return { ok: false, errors, warnings };
  }

  if (Array.isArray(raw)) {
    const filtered = filterValidTemplates(raw);
    pushAll(filtered.issues);
    return { ok: errors.length === 0, errors, warnings, value: filtered.templates };
  }

  if (!isRecord(raw)) {
    errors.push(issue('', '台词模板必须是对象 { templates: [...] } 或模板数组'));
    return { ok: false, errors, warnings };
  }

  let formatVersion: string | undefined;
  let formatInvalid = false;
  if (raw.formatVersion !== undefined) {
    if (isSuccessFormatVersion(raw.formatVersion)) {
      formatVersion = raw.formatVersion;
    } else {
      formatInvalid = true;
      errors.push(issue('formatVersion', `不支持的格式版本：${String(raw.formatVersion)}`));
    }
  }
  if (!Array.isArray(raw.templates)) {
    errors.push(issue('templates', 'templates 必须是数组'));
    return { ok: false, errors, warnings };
  }

  const filtered = filterValidTemplates(raw.templates);
  pushAll(filtered.issues);

  if (formatInvalid) {
    return { ok: false, errors, warnings };
  }
  const value: LineTemplateFile = {
    formatVersion: formatVersion ?? CONFIG_FORMAT_VERSION,
    templates: filtered.templates,
  };
  return { ok: errors.length === 0, errors, warnings, value };
}

// ─────────────────────────────────────────────────────────────
// 演出调优参数
// ─────────────────────────────────────────────────────────────

const BEAT_FIELDS: readonly (keyof PerformanceBeat)[] = ['lineDelayMs', 'actionStartMs', 'effectStartMs', 'holdMs'];
const BEAT_FIELD_SET: ReadonlySet<string> = new Set(BEAT_FIELDS);
const TUNING_KNOWN_KEYS: ReadonlySet<string> = new Set([
  'mood',
  'bond',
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
]);

function validateNumberInRange(
  raw: Record<string, unknown>,
  key: string,
  path: string,
  min: number,
  max: number,
  errors: ValidationIssue[],
  options: { exclusiveMin?: boolean; integer?: boolean } = {},
): number | undefined {
  const value = raw[key];
  if (value === undefined) return undefined;
  const fullPath = path ? `${path}.${key}` : key;
  if (!isFiniteNumber(value)) {
    errors.push(issue(fullPath, `${key} 必须是有限数字`));
    return undefined;
  }
  if (options.exclusiveMin ? value <= min : value < min) {
    errors.push(issue(fullPath, `${key} 必须${options.exclusiveMin ? '大于' : '不小于'} ${min}`));
    return undefined;
  }
  if (value > max) {
    errors.push(issue(fullPath, `${key} 不能大于 ${max}`));
    return undefined;
  }
  if (options.integer && !Number.isInteger(value)) {
    errors.push(issue(fullPath, `${key} 必须是整数`));
    return undefined;
  }
  return value;
}

function validateMoodOverride(
  raw: unknown,
  errors: ValidationIssue[],
): Partial<MoodTuning> | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    errors.push(issue('mood', 'mood 必须是对象'));
    return undefined;
  }
  const result: Partial<MoodTuning> = {};
  const step = validateNumberInRange(raw, 'step', 'mood', 0, 1, errors);
  if (step !== undefined) result.step = step;
  const inertia = validateNumberInRange(raw, 'inertia', 'mood', 0, 1, errors);
  if (inertia !== undefined) result.inertia = inertia;
  const decay = validateNumberInRange(raw, 'decayPerMinute', 'mood', 0, 5, errors);
  if (decay !== undefined) result.decayPerMinute = decay;
  const baselineIntensity = validateNumberInRange(raw, 'baselineIntensity', 'mood', 0, 1, errors);
  if (baselineIntensity !== undefined) result.baselineIntensity = baselineIntensity;
  return Object.keys(result).length > 0 ? result : undefined;
}

function validateBondOverride(
  raw: unknown,
  errors: ValidationIssue[],
): Partial<BondTuning> | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    errors.push(issue('bond', 'bond 必须是对象'));
    return undefined;
  }
  const result: Partial<BondTuning> = {};

  if (raw.interactionGain !== undefined) {
    const gain = validateNumberInRange(raw, 'interactionGain', 'bond', 0, 50, errors, { exclusiveMin: true });
    if (gain !== undefined) result.interactionGain = gain;
  }
  if (raw.promoteCooldownMs !== undefined) {
    const cooldown = validateNumberInRange(raw, 'promoteCooldownMs', 'bond', 0, Number.MAX_SAFE_INTEGER, errors);
    if (cooldown !== undefined) result.promoteCooldownMs = cooldown;
  }
  if (raw.thresholds !== undefined) {
    if (!isRecord(raw.thresholds)) {
      errors.push(issue('bond.thresholds', 'thresholds 必须是对象 { familiar, trusted, close }'));
    } else {
      const t = raw.thresholds;
      const fields: Array<keyof BondTuning['thresholds']> = ['familiar', 'trusted', 'close'];
      const parsed: Partial<Record<keyof BondTuning['thresholds'], number>> = {};
      let allValid = true;
      for (const field of fields) {
        const value = t[field];
        if (!isFiniteNumber(value) || value < 0 || value > 100) {
          errors.push(issue(`bond.thresholds.${field}`, `${field} 必须是 0~100 的有限数字`));
          allValid = false;
        } else {
          parsed[field] = value;
        }
      }
      if (allValid) {
        const familiar = parsed.familiar as number;
        const trusted = parsed.trusted as number;
        const close = parsed.close as number;
        if (!(familiar < trusted && trusted < close)) {
          errors.push(issue('bond.thresholds', 'thresholds 必须满足 familiar < trusted < close'));
        } else {
          result.thresholds = { familiar, trusted, close };
        }
      }
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function validateBeatsOverride(
  raw: unknown,
  errors: ValidationIssue[],
  warnings: ValidationIssue[],
): PerformanceTuningOverride['defaultBeats'] | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    errors.push(issue('defaultBeats', 'defaultBeats 必须是对象'));
    return undefined;
  }
  const result: Partial<Record<PerformanceEvent, Partial<PerformanceBeat>>> = {};
  for (const [eventKey, beatRaw] of Object.entries(raw)) {
    const path = `defaultBeats.${eventKey}`;
    if (!isPerformanceEvent(eventKey)) {
      errors.push(issue(path, `defaultBeats 的键不是合法演出事件：${eventKey}`));
      continue;
    }
    if (!isRecord(beatRaw)) {
      errors.push(issue(path, '节拍配置必须是对象'));
      continue;
    }
    const beat: Partial<PerformanceBeat> = {};
    for (const [field, value] of Object.entries(beatRaw)) {
      if (!BEAT_FIELD_SET.has(field)) {
        warnings.push(issue(`${path}.${field}`, `未知的节拍字段 ${field}，已忽略`, 'warning'));
        continue;
      }
      if (!isFiniteNumber(value) || value < 0) {
        errors.push(issue(`${path}.${field}`, `${field} 必须是大于等于 0 的有限数字`));
        continue;
      }
      if (field === 'lineDelayMs') beat.lineDelayMs = value;
      else if (field === 'actionStartMs') beat.actionStartMs = value;
      else if (field === 'effectStartMs') beat.effectStartMs = value;
      else if (field === 'holdMs') beat.holdMs = value;
    }
    if (Object.keys(beat).length > 0) {
      result[eventKey] = beat;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * 校验演出调优覆盖配置（PerformanceTuningOverride / PerformanceTuningFile）。
 * 非法字段会被跳过并记录 error；返回的 value 只包含通过校验的字段。
 */
export function validatePerformanceTuning(raw: unknown): ValidationResult<PerformanceTuningOverride> {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!isRecord(raw)) {
    errors.push(issue('', '演出调优配置必须是对象'));
    return { ok: false, errors, warnings };
  }

  let source: Record<string, unknown> = raw;
  if ('tuning' in raw) {
    if (raw.formatVersion !== undefined && !isSuccessFormatVersion(raw.formatVersion)) {
      errors.push(issue('formatVersion', `不支持的格式版本：${String(raw.formatVersion)}`));
    }
    if (!isRecord(raw.tuning)) {
      errors.push(issue('tuning', 'tuning 必须是对象'));
      return { ok: false, errors, warnings };
    }
    source = raw.tuning;
  }

  for (const key of Object.keys(source)) {
    if (!TUNING_KNOWN_KEYS.has(key)) {
      warnings.push(issue(key, `未知的演出调优字段 ${key}，已忽略`, 'warning'));
    }
  }

  const result: PerformanceTuningOverride = {};

  const mood = validateMoodOverride(source.mood, errors);
  if (mood) result.mood = mood;

  const bond = validateBondOverride(source.bond, errors);
  if (bond) result.bond = bond;

  const cooldownWindow = validateNumberInRange(source, 'candidateCooldownWindow', '', 0, 200, errors, {
    integer: true,
  });
  if (cooldownWindow !== undefined) result.candidateCooldownWindow = cooldownWindow;

  const cooldownFactor = validateNumberInRange(source, 'cooldownWeightFactor', '', 0, 1, errors);
  if (cooldownFactor !== undefined) result.cooldownWeightFactor = cooldownFactor;

  const maxSegment = validateNumberInRange(source, 'maxSegmentDurationMs', '', 0, 600000, errors, {
    exclusiveMin: true,
  });
  if (maxSegment !== undefined) result.maxSegmentDurationMs = maxSegment;

  const progressInterval = validateNumberInRange(source, 'progressIntervalMs', '', 0, 600000, errors, {
    exclusiveMin: true,
  });
  if (progressInterval !== undefined) result.progressIntervalMs = progressInterval;

  const idleLowFrequency = validateNumberInRange(source, 'idleLowFrequencyAfterMs', '', 0, 600000, errors, {
    exclusiveMin: true,
  });
  if (idleLowFrequency !== undefined) result.idleLowFrequencyAfterMs = idleLowFrequency;

  const bubbleDuration = validateNumberInRange(source, 'bubbleDurationMs', '', 0, 600000, errors, {
    exclusiveMin: true,
  });
  if (bubbleDuration !== undefined) result.bubbleDurationMs = bubbleDuration;

  if (source.failureEscalation !== undefined) {
    const fe = source.failureEscalation;
    if (Array.isArray(fe) && fe.length === 3 && fe.every(isMoodLabel)) {
      const [first, second, third] = fe as [MoodLabel, MoodLabel, MoodLabel];
      result.failureEscalation = [first, second, third];
    } else {
      errors.push(issue('failureEscalation', 'failureEscalation 必须是长度为 3 的合法心情标签数组'));
    }
  }

  const beats = validateBeatsOverride(source.defaultBeats, errors, warnings);
  if (beats) result.defaultBeats = beats;

  if (source.assetFallbackChain !== undefined) {
    const chain = source.assetFallbackChain;
    if (!Array.isArray(chain) || chain.length === 0 || !chain.every((item) => isNonEmptyString(item))) {
      errors.push(issue('assetFallbackChain', 'assetFallbackChain 必须是非空字符串数组'));
    } else {
      result.assetFallbackChain = (chain as string[]).map((item) => item.trim());
    }
  }

  if (source.fallbackLine !== undefined) {
    if (!isNonEmptyString(source.fallbackLine)) {
      errors.push(issue('fallbackLine', 'fallbackLine 必须是非空字符串'));
    } else {
      result.fallbackLine = source.fallbackLine.trim();
    }
  }

  return { ok: errors.length === 0, errors, warnings, value: result };
}

// ─────────────────────────────────────────────────────────────
// 图集文档
// ─────────────────────────────────────────────────────────────

function validateAtlasMeta(raw: unknown, errors: ValidationIssue[], warnings: ValidationIssue[]): AtlasDocument['meta'] | undefined {
  if (!isRecord(raw)) {
    errors.push(issue('meta', 'meta 必须是对象'));
    return undefined;
  }
  let valid = true;
  const image = isNonEmptyString(raw.image) ? raw.image.trim() : '';
  if (!image) {
    errors.push(issue('meta.image', 'meta.image 必须是非空字符串'));
    valid = false;
  }
  const width = raw.width;
  const height = raw.height;
  if (!isFiniteNumber(width) || width <= 0) {
    errors.push(issue('meta.width', 'meta.width 必须是大于 0 的有限数字'));
    valid = false;
  }
  if (!isFiniteNumber(height) || height <= 0) {
    errors.push(issue('meta.height', 'meta.height 必须是大于 0 的有限数字'));
    valid = false;
  }
  const version = isNonEmptyString(raw.version) ? raw.version.trim() : '';
  if (!version) {
    errors.push(issue('meta.version', 'meta.version 必须是非空字符串'));
    valid = false;
  } else if (!version.startsWith('1.')) {
    warnings.push(issue('meta.version', `图集版本 "${version}" 建议以 1. 开头`, 'warning'));
  }
  if (!valid) return undefined;
  return { image, width: width as number, height: height as number, version };
}

function validateAtlasFrames(
  raw: unknown,
  meta: AtlasDocument['meta'] | undefined,
  errors: ValidationIssue[],
): AtlasFrame[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    errors.push(issue('frames', 'frames 必须是非空数组'));
    return [];
  }
  const frames: AtlasFrame[] = [];
  const seen = new Set<string>();
  raw.forEach((item, index) => {
    const path = `frames[${index}]`;
    if (!isRecord(item)) {
      errors.push(issue(path, '帧必须是对象'));
      return;
    }
    let invalid = false;
    const name = isNonEmptyString(item.name) ? item.name.trim() : '';
    if (!name) {
      errors.push(issue(`${path}.name`, '帧 name 必须是非空字符串'));
      invalid = true;
    } else if (seen.has(name)) {
      errors.push(issue(`${path}.name`, `重复的帧名「${name}」`));
      invalid = true;
    }
    const x = item.x;
    const y = item.y;
    const w = item.w;
    const h = item.h;
    if (!isFiniteNumber(x) || x < 0) {
      errors.push(issue(`${path}.x`, 'x 必须是大于等于 0 的有限数字'));
      invalid = true;
    }
    if (!isFiniteNumber(y) || y < 0) {
      errors.push(issue(`${path}.y`, 'y 必须是大于等于 0 的有限数字'));
      invalid = true;
    }
    if (!isFiniteNumber(w) || w <= 0) {
      errors.push(issue(`${path}.w`, 'w 必须是大于 0 的有限数字'));
      invalid = true;
    }
    if (!isFiniteNumber(h) || h <= 0) {
      errors.push(issue(`${path}.h`, 'h 必须是大于 0 的有限数字'));
      invalid = true;
    }
    if (
      meta &&
      isFiniteNumber(x) &&
      isFiniteNumber(y) &&
      isFiniteNumber(w) &&
      isFiniteNumber(h) &&
      (x + w > meta.width || y + h > meta.height)
    ) {
      errors.push(issue(path, `帧「${name}」超出图集尺寸 ${meta.width}×${meta.height}`));
      invalid = true;
    }

    let anchor: AtlasFrame['anchor'];
    if (item.anchor !== undefined) {
      if (!isRecord(item.anchor) || !isFiniteNumber(item.anchor.x) || !isFiniteNumber(item.anchor.y)) {
        errors.push(issue(`${path}.anchor`, 'anchor 必须是 { x, y } 数字对象'));
        invalid = true;
      } else {
        anchor = { x: item.anchor.x, y: item.anchor.y };
      }
    }
    let source: string | undefined;
    if (item.source !== undefined) {
      if (typeof item.source !== 'string') {
        errors.push(issue(`${path}.source`, 'source 必须是字符串'));
        invalid = true;
      } else {
        source = item.source;
      }
    }

    if (invalid || !isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(w) || !isFiniteNumber(h)) {
      return;
    }
    seen.add(name);
    const frame: AtlasFrame = { name, x, y, w, h };
    if (anchor) frame.anchor = anchor;
    if (source !== undefined) frame.source = source;
    frames.push(frame);
  });
  return frames;
}

function validateAnimationTags(
  raw: unknown,
  path: string,
  errors: ValidationIssue[],
): AtlasAnimation['tags'] | undefined {
  if (!isRecord(raw)) {
    errors.push(issue(`${path}.tags`, 'tags 必须是对象'));
    return undefined;
  }
  let valid = true;
  if (!isPerformanceEvent(raw.event)) {
    errors.push(issue(`${path}.tags.event`, `tags.event 不是合法演出事件：${String(raw.event)}`));
    valid = false;
  }
  if (!isMoodLabel(raw.mood)) {
    errors.push(issue(`${path}.tags.mood`, `tags.mood 不是合法心情标签：${String(raw.mood)}`));
    valid = false;
  }
  if (!isAffinityLevel(raw.minLevel)) {
    errors.push(issue(`${path}.tags.minLevel`, `tags.minLevel 不是合法关系阶段：${String(raw.minLevel)}`));
    valid = false;
  }
  let action: PetAction | undefined;
  if (raw.action !== undefined) {
    if (!isPetAction(raw.action)) {
      errors.push(issue(`${path}.tags.action`, `tags.action 不是合法角色动作：${String(raw.action)}`));
      valid = false;
    } else {
      action = raw.action;
    }
  }
  let emotion: PetEmotion | undefined;
  if (raw.emotion !== undefined) {
    if (!isPetEmotion(raw.emotion)) {
      errors.push(issue(`${path}.tags.emotion`, `tags.emotion 不是合法角色情绪：${String(raw.emotion)}`));
      valid = false;
    } else {
      emotion = raw.emotion;
    }
  }
  if (!valid) return undefined;
  const tags: AtlasAnimation['tags'] = {
    event: raw.event as PerformanceEvent,
    mood: raw.mood as MoodLabel,
    minLevel: raw.minLevel as AffinityLevel,
  };
  if (action) tags.action = action;
  if (emotion) tags.emotion = emotion;
  return tags;
}

function validateAtlasAnimations(
  raw: unknown,
  frameNames: ReadonlySet<string>,
  errors: ValidationIssue[],
): AtlasAnimation[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    errors.push(issue('animations', 'animations 必须是非空数组'));
    return [];
  }
  const animations: AtlasAnimation[] = [];
  const seen = new Set<string>();
  raw.forEach((item, index) => {
    const path = `animations[${index}]`;
    if (!isRecord(item)) {
      errors.push(issue(path, '动画必须是对象'));
      return;
    }
    let invalid = false;
    const name = isNonEmptyString(item.name) ? item.name.trim() : '';
    if (!name) {
      errors.push(issue(`${path}.name`, '动画 name 必须是非空字符串'));
      invalid = true;
    } else if (seen.has(name)) {
      errors.push(issue(`${path}.name`, `重复的动画名「${name}」`));
      invalid = true;
    }

    let frames: string[] = [];
    if (!Array.isArray(item.frames) || item.frames.length === 0 || !item.frames.every((f) => typeof f === 'string')) {
      errors.push(issue(`${path}.frames`, 'frames 必须是非空帧名数组'));
      invalid = true;
    } else {
      frames = item.frames as string[];
      frames.forEach((frameName, frameIndex) => {
        if (!frameNames.has(frameName)) {
          errors.push(issue(`${path}.frames[${frameIndex}]`, `引用了不存在的帧「${frameName}」`));
          invalid = true;
        }
      });
    }

    if (!isFiniteNumber(item.fps) || item.fps <= 0) {
      errors.push(issue(`${path}.fps`, 'fps 必须是大于 0 的有限数字'));
      invalid = true;
    }

    if (typeof item.loop !== 'boolean') {
      errors.push(issue(`${path}.loop`, 'loop 必须是布尔值'));
      invalid = true;
    }

    let loopCount: number | undefined;
    if (item.loopCount !== undefined) {
      if (!isFiniteNumber(item.loopCount) || item.loopCount < 0 || !Number.isInteger(item.loopCount)) {
        errors.push(issue(`${path}.loopCount`, 'loopCount 必须是大于等于 0 的整数'));
        invalid = true;
      } else {
        loopCount = item.loopCount;
      }
    }

    let frameDurations: number[] | undefined;
    if (item.frameDurations !== undefined) {
      if (
        !Array.isArray(item.frameDurations) ||
        !item.frameDurations.every((d) => isFiniteNumber(d) && d > 0)
      ) {
        errors.push(issue(`${path}.frameDurations`, 'frameDurations 必须是正数数组'));
        invalid = true;
      } else if (Array.isArray(item.frames) && item.frameDurations.length !== item.frames.length) {
        errors.push(issue(`${path}.frameDurations`, 'frameDurations 长度必须与 frames 一致'));
        invalid = true;
      } else {
        frameDurations = [...(item.frameDurations as number[])];
      }
    }

    const tags = validateAnimationTags(item.tags, path, errors);
    if (!tags) invalid = true;

    if (invalid || !tags || !isFiniteNumber(item.fps)) return;
    seen.add(name);
    const animation: AtlasAnimation = {
      name,
      frames: [...frames],
      fps: item.fps,
      loop: item.loop === true,
      tags,
    };
    if (loopCount !== undefined) animation.loopCount = loopCount;
    if (frameDurations !== undefined) animation.frameDurations = frameDurations;
    animations.push(animation);
  });
  return animations;
}

/**
 * 校验图集文档（AtlasDocument）：meta、帧坐标范围、动画帧引用、帧率、标签枚举等。
 */
export function validateAtlasDocument(raw: unknown): ValidationResult<AtlasDocument> {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!isRecord(raw)) {
    errors.push(issue('', '图集文档必须是对象'));
    return { ok: false, errors, warnings };
  }

  const meta = validateAtlasMeta(raw.meta, errors, warnings);
  const frames = validateAtlasFrames(raw.frames, meta, errors);
  const frameNames = new Set(frames.map((frame) => frame.name));
  const animations = validateAtlasAnimations(raw.animations, frameNames, errors);

  const result: ValidationResult<AtlasDocument> = { ok: errors.length === 0, errors, warnings };
  if (meta) {
    result.value = { meta, frames, animations };
  }
  return result;
}

export type AtlasPoolLike = PerformancePoolData | { getCandidates(): readonly PerformanceCandidate[] };
export type AtlasTemplatesLike = LineTemplate[] | LineTemplateFile;

function extractPoolCandidates(pool: AtlasPoolLike | undefined): PerformanceCandidate[] {
  if (!pool) return [];
  if (typeof (pool as { getCandidates?: unknown }).getCandidates === 'function') {
    return [...(pool as { getCandidates(): readonly PerformanceCandidate[] }).getCandidates()];
  }
  const candidates = (pool as PerformancePoolData).candidates;
  return Array.isArray(candidates) ? candidates : [];
}

function extractTemplateList(templates: AtlasTemplatesLike | undefined): LineTemplate[] {
  if (!templates) return [];
  if (Array.isArray(templates)) return templates;
  return Array.isArray(templates.templates) ? templates.templates : [];
}

/**
 * 图集与演出配置的一致性校验：
 * - 图集自身不合法 → error；
 * - 候选的 action / emotion 无法被动画名或动画 tags 解析到 → warning；
 * - 候选 effects 无法在动画名中找到 → warning；
 * - 候选 lineTemplateId 悬空 → error。
 */
export function validateAtlasAgainstConfig(
  atlas: AtlasDocument,
  pool?: AtlasPoolLike,
  templates?: AtlasTemplatesLike,
): ValidationIssue[] {
  const atlasCheck = validateAtlasDocument(atlas);
  if (!atlasCheck.ok) {
    return [...atlasCheck.errors, ...atlasCheck.warnings];
  }

  const issues: ValidationIssue[] = [];
  const animationNames = new Set<string>();
  const tagActions = new Set<string>();
  const tagEmotions = new Set<string>();
  for (const animation of atlas.animations) {
    animationNames.add(animation.name);
    if (animation.tags.action) tagActions.add(animation.tags.action);
    if (animation.tags.emotion) tagEmotions.add(animation.tags.emotion);
  }

  const candidates = extractPoolCandidates(pool);
  const templateList = templates ? extractTemplateList(templates) : null;
  const templateIds = templateList ? new Set(templateList.map((template) => template.id)) : null;

  candidates.forEach((candidate, index) => {
    const path = `pool.candidates[${index}]`;
    if (!animationNames.has(candidate.action) && !tagActions.has(candidate.action)) {
      issues.push(issue(`${path}.action`, `图集缺少动作资源「${candidate.action}」`, 'warning'));
    }
    if (!animationNames.has(candidate.emotion) && !tagEmotions.has(candidate.emotion)) {
      issues.push(issue(`${path}.emotion`, `图集缺少情绪资源「${candidate.emotion}」`, 'warning'));
    }
    if (Array.isArray(candidate.effects)) {
      candidate.effects.forEach((effect, effectIndex) => {
        if (!animationNames.has(effect)) {
          issues.push(issue(`${path}.effects[${effectIndex}]`, `图集缺少特效资源「${effect}」`, 'warning'));
        }
      });
    }
    if (templateIds && candidate.lineTemplateId !== undefined && !templateIds.has(candidate.lineTemplateId)) {
      issues.push(issue(`${path}.lineTemplateId`, `悬空引用：台词模板「${candidate.lineTemplateId}」不存在`, 'error'));
    }
  });

  return issues;
}

// ─────────────────────────────────────────────────────────────
// 配置加载与默认值合并
// ─────────────────────────────────────────────────────────────

export interface LoadPerformanceConfigInput {
  pool?: unknown;
  templates?: unknown;
  tuning?: unknown;
}

export interface LoadPerformanceConfigOptions {
  defaults?: {
    pool?: PerformancePoolData;
    templates?: LineTemplate[];
    tuning?: Partial<PerformanceTuning>;
  };
  /** 可用动作集合；缺省为内置 26 动作（保持旧配置兼容） */
  availableActions?: Iterable<string> | ActionCatalog | null;
}

export interface LoadedPerformanceConfig {
  pool: PerformancePoolData;
  templates: LineTemplate[];
  tuning: PerformanceTuning;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  usedDefaults: { pool: boolean; templates: boolean; tuning: boolean };
}

function cloneTemplate(template: LineTemplate): LineTemplate {
  const copy: LineTemplate = { ...template };
  if (Array.isArray(template.tags)) copy.tags = [...template.tags];
  return copy;
}

function cloneCandidate(candidate: PerformanceCandidate): PerformanceCandidate {
  const copy: PerformanceCandidate = { ...candidate };
  if (Array.isArray(candidate.effects)) copy.effects = [...candidate.effects];
  if (Array.isArray(candidate.moods)) copy.moods = [...candidate.moods];
  if (Array.isArray(candidate.tags)) copy.tags = [...candidate.tags];
  return copy;
}

function mergeTemplatesById(base: LineTemplate[], exported: LineTemplate[]): LineTemplate[] {
  const byId = new Map<string, LineTemplate>();
  const order: string[] = [];
  for (const template of base) {
    const copy = cloneTemplate(template);
    if (!byId.has(copy.id)) order.push(copy.id);
    byId.set(copy.id, copy);
  }
  for (const template of exported) {
    const copy = cloneTemplate(template);
    if (!byId.has(copy.id)) order.push(copy.id);
    byId.set(copy.id, copy);
  }
  const result: LineTemplate[] = [];
  for (const id of order) {
    const template = byId.get(id);
    if (template) result.push(template);
  }
  return result;
}

function mergeCandidatesById(base: PerformanceCandidate[], exported: PerformanceCandidate[]): PerformanceCandidate[] {
  const byId = new Map<string, PerformanceCandidate>();
  const order: string[] = [];
  for (const candidate of base) {
    const copy = cloneCandidate(candidate);
    if (!byId.has(copy.id)) order.push(copy.id);
    byId.set(copy.id, copy);
  }
  for (const candidate of exported) {
    const copy = cloneCandidate(candidate);
    if (!byId.has(copy.id)) order.push(copy.id);
    byId.set(copy.id, copy);
  }
  const result: PerformanceCandidate[] = [];
  for (const id of order) {
    const candidate = byId.get(id);
    if (candidate) result.push(candidate);
  }
  return result;
}

function prefixIssues(source: string, issues: ValidationIssue[]): ValidationIssue[] {
  return issues.map((item) => ({
    ...item,
    path: item.path ? `${source}.${item.path}` : source,
  }));
}

/**
 * 加载并合并演出配置（候选池 / 台词模板 / 调优参数）：
 * - 导出项逐条校验，非法项丢弃并记录；
 * - 合法导出项按 id 覆盖默认项，新项追加；
 * - 某来源整体不可用或没有任何合法项时回退默认值，并置 usedDefaults 对应标记；
 * - 候选的 lineTemplateId 以「默认模板 + 导出模板」合并后的模板集合为准做悬空引用检查；
 * - 任何情况下都不抛出异常。
 */
export function loadPerformanceConfig(
  input: LoadPerformanceConfigInput = {},
  options: LoadPerformanceConfigOptions = {},
): LoadedPerformanceConfig {
  // 防御性处理：即使调用方绕过类型传入 null / 非对象，也不抛出异常。
  const safeInput: LoadPerformanceConfigInput = isRecord(input) ? (input as LoadPerformanceConfigInput) : {};
  const defaults: NonNullable<LoadPerformanceConfigOptions['defaults']> =
    isRecord(options) && isRecord(options.defaults)
      ? (options.defaults as NonNullable<LoadPerformanceConfigOptions['defaults']>)
      : {};

  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  const defaultTemplates = (defaults.templates ?? DEFAULT_LINE_TEMPLATES).map(cloneTemplate);
  const defaultCandidates = (defaults.pool?.candidates ?? DEFAULT_PERFORMANCE_POOL.candidates).map(cloneCandidate);
  const defaultTuning = mergePerformanceTuning(defaults.tuning);

  // 1. 台词模板：校验 + 与默认合并
  let templates: LineTemplate[];
  let usedDefaultsTemplates = true;
  const rawTemplates = safeInput.templates;
  if (rawTemplates === undefined || rawTemplates === null) {
    templates = defaultTemplates;
    usedDefaultsTemplates = true;
  } else {
    try {
      const result = validateLineTemplates(rawTemplates);
      errors.push(...prefixIssues('templates', result.errors));
      warnings.push(...prefixIssues('templates', result.warnings));
      const exported = extractTemplateList(result.value);
      if (!result.value || exported.length === 0) {
        templates = defaultTemplates;
        usedDefaultsTemplates = true;
      } else {
        templates = mergeTemplatesById(defaultTemplates, exported);
        usedDefaultsTemplates = false;
      }
    } catch (error) {
      errors.push(issue('templates', `台词模板解析失败：${error instanceof Error ? error.message : String(error)}`));
      templates = defaultTemplates;
      usedDefaultsTemplates = true;
    }
  }
  const templateIds = new Set(templates.map((template) => template.id));

  // 2. 候选池：校验（含悬空引用）+ 与默认合并
  let candidates: PerformanceCandidate[];
  let usedDefaultsPool = true;
  const rawPool = safeInput.pool;
  if (rawPool === undefined || rawPool === null) {
    candidates = defaultCandidates;
    usedDefaultsPool = true;
  } else {
    try {
      const envelope = parsePoolEnvelope(rawPool);
      if (!envelope) {
        errors.push(issue('pool', '候选池必须是对象 { candidates: [...] } 或候选数组，已回退默认候选池'));
        candidates = defaultCandidates;
        usedDefaultsPool = true;
      } else if (envelope.formatVersionInvalid) {
        errors.push(
          issue(
            'pool.formatVersion',
            `不支持的候选池格式版本：${String((rawPool as Record<string, unknown>).formatVersion)}，已回退默认候选池`,
          ),
        );
        candidates = defaultCandidates;
        usedDefaultsPool = true;
      } else {
        const filtered = filterValidCandidates(envelope.candidates, templateIds, {
          ...(options.availableActions !== undefined ? { availableActions: options.availableActions } : {}),
        });
        errors.push(...prefixIssues('pool', filtered.issues.filter((item) => item.severity === 'error')));
        warnings.push(...prefixIssues('pool', filtered.issues.filter((item) => item.severity === 'warning')));
        if (filtered.candidates.length === 0) {
          candidates = defaultCandidates;
          usedDefaultsPool = true;
        } else {
          candidates = mergeCandidatesById(defaultCandidates, filtered.candidates);
          usedDefaultsPool = false;
        }
      }
    } catch (error) {
      errors.push(issue('pool', `候选池解析失败：${error instanceof Error ? error.message : String(error)}，已回退默认候选池`));
      candidates = defaultCandidates;
      usedDefaultsPool = true;
    }
  }

  // 3. 演出调优参数：校验合法字段 + 合并到默认值（非法字段跳过，不抛异常）
  let tuning: PerformanceTuning;
  let usedDefaultsTuning = true;
  const rawTuning = safeInput.tuning;
  if (rawTuning === undefined || rawTuning === null) {
    tuning = mergePerformanceTuning(defaultTuning);
    usedDefaultsTuning = true;
  } else {
    try {
      const unwrapped = isRecord(rawTuning) && 'tuning' in rawTuning ? rawTuning.tuning : rawTuning;
      if (!isRecord(unwrapped)) {
        errors.push(issue('tuning', '演出调优配置必须是对象，已忽略并使用默认值'));
        tuning = mergePerformanceTuning(defaultTuning);
        usedDefaultsTuning = true;
      } else {
        const result = validatePerformanceTuning(rawTuning);
        errors.push(...prefixIssues('tuning', result.errors));
        warnings.push(...prefixIssues('tuning', result.warnings));
        tuning = mergePerformanceTuning(defaultTuning, result.value ?? {});
        usedDefaultsTuning = false;
      }
    } catch (error) {
      errors.push(issue('tuning', `演出调优配置解析失败：${error instanceof Error ? error.message : String(error)}，已回退默认值`));
      tuning = mergePerformanceTuning(defaultTuning);
      usedDefaultsTuning = true;
    }
  }

  return {
    pool: { formatVersion: CONFIG_FORMAT_VERSION, candidates },
    templates,
    tuning,
    errors,
    warnings,
    usedDefaults: {
      pool: usedDefaultsPool,
      templates: usedDefaultsTemplates,
      tuning: usedDefaultsTuning,
    },
  };
}

/** 类型导出：便于调用方引用文件结构 */
export type { PerformanceTuningFile };
