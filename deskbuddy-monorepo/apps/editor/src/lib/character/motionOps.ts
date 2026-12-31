/**
 * 动作与时间轴编辑纯逻辑（E-14~E-16）：
 * - Motion 增删改/复制、元数据校验、待机动作指定、标签与事件编辑；
 * - 轨道与关键帧增删移动、缓动、首尾对齐、时间吸附；
 * - 时间轴求值与事件触发口径对齐 @deskbuddy/core（motionMixer / characterRuntime）；
 * 不依赖 DOM / WebGL，可在 Node 中单测。
 */
import type {
  AffinityLevel,
  CharacterEasing,
  CharacterModelDocument,
  CharacterMotion,
  CharacterMotionEvent,
  CharacterMotionTags,
  CharacterParameterDef,
  CharacterTrack,
  CharacterTrackKey,
  MoodLabel,
  PerformanceEvent,
} from '@deskbuddy/types';
import {
  CHARACTER_ACTION_PATTERN,
  CHARACTER_ID_PATTERN,
  CHARACTER_MODEL_LIMITS,
  evaluateTrackKeys,
  resolveIdleMotion,
} from '@deskbuddy/core';
import {
  ACTION_LABEL_TEXT,
  AFFINITY_LEVELS,
  KNOWN_EFFECT_NAMES,
  MOOD_LABELS,
  PERFORMANCE_EVENTS,
  PET_ACTIONS,
} from '../constants';
import type { CharacterModelProject } from './projectModel';
import { createUniqueModelId } from './meshOps';

export const MAX_MOTIONS = CHARACTER_MODEL_LIMITS.maxMotions;
export const MAX_TRACKS_PER_MOTION = CHARACTER_MODEL_LIMITS.maxTracksPerMotion;
export const MAX_KEYS_PER_TRACK = CHARACTER_MODEL_LIMITS.maxKeysPerTrack;
export const MAX_EVENTS_PER_MOTION = CHARACTER_MODEL_LIMITS.maxEventsPerMotion;

export const MOTION_DURATION_MIN_MS = 100;
export const MOTION_DURATION_MAX_MS = 30000;
export const MOTION_WEIGHT_MIN = 1;
export const MOTION_WEIGHT_MAX = 100;
export const MOTION_FADE_MAX_MS = 5000;
export const DEFAULT_MOTION_WEIGHT = 10;
export const DEFAULT_MOTION_DURATION_MS = 1000;
export const DEFAULT_FADE_IN_MS = 120;
export const DEFAULT_FADE_OUT_MS = 200;
export const DEFAULT_SNAP_STEP_MS = 100;
export const MIN_KEY_GAP_MS = 1;

export const EASING_OPTIONS: readonly { value: CharacterEasing; label: string }[] = [
  { value: 'linear', label: '线性 linear' },
  { value: 'easeIn', label: '缓入 easeIn' },
  { value: 'easeOut', label: '缓出 easeOut' },
  { value: 'easeInOut', label: '缓入缓出 easeInOut' },
  { value: 'step', label: '阶梯 step' },
];

export const EASING_LABELS: Readonly<Record<CharacterEasing, string>> = {
  linear: '线性',
  easeIn: '缓入',
  easeOut: '缓出',
  easeInOut: '缓入缓出',
  step: '阶梯',
};

export interface MotionOpFailure {
  ok: false;
  error: string;
  needsCleanup?: boolean;
}

export type MotionOpResult<T> = ({ ok: true } & T) | MotionOpFailure;

export interface MotionMetadataFields {
  id: string;
  name: string;
  action: string;
  durationMs: number;
  loop: boolean;
  loopCount: number;
  weight: number;
  fadeInMs: number;
  fadeOutMs: number;
}

export interface MotionMetadataValidation {
  errors: string[];
  warnings: string[];
}

export interface MotionTagFields {
  moods: MoodLabel[];
  events: PerformanceEvent[];
  minLevel: AffinityLevel | '';
}

export interface MotionEventPatch {
  timeMs?: number;
  type?: 'effect' | 'expression';
  effect?: string;
  expressionId?: string;
}

export interface MotionDraftValidation {
  errors: string[];
  warnings: string[];
}

export interface MotionReferenceSummary {
  isExplicitIdle: boolean;
  isEffectiveIdle: boolean;
  sameActionMotions: Array<{ id: string; name: string; weight: number }>;
  eventExpressionIds: Array<{ index: number; expressionId: string; exists: boolean }>;
  unknownEffectEvents: Array<{ index: number; effect: string }>;
  physicsOutputTracks: string[];
}

