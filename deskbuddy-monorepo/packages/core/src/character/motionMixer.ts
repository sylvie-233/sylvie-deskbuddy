import type {
  AffinityLevel,
  CharacterEasing,
  CharacterModelDocument,
  CharacterMotion,
  CharacterMotionEvent,
  CharacterTrackKey,
  MoodLabel,
  PerformanceEvent,
} from '@deskbuddy/types';
import { AFFINITY_ORDER } from '../constants';
import { clamp } from '../guards';

/** 缓动函数：输入 t ∈ [0,1]，输出进度；step 在区间内保持前一个 key 的值 */
export function applyEasing(easing: CharacterEasing | undefined, t: number): number {
  const x = clamp(t, 0, 1);
  switch (easing ?? 'linear') {
    case 'step':
      return x >= 1 ? 1 : 0;
    case 'easeIn':
      return x * x;
    case 'easeOut':
      return 1 - (1 - x) * (1 - x);
    case 'easeInOut':
      return x < 0.5 ? 2 * x * x : 1 - ((-2 * x + 2) * (-2 * x + 2)) / 2;
    case 'linear':
    default:
      return x;
  }
}

/**
 * 对单条轨道的 keys 做分段插值（两端夹持首/尾值；key.easing 作用于其后的区间）。
 * 空 keys 返回 null；非有限时间按 0 处理。
 */
export function evaluateTrackKeys(keys: readonly CharacterTrackKey[], timeMs: number): number | null {
  if (keys.length === 0) return null;
  const first = keys[0];
  const last = keys[keys.length - 1];
  if (!first || !last) return null;
  const t = Number.isFinite(timeMs) ? timeMs : 0;
  if (t <= first.t) return first.value;
  if (t >= last.t) return last.value;
  for (let i = 0; i < keys.length - 1; i += 1) {
    const k0 = keys[i];
    const k1 = keys[i + 1];
    if (!k0 || !k1) continue;
    if (t >= k0.t && t < k1.t) {
      const span = k1.t - k0.t;
      if (!(span > 0)) return k0.value;
      const progress = applyEasing(k0.easing, (t - k0.t) / span);
      return k0.value + (k1.value - k0.value) * progress;
    }
  }
  return last.value;
}

export interface MotionSelectContext {
  mood?: MoodLabel;
  event?: PerformanceEvent;
  level?: AffinityLevel;
  /** 加权随机数源，返回 [0,1)；默认 Math.random，可注入便于测试 */
  random?: () => number;
}

/** 判断 Motion 的 tags 是否满足选择上下文；上下文未提供的维度不参与过滤 */
export function motionMatchesTags(motion: CharacterMotion, context: MotionSelectContext = {}): boolean {
  const tags = motion.tags;
  if (!tags) return true;
  if (context.mood !== undefined && tags.moods && tags.moods.length > 0 && !tags.moods.includes(context.mood)) {
    return false;
  }
  if (context.event !== undefined && tags.events && tags.events.length > 0 && !tags.events.includes(context.event)) {
    return false;
  }
  if (context.level !== undefined && tags.minLevel !== undefined) {
    const needed = AFFINITY_ORDER.indexOf(tags.minLevel);
    const actual = AFFINITY_ORDER.indexOf(context.level);
    if (needed >= 0 && actual >= 0 && actual < needed) return false;
  }
  return true;
}

/** 解析待机动作：defaults.idleMotionId 优先，否则首个 action === 'idle' 的动作 */
export function resolveIdleMotion(document: CharacterModelDocument): CharacterMotion | null {
  const configuredId = document.defaults?.idleMotionId;
  if (configuredId) {
    const configured = document.motions.find((motion) => motion.id === configuredId);
    if (configured) return configured;
  }
  return document.motions.find((motion) => motion.action === 'idle') ?? null;
}

/** 动作总播放时长（毫秒）：非循环 = durationMs；循环且 loopCount=0 为无限；否则 durationMs × loopCount */
export function getMotionTotalDurationMs(motion: CharacterMotion, forceInfiniteLoop = false): number {
  if (forceInfiniteLoop) return Number.POSITIVE_INFINITY;
  if (motion.loop) {
    const loopCount = motion.loopCount ?? 1;
    if (loopCount === 0) return Number.POSITIVE_INFINITY;
    return motion.durationMs * Math.max(1, loopCount);
  }
  return motion.durationMs;
}

export interface MotionFadeOptions {
  forceInfiniteLoop?: boolean;
}

/**
 * 动作层整体权重：淡入（fadeInMs）与有限动作末尾淡出（fadeOutMs）取较小值。
 * 待机动作 forceInfiniteLoop=true，只做首次淡入。
 */
export function computeMotionFadeWeight(
  elapsedMs: number,
  motion: CharacterMotion,
  options: MotionFadeOptions = {},
): number {
  const elapsed = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0);
  const fadeInMs = Math.max(0, motion.fadeInMs ?? 0);
  const fadeInWeight = fadeInMs > 0 ? clamp(elapsed / fadeInMs, 0, 1) : 1;
  const totalMs = getMotionTotalDurationMs(motion, options.forceInfiniteLoop === true);
  const fadeOutMs = Math.max(0, motion.fadeOutMs ?? 0);
  if (!Number.isFinite(totalMs) || fadeOutMs <= 0) return fadeInWeight;
  const fadeOutWeight = clamp((totalMs - elapsed) / fadeOutMs, 0, 1);
  return Math.min(fadeInWeight, fadeOutWeight);
}

