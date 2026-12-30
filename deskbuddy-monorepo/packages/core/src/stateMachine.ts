import type { PetState } from '@deskbuddy/types';
import { PET_STATE_PRIORITY } from './constants';

export type StateDecisionReason = 'accepted' | 'same' | 'debounced' | 'lower-priority' | 'locked' | 'queued';

export interface StateDecision {
  accepted: boolean;
  state: PetState;
  previous: PetState;
  queued?: PetState;
  reason: StateDecisionReason;
}

export interface PetStateMachineOptions {
  /** 同优先级切换的防抖窗口（毫秒），默认 150 */
  debounceMs?: number;
  /** 非锁定状态下，距上次状态变化超过该时长自动回落 idle；默认 0 表示关闭 */
  idleRestoreMs?: number;
  now?: () => number;
  priority?: Partial<Record<PetState, number>>;
}

export interface PetStateRequestOptions {
  /** 强制切换：绕过锁定、优先级与防抖 */
  force?: boolean;
  /** 将目标状态标记为不可打断（内部仅使用锁定机制，保留字段以对齐契约） */
  uninterruptible?: boolean;
  /** 为 false 时跳过防抖判定 */
  debounce?: boolean;
  at?: number;
}

export type PetStateListener = (next: PetState, prev: PetState) => void;

interface PendingState {
  state: PetState;
  priority: number;
}

/**
 * 外在阶段状态机。
 * 规则：
 * - 优先级来自 PET_STATE_PRIORITY（可通过构造参数覆盖）；
 * - 高优先级可直接打断当前状态，除非当前状态处于锁定（不可打断）期；
 * - 锁定期间到达的非 idle 请求进入待执行队列，只保留优先级最高的一条（同优先级保留最新）；
 * - 同优先级切换在防抖窗口内被合并，除非 force 或 debounce=false；
 * - 低优先级请求被拒绝（force 除外）；idle 只能通过 finishSegment/releaseLock/tick 自动回落或 force 进入。
 */
export class PetStateMachine {
  private readonly debounceMs: number;
  private readonly idleRestoreMs: number;
  private readonly nowFn: () => number;
  private readonly priorities: Record<PetState, number>;

  private currentState: PetState = 'idle';
  private lastStateChangeAt: number;
  private lockUntilAt: number | null = null;
  private pending: PendingState | null = null;
  private readonly listeners = new Set<PetStateListener>();

  constructor(options: PetStateMachineOptions = {}) {
    this.debounceMs = Math.max(0, options.debounceMs ?? 150);
    this.idleRestoreMs = Math.max(0, options.idleRestoreMs ?? 0);
    this.nowFn = options.now ?? (() => Date.now());
    this.priorities = { ...PET_STATE_PRIORITY, ...(options.priority ?? {}) };
    this.lastStateChangeAt = this.nowFn();
  }

  get state(): PetState {
    return this.currentState;
  }

  /** 当前优先级表的副本 */
  get priority(): Record<PetState, number> {
    return { ...this.priorities };
  }

  /** 当前是否处于不可打断锁定中 */
  isLocked(at?: number): boolean {
    if (this.lockUntilAt === null) return false;
    const now = at ?? this.nowFn();
    return now < this.lockUntilAt;
  }

  request(state: PetState, opts: PetStateRequestOptions = {}): StateDecision {
    const at = opts.at ?? this.nowFn();
    const force = opts.force === true;

    // 锁定自然到期时先释放，再评估新请求；previous 取释放后的实际当前状态
    if (this.lockUntilAt !== null && at >= this.lockUntilAt) {
      this.releaseLock(at);
    }
    const previous = this.currentState;

    // 1. 同状态
    if (state === previous) {
      if (force) {
        this.lastStateChangeAt = at;
        return { accepted: true, state, previous, reason: 'accepted' };
      }
      return { accepted: false, state: previous, previous, reason: 'same' };
    }

    const newPriority = this.priorities[state];
    const curPriority = this.priorities[previous];

    // 2. 锁定中（不可打断）：非 force 请求排队
    if (this.isLocked(at) && !force) {
      if (state === 'idle') {
        // idle 不进入队列，等待段落自然结束
        return { accepted: false, state: previous, previous, reason: 'lower-priority' };
      }
      this.enqueue(state, newPriority);
      return {
        accepted: false,
        state: previous,
        previous,
        queued: this.pending?.state ?? state,
        reason: 'locked',
      };
    }

    // 3. idle 回落只能通过 finishSegment/releaseLock/tick/force 触发
    if (state === 'idle' && !force) {
      return { accepted: false, state: previous, previous, reason: 'lower-priority' };
    }

    // 4. 低优先级（force 除外）
    if (!force && newPriority < curPriority) {
      return { accepted: false, state: previous, previous, reason: 'lower-priority' };
    }

    // 5. 防抖：防抖窗口内的同优先级切换被合并（高优先级可立即打断）
    if (!force && opts.debounce !== false && newPriority <= curPriority) {
      if (at - this.lastStateChangeAt < this.debounceMs) {
        return { accepted: false, state: previous, previous, reason: 'debounced' };
      }
    }

    // 6. 接受切换
    const shouldLock = force ? false : opts.uninterruptible === true;
    this.transitionTo(state, at, { clearQueue: force, lock: shouldLock });

    return { accepted: true, state, previous, reason: 'accepted' };
  }