export interface ActionUsage {
  action: string;
  motionIds: string[];
  totalWeight: number;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundNumber(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function isEasing(value: unknown): value is CharacterEasing {
  return typeof value === 'string' && value in EASING_LABELS;
}

function fail(error: string, needsCleanup = false): MotionOpFailure {
  return needsCleanup ? { ok: false, error, needsCleanup: true } : { ok: false, error };
}

function failFromErrors(errors: string[]): MotionOpFailure {
  return { ok: false, error: errors.join('；') };
}

function mapDocument(
  project: CharacterModelProject,
  updater: (document: CharacterModelDocument) => CharacterModelDocument,
): CharacterModelProject {
  return { ...project, document: updater(project.document) };
}

function replaceMotionAt(
  document: CharacterModelDocument,
  motionIndex: number,
  nextMotion: CharacterMotion,
): CharacterModelDocument {
  const motions = document.motions.slice();
  motions[motionIndex] = nextMotion;
  return { ...document, motions };
}

function replaceTrackAt(
  motion: CharacterMotion,
  trackIndex: number,
  nextTrack: CharacterTrack,
): CharacterMotion {
  const tracks = motion.tracks.slice();
  tracks[trackIndex] = nextTrack;
  return { ...motion, tracks };
}

/** 物理输出参数集合（动作轨道驱动这些参数会产生 warning） */
export function getPhysicsOutputParameters(document: CharacterModelDocument): Set<string> {
  const outputs = new Set<string>();
  for (const entry of document.physics ?? []) {
    if (typeof entry?.output === 'string' && entry.output.length > 0) outputs.add(entry.output);
  }
  return outputs;
}

// ─────────────────────────────────────────────────────────────
// 元数据与校验
// ─────────────────────────────────────────────────────────────

export function motionToMetadataFields(motion: CharacterMotion): MotionMetadataFields {
  const loop = motion.loop === true;
  const rawLoopCount = motion.loopCount;
  const loopCount =
    typeof rawLoopCount === 'number' && Number.isFinite(rawLoopCount)
      ? rawLoopCount
      : 1;
  return {
    id: motion.id ?? '',
    name: motion.name ?? '',
    action: motion.action ?? '',
    durationMs: motion.durationMs,
    loop,
    loopCount,
    weight: motion.weight ?? DEFAULT_MOTION_WEIGHT,
    fadeInMs: motion.fadeInMs ?? 0,
    fadeOutMs: motion.fadeOutMs ?? 0,
  };
}

export function motionToTagFields(motion: CharacterMotion): MotionTagFields {
  const tags = motion.tags;
  return {
    moods: [...(tags?.moods ?? [])],
    events: [...(tags?.events ?? [])],
    minLevel: tags?.minLevel ?? '',
  };
}

/**
 * 校验动作元数据字段（与 core validateMotions 口径一致，额外给出重复 action 的权重说明）。
 */
export function validateMotionMetadataFields(
  fields: MotionMetadataFields,
  existingMotions: readonly CharacterMotion[],
  options: { ignoreId?: string } = {},
): MotionMetadataValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const ignoreId = options.ignoreId;
  const others = existingMotions.filter(
    (motion) => !(ignoreId !== undefined && motion.id === ignoreId),
  );

  const id = typeof fields.id === 'string' ? fields.id.trim() : '';
  if (!CHARACTER_ID_PATTERN.test(id)) {
    errors.push(`id 必须匹配 ${CHARACTER_ID_PATTERN.source}`);
  } else if (others.some((motion) => motion.id === id)) {
    errors.push(`已存在 id 为「${id}」的动作`);
  }

  const name = typeof fields.name === 'string' ? fields.name.trim() : '';
  if (name.length > 64) errors.push('名称长度不能超过 64 个字符');

  const action = typeof fields.action === 'string' ? fields.action.trim() : '';
  if (!CHARACTER_ACTION_PATTERN.test(action)) {
    errors.push(`action 必须匹配 ${CHARACTER_ACTION_PATTERN.source}`);
  }

  if (
    !isFiniteNumber(fields.durationMs) ||
    fields.durationMs < MOTION_DURATION_MIN_MS ||
    fields.durationMs > MOTION_DURATION_MAX_MS
  ) {
    errors.push(`durationMs 必须是 [${MOTION_DURATION_MIN_MS}, ${MOTION_DURATION_MAX_MS}] 内的有限数字`);
  }

  if (!Number.isInteger(fields.loopCount) || fields.loopCount < 0 || fields.loopCount > 99) {
    errors.push('loopCount 必须是 0~99 的整数');
  } else if (!fields.loop && fields.loopCount !== 1) {
    errors.push('非循环动作的 loopCount 必须为 1');
  }

  if (
    !isFiniteNumber(fields.weight) ||
    fields.weight < MOTION_WEIGHT_MIN ||
    fields.weight > MOTION_WEIGHT_MAX
  ) {
    errors.push(`weight 必须是 [${MOTION_WEIGHT_MIN}, ${MOTION_WEIGHT_MAX}] 内的有限数字`);
  }

  for (const [key, label] of [
    ['fadeInMs', 'fadeInMs'],
    ['fadeOutMs', 'fadeOutMs'],
  ] as const) {
    const value = fields[key];
    if (!isFiniteNumber(value) || value < 0 || value > MOTION_FADE_MAX_MS) {
      errors.push(`${label} 必须是 [0, ${MOTION_FADE_MAX_MS}] 内的有限数字`);
    }
  }

  if (CHARACTER_ACTION_PATTERN.test(action)) {
    const sameAction = others.filter((motion) => motion.action === action);
    if (sameAction.length > 0) {
      const totalWeight =
        sameAction.reduce((sum, motion) => sum + (motion.weight ?? DEFAULT_MOTION_WEIGHT), 0) +
        (isFiniteNumber(fields.weight) && fields.weight > 0 ? fields.weight : DEFAULT_MOTION_WEIGHT);
      warnings.push(
        `动作「${action}」已有 ${sameAction.length} 个 Motion（含当前共 ${sameAction.length + 1} 个，总权重 ${totalWeight}）：运行时按 weight 加权随机选择`,
      );
    }
  }

  return { errors, warnings };
}

/** 校验动作轨道（参数存在、不重复、关键帧时间/数值/缓动与物理输出 warning） */
function validateMotionTracks(
  motion: CharacterMotion,
  document: CharacterModelDocument,
  physicalOutputs: ReadonlySet<string>,
): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const params = new Map<string, CharacterParameterDef>(
    document.parameters.map((def) => [def.id, def]),
  );
  const tracks = motion.tracks;
  if (!Array.isArray(tracks)) {
    return { errors: ['tracks 必须是数组'], warnings };
  }
  if (tracks.length > MAX_TRACKS_PER_MOTION) {
    errors.push(`轨道数量 ${tracks.length} 超过上限 ${MAX_TRACKS_PER_MOTION}`);
  }
  const durationMs = isFiniteNumber(motion.durationMs) ? motion.durationMs : 0;
  const seen = new Set<string>();
  tracks.forEach((track, trackIndex) => {
    const prefix = `轨道 #${trackIndex + 1}`;
    if (!track || typeof track !== 'object') {
      errors.push(`${prefix} 不是对象`);
      return;
    }
    const parameter = typeof track.parameter === 'string' ? track.parameter : '';
    const def = params.get(parameter);
    if (!def) {
      errors.push(`${prefix} 引用了未声明的参数「${parameter}」`);
    } else {
      if (seen.has(parameter)) {
        errors.push(`参数「${parameter}」被重复绑定多条轨道`);
      }
      seen.add(parameter);
      if (physicalOutputs.has(parameter)) {
        warnings.push(`${prefix} 驱动了物理输出参数「${parameter}」，运行时会被物理输出覆盖`);
      }
    }
    if (track.mode !== undefined && track.mode !== 'override' && track.mode !== 'add') {
      errors.push(`${prefix} 的 mode 必须是 override 或 add`);
    }
    if (
      !Array.isArray(track.keys) ||
      track.keys.length === 0 ||
      track.keys.length > MAX_KEYS_PER_TRACK
    ) {
      errors.push(`${prefix} 的关键帧数量必须是 1~${MAX_KEYS_PER_TRACK}`);
      return;
    }
    let previousT = Number.NEGATIVE_INFINITY;
    track.keys.forEach((key, keyIndex) => {
      const keyPrefix = `${prefix} 关键帧 #${keyIndex + 1}`;
      if (!key || typeof key !== 'object') {
        errors.push(`${keyPrefix} 不是对象`);
        return;
      }
      if (!isFiniteNumber(key.t) || key.t < 0 || key.t > durationMs) {
        errors.push(`${keyPrefix} 的时间必须在 [0, ${durationMs}] 内`);
      } else {
        if (key.t <= previousT) errors.push(`${keyPrefix} 的时间必须严格递增`);
        previousT = key.t;
      }
      if (!isFiniteNumber(key.value)) {
        errors.push(`${keyPrefix} 的值必须是有限数字`);
      } else if (def && (key.value < def.min || key.value > def.max)) {
        errors.push(`${keyPrefix} 的值 ${key.value} 超出参数「${parameter}」范围 [${def.min}, ${def.max}]`);
      }
      if (key.easing !== undefined && !isEasing(key.easing)) {
        errors.push(`${keyPrefix} 的 easing 不合法`);
      }
    });
  });
  return { errors, warnings };
}

/** 校验动作事件（时间范围/升序、特效非空与未知特效 warning、表情引用存在） */
function validateMotionEvents(
  motion: CharacterMotion,
  document: CharacterModelDocument,
): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const events = motion.events;
  if (events === undefined) return { errors, warnings };
  if (!Array.isArray(events)) {
    return { errors: ['events 必须是数组'], warnings };
  }
  if (events.length > MAX_EVENTS_PER_MOTION) {
    errors.push(`事件数量 ${events.length} 超过上限 ${MAX_EVENTS_PER_MOTION}`);
  }
  const durationMs = isFiniteNumber(motion.durationMs) ? motion.durationMs : 0;
  const expressionIds = new Set(document.expressions.map((expression) => expression.id));
  const knownEffects = new Set(KNOWN_EFFECT_NAMES);
  let previousTime = Number.NEGATIVE_INFINITY;
  events.forEach((event, index) => {
    const prefix = `事件 #${index + 1}`;
    if (!event || typeof event !== 'object') {
      errors.push(`${prefix} 不是对象`);
      return;
    }
    const timeMs = event.timeMs;
    if (!isFiniteNumber(timeMs) || timeMs < 0 || timeMs > durationMs) {
      errors.push(`${prefix} 的时间必须在 [0, ${durationMs}] 内`);
    } else {
      if (timeMs < previousTime) errors.push('事件必须按时间升序排列');
      previousTime = timeMs;
    }
    if (event.type === 'effect') {
      const effect = typeof event.effect === 'string' ? event.effect.trim() : '';
      if (effect.length === 0) {
        errors.push(`${prefix} 的特效名不能为空`);
      } else if (!knownEffects.has(effect)) {
        warnings.push(`${prefix} 使用了未识别的特效「${effect}」，运行时会忽略`);
      }
    } else if (event.type === 'expression') {
      const expressionId = typeof event.expressionId === 'string' ? event.expressionId : '';
      if (!expressionIds.has(expressionId)) {
        errors.push(`${prefix} 引用了不存在的表情「${expressionId}」`);
      }
    } else {
      errors.push(`${prefix} 的 type 必须是 effect 或 expression`);
    }
  });
  return { errors, warnings };
}

