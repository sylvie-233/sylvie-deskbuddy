import type { MoodEvent, MoodLabel, MoodState, MoodTuning } from '@deskbuddy/types';
import {
  DEFAULT_FAILURE_ESCALATION,
  DEFAULT_MOOD_TUNING,
  MOOD_EVENT_STRENGTH,
  MOOD_LABELS,
  mergePerformanceTuning,
} from './constants';
import { clamp, isMoodLabel } from './guards';
import { failureEscalationMood } from './mapping';

/** 惯性刚性系数：切换门槛 = 当前标签分数 × (1 + inertia × 0.35) */
const INERTIA_RIGIDITY = 0.35;
/** 衰减后最大分数低于该阈值时强制回归基线 */
const DECAY_LABEL_FLOOR = 0.05;

/**
 * 纯函数：按事件倾向选择目标心情标签；失败事件按连续失败次数逐级升级。
 */
export function moodForEvent(
  event: MoodEvent,
  failureCount = 0,
  failureEscalation: [MoodLabel, MoodLabel, MoodLabel] = DEFAULT_FAILURE_ESCALATION,
): MoodLabel {
  switch (event) {
    case 'success':
      return 'happy';
    case 'praise':
      return 'shy';
    case 'failure':
      return failureEscalationMood(failureCount, failureEscalation);
    case 'blocked':
      return 'confused';
    case 'interrupted':
      return 'annoyed';
    case 'idle':
      return 'calm';
    case 'chat':
    case 'confirm':
    case 'progress':
    default:
      return 'neutral';
  }
}

export interface MoodModelOptions {
  tuning?: Partial<MoodTuning>;
  /** 基线心情标签，默认 neutral */
  baseline?: MoodLabel;
  /** 基线心情强度，默认取 tuning.baselineIntensity */
  baselineIntensity?: number;
  /** 连续失败档位 */
  failureEscalation?: [MoodLabel, MoodLabel, MoodLabel];
  now?: () => number;
}

export interface MoodApplyOptions {
  strength?: number;
  failureCount?: number;
  now?: number;
}

export type MoodListener = (next: MoodState, prev: MoodState) => void;

function createEmptyScores(): Record<MoodLabel, number> {
  const scores = {} as Record<MoodLabel, number>;
  for (const label of MOOD_LABELS) {
    scores[label] = 0;
  }
  return scores;
}

function cloneTuning(tuning: MoodTuning): MoodTuning {
  return { ...tuning };
}

/**
 * 内在心情模型：
 * - 事件按 step × 强度给目标标签加分，并受惯性门槛保护，避免单条消息横跳；
 * - 随时间指数衰减：非基线标签趋近 0，基线标签趋近基线强度；
 * - 基线可由人格/记忆倾向调整；状态变化可被订阅。
 */
export class MoodModel {
  private tuning: MoodTuning;
  private baselineLabel: MoodLabel;
  private baselineIntensity: number;
  private escalation: [MoodLabel, MoodLabel, MoodLabel];
  private readonly scores: Record<MoodLabel, number>;
  private currentLabel: MoodLabel;
  private currentIntensity: number;
  private updatedAt: number;
  private readonly nowFn: () => number;
  private readonly listeners = new Set<MoodListener>();

  constructor(options: MoodModelOptions = {}) {
    this.tuning = cloneTuning(mergePerformanceTuning({ mood: options.tuning ?? {} }).mood);
    this.baselineLabel = isMoodLabel(options.baseline) ? options.baseline : 'neutral';
    const rawIntensity = options.baselineIntensity ?? this.tuning.baselineIntensity;
    this.baselineIntensity = clamp(Number.isFinite(rawIntensity) ? rawIntensity : DEFAULT_MOOD_TUNING.baselineIntensity, 0, 1);
    this.escalation = normalizeEscalation(options.failureEscalation);
    this.nowFn = options.now ?? (() => Date.now());
    this.scores = createEmptyScores();
    this.scores[this.baselineLabel] = this.baselineIntensity;
    this.currentLabel = this.baselineLabel;
    this.currentIntensity = this.baselineIntensity;
    this.updatedAt = this.nowFn();
  }