  /** 将当前状态锁定 durationMs 毫秒（不可被非 force 请求打断） */
  lockFor(durationMs: number, at?: number): number {
    const base = at ?? this.nowFn();
    const safeDuration = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
    this.lockUntilAt = base + safeDuration;
    return this.lockUntilAt;
  }

  /** 锁定到指定时间戳（毫秒） */
  lockUntil(timestampMs: number): void {
    if (!Number.isFinite(timestampMs)) return;
    this.lockUntilAt = timestampMs;
  }

  /**
   * 段落结束 / 锁释放：清除锁定；若有排队的最高优先级请求则激活它，
   * 否则回落到 idle。返回最终生效的状态。
   */
  releaseLock(at?: number): PetState {
    const timestamp = at ?? this.nowFn();
    this.lockUntilAt = null;
    const previous = this.currentState;

    if (this.pending) {
      const next = this.pending.state;
      this.pending = null;
      if (next !== previous) {
        this.currentState = next;
        this.lastStateChangeAt = timestamp;
        this.emit(next, previous);
      }
      return next;
    }

    if (previous !== 'idle') {
      this.currentState = 'idle';
      this.lastStateChangeAt = timestamp;
      this.emit('idle', previous);
    }
    return this.currentState;
  }

  /** 段落结束的语义别名 */
  finishSegment(at?: number): PetState {
    return this.releaseLock(at);
  }

  /** 定时推进：锁到期则释放；开启 idleRestoreMs 时非锁定状态超时自动回落到 idle */
  tick(at?: number): PetState {
    const timestamp = at ?? this.nowFn();
    if (this.lockUntilAt !== null && timestamp >= this.lockUntilAt) {
      return this.releaseLock(timestamp);
    }
    if (
      this.lockUntilAt === null &&
      this.idleRestoreMs > 0 &&
      this.currentState !== 'idle' &&
      timestamp - this.lastStateChangeAt >= this.idleRestoreMs
    ) {
      const previous = this.currentState;
      this.currentState = 'idle';
      this.lastStateChangeAt = timestamp;
      this.emit('idle', previous);
    }
    return this.currentState;
  }

  subscribe(listener: PetStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  reset(): void {
    const previous = this.currentState;
    const timestamp = this.nowFn();
    this.lockUntilAt = null;
    this.pending = null;
    this.currentState = 'idle';
    this.lastStateChangeAt = timestamp;
    if (previous !== 'idle') {
      this.emit('idle', previous);
    }
  }

  private enqueue(state: PetState, priority: number): void {
    if (!this.pending || priority >= this.pending.priority) {
      // 优先级更高，或同优先级取最新
      this.pending = { state, priority };
    }
  }

  private transitionTo(
    next: PetState,
    at: number,
    opts: { clearQueue: boolean; lock: boolean },
  ): void {
    const previous = this.currentState;
    this.currentState = next;
    this.lastStateChangeAt = at;
    if (opts.clearQueue) {
      this.pending = null;
      this.lockUntilAt = null;
    } else if (opts.lock) {
      // 请求被标记为不可打断：保持锁定直到 finishSegment/releaseLock 或 force 覆盖
      this.lockUntilAt = Number.POSITIVE_INFINITY;
    }
    if (next !== previous) {
      this.emit(next, previous);
    }
  }

  private emit(next: PetState, prev: PetState): void {
    for (const listener of Array.from(this.listeners)) {
      listener(next, prev);
    }
  }
}