/** 按 core 规则校验单条动作（元数据 + 轨道 + 事件 + 标签） */
export function validateMotionDraft(
  motion: CharacterMotion,
  document: CharacterModelDocument,
): MotionDraftValidation {
  const metadata = validateMotionMetadataFields(motionToMetadataFields(motion), document.motions, {
    ignoreId: motion.id,
  });
  const errors = [...metadata.errors];
  const warnings = [...metadata.warnings];
  const tags = motion.tags;
  if (tags !== undefined) {
    if (typeof tags !== 'object' || tags === null) {
      errors.push('tags 必须是对象');
    } else {
      if (tags.moods !== undefined) {
        if (
          !Array.isArray(tags.moods) ||
          !tags.moods.every((mood) => (MOOD_LABELS as readonly string[]).includes(mood))
        ) {
          errors.push('tags.moods 必须是合法心情标签数组');
        }
      }
      if (tags.events !== undefined) {
        if (
          !Array.isArray(tags.events) ||
          !tags.events.every((event) => (PERFORMANCE_EVENTS as readonly string[]).includes(event))
        ) {
          errors.push('tags.events 必须是合法演出事件数组');
        }
      }
      if (tags.minLevel !== undefined && !AFFINITY_LEVELS.includes(tags.minLevel)) {
        errors.push('tags.minLevel 不是合法关系阶段');
      }
    }
  }
  const physicalOutputs = getPhysicsOutputParameters(document);
  const tracks = validateMotionTracks(motion, document, physicalOutputs);
  const events = validateMotionEvents(motion, document);
  errors.push(...tracks.errors, ...events.errors);
  warnings.push(...tracks.warnings, ...events.warnings);
  return { errors, warnings };
}

// ─────────────────────────────────────────────────────────────
// 动作增删改、复制与待机
// ─────────────────────────────────────────────────────────────

export function suggestMotionId(motions: readonly CharacterMotion[]): string {
  const used = new Set(motions.map((motion) => motion.id));
  let index = 1;
  while (used.has(`motion_${index}`)) index += 1;
  return `motion_${index}`;
}

export interface CreateMotionOptions {
  id?: string;
  name?: string;
  action?: string;
  durationMs?: number;
}

export interface CreateMotionSuccess {
  project: CharacterModelProject;
  motion: CharacterMotion;
  motionIndex: number;
  warnings: string[];
}

export function createMotion(
  project: CharacterModelProject,
  options: CreateMotionOptions = {},
): MotionOpResult<CreateMotionSuccess> {
  const document = project.document;
  if (document.motions.length >= MAX_MOTIONS) {
    return fail(`动作数量已达上限 ${MAX_MOTIONS}`);
  }
  const used = new Set(document.motions.map((motion) => motion.id));
  const desiredId = options.id?.trim();
  const id = desiredId ? createUniqueModelId(desiredId, used, 'motion') : suggestMotionId(document.motions);
  const hasIdleAction = document.motions.some((motion) => motion.action === 'idle');
  const action =
    typeof options.action === 'string' && options.action.trim().length > 0
      ? options.action.trim()
      : hasIdleAction
        ? 'custom'
        : 'idle';
  const durationMs = options.durationMs ?? DEFAULT_MOTION_DURATION_MS;
  const loop = action === 'idle';
  const fields: MotionMetadataFields = {
    id,
    name: options.name ?? (action === 'idle' ? '待机动作' : '新动作'),
    action,
    durationMs,
    loop,
    loopCount: loop ? 0 : 1,
    weight: DEFAULT_MOTION_WEIGHT,
    fadeInMs: DEFAULT_FADE_IN_MS,
    fadeOutMs: DEFAULT_FADE_OUT_MS,
  };
  const validation = validateMotionMetadataFields(fields, document.motions);
  if (validation.errors.length > 0) return failFromErrors(validation.errors);

  const motion: CharacterMotion = {
    id,
    name: fields.name.trim(),
    action,
    durationMs: Math.round(durationMs),
    loop,
    loopCount: fields.loopCount,
    weight: fields.weight,
    fadeInMs: fields.fadeInMs,
    fadeOutMs: fields.fadeOutMs,
    events: [],
    tracks: [],
  };
  if (motion.name === undefined || motion.name.length === 0) delete motion.name;

  const shouldSetIdle = action === 'idle' && !hasIdleAction && document.defaults?.idleMotionId == null;
  const nextDocument: CharacterModelDocument = {
    ...document,
    motions: [...document.motions, motion],
    ...(shouldSetIdle
      ? { defaults: { ...(document.defaults ?? {}), idleMotionId: id } }
      : {}),
  };
  return {
    ok: true,
    project: mapDocument(project, () => nextDocument),
    motion,
    motionIndex: nextDocument.motions.length - 1,
    warnings: validation.warnings,
  };
}

export interface DuplicateMotionSuccess {
  project: CharacterModelProject;
  motion: CharacterMotion;
  motionIndex: number;
  warnings: string[];
}

export function duplicateMotion(
  project: CharacterModelProject,
  motionId: string,
): MotionOpResult<DuplicateMotionSuccess> {
  const document = project.document;
  if (document.motions.length >= MAX_MOTIONS) {
    return fail(`动作数量已达上限 ${MAX_MOTIONS}`);
  }
  const index = document.motions.findIndex((motion) => motion.id === motionId);
  const original = index >= 0 ? document.motions[index] : undefined;
  if (!original) return fail(`动作「${motionId}」不存在`);
  const used = new Set(document.motions.map((motion) => motion.id));
  const copy = JSON.parse(JSON.stringify(original)) as CharacterMotion;
  copy.id = createUniqueModelId(`${original.id}_copy`, used, 'motion');
  copy.name = `${original.name || original.id} 副本`;
  const motions = document.motions.slice();
  motions.splice(index + 1, 0, copy);
  const nextDocument: CharacterModelDocument = { ...document, motions };
  const warnings = [
    `复制后的动作与「${original.action}」共享 action：运行时按 weight 加权随机选择（当前权重 ${copy.weight ?? DEFAULT_MOTION_WEIGHT}）`,
  ];
  return {
    ok: true,
    project: mapDocument(project, () => nextDocument),
    motion: copy,
    motionIndex: index + 1,
    warnings,
  };
}

export interface DeleteMotionSuccess {
  project: CharacterModelProject;
  removed: CharacterMotion;
  wasIdleMotion: boolean;
  wasExplicitIdle: boolean;
  nextIdleMotionId: string | null;
}

