import type {
  AffinityLevel,
  MoodLabel,
  PerformanceCandidate,
  PerformanceEvent,
} from '@deskbuddy/types';
import { AFFINITY_ORDER } from './constants';
import { isFiniteNumber } from './guards';

/** 演出历史记录最大长度 */
export const PERFORMANCE_HISTORY_LIMIT = 200;

export interface PerformanceHistoryRecord {
  candidateId: string;
  cooldownKey: string;
  lineTemplateId?: string;
  event: PerformanceEvent;
  playedAt: number;
}

export interface PerformancePoolOptions {
  cooldownWindow?: number;
  cooldownWeightFactor?: number;
  random?: () => number;
  now?: () => number;
  history?: PerformanceHistoryRecord[];
}

export interface PoolEligibilityQuery {
  event: PerformanceEvent;
  mood: MoodLabel;
  level: AffinityLevel;
}

export interface PoolSelectOptions extends PoolEligibilityQuery {
  isAvailable?: (candidate: PerformanceCandidate) => boolean;
  excludeIds?: string[];
  record?: boolean;
  now?: number;
}

export interface PoolSelectResult {
  candidate: PerformanceCandidate | null;
  eligibleCount: number;
  /** 本次候选里因冷却键在近期窗口内而被降权的数量 */
  cooldownSkipped: number;
  /** 最终选中的候选是否受到冷却降权 */
  usedCooldownPenalty: boolean;
  /** 候选池不产生回退脚本，恒为 false（回退由 PerformanceDirector 负责） */
  fallback: boolean;
}

function levelOrder(level: AffinityLevel): number {
  const index = AFFINITY_ORDER.indexOf(level);
  return index >= 0 ? index : 0;
}

/** 纯函数：判断候选是否满足「事件 × 心情 × 关系阶段」门槛 */
export function isCandidateEligible(candidate: PerformanceCandidate, query: PoolEligibilityQuery): boolean {
  if (!candidate || candidate.event !== query.event) return false;

  const moods = candidate.moods;
  if (Array.isArray(moods) && moods.length > 0 && !moods.includes(query.mood)) {
    return false;
  }
  return levelOrder(candidate.minLevel) <= levelOrder(query.level);
}

/** 浅拷贝候选（复制可变数组），避免调用方污染候选池 */
export function clonePerformanceCandidate(candidate: PerformanceCandidate): PerformanceCandidate {
  const copy: PerformanceCandidate = { ...candidate };
  if (Array.isArray(candidate.effects)) copy.effects = [...candidate.effects];
  if (Array.isArray(candidate.moods)) copy.moods = [...candidate.moods];
  if (Array.isArray(candidate.tags)) copy.tags = [...candidate.tags];
  return copy;
}

function cloneHistoryRecord(record: PerformanceHistoryRecord): PerformanceHistoryRecord {
  const copy: PerformanceHistoryRecord = {
    candidateId: record.candidateId,
    cooldownKey: record.cooldownKey,
    event: record.event,
    playedAt: record.playedAt,
  };
  if (record.lineTemplateId !== undefined) copy.lineTemplateId = record.lineTemplateId;
  return copy;
}

function sanitizeCooldownWindow(value: number | undefined): number {
  if (!isFiniteNumber(value)) return 3;
  return Math.min(200, Math.max(0, Math.floor(value)));
}

function sanitizeWeightFactor(value: number | undefined): number {
  if (!isFiniteNumber(value)) return 0.3;
  return Math.min(1, Math.max(0, value));
}

/**
 * 随机演出候选池：
 * - 先按事件/心情/最低关系阶段过滤；
 * - 同一 cooldownKey 在最近 cooldownWindow 次演出中出现过则权重乘以 cooldownWeightFactor；
 * - 使用注入的 random() 做加权抽取（确定性可测）。
 */
export class PerformancePool {
  private candidates: PerformanceCandidate[];
  private records: PerformanceHistoryRecord[];
  private readonly cooldownWindow: number;
  private readonly cooldownWeightFactor: number;
  private readonly randomFn: () => number;
  private readonly nowFn: () => number;

  constructor(candidates: PerformanceCandidate[], opts: PerformancePoolOptions = {}) {
    this.candidates = Array.isArray(candidates) ? candidates.map((candidate) => clonePerformanceCandidate(candidate)) : [];
    this.cooldownWindow = sanitizeCooldownWindow(opts.cooldownWindow);
    this.cooldownWeightFactor = sanitizeWeightFactor(opts.cooldownWeightFactor);
    this.randomFn = opts.random ?? (() => Math.random());
    this.nowFn = opts.now ?? (() => Date.now());
    const history = Array.isArray(opts.history) ? opts.history.filter((item) => item && typeof item === 'object') : [];
    this.records = history.slice(-PERFORMANCE_HISTORY_LIMIT).map(cloneHistoryRecord);
  }

