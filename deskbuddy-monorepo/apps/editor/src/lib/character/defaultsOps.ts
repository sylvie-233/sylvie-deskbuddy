import type {
  CharacterModelDefaults,
  CharacterModelDocument,
} from '@deskbuddy/types';
import type { CharacterModelProject } from './projectModel';

export const DEFAULT_AUTO_BLINK = true;
export const DEFAULT_BLINK_MIN_INTERVAL_MS = 2200;
export const DEFAULT_BLINK_MAX_INTERVAL_MS = 5000;
export const DEFAULT_BLINK_DURATION_MS = 130;
export const BLINK_MIN_INTERVAL_LIMIT = 1500;
export const BLINK_MAX_INTERVAL_LIMIT = 10000;
export const BLINK_DURATION_MIN_MS = 60;
export const BLINK_DURATION_MAX_MS = 400;

export interface BlinkDefaultsFields {
  autoBlink: boolean;
  blinkMinIntervalMs: number;
  blinkMaxIntervalMs: number;
  blinkDurationMs: number;
}

export const DEFAULT_BLINK_FIELDS: Readonly<BlinkDefaultsFields> = {
  autoBlink: DEFAULT_AUTO_BLINK,
  blinkMinIntervalMs: DEFAULT_BLINK_MIN_INTERVAL_MS,
  blinkMaxIntervalMs: DEFAULT_BLINK_MAX_INTERVAL_MS,
  blinkDurationMs: DEFAULT_BLINK_DURATION_MS,
};

export interface BlinkDefaultsValidation {
  errors: string[];
  warnings: string[];
}

export interface DefaultsOpFailure {
  ok: false;
  error: string;
}

export type DefaultsOpResult<T> = { ok: true } & T | DefaultsOpFailure;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** 从文档 defaults 解析生效的眨眼字段（缺省值按 core 口径：2200/5000/130，autoBlink 默认开启） */
export function blinkDefaultsToFields(document: CharacterModelDocument): BlinkDefaultsFields {
  const defaults = document.defaults ?? {};
  return {
    autoBlink: defaults.autoBlink !== false,
    blinkMinIntervalMs: isFiniteNumber(defaults.blinkMinIntervalMs)
      ? defaults.blinkMinIntervalMs
      : DEFAULT_BLINK_MIN_INTERVAL_MS,
    blinkMaxIntervalMs: isFiniteNumber(defaults.blinkMaxIntervalMs)
      ? defaults.blinkMaxIntervalMs
      : DEFAULT_BLINK_MAX_INTERVAL_MS,
    blinkDurationMs: isFiniteNumber(defaults.blinkDurationMs)
      ? defaults.blinkDurationMs
      : DEFAULT_BLINK_DURATION_MS,
  };
}