export function deleteMotion(
  project: CharacterModelProject,
  motionId: string,
): MotionOpResult<DeleteMotionSuccess> {
  const document = project.document;
  const index = document.motions.findIndex((motion) => motion.id === motionId);
  const removed = index >= 0 ? document.motions[index] : undefined;
  if (!removed) return fail(`动作「${motionId}」不存在`);
  const wasEffectiveIdle = resolveIdleMotion(document)?.id === motionId;
  const wasExplicitIdle = document.defaults?.idleMotionId === motionId;
  const motions = document.motions.filter((motion) => motion.id !== motionId);
  const nextDefaults = wasExplicitIdle
    ? { ...(document.defaults ?? {}), idleMotionId: null }
    : document.defaults;
  const nextDocument: CharacterModelDocument = {
    ...document,
    motions,
    ...(nextDefaults !== undefined ? { defaults: nextDefaults } : {}),
  };
  const nextIdle = resolveIdleMotion(nextDocument);
  return {
    ok: true,
    project: mapDocument(project, () => nextDocument),
    removed,
    wasIdleMotion: wasEffectiveIdle,
    wasExplicitIdle,
    nextIdleMotionId: nextIdle?.id ?? null,
  };
}

export interface MotionMetadataUpdateSuccess {
  project: CharacterModelProject;
  motion: CharacterMotion;
  warnings: string[];
  renamedFrom?: string;
}

/**
 * 更新动作元数据；缩短 durationMs 使关键帧/事件越界时需要 cleanup: true 才会联动裁剪
 * （越界关键帧移除，轨道全部越界时保留首帧并夹持到新时长；越界事件移除）。
 */
export function updateMotionMetadata(
  project: CharacterModelProject,
  motionId: string,
  fields: MotionMetadataFields,
  options: { cleanup?: boolean } = {},
): MotionOpResult<MotionMetadataUpdateSuccess> {
  const document = project.document;
  const index = document.motions.findIndex((motion) => motion.id === motionId);
  const current = index >= 0 ? document.motions[index] : undefined;
  if (!current) return fail(`动作「${motionId}」不存在`);
  const validation = validateMotionMetadataFields(fields, document.motions, { ignoreId: motionId });
  if (validation.errors.length > 0) return failFromErrors(validation.errors);

  const nextId = fields.id.trim();
  const nextName = fields.name.trim();
  const nextAction = fields.action.trim();
  const nextDuration = Math.round(fields.durationMs);
  const nextLoop = fields.loop === true;
  const nextLoopCount = nextLoop ? Math.round(fields.loopCount) : 1;
  const nextWeight = roundNumber(fields.weight, 2);
  const nextFadeIn = Math.round(fields.fadeInMs);
  const nextFadeOut = Math.round(fields.fadeOutMs);

  const trackCount = current.tracks.reduce(
    (sum, track) => sum + track.keys.filter((key) => key.t > nextDuration).length,
    0,
  );
  const eventCount = (current.events ?? []).filter((event) => event.timeMs > nextDuration).length;
  const needsCleanup = trackCount > 0 || eventCount > 0;
  if (needsCleanup && options.cleanup !== true) {
    return fail(
      `缩短时长后有 ${trackCount} 个关键帧、${eventCount} 个事件超出新时长，请确认联动清理`,
      true,
    );
  }

  const trimmed = needsCleanup
    ? trimMotionToDuration(current, nextDuration)
    : { tracks: current.tracks, events: current.events ?? [], removedKeys: 0, removedEvents: 0, clampedTracks: 0 };

  const nextMotion: CharacterMotion = {
    ...current,
    id: nextId,
    action: nextAction,
    durationMs: nextDuration,
    loop: nextLoop,
    loopCount: nextLoopCount,
    weight: nextWeight,
    fadeInMs: nextFadeIn,
    fadeOutMs: nextFadeOut,
    tracks: trimmed.tracks,
  };
  if (nextName.length > 0) nextMotion.name = nextName;
  else delete nextMotion.name;
  if (trimmed.events.length > 0) nextMotion.events = trimmed.events;
  else delete nextMotion.events;

  let nextDocument = replaceMotionAt(document, index, nextMotion);
  if (nextId !== motionId && document.defaults?.idleMotionId === motionId) {
    nextDocument = {
      ...nextDocument,
      defaults: { ...(nextDocument.defaults ?? {}), idleMotionId: nextId },
    };
  }

  const warnings = [...validation.warnings];
  if (nextDocument.defaults?.idleMotionId === nextId && nextAction !== 'idle') {
    warnings.push('当前动作被指定为待机动作（defaults.idleMotionId），但 action 不是 "idle"，校验会给出 warning');
  }
  if (trimmed.removedKeys > 0 || trimmed.removedEvents > 0 || trimmed.clampedTracks > 0) {
    warnings.push(
      `已联动清理越界内容：移除 ${trimmed.removedKeys} 个关键帧、${trimmed.removedEvents} 个事件${trimmed.clampedTracks > 0 ? `，${trimmed.clampedTracks} 条轨道首帧夹持到新时长` : ''}`,
    );
  }

  const success: MotionMetadataUpdateSuccess = {
    project: mapDocument(project, () => nextDocument),
    motion: nextMotion,
    warnings,
  };
  if (nextId !== motionId) success.renamedFrom = motionId;
  return { ok: true, ...success };
}

export interface MotionTrimResult {
  tracks: CharacterTrack[];
  events: CharacterMotionEvent[];
  removedKeys: number;
  removedEvents: number;
  clampedTracks: number;
}

/** 将轨道关键帧与事件裁剪到新的时长（越界 key 移除；轨道全部越界时首帧夹持到时长） */
export function trimMotionToDuration(
  motion: CharacterMotion,
  nextDurationMs: number,
): MotionTrimResult {
  let removedKeys = 0;
  let clampedTracks = 0;
  const tracks = motion.tracks.map((track) => {
    const kept: CharacterTrackKey[] = [];
    for (const key of track.keys) {
      if (key.t <= nextDurationMs) kept.push({ ...key });
      else removedKeys += 1;
    }
    if (kept.length === 0 && track.keys.length > 0) {
      const first = track.keys[0];
      if (first) {
        kept.push({ ...first, t: Math.max(0, nextDurationMs) });
        clampedTracks += 1;
      }
    }
    return { ...track, keys: kept };
  });
  let removedEvents = 0;
  const events: CharacterMotionEvent[] = [];
  for (const event of motion.events ?? []) {
    if (event.timeMs <= nextDurationMs) events.push({ ...event });
    else removedEvents += 1;
  }
  return { tracks, events, removedKeys, removedEvents, clampedTracks };
}

export interface SetIdleMotionSuccess {
  project: CharacterModelProject;
  effectiveIdleMotionId: string | null;
  warnings: string[];
}

/** 指定/清除 defaults.idleMotionId（null 时回退到首个 action="idle" 的动作） */
export function setIdleMotion(
  project: CharacterModelProject,
  motionId: string | null,
): MotionOpResult<SetIdleMotionSuccess> {
  const document = project.document;
  const warnings: string[] = [];
  let defaults = { ...(document.defaults ?? {}) };
  if (motionId === null) {
    defaults = { ...defaults, idleMotionId: null };
  } else {
    const motion = document.motions.find((item) => item.id === motionId);
    if (!motion) return fail(`动作「${motionId}」不存在`);
    defaults = { ...defaults, idleMotionId: motionId };
    if (motion.action !== 'idle') {
      warnings.push(`动作「${motionId}」的 action 不是 "idle"，core 校验会给出 warning`);
    }
  }
  const nextDocument: CharacterModelDocument = { ...document, defaults };
  const effective = resolveIdleMotion(nextDocument);
  if (motionId === null && effective) {
    warnings.push(`未指定待机动作，运行时将回退使用首个 action="idle" 的动作「${effective.id}」`);
  }
  return {
    ok: true,
    project: mapDocument(project, () => nextDocument),
    effectiveIdleMotionId: effective?.id ?? null,
    warnings,
  };
}