  get size(): number {
    return this.candidates.length;
  }

  /** 最近演出历史（只读副本，按时间先后排列） */
  get history(): readonly PerformanceHistoryRecord[] {
    return this.records.map(cloneHistoryRecord);
  }

  /** 候选列表（副本） */
  getCandidates(): readonly PerformanceCandidate[] {
    return this.candidates.map((candidate) => clonePerformanceCandidate(candidate));
  }

  setCandidates(candidates: PerformanceCandidate[]): void {
    this.candidates = Array.isArray(candidates) ? candidates.map((candidate) => clonePerformanceCandidate(candidate)) : [];
  }

  select(opts: PoolSelectOptions): PoolSelectResult {
    const exclude = new Set<string>(Array.isArray(opts.excludeIds) ? opts.excludeIds : []);
    const eligible = this.candidates.filter((candidate) => {
      if (!isCandidateEligible(candidate, opts)) return false;
      if (exclude.has(candidate.id)) return false;
      if (opts.isAvailable && !opts.isAvailable(candidate)) return false;
      return true;
    });

    if (eligible.length === 0) {
      return { candidate: null, eligibleCount: 0, cooldownSkipped: 0, usedCooldownPenalty: false, fallback: false };
    }

    const recent = this.cooldownWindow > 0 ? this.records.slice(-this.cooldownWindow) : [];
    const recentKeys = new Set<string>();
    for (const record of recent) {
      if (typeof record.cooldownKey === 'string' && record.cooldownKey.length > 0) {
        recentKeys.add(record.cooldownKey);
      }
    }

    const entries = eligible.map((candidate) => {
      const baseWeight = isFiniteNumber(candidate.weight) && candidate.weight > 0 ? candidate.weight : 0;
      const penalized = candidate.cooldownKey.length > 0 && recentKeys.has(candidate.cooldownKey);
      const weight = baseWeight * (penalized ? this.cooldownWeightFactor : 1);
      return { candidate, weight, penalized, baseWeight };
    });

    const cooldownSkipped = entries.filter((entry) => entry.penalized).length;
    const weighted = entries.filter((entry) => entry.weight > 0);
    let chosen = entries[0];
    let usedCooldownPenalty = false;

    if (weighted.length > 0) {
      let total = 0;
      for (const entry of weighted) total += entry.weight;
      const picked = weighted[this.pickWeightedIndex(weighted.map((entry) => entry.weight), total)];
      if (picked) {
        chosen = picked;
        usedCooldownPenalty = picked.penalized;
      }
    } else {
      // 所有候选权重归零（例如降权系数为 0）：等概率兜底，避免无法演出
      const index = this.randomIndex(entries.length);
      const fallbackEntry = entries[index];
      if (fallbackEntry) {
        chosen = fallbackEntry;
        usedCooldownPenalty = fallbackEntry.penalized;
      }
    }

    if (!chosen) {
      return { candidate: null, eligibleCount: eligible.length, cooldownSkipped, usedCooldownPenalty: false, fallback: false };
    }

    const candidate = chosen.candidate;
    if (opts.record !== false) {
      const playedAt = opts.now ?? this.nowFn();
      const record: PerformanceHistoryRecord = {
        candidateId: candidate.id,
        cooldownKey: candidate.cooldownKey,
        event: opts.event,
        playedAt,
      };
      if (candidate.lineTemplateId !== undefined) {
        record.lineTemplateId = candidate.lineTemplateId;
      }
      this.records.push(record);
      if (this.records.length > PERFORMANCE_HISTORY_LIMIT) {
        this.records = this.records.slice(this.records.length - PERFORMANCE_HISTORY_LIMIT);
      }
    }

    return {
      candidate: clonePerformanceCandidate(candidate),
      eligibleCount: eligible.length,
      cooldownSkipped,
      usedCooldownPenalty,
      fallback: false,
    };
  }

  private pickWeightedIndex(weights: number[], total: number): number {
    const random = this.safeRandom();
    const target = random * total;
    let acc = 0;
    for (let i = 0; i < weights.length; i += 1) {
      acc += weights[i] ?? 0;
      if (target < acc) return i;
    }
    return weights.length - 1;
  }

  private randomIndex(length: number): number {
    if (length <= 0) return 0;
    const random = this.safeRandom();
    return Math.min(length - 1, Math.floor(random * length));
  }

  private safeRandom(): number {
    let value: number;
    try {
      value = this.randomFn();
    } catch {
      value = 0;
    }
    if (!isFiniteNumber(value)) return 0;
    return Math.min(1 - 1e-9, Math.max(0, value));
  }
}
