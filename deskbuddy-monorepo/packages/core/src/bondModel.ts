import type {
  AffinityLevel,
  BondState,
  BondTuning,
} from '@deskbuddy/types';
import { AFFINITY_ORDER, DEFAULT_BOND_TUNING, mergePerformanceTuning } from './constants';
import { clamp, isAffinityLevel, isFiniteNumber } from './guards';

/** 关系阶段分数下限（闭区间起点）：0–25 stranger / 26–50 familiar / 51–75 trusted / 76–100 close */
export function levelFromScore(
  score: number,
  thresholds: BondTuning['thresholds'] = DEFAULT_BOND_TUNING.thresholds,
): AffinityLevel {
  const safeScore = clamp(Number.isFinite(score) ? score : 0, 0, 100);
  if (safeScore >= thresholds.close) return 'close';
  if (safeScore >= thresholds.trusted) return 'trusted';
  if (safeScore >= thresholds.familiar) return 'familiar';
  return 'stranger';
}

/** 创建初始关系状态（陌生、0 分、未晋升过） */
export function createInitialBond(now: number, romanceEnabled = false): BondState {
  const at = Number.isFinite(now) ? now : 0;
  return {
    score: 0,
    level: 'stranger',
    metAt: at,
    lastActiveAt: at,
    lastPromotedAt: 0,
    interactions: 0,
    romanceEnabled: Boolean(romanceEnabled),
  };
}

export interface BondModelOptions {
  tuning?: Partial<BondTuning>;
  now?: () => number;
}

export interface BondInteractionOptions {
  positive?: boolean;
  amount?: number;
  now?: number;
  romanceEnabled?: boolean;
}

export interface BondUpdate {
  state: BondState;
  gained: number;
  promoted: boolean;
  previousLevel: AffinityLevel;
}

export type BondListener = (next: BondState, prev: BondState, update: BondUpdate) => void;

function cloneBond(state: BondState): BondState {
  return {
    score: state.score,
    level: state.level,
    metAt: state.metAt,
    lastActiveAt: state.lastActiveAt,
    lastPromotedAt: state.lastPromotedAt,
    interactions: state.interactions,
    romanceEnabled: state.romanceEnabled,
  };
}

function cloneTuning(tuning: BondTuning): BondTuning {
  return {
    interactionGain: tuning.interactionGain,
    promoteCooldownMs: tuning.promoteCooldownMs,
    thresholds: { ...tuning.thresholds },
  };
}

function levelIndex(level: AffinityLevel): number {
  const index = AFFINITY_ORDER.indexOf(level);
  return index >= 0 ? index : 0;
}

/**
 * 长期关系熟悉度模型：
 * - 正向互动按 interactionGain 累加（可传 amount 覆盖），失败/沉寂不扣分；
 * - 达到阈值且满足 24h 晋升冷却时，每次只晋升一级；
 * - 恋爱向表达仅为开关字段，不参与评分。
 */
export class BondModel {
  private tuning: BondTuning;
  private current: BondState;
  private hasPromoted: boolean;
  private readonly nowFn: () => number;
  private readonly listeners = new Set<BondListener>();

  constructor(initial: BondState | null, options: BondModelOptions = {}) {
    this.nowFn = options.now ?? (() => Date.now());
    this.tuning = cloneTuning(mergePerformanceTuning({ bond: options.tuning ?? {} }).bond);
    const now = this.nowFn();
    if (initial) {
      const score = clamp(Number.isFinite(initial.score) ? initial.score : 0, 0, 100);
      const level = isAffinityLevel(initial.level) ? initial.level : levelFromScore(score, this.tuning.thresholds);
      const lastPromotedAt =
        isFiniteNumber(initial.lastPromotedAt) && initial.lastPromotedAt > 0 ? initial.lastPromotedAt : 0;
      this.current = {
        score,
        level,
        metAt: isFiniteNumber(initial.metAt) ? initial.metAt : now,
        lastActiveAt: isFiniteNumber(initial.lastActiveAt) ? initial.lastActiveAt : now,
        lastPromotedAt,
        interactions:
          isFiniteNumber(initial.interactions) && initial.interactions > 0 ? Math.floor(initial.interactions) : 0,
        romanceEnabled: Boolean(initial.romanceEnabled),
      };
      this.hasPromoted = lastPromotedAt > 0;
    } else {
      this.current = createInitialBond(now, false);
      this.hasPromoted = false;
    }
  }

  get state(): BondState {
    return cloneBond(this.current);
  }

  get tuningState(): BondTuning {
    return cloneTuning(this.tuning);
  }