/** 更新动作筛选标签（moods/events/minLevel）；全部为空时移除 tags */
export function updateMotionTags(
  project: CharacterModelProject,
  motionId: string,
  fields: MotionTagFields,
): MotionOpResult<{ project: CharacterModelProject; motion: CharacterMotion }> {
  const document = project.document;
  const index = document.motions.findIndex((motion) => motion.id === motionId);
  const current = index >= 0 ? document.motions[index] : undefined;
  if (!current) return fail(`动作「${motionId}」不存在`);
  const errors: string[] = [];
  if (!Array.isArray(fields.moods) || !fields.moods.every((mood) => (MOOD_LABELS as readonly string[]).includes(mood))) {
    errors.push('moods 必须是合法心情标签数组');
  }
  if (
    !Array.isArray(fields.events) ||
    !fields.events.every((event) => (PERFORMANCE_EVENTS as readonly string[]).includes(event))
  ) {
    errors.push('events 必须是合法演出事件数组');
  }
  if (fields.minLevel !== '' && !AFFINITY_LEVELS.includes(fields.minLevel)) {
    errors.push('minLevel 不是合法关系阶段');
  }
  if (errors.length > 0) return failFromErrors(errors);

  const moods = Array.from(new Set(fields.moods));
  const events = Array.from(new Set(fields.events));
  const tags: CharacterMotionTags = {};
  if (moods.length > 0) tags.moods = moods;
  if (events.length > 0) tags.events = events;
  if (fields.minLevel !== '') tags.minLevel = fields.minLevel;

  const nextMotion: CharacterMotion = { ...current };
  if (Object.keys(tags).length > 0) nextMotion.tags = tags;
  else delete nextMotion.tags;
  const nextDocument = replaceMotionAt(document, index, nextMotion);
  return {
    ok: true,
    project: mapDocument(project, () => nextDocument),
    motion: nextMotion,
  };
}

/** 动作引用信息（待机指定、同 action 竞争权重、表情事件与物理冲突） */
export function getMotionReferences(
  document: CharacterModelDocument,
  motionId: string,
): MotionReferenceSummary {
  const motion = document.motions.find((item) => item.id === motionId);
  const result: MotionReferenceSummary = {
    isExplicitIdle: document.defaults?.idleMotionId === motionId,
    isEffectiveIdle: resolveIdleMotion(document)?.id === motionId,
    sameActionMotions: [],
    eventExpressionIds: [],
    unknownEffectEvents: [],
    physicsOutputTracks: [],
  };
  if (!motion) return result;
  result.sameActionMotions = document.motions
    .filter((item) => item.id !== motionId && item.action === motion.action)
    .map((item) => ({
      id: item.id,
      name: item.name || item.id,
      weight: item.weight ?? DEFAULT_MOTION_WEIGHT,
    }));
  const expressionIds = new Set(document.expressions.map((expression) => expression.id));
  const knownEffects = new Set(KNOWN_EFFECT_NAMES);
  (motion.events ?? []).forEach((event, index) => {
    if (event.type === 'expression') {
      result.eventExpressionIds.push({
        index,
        expressionId: event.expressionId,
        exists: expressionIds.has(event.expressionId),
      });
    } else if (!knownEffects.has(event.effect)) {
      result.unknownEffectEvents.push({ index, effect: event.effect });
    }
  });
  const physicalOutputs = getPhysicsOutputParameters(document);
  result.physicsOutputTracks = motion.tracks
    .map((track) => track.parameter)
    .filter((parameter) => physicalOutputs.has(parameter));
  return result;
}

/** 按 action 汇总 Motion 数量与权重和（用于重复 action 提示与加权选择说明） */
export function getActionUsage(document: CharacterModelDocument): ActionUsage[] {
  const map = new Map<string, ActionUsage>();
  for (const motion of document.motions) {
    const action = motion.action || '(空)';
    const existing = map.get(action);
    const weight = motion.weight ?? DEFAULT_MOTION_WEIGHT;
    if (existing) {
      existing.motionIds.push(motion.id);
      existing.totalWeight += weight;
    } else {
      map.set(action, { action, motionIds: [motion.id], totalWeight: weight });
    }
  }
  return Array.from(map.values());
}

/** 内置动作下拉选项：PET_ACTIONS + 模型自定义动作名（去重） */
export function listActionOptions(document: CharacterModelDocument): string[] {
  const result: string[] = [...PET_ACTIONS];
  for (const motion of document.motions) {
    if (motion.action && !result.includes(motion.action)) result.push(motion.action);
  }
  return result;
}

// ─────────────────────────────────────────────────────────────
// 轨道与关键帧
// ─────────────────────────────────────────────────────────────

export interface AddTrackSuccess {
  project: CharacterModelProject;
  trackIndex: number;
  warnings: string[];
}

export function addMotionTrack(
  project: CharacterModelProject,
  motionId: string,
  parameter: string,
  options: { mode?: 'override' | 'add'; initialValue?: number } = {},
): MotionOpResult<AddTrackSuccess> {
  const document = project.document;
  const index = document.motions.findIndex((motion) => motion.id === motionId);
  const motion = index >= 0 ? document.motions[index] : undefined;
  if (!motion) return fail(`动作「${motionId}」不存在`);
  if (motion.tracks.length >= MAX_TRACKS_PER_MOTION) {
    return fail(`单个动作最多 ${MAX_TRACKS_PER_MOTION} 条轨道`);
  }
  const paramDef = document.parameters.find((def) => def.id === parameter);
  if (!paramDef) return fail(`参数「${parameter}」不存在`);
  if (motion.tracks.some((track) => track.parameter === parameter)) {
    return fail(`参数「${parameter}」已有轨道，同一动作内不能重复绑定`);
  }
  if (!(motion.durationMs > 0)) return fail('动作时长无效，请先修正 durationMs');
  const mode = options.mode === 'add' ? 'add' : 'override';
  const rawValue =
    options.initialValue !== undefined && Number.isFinite(options.initialValue)
      ? options.initialValue
      : paramDef.default;
  const value = roundNumber(clampNumber(rawValue, paramDef.min, paramDef.max), 4);
  const keys: CharacterTrackKey[] = [
    { t: 0, value, easing: 'linear' },
    { t: motion.durationMs, value, easing: 'linear' },
  ];
  const track: CharacterTrack = { parameter, mode, keys };
  const warnings: string[] = [];
  if (getPhysicsOutputParameters(document).has(parameter)) {
    warnings.push(`参数「${parameter}」是物理输出参数，动作轨道会被物理输出覆盖`);
  }
  const nextDocument = replaceMotionAt(document, index, {
    ...motion,
    tracks: [...motion.tracks, track],
  });
  return {
    ok: true,
    project: mapDocument(project, () => nextDocument),
    trackIndex: motion.tracks.length,
    warnings,
  };
}