  get state(): MoodState {
    return this.snapshot();
  }

  get tuningState(): MoodTuning {
    return cloneTuning(this.tuning);
  }

  get failureEscalation(): [MoodLabel, MoodLabel, MoodLabel] {
    return [...this.escalation] as [MoodLabel, MoodLabel, MoodLabel];
  }

  /** 应用一次心情事件，返回更新后的状态 */
  applyEvent(event: MoodEvent, opts: MoodApplyOptions = {}): MoodState {
    const at = opts.now ?? this.nowFn();
    const prev = this.snapshot();

    const rawStrength = opts.strength ?? MOOD_EVENT_STRENGTH[event] ?? 1;
    const strength = Number.isFinite(rawStrength) ? Math.max(0, rawStrength) : 1;
    const eventLabel = moodForEvent(event, opts.failureCount ?? 0, this.escalation);
    const delta = this.tuning.step * strength;

    this.scores[eventLabel] = clamp(this.scores[eventLabel] + delta, 0, 1);

    // 选出最高分标签（平分时保持当前标签），再用惯性门槛判断是否允许切换
    let winner = this.currentLabel;
    let bestScore = this.scores[this.currentLabel];
    for (const label of MOOD_LABELS) {
      if (label === this.currentLabel) continue;
      const score = this.scores[label];
      if (score > bestScore) {
        bestScore = score;
        winner = label;
      }
    }
    if (winner !== this.currentLabel) {
      const gate = this.scores[this.currentLabel] * (1 + this.tuning.inertia * INERTIA_RIGIDITY);
      if (this.scores[winner] < gate) {
        winner = this.currentLabel;
      }
    }

    this.currentLabel = winner;
    this.currentIntensity = clamp(this.scores[winner], 0, 1);
    this.updatedAt = at;

    const next = this.snapshot();
    this.notifyIfChanged(prev, next, false);
    return next;
  }

  /** 按当前时间向基线衰减并平复；返回更新后的状态 */
  tick(now?: number): MoodState {
    const at = now ?? this.nowFn();
    const prev = this.snapshot();
    const elapsedMin = Math.max(0, (at - this.updatedAt) / 60000);
    if (elapsedMin <= 0) {
      this.updatedAt = at;
      return this.snapshot();
    }

    const base = clamp(1 - this.tuning.decayPerMinute, 0, 1);
    const factor = clamp(Math.pow(base, elapsedMin), 0, 1);

    for (const label of MOOD_LABELS) {
      if (label === this.baselineLabel) continue;
      this.scores[label] = clamp(this.scores[label] * factor, 0, 1);
    }
    const baselinePrev = this.scores[this.baselineLabel];
    this.scores[this.baselineLabel] = clamp(
      baselinePrev * factor + this.baselineIntensity * (1 - factor),
      0,
      1,
    );

    // 衰减阶段不使用惯性门槛：直接取最高分（平分时优先基线）
    let winner: MoodLabel = this.baselineLabel;
    let bestScore = this.scores[this.baselineLabel];
    for (const label of MOOD_LABELS) {
      if (label === this.baselineLabel) continue;
      if (this.scores[label] > bestScore) {
        bestScore = this.scores[label];
        winner = label;
      }
    }

    if (bestScore < DECAY_LABEL_FLOOR) {
      winner = this.baselineLabel;
      this.scores[this.baselineLabel] = Math.max(this.scores[this.baselineLabel], this.baselineIntensity);
    }

    this.currentLabel = winner;
    this.currentIntensity = clamp(this.scores[winner], 0, 1);
    this.updatedAt = at;

    const next = this.snapshot();
    this.notifyIfChanged(prev, next, false);
    return next;
  }