  /** 记录一次互动；正向互动累计熟悉度，失败等负向互动不计分也不扣分 */
  recordInteraction(opts: BondInteractionOptions = {}): BondUpdate {
    const at = opts.now ?? this.nowFn();
    const prev = cloneBond(this.current);
    const positive = opts.positive !== false;

    if (typeof opts.romanceEnabled === 'boolean') {
      this.current.romanceEnabled = opts.romanceEnabled;
    }

    let gained = 0;
    if (positive) {
      if (opts.amount !== undefined) {
        gained = isFiniteNumber(opts.amount) ? Math.max(0, opts.amount) : 0;
      } else {
        gained = this.tuning.interactionGain;
      }
      gained = Math.min(100, gained);
    }

    this.current.score = clamp(this.current.score + gained, 0, 100);
    this.current.interactions += 1;
    this.current.lastActiveAt = at;

    const promoted = this.tryPromote(at);
    const next = cloneBond(this.current);
    const update: BondUpdate = {
      state: next,
      gained,
      promoted,
      previousLevel: prev.level,
    };
    this.emit(next, prev, update);
    return { ...update, state: cloneBond(update.state) };
  }

  /** 定时检查是否满足晋升条件（不改变 score 与 lastActiveAt；沉寂不扣分） */
  tick(now?: number): BondUpdate {
    const at = now ?? this.nowFn();
    const prev = cloneBond(this.current);
    const promoted = this.tryPromote(at);
    const next = cloneBond(this.current);
    const update: BondUpdate = {
      state: next,
      gained: 0,
      promoted,
      previousLevel: prev.level,
    };
    if (promoted) {
      this.emit(next, prev, update);
    }
    return { ...update, state: cloneBond(update.state) };
  }

  setRomanceEnabled(enabled: boolean, _now?: number): BondState {
    const prev = cloneBond(this.current);
    const value = Boolean(enabled);
    if (prev.romanceEnabled === value) {
      return cloneBond(this.current);
    }
    this.current.romanceEnabled = value;
    const next = cloneBond(this.current);
    this.emit(next, prev, {
      state: cloneBond(next),
      gained: 0,
      promoted: false,
      previousLevel: prev.level,
    });
    return cloneBond(next);
  }

  subscribe(listener: BondListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  updateTuning(partial: Partial<BondTuning>): void {
    this.tuning = cloneTuning(mergePerformanceTuning({ bond: this.tuning }, { bond: partial }).bond);
  }

  reset(state?: BondState | null): BondState {
    const prev = cloneBond(this.current);
    const now = this.nowFn();
    if (state) {
      const score = clamp(Number.isFinite(state.score) ? state.score : 0, 0, 100);
      const level = isAffinityLevel(state.level) ? state.level : levelFromScore(score, this.tuning.thresholds);
      const lastPromotedAt = isFiniteNumber(state.lastPromotedAt) && state.lastPromotedAt > 0 ? state.lastPromotedAt : 0;
      this.current = {
        score,
        level,
        metAt: isFiniteNumber(state.metAt) ? state.metAt : now,
        lastActiveAt: isFiniteNumber(state.lastActiveAt) ? state.lastActiveAt : now,
        lastPromotedAt,
        interactions: isFiniteNumber(state.interactions) && state.interactions > 0 ? Math.floor(state.interactions) : 0,
        romanceEnabled: Boolean(state.romanceEnabled),
      };
      this.hasPromoted = lastPromotedAt > 0;
    } else {
      this.current = createInitialBond(now, false);
      this.hasPromoted = false;
    }
    const next = cloneBond(this.current);
    const changed = JSON.stringify(prev) !== JSON.stringify(next);
    if (changed) {
      this.emit(next, prev, {
        state: cloneBond(next),
        gained: 0,
        promoted: false,
        previousLevel: prev.level,
      });
    }
    return cloneBond(next);
  }

  /** 尝试晋升一级；返回是否发生晋升 */
  private tryPromote(at: number): boolean {
    const rawLevel = levelFromScore(this.current.score, this.tuning.thresholds);
    const rawIndex = levelIndex(rawLevel);
    const curIndex = levelIndex(this.current.level);
    if (rawIndex <= curIndex) return false;

    if (this.hasPromoted && at - this.current.lastPromotedAt < this.tuning.promoteCooldownMs) {
      return false;
    }

    const nextIndex = Math.min(curIndex + 1, AFFINITY_ORDER.length - 1);
    const nextLevel = AFFINITY_ORDER[nextIndex];
    if (!nextLevel || nextLevel === this.current.level) return false;

    this.current.level = nextLevel;
    this.current.lastPromotedAt = at;
    this.hasPromoted = true;
    return true;
  }

  private emit(next: BondState, prev: BondState, update: BondUpdate): void {
    for (const listener of Array.from(this.listeners)) {
      listener(cloneBond(next), cloneBond(prev), { ...update, state: cloneBond(update.state) });
    }
  }
}