export function removeMotionTrack(
  project: CharacterModelProject,
  motionId: string,
  trackIndex: number,
): MotionOpResult<{ project: CharacterModelProject }> {
  const document = project.document;
  const index = document.motions.findIndex((motion) => motion.id === motionId);
  const motion = index >= 0 ? document.motions[index] : undefined;
  if (!motion) return fail(`动作「${motionId}」不存在`);
  if (!Number.isInteger(trackIndex) || trackIndex < 0 || trackIndex >= motion.tracks.length) {
    return fail('轨道不存在');
  }
  const tracks = motion.tracks.filter((_, itemIndex) => itemIndex !== trackIndex);
  const nextDocument = replaceMotionAt(document, index, { ...motion, tracks });
  return { ok: true, project: mapDocument(project, () => nextDocument) };
}

export function setMotionTrackMode(
  project: CharacterModelProject,
  motionId: string,
  trackIndex: number,
  mode: 'override' | 'add',
): MotionOpResult<{ project: CharacterModelProject }> {
  if (mode !== 'override' && mode !== 'add') return fail('mode 必须是 override 或 add');
  const document = project.document;
  const index = document.motions.findIndex((motion) => motion.id === motionId);
  const motion = index >= 0 ? document.motions[index] : undefined;
  if (!motion) return fail(`动作「${motionId}」不存在`);
  const track = motion.tracks[trackIndex];
  if (!track) return fail('轨道不存在');
  if (track.mode === mode) return { ok: true, project };
  const nextMotion = replaceTrackAt(motion, trackIndex, { ...track, mode });
  const nextDocument = replaceMotionAt(document, index, nextMotion);
  return { ok: true, project: mapDocument(project, () => nextDocument) };
}

export interface AddKeySuccess {
  project: CharacterModelProject;
  keyIndex: number;
  key: CharacterTrackKey;
  warnings: string[];
}

export function addMotionKey(
  project: CharacterModelProject,
  motionId: string,
  trackIndex: number,
  timeMs: number,
  options: { value?: number; easing?: CharacterEasing; snapMs?: number } = {},
): MotionOpResult<AddKeySuccess> {
  const document = project.document;
  const index = document.motions.findIndex((motion) => motion.id === motionId);
  const motion = index >= 0 ? document.motions[index] : undefined;
  if (!motion) return fail(`动作「${motionId}」不存在`);
  const track = motion.tracks[trackIndex];
  if (!track) return fail('轨道不存在');
  if (!Array.isArray(track.keys) || track.keys.length >= MAX_KEYS_PER_TRACK) {
    return fail(`单条轨道最多 ${MAX_KEYS_PER_TRACK} 个关键帧`);
  }
  if (!(motion.durationMs > 0)) return fail('动作时长无效，请先修正 durationMs');
  if (!Number.isFinite(timeMs)) return fail('时间必须是有限数字');
  const paramDef = document.parameters.find((def) => def.id === track.parameter);
  if (!paramDef) return fail(`轨道引用的参数「${track.parameter}」不存在`);
  const easing = options.easing ?? 'linear';
  if (!isEasing(easing)) return fail('easing 不合法');
  const t = snapTimelineTime(timeMs, motion.durationMs, options.snapMs);
  if (track.keys.some((key) => Math.abs(key.t - t) < 1e-6)) {
    return fail(`时间 ${t}ms 已存在关键帧`);
  }
  let value: number;
  if (options.value !== undefined) {
    if (!Number.isFinite(options.value)) return fail('关键帧值必须是有限数字');
    if (options.value < paramDef.min || options.value > paramDef.max) {
      return fail(`关键帧值 ${options.value} 超出参数「${track.parameter}」范围 [${paramDef.min}, ${paramDef.max}]`);
    }
    value = roundNumber(options.value, 4);
  } else {
    const evaluated = evaluateTrackKeys(track.keys, t) ?? paramDef.default;
    value = roundNumber(clampNumber(evaluated, paramDef.min, paramDef.max), 4);
  }
  const key: CharacterTrackKey = { t, value, easing };
  const keys = track.keys.slice();
  let insertAt = keys.findIndex((item) => item.t > t);
  if (insertAt < 0) insertAt = keys.length;
  keys.splice(insertAt, 0, key);
  const nextMotion = replaceTrackAt(motion, trackIndex, { ...track, keys });
  const nextDocument = replaceMotionAt(document, index, nextMotion);
  const warnings: string[] = [];
  if (getPhysicsOutputParameters(document).has(track.parameter)) {
    warnings.push(`参数「${track.parameter}」是物理输出参数，动作轨道会被物理输出覆盖`);
  }
  return {
    ok: true,
    project: mapDocument(project, () => nextDocument),
    keyIndex: insertAt,
    key,
    warnings,
  };
}

export interface UpdateKeyResult {
  project: CharacterModelProject;
  key: CharacterTrackKey;
}

export function updateMotionKey(
  project: CharacterModelProject,
  motionId: string,
  trackIndex: number,
  keyIndex: number,
  patch: { timeMs?: number; value?: number; easing?: CharacterEasing },
  options: { snapMs?: number } = {},
): MotionOpResult<UpdateKeyResult> {
  const document = project.document;
  const index = document.motions.findIndex((motion) => motion.id === motionId);
  const motion = index >= 0 ? document.motions[index] : undefined;
  if (!motion) return fail(`动作「${motionId}」不存在`);
  const track = motion.tracks[trackIndex];
  if (!track) return fail('轨道不存在');
  const currentKey = track.keys[keyIndex];
  if (!currentKey) return fail('关键帧不存在');
  const paramDef = document.parameters.find((def) => def.id === track.parameter);
  if (!paramDef) return fail(`轨道引用的参数「${track.parameter}」不存在`);
  const durationMs = motion.durationMs;

  let nextT = currentKey.t;
  if (patch.timeMs !== undefined) {
    if (!Number.isFinite(patch.timeMs)) return fail('时间必须是有限数字');
    nextT =
      options.snapMs !== undefined
        ? snapTimelineTime(patch.timeMs, durationMs, options.snapMs)
        : Math.round(patch.timeMs);
    if (nextT < 0 || nextT > durationMs) {
      return fail(`时间必须在 [0, ${durationMs}] 内`);
    }
    const prevKey = track.keys[keyIndex - 1];
    const nextKey = track.keys[keyIndex + 1];
    if (prevKey && nextT <= prevKey.t) {
      return fail(`时间必须大于前一个关键帧 ${prevKey.t}ms`);
    }
    if (nextKey && nextT >= nextKey.t) {
      return fail(`时间必须小于后一个关键帧 ${nextKey.t}ms`);
    }
  }

  let nextValue = currentKey.value;
  if (patch.value !== undefined) {
    if (!Number.isFinite(patch.value)) return fail('关键帧值必须是有限数字');
    if (patch.value < paramDef.min || patch.value > paramDef.max) {
      return fail(`关键帧值 ${patch.value} 超出参数「${track.parameter}」范围 [${paramDef.min}, ${paramDef.max}]`);
    }
    nextValue = roundNumber(patch.value, 4);
  }

  let nextEasing = currentKey.easing;
  if (patch.easing !== undefined) {
    if (!isEasing(patch.easing)) return fail('easing 不合法');
    nextEasing = patch.easing;
  }

  const nextKey: CharacterTrackKey = { t: nextT, value: nextValue };
  if (nextEasing !== undefined) nextKey.easing = nextEasing;
  const keys = track.keys.slice();
  keys[keyIndex] = nextKey;
  const nextMotion = replaceTrackAt(motion, trackIndex, { ...track, keys });
  const nextDocument = replaceMotionAt(document, index, nextMotion);
  return {
    ok: true,
    project: mapDocument(project, () => nextDocument),
    key: nextKey,
  };
}