/**
 * 按 action 与 tags 挑选 Motion：候选按 weight（默认 10）加权随机。
 * 没有匹配候选返回 null。
 */
export function pickMotionForAction(
  motions: readonly CharacterMotion[],
  action: string,
  context: MotionSelectContext = {},
): CharacterMotion | null {
  const candidates = motions.filter(
    (motion) => motion.action === action && motionMatchesTags(motion, context),
  );
  if (candidates.length === 0) return null;
  const weights = candidates.map((motion) => {
    const weight = motion.weight ?? 10;
    return Number.isFinite(weight) && weight > 0 ? weight : 10;
  });
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const random = context.random ?? Math.random;
  const rawRoll = random();
  const roll = clamp(Number.isFinite(rawRoll) ? rawRoll : 0, 0, 1) * total;
  let accumulated = 0;
  for (let i = 0; i < candidates.length; i += 1) {
    accumulated += weights[i] ?? 0;
    if (roll < accumulated || i === candidates.length - 1) return candidates[i] ?? null;
  }
  return candidates[candidates.length - 1] ?? null;
}

/** 已触发事件游标：lastLocalMs 记录当前循环内已处理到的局部时间（-1 表示尚未触发任何事件） */
export interface MotionEventCursor {
  lastLocalMs: number;
}

export function createMotionEventCursor(): MotionEventCursor {
  return { lastLocalMs: -1 };
}

export function resetMotionEventCursor(cursor: MotionEventCursor): void {
  cursor.lastLocalMs = -1;
}

function collectEventsInRange(
  events: readonly CharacterMotionEvent[],
  fromExclusive: number,
  toInclusive: number,
  out: CharacterMotionEvent[],
): void {
  for (const event of events) {
    if (event.timeMs > fromExclusive && event.timeMs <= toInclusive) out.push(event);
  }
}

export interface AdvanceMotionEventsOptions {
  /** 是否循环推进（待机动作可强制为 true） */
  loop?: boolean;
  /** 有限播放的总时长（循环次数有限或非循环）；不传时非循环取 motion.durationMs、循环视为无限 */
  totalDurationMs?: number;
}

/**
 * 推进动作事件：返回本次时间推进中正向跨过 timeMs 的事件（按时间顺序）。
 * - 首次推进包含 timeMs=0 的事件；
 * - 循环动作每轮都会再次触发；首尾相接时下一轮的 timeMs=0 事件在轮回时刻触发；
 * - 播放总时长之外的溢出 delta 不再触发事件；
 * - 非循环动作末尾 timeMs=durationMs 的事件在到达末尾时触发。
 */
export function advanceMotionEvents(
  motion: CharacterMotion,
  cursor: MotionEventCursor,
  prevElapsedMs: number,
  nextElapsedMs: number,
  options: AdvanceMotionEventsOptions = {},
): CharacterMotionEvent[] {
  const fired: CharacterMotionEvent[] = [];
  const events = motion.events ?? [];
  if (events.length === 0) return fired;
  const duration = motion.durationMs;
  const loop = options.loop === true;
  const totalDuration = options.totalDurationMs ?? (loop ? Number.POSITIVE_INFINITY : duration);
  const nextElapsed = Math.min(
    Number.isFinite(nextElapsedMs) ? Math.max(0, nextElapsedMs) : 0,
    totalDuration,
  );
  const prevElapsed = Number.isFinite(prevElapsedMs) ? Math.max(0, prevElapsedMs) : 0;

  if (!loop) {
    const nextLocal = Math.min(nextElapsed, duration);
    if (nextLocal > cursor.lastLocalMs) {
      collectEventsInRange(events, cursor.lastLocalMs, nextLocal, fired);
      cursor.lastLocalMs = nextLocal;
    }
    return fired;
  }

  if (!(duration > 0)) {
    if (cursor.lastLocalMs < 0) {
      collectEventsInRange(events, -1, 0, fired);
      cursor.lastLocalMs = 0;
    }
    return fired;
  }

  if (nextElapsed <= prevElapsed) {
    if (cursor.lastLocalMs < 0 && nextElapsed < totalDuration) {
      collectEventsInRange(events, -1, 0, fired);
      cursor.lastLocalMs = 0;
    }
    return fired;
  }

  let elapsed = prevElapsed;
  let guard = 0;
  const maxIterations = 100000;
  while (elapsed < nextElapsed && guard < maxIterations) {
    guard += 1;
    const cycleIndex = Math.floor(elapsed / duration);
    const cycleEnd = (cycleIndex + 1) * duration;
    const segmentEnd = Math.min(nextElapsed, cycleEnd);
    const localEnd = segmentEnd - cycleIndex * duration;
    collectEventsInRange(events, cursor.lastLocalMs, localEnd, fired);
    cursor.lastLocalMs = localEnd;
    elapsed = segmentEnd;
    if (segmentEnd >= cycleEnd) {
      // 结束一轮并进入下一轮（仅当总时长尚未耗尽）
      if (elapsed < totalDuration) {
        // 新一轮起点：触发 timeMs=0 的事件
        cursor.lastLocalMs = -1;
        collectEventsInRange(events, -1, 0, fired);
        cursor.lastLocalMs = 0;
      }
    }
  }
  return fired;
}