/** 校验眨眼字段（与 core validateCharacterModel 的 defaults 规则一致） */
export function validateBlinkDefaultsFields(
  fields: BlinkDefaultsFields,
  document?: CharacterModelDocument,
): BlinkDefaultsValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!Number.isFinite(fields.blinkMinIntervalMs)) {
    errors.push('blinkMinIntervalMs 必须是有限数字');
  } else if (
    fields.blinkMinIntervalMs < BLINK_MIN_INTERVAL_LIMIT ||
    fields.blinkMinIntervalMs > BLINK_MAX_INTERVAL_LIMIT
  ) {
    errors.push(
      `blinkMinIntervalMs 超出范围 [${BLINK_MIN_INTERVAL_LIMIT}, ${BLINK_MAX_INTERVAL_LIMIT}]`,
    );
  }
  if (!Number.isFinite(fields.blinkMaxIntervalMs)) {
    errors.push('blinkMaxIntervalMs 必须是有限数字');
  } else if (
    fields.blinkMaxIntervalMs < BLINK_MIN_INTERVAL_LIMIT ||
    fields.blinkMaxIntervalMs > BLINK_MAX_INTERVAL_LIMIT
  ) {
    errors.push(
      `blinkMaxIntervalMs 超出范围 [${BLINK_MIN_INTERVAL_LIMIT}, ${BLINK_MAX_INTERVAL_LIMIT}]`,
    );
  }
  if (
    Number.isFinite(fields.blinkMinIntervalMs) &&
    Number.isFinite(fields.blinkMaxIntervalMs) &&
    fields.blinkMinIntervalMs > fields.blinkMaxIntervalMs
  ) {
    errors.push('blinkMinIntervalMs 不能大于 blinkMaxIntervalMs');
  }
  if (!Number.isFinite(fields.blinkDurationMs)) {
    errors.push('blinkDurationMs 必须是有限数字');
  } else if (
    fields.blinkDurationMs < BLINK_DURATION_MIN_MS ||
    fields.blinkDurationMs > BLINK_DURATION_MAX_MS
  ) {
    errors.push(
      `blinkDurationMs 超出范围 [${BLINK_DURATION_MIN_MS}, ${BLINK_DURATION_MAX_MS}]`,
    );
  }
  if (fields.autoBlink && document) {
    const hasEye = document.parameters.some(
      (def) => def.id === 'eyeOpenLeft' || def.id === 'eyeOpenRight',
    );
    if (!hasEye) {
      warnings.push('启用了 autoBlink 但模型未声明 eyeOpenLeft/eyeOpenRight，自动眨眼将被跳过');
    }
  }
  return { errors, warnings };
}

/** 更新文档 defaults 的眨眼字段（保留 idleMotionId 等其他字段） */
export function applyBlinkDefaults(
  project: CharacterModelProject,
  fields: BlinkDefaultsFields,
): DefaultsOpResult<{ project: CharacterModelProject; defaults: CharacterModelDefaults }> {
  const validation = validateBlinkDefaultsFields(fields, project.document);
  if (validation.errors.length > 0) {
    return { ok: false, error: validation.errors[0] ?? '眨眼参数无效' };
  }
  const defaults: CharacterModelDefaults = {
    ...(project.document.defaults ?? {}),
    autoBlink: fields.autoBlink,
    blinkMinIntervalMs: Math.round(fields.blinkMinIntervalMs),
    blinkMaxIntervalMs: Math.round(fields.blinkMaxIntervalMs),
    blinkDurationMs: Math.round(fields.blinkDurationMs),
  };
  const document: CharacterModelDocument = { ...project.document, defaults };
  return { ok: true, project: { ...project, document }, defaults };
}

/** 将眨眼字段重置为 core 默认值（写回 defaults） */
export function resetBlinkDefaults(
  project: CharacterModelProject,
): DefaultsOpResult<{ project: CharacterModelProject; fields: BlinkDefaultsFields }> {
  const result = applyBlinkDefaults(project, { ...DEFAULT_BLINK_FIELDS });
  if (!result.ok) return result;
  const fields: BlinkDefaultsFields = { ...DEFAULT_BLINK_FIELDS };
  return { ok: true, project: result.project, fields };
}

/**
 * 预览缺失参数提示（与运行时使用的标准参数 id 对齐）：
 * mouthOpen 用于模拟说话口型；eyeOpenLeft / eyeOpenRight 用于自动眨眼。
 */
export function detectMissingPreviewParameters(document: CharacterModelDocument): string[] {
  const ids = new Set(document.parameters.map((def) => def.id));
  const hints: string[] = [];
  if (!ids.has('mouthOpen')) {
    hints.push('模型缺少 mouthOpen 参数：模拟说话时嘴部不会张合（请添加 id 为 mouthOpen 的参数）');
  }
  const hasLeft = ids.has('eyeOpenLeft');
  const hasRight = ids.has('eyeOpenRight');
  if (!hasLeft && !hasRight) {
    hints.push('模型缺少 eyeOpenLeft / eyeOpenRight 参数：自动眨眼不会生效');
  } else if (!hasLeft) {
    hints.push('模型缺少 eyeOpenLeft 参数：自动眨眼仅作用于右眼');
  } else if (!hasRight) {
    hints.push('模型缺少 eyeOpenRight 参数：自动眨眼仅作用于左眼');
  }
  return hints;
}