export interface MoveKeySuccess {
  project: CharacterModelProject;
  key: CharacterTrackKey;
  timeMs: number;
}

/** 拖动关键帧：在相邻关键帧之间夹持并应用吸附（至少间隔 MIN_KEY_GAP_MS） */
export function moveMotionKey(
  project: CharacterModelProject,
  motionId: string,
  trackIndex: number,
  keyIndex: number,
  timeMs: number,
  options: { snapMs?: number } = {},
): MotionOpResult<MoveKeySuccess> {
  const document = project.document;
  const index = document.motions.findIndex((motion) => motion.id === motionId);
  const motion = index >= 0 ? document.motions[index] : undefined;
  if (!motion) return fail(`动作「${motionId}」不存在`);
  const track = motion.tracks[trackIndex];
  if (!track) return fail('轨道不存在');
  const currentKey = track.keys[keyIndex];
  if (!currentKey) return fail('关键帧不存在');
  const durationMs = motion.durationMs;
  const prevKey = track.keys[keyIndex - 1];
  const nextKey = track.keys[keyIndex + 1];
  const minT = prevKey ? Math.ceil(prevKey.t) + MIN_KEY_GAP_MS : 0;
  const maxT = nextKey ? Math.floor(nextKey.t) - MIN_KEY_GAP_MS : durationMs;
  if (minT > maxT) return fail('相邻关键帧之间没有可用时间');
  const snapped = snapTimelineTime(timeMs, durationMs, options.snapMs);
  const t = clampNumber(snapped, minT, maxT);
  if (t === currentKey.t) {
    return { ok: true, project, key: currentKey, timeMs: t };
  }
  const nextKeyFrame: CharacterTrackKey = { ...currentKey, t };
  const keys = track.keys.slice();
  keys[keyIndex] = nextKeyFrame;
  const nextMotion = replaceTrackAt(motion, trackIndex, { ...track, keys });
  const nextDocument = replaceMotionAt(document, index, nextMotion);
  return {
    ok: true,
    project: mapDocument(project, () => nextDocument),
    key: nextKeyFrame,
    timeMs: t,
  };
}

export function deleteMotionKey(
  project: CharacterModelProject,
  motionId: string,
  trackIndex: number,
  keyIndex: number,
): MotionOpResult<{ project: CharacterModelProject }> {
  const document = project.document;
  const index = document.motions.findIndex((motion) => motion.id === motionId);
  const motion = index >= 0 ? document.motions[index] : undefined;
  if (!motion) return fail(`动作「${motionId}」不存在`);
  const track = motion.tracks[trackIndex];
  if (!track) return fail('轨道不存在');
  if (!Number.isInteger(keyIndex) || keyIndex < 0 || keyIndex >= track.keys.length) {
    return fail('关键帧不存在');
  }
  if (track.keys.length <= 1) {
    return fail('每条轨道至少保留 1 个关键帧（如需移除请删除轨道）');
  }
  const keys = track.keys.filter((_, itemIndex) => itemIndex !== keyIndex);
  const nextMotion = replaceTrackAt(motion, trackIndex, { ...track, keys });
  const nextDocument = replaceMotionAt(document, index, nextMotion);
  return { ok: true, project: mapDocument(project, () => nextDocument) };
}

export interface AlignEndpointsSuccess {
  project: CharacterModelProject;
  changed: boolean;
}

/** 首尾对齐：首个关键帧移到 0ms、最后一个关键帧移到 durationMs（单关键帧时补全为两端同值） */
export function alignMotionTrackEndpoints(
  project: CharacterModelProject,
  motionId: string,
  trackIndex: number,
): MotionOpResult<AlignEndpointsSuccess> {
  const document = project.document;
  const index = document.motions.findIndex((motion) => motion.id === motionId);
  const motion = index >= 0 ? document.motions[index] : undefined;
  if (!motion) return fail(`动作「${motionId}」不存在`);
  const track = motion.tracks[trackIndex];
  if (!track) return fail('轨道不存在');
  if (!(motion.durationMs > 0)) return fail('动作时长无效，请先修正 durationMs');
  const keys = track.keys;
  if (keys.length === 0) return fail('轨道没有关键帧');
  const duration = motion.durationMs;
  let nextKeys: CharacterTrackKey[];
  let changed = false;
  if (keys.length === 1) {
    const only = keys[0];
    if (!only) return fail('轨道没有关键帧');
    nextKeys = [{ ...only, t: 0 }, { ...only, t: duration }];
    changed = true;
  } else {
    const first = keys[0];
    const last = keys[keys.length - 1];
    if (!first || !last) return fail('轨道没有关键帧');
    nextKeys = keys.map((key) => ({ ...key }));
    const nextFirst = nextKeys[0];
    const nextLast = nextKeys[nextKeys.length - 1];
    if (!nextFirst || !nextLast) return fail('轨道没有关键帧');
    if (nextFirst.t !== 0) {
      nextFirst.t = 0;
      changed = true;
    }
    if (nextLast.t !== duration) {
      nextLast.t = duration;
      changed = true;
    }
  }
  if (!changed) return { ok: true, project, changed: false };
  const nextMotion = replaceTrackAt(motion, trackIndex, { ...track, keys: nextKeys });
  const nextDocument = replaceMotionAt(document, index, nextMotion);
  return { ok: true, project: mapDocument(project, () => nextDocument), changed: true };
}

// ─────────────────────────────────────────────────────────────
// 事件
// ─────────────────────────────────────────────────────────────

function normalizeEventInput(
  document: CharacterModelDocument,
  input: CharacterMotionEvent,
  durationMs: number,
): { ok: true; event: CharacterMotionEvent; warnings: string[] } | { ok: false; error: string } {
  const timeMs = input.timeMs;
  if (!isFiniteNumber(timeMs) || timeMs < 0 || timeMs > durationMs) {
    return { ok: false, error: `timeMs 必须在 [0, ${durationMs}] 内` };
  }
  const t = Math.round(timeMs);
  if (input.type === 'effect') {
    const effect = typeof input.effect === 'string' ? input.effect.trim() : '';
    if (effect.length === 0) return { ok: false, error: '特效名不能为空' };
    const warnings = KNOWN_EFFECT_NAMES.includes(effect)
      ? []
      : [`未知特效「${effect}」：运行时会被忽略`];
    return { ok: true, event: { timeMs: t, type: 'effect', effect }, warnings };
  }
  if (input.type === 'expression') {
    const expressionId = typeof input.expressionId === 'string' ? input.expressionId : '';
    if (!document.expressions.some((expression) => expression.id === expressionId)) {
      return { ok: false, error: `引用了不存在的表情「${expressionId}」` };
    }
    return { ok: true, event: { timeMs: t, type: 'expression', expressionId }, warnings: [] };
  }
  return { ok: false, error: '事件 type 必须是 effect 或 expression' };
}

export interface AddEventSuccess {
  project: CharacterModelProject;
  eventIndex: number;
  event: CharacterMotionEvent;
  warnings: string[];
}