  /** 调整基线心情标签（由人格/记忆倾向驱动） */
  setBaseline(label: MoodLabel, now?: number): MoodState {
    if (!isMoodLabel(label)) return this.snapshot();
    const at = now ?? this.nowFn();
    const prev = this.snapshot();

    this.baselineLabel = label;
    this.scores[label] = Math.max(this.scores[label], this.baselineIntensity);
    this.updatedAt = at;

    // 重新评估当前标签（不平滑，直接取最高分；平分优先基线）
    let winner: MoodLabel = this.baselineLabel;
    let bestScore = this.scores[this.baselineLabel];
    for (const candidate of MOOD_LABELS) {
      if (candidate === this.baselineLabel) continue;
      if (this.scores[candidate] > bestScore) {
        bestScore = this.scores[candidate];
        winner = candidate;
      }
    }
    this.currentLabel = winner;
    this.currentIntensity = clamp(this.scores[winner], 0, 1);

    const next = this.snapshot();
    this.notifyIfChanged(prev, next, true);
    return next;
  }

  /** 在线调整调优参数（数值会被钳制到合法范围） */
  setTuning(partial: Partial<MoodTuning>): MoodState {
    const merged = mergePerformanceTuning({ mood: this.tuning }, { mood: partial }).mood;
    this.tuning = cloneTuning(merged);
    this.baselineIntensity = clamp(this.tuning.baselineIntensity, 0, 1);
    if (this.scores[this.baselineLabel] < this.baselineIntensity) {
      this.scores[this.baselineLabel] = this.baselineIntensity;
    }
    return this.snapshot();
  }

  /** 重置为初始状态，或恢复为指定的持久化状态 */
  reset(state?: MoodState): MoodState {
    const prev = this.snapshot();
    const at = this.nowFn();
    for (const label of MOOD_LABELS) {
      this.scores[label] = 0;
    }

    if (state && typeof state === 'object') {
      const baseline = isMoodLabel(state.baseline) ? state.baseline : this.baselineLabel;
      const label = isMoodLabel(state.label) ? state.label : baseline;
      const intensity = clamp(Number.isFinite(state.intensity) ? state.intensity : this.baselineIntensity, 0, 1);
      this.baselineLabel = baseline;
      this.scores[baseline] = Math.max(this.scores[baseline], this.baselineIntensity);
      this.scores[label] = Math.max(this.scores[label], intensity);
      this.currentLabel = label;
      this.currentIntensity = intensity;
      this.updatedAt = Number.isFinite(state.updatedAt) ? state.updatedAt : at;
    } else {
      this.scores[this.baselineLabel] = this.baselineIntensity;
      this.currentLabel = this.baselineLabel;
      this.currentIntensity = this.baselineIntensity;
      this.updatedAt = at;
    }

    const next = this.snapshot();
    this.notifyIfChanged(prev, next, true);
    return next;
  }

  subscribe(listener: MoodListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private snapshot(): MoodState {
    return {
      label: this.currentLabel,
      intensity: this.currentIntensity,
      baseline: this.baselineLabel,
      updatedAt: this.updatedAt,
    };
  }

  private notifyIfChanged(prev: MoodState, next: MoodState, includeBaseline: boolean): void {
    const changed =
      prev.label !== next.label ||
      prev.intensity !== next.intensity ||
      (includeBaseline && prev.baseline !== next.baseline);
    if (!changed) return;
    for (const listener of Array.from(this.listeners)) {
      listener({ ...next }, { ...prev });
    }
  }
}

function normalizeEscalation(
  escalation: [MoodLabel, MoodLabel, MoodLabel] | undefined,
): [MoodLabel, MoodLabel, MoodLabel] {
  if (Array.isArray(escalation) && escalation.length === 3 && escalation.every(isMoodLabel)) {
    const [first, second, third] = escalation;
    return [first, second, third];
  }
  return [...DEFAULT_FAILURE_ESCALATION] as [MoodLabel, MoodLabel, MoodLabel];
}
