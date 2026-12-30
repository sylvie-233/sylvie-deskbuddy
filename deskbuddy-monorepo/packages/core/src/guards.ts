import type {
  AffinityLevel,
  MoodEvent,
  MoodLabel,
  PerformanceEvent,
  PetAction,
  PetEmotion,
  PetState,
} from '@deskbuddy/types';
import {
  AFFINITY_ORDER,
  MOOD_EVENTS,
  MOOD_LABELS,
  PERFORMANCE_EVENTS,
  PET_ACTIONS,
  PET_EMOTIONS,
  PET_STATES,
} from './constants';
import { isErrorCode } from './errors';

export type UnknownRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isPlainObject(value: unknown): value is UnknownRecord {
  if (!isRecord(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function isOneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (list as readonly string[]).includes(value);
}

export function isMoodLabel(value: unknown): value is MoodLabel {
  return isOneOf(MOOD_LABELS, value);
}

export function isMoodEvent(value: unknown): value is MoodEvent {
  return isOneOf(MOOD_EVENTS, value);
}

export function isPerformanceEvent(value: unknown): value is PerformanceEvent {
  return isOneOf(PERFORMANCE_EVENTS, value);
}

export function isPetState(value: unknown): value is PetState {
  return isOneOf(PET_STATES, value);
}

export function isPetEmotion(value: unknown): value is PetEmotion {
  return isOneOf(PET_EMOTIONS, value);
}

export function isPetAction(value: unknown): value is PetAction {
  return isOneOf(PET_ACTIONS, value);
}

export function isAffinityLevel(value: unknown): value is AffinityLevel {
  return isOneOf(AFFINITY_ORDER, value);
}

export { isErrorCode };

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** 安全的字符串数组清洗：去空白、去空串、去重 */
export function cleanStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}