export function addMotionEvent(
  project: CharacterModelProject,
  motionId: string,
  input: CharacterMotionEvent,
): MotionOpResult<AddEventSuccess> {
  const document = project.document;
  const index = document.motions.findIndex((motion) => motion.id === motionId);
  const motion = index >= 0 ? document.motions[index] : undefined;
  if (!motion) return fail(`动作「${motionId}」不存在`);
  const events = motion.events ?? [];
  if (events.length >= MAX_EVENTS_PER_MOTION) {
    return fail(`单个动作最多 ${MAX_EVENTS_PER_MOTION} 个事件`);
  }
  const normalized = normalizeEventInput(document, input, motion.durationMs);
  if (!normalized.ok) return fail(normalized.error);
  const nextEvents = events.slice();
  let insertAt = nextEvents.findIndex((event) => event.timeMs > normalized.event.timeMs);
  if (insertAt < 0) insertAt = nextEvents.length;
  nextEvents.splice(insertAt, 0, normalized.event);
  const nextDocument = replaceMotionAt(document, index, { ...motion, events: nextEvents });
  return {
    ok: true,
    project: mapDocument(project, () => nextDocument),
    eventIndex: insertAt,
    event: normalized.event,
    warnings: normalized.warnings,
  };
}

export interface UpdateEventSuccess {
  project: CharacterModelProject;
  eventIndex: number;
  event: CharacterMotionEvent;
  warnings: string[];
}

/** 修改事件（时间/类型/目标）；时间改变后会重新按升序插入并返回新下标 */
export function updateMotionEvent(
  project: CharacterModelProject,
  motionId: string,
  eventIndex: number,
  patch: MotionEventPatch,
): MotionOpResult<UpdateEventSuccess> {
  const document = project.document;
  const index = document.motions.findIndex((motion) => motion.id === motionId);
  const motion = index >= 0 ? document.motions[index] : undefined;
  if (!motion) return fail(`动作「${motionId}」不存在`);
  const events = motion.events ?? [];
  const current = events[eventIndex];
  if (!current) return fail('事件不存在');
  const nextType = patch.type ?? current.type;
  let candidate: CharacterMotionEvent;
  if (nextType === 'effect') {
    const effect =
      patch.effect !== undefined
        ? patch.effect
        : current.type === 'effect'
          ? current.effect
          : '';
    candidate = { timeMs: patch.timeMs ?? current.timeMs, type: 'effect', effect };
  } else if (nextType === 'expression') {
    const expressionId =
      patch.expressionId !== undefined
        ? patch.expressionId
        : current.type === 'expression'
          ? current.expressionId
          : '';
    candidate = { timeMs: patch.timeMs ?? current.timeMs, type: 'expression', expressionId };
  } else {
    return fail('事件 type 必须是 effect 或 expression');
  }
  const normalized = normalizeEventInput(document, candidate, motion.durationMs);
  if (!normalized.ok) return fail(normalized.error);
  const nextEvents = events.filter((_, itemIndex) => itemIndex !== eventIndex);
  let insertAt = nextEvents.findIndex((event) => event.timeMs > normalized.event.timeMs);
  if (insertAt < 0) insertAt = nextEvents.length;
  nextEvents.splice(insertAt, 0, normalized.event);
  const nextDocument = replaceMotionAt(document, index, { ...motion, events: nextEvents });
  return {
    ok: true,
    project: mapDocument(project, () => nextDocument),
    eventIndex: insertAt,
    event: normalized.event,
    warnings: normalized.warnings,
  };
}

export function removeMotionEvent(
  project: CharacterModelProject,
  motionId: string,
  eventIndex: number,
): MotionOpResult<{ project: CharacterModelProject }> {
  const document = project.document;
  const index = document.motions.findIndex((motion) => motion.id === motionId);
  const motion = index >= 0 ? document.motions[index] : undefined;
  if (!motion) return fail(`动作「${motionId}」不存在`);
  const events = motion.events ?? [];
  if (!Number.isInteger(eventIndex) || eventIndex < 0 || eventIndex >= events.length) {
    return fail('事件不存在');
  }
  const nextEvents = events.filter((_, itemIndex) => itemIndex !== eventIndex);
  const nextDocument = replaceMotionAt(document, index, { ...motion, events: nextEvents });
  return { ok: true, project: mapDocument(project, () => nextDocument) };
}

// ─────────────────────────────────────────────────────────────
// 时间轴求值、吸附与事件预览辅助
// ─────────────────────────────────────────────────────────────

/** 时间吸附并夹持到 [0, durationMs]；snapMs 缺省/<=0 时仅取整到毫秒 */
export function snapTimelineTime(timeMs: number, durationMs: number, snapMs?: number): number {
  const duration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  const raw = Number.isFinite(timeMs) ? timeMs : 0;
  const safeRaw = clampNumber(raw, 0, duration);
  const step = snapMs !== undefined && Number.isFinite(snapMs) && snapMs > 0 ? snapMs : 1;
  const snapped = Math.round(safeRaw / step) * step;
  return clampNumber(Math.round(snapped), 0, Math.round(duration));
}

/** 动作局部时间（循环时对 durationMs 取模，非循环夹持到 [0, durationMs]） */
export function motionLocalTimeMs(
  motion: CharacterMotion,
  timeMs: number,
  loop: boolean = motion.loop === true,
): number {
  const duration = Number.isFinite(motion.durationMs) && motion.durationMs > 0 ? motion.durationMs : 0;
  const raw = Number.isFinite(timeMs) ? timeMs : 0;
  if (loop && duration > 0) {
    const mod = raw % duration;
    return mod < 0 ? mod + duration : mod;
  }
  return clampNumber(raw, 0, duration);
}

/** 单条轨道在给定时间点的值（与 core evaluateTrackKeys 同源） */
export function evaluateMotionTrackAt(
  track: CharacterTrack,
  timeMs: number,
): number | null {
  return evaluateTrackKeys(track.keys, timeMs);
}

/** 收集 (fromExclusiveMs, toInclusiveMs] 正向跨过的事件（时间轴拖动/跳转预览用） */
export function collectMotionEventsBetween(
  events: readonly CharacterMotionEvent[],
  fromExclusiveMs: number,
  toInclusiveMs: number,
): CharacterMotionEvent[] {
  const from = Number.isFinite(fromExclusiveMs) ? fromExclusiveMs : 0;
  const to = Number.isFinite(toInclusiveMs) ? toInclusiveMs : 0;
  if (to <= from) return [];
  return events.filter((event) => event.timeMs > from && event.timeMs <= to);
}

/**
 * 动作在 timeMs 时应生效的动作表情事件（最近的 timeMs <= 局部时间 的表情事件）。
 * 与 core CharacterParameterState 动作表情事件规则一致；无则返回 null。
 */
export function resolveActionExpressionAt(
  motion: CharacterMotion,
  timeMs: number,
  loop: boolean = motion.loop === true,
): string | null {
  const local = motionLocalTimeMs(motion, timeMs, loop);
  let expressionId: string | null = null;
  for (const event of motion.events ?? []) {
    if (event.timeMs <= local && event.type === 'expression') {
      expressionId = event.expressionId;
    }
  }
  return expressionId;
}

/** 事件的人类可读描述（面板与时间轴提示用） */
export function describeMotionEvent(
  document: CharacterModelDocument,
  event: CharacterMotionEvent,
): string {
  const timeText = `${(event.timeMs / 1000).toFixed(2)}s`;
  if (event.type === 'effect') {
    const known = KNOWN_EFFECT_NAMES.includes(event.effect);
    return `${timeText} · 特效 ${event.effect}${known ? '' : '（未识别）'}`;
  }
  const expression = document.expressions.find((item) => item.id === event.expressionId);
  return `${timeText} · 表情 ${expression?.name || event.expressionId}${expression ? '' : '（缺失）'}`;
}

/** 动作名中文展示（内置动作带中文名，自定义动作直接显示原名） */
export function formatActionLabel(action: string): string {
  const builtinLabel = ACTION_LABEL_TEXT[action];
  return builtinLabel ? `${action}（${builtinLabel}）` : action;
}
