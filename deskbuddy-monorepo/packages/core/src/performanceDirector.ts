import type {
  BondState,
  MoodLabel,
  MoodState,
  PerformanceBeat,
  PerformanceCandidate,
  PerformanceEvent,
  PerformanceScript,
  PerformanceTuning,
  PetEmotion,
  PetStateHint,
} from '@deskbuddy/types';
import { DEFAULT_BEATS, PERFORMANCE_EVENT_PRIORITY, mergePerformanceTuning } from './constants';
import { type ActionCatalog, resolveAvailableActionSet } from './actionCatalog';
import { isFiniteNumber, isPerformanceEvent, isRecord } from './guards';
import type { AssetFallback } from './assetFallback';
import { type LineBank, renderLineTemplate } from './lineBank';
import {
  type PerformanceHistoryRecord,
  clonePerformanceCandidate,
  PerformancePool,
} from './performancePool';

/** 演出事件优先级映射（数值越大越优先） */
export type PerformancePriority = Record<PerformanceEvent, number>;

/** 演出事件优先级表（与 constants 中的默认表保持一致） */
export const PERFORMANCE_PRIORITY: PerformancePriority = { ...PERFORMANCE_EVENT_PRIORITY };

/** 资源键解析结果 */
export interface ResolvedAssetKeys {
  actionKey: string;
  emotionKey: string;
  effectKeys: string[];
}

/** 导演接收的一次演出请求 */
export interface DirectorRequest {
  event: PerformanceEvent;
  mood: MoodState;
  bond: BondState;
  vars?: Record<string, string>;
  force?: boolean;
  interruptible?: boolean;
  hint?: PetStateHint;
  longRunning?: boolean;
}

/** 导演决策原因 */
export type DirectorDecisionReason =
  | 'accepted'
  | 'queued'
  | 'rejected_lower_priority'
  | 'rejected_locked'
  | 'idle'
  | 'timeout'
  | 'queued_applied'
  | 'progress';

/** 导演对一次请求/推进的决策 */
export interface DirectorDecision {
  accepted: boolean;
  script?: DirectedPerformanceScript;
  queued?: PerformanceEvent;
  preempted?: DirectedPerformanceScript;
  reason: DirectorDecisionReason;
  progressDue?: boolean;
}

/**
 * 导演输出的增强演出脚本：
 * 在契约 PerformanceScript 基础上补充了动作/表情/资源键/节拍/时长等渲染所需字段。
 */
export interface DirectedPerformanceScript extends PerformanceScript {
  candidateId: string;
  action: string;
  emotion: PetEmotion;
  effects: string[];
  actionKey: string;
  emotionKey: string;
  effectKeys: string[];
  lineTemplateId?: string;
  vars: Record<string, string>;
  beats: PerformanceBeat;
  durationMs: number;
  fallback: boolean;
  startedAt: number | null;
  longRunning: boolean;
}

/** 导演配置更新项 */
export interface DirectorConfigPatch {
  pool?: PerformancePool;
  lineBank?: LineBank;
  fallback?: AssetFallback;
  tuning?: Partial<PerformanceTuning>;
  /** 可用动作集合；缺省保持当前集合（初始为内置 26 动作） */
  availableActions?: Iterable<string> | ActionCatalog | null;
}

/** 导演构造参数 */
export interface PerformanceDirectorOptions {
  pool: PerformancePool;
  lineBank: LineBank;
  fallback?: AssetFallback;
  tuning?: Partial<PerformanceTuning>;
  /** 可用动作集合；缺省为内置 26 动作。候选 action 不在集合内时跳过（回退 idle） */
  availableActions?: Iterable<string> | ActionCatalog | null;
  now?: () => number;
  random?: () => number;
  resolveAssetKeys?: (candidate: PerformanceCandidate, mood: MoodLabel) => ResolvedAssetKeys | null;
}

interface RequestContext {
  mood: MoodState;
  bond: BondState;
  vars?: Record<string, string>;
}

function sanitizeBeatMs(value: unknown): number {
  return isFiniteNumber(value) && value >= 0 ? value : 0;
}

function sanitizeVars(raw: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!isRecord(raw)) return result;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') result[key] = value;
  }
  return result;
}

function defaultMood(now: number): MoodState {
  return { label: 'neutral', intensity: 0.3, baseline: 'neutral', updatedAt: now };
}

function defaultBond(now: number): BondState {
  return {
    score: 0,
    level: 'stranger',
    metAt: now,
    lastActiveAt: now,
    lastPromotedAt: 0,
    interactions: 0,
    romanceEnabled: false,
  };
}

function hasCooldownTuning(raw: unknown): boolean {
  return isRecord(raw) && ('candidateCooldownWindow' in raw || 'cooldownWeightFactor' in raw);
}

function isUsablePool(value: unknown): value is PerformancePool {
  if (!isRecord(value)) return false;
  return (
    typeof value.select === 'function' &&
    typeof value.getCandidates === 'function' &&
    Array.isArray(value.history)
  );
}

function isUsableLineBank(value: unknown): value is LineBank {
  return isRecord(value) && typeof value.select === 'function';
}

/**
 * 演出导演：
 * - 按事件优先级决定接受/抢占/拒绝；
 * - 非打断（interruptible === false）的当前演出锁定期间，新请求按最高优先级入队；
 * - 超时自动回落待机，长任务按间隔给出进度提示；
 * - 候选缺失或素材不可用时走回退脚本，绝不抛错；
 * - 所有时间与随机源均可注入，测试完全确定。
 *
 * 说明：优先级相同且双方均可打断时允许后到者抢占（最新反馈优先）；
 * 若请求显式声明 interruptible === false，则同优先级请求不会抢占当前演出。
 */
export class PerformanceDirector {
  private pool: PerformancePool;
  private lineBank: LineBank;
  private fallback: AssetFallback | null;
  private tuning: PerformanceTuning;
  private readonly nowFn: () => number;
  private readonly randomFn: () => number;
  private readonly randomProvided: boolean;
  private readonly resolveAssetKeysFn?: PerformanceDirectorOptions['resolveAssetKeys'];
  private availableActions: Set<string>;

  private script: DirectedPerformanceScript | null = null;
  private scriptStartedAt: number | null = null;
  private currentPriority = 0;
  private pendingRequest: DirectorRequest | null = null;
  private pendingEvent: PerformanceEvent | null = null;
  private completed = true;
  private longRunning = false;
  private lastProgressAt: number | null = null;
  private lastContext: RequestContext | null = null;

  constructor(options: PerformanceDirectorOptions) {
    this.pool = options.pool;
    this.lineBank = options.lineBank;
    this.fallback = options.fallback ?? null;
    this.tuning = mergePerformanceTuning(options.tuning);
    this.nowFn = options.now ?? (() => Date.now());
    this.randomFn = options.random ?? (() => Math.random());
    this.randomProvided = typeof options.random === 'function';
    this.resolveAssetKeysFn = options.resolveAssetKeys;
    this.availableActions = resolveAvailableActionSet(options.availableActions);

    // 若构造时显式传入了冷却相关参数，则按合并后的 tuning 重建池以生效
    if (hasCooldownTuning(options.tuning) && isUsablePool(options.pool)) {
      this.pool = this.rebuildPool(options.pool);
    }
  }

  /** 当前脚本（包括 idle 脚本）；无脚本时为 null */
  get current(): DirectedPerformanceScript | null {
    return this.script;
  }

  /** 当前忙碌演出的开始时间；idle 或空闲时为 null */
  get startedAt(): number | null {
    return this.scriptStartedAt;
  }

  /** 当前排队等待的最高优先级事件 */
  get queuedEvent(): PerformanceEvent | null {
    return this.pendingEvent;
  }

  /** 是否有非 idle 的演出正在进行 */
  get isBusy(): boolean {
    return this.script !== null && this.script.event !== 'idle' && !this.completed;
  }

  request(req: DirectorRequest, now?: number): DirectorDecision {
    const at = this.safeNow(now);

    // 当前演出超时：先按超时自动结束并消化队列/回落待机，再处理新请求
    if (this.isTimeoutDue(at)) {
      this.completeInternal('timeout', at);
    }

    const event = this.normalizeEvent(req?.event);
    const normalizedReq: DirectorRequest = { ...req, event };
    const newPriority = PERFORMANCE_PRIORITY[event] ?? 0;
    const current = this.script;
    const active = this.isBusy;
    const force = normalizedReq.force === true;
    const isIdleRequest = event === 'idle';

    // 1) 当前演出锁定（不可打断）且非强制：新请求进入队列（idle 不入队）
    if (current && active && current.interruptible === false && !force) {
      if (!isIdleRequest) {
        this.enqueue(normalizedReq, newPriority);
        const queued = this.pendingEvent ?? event;
        return { accepted: false, queued, reason: 'rejected_locked' };
      }
      return { accepted: false, reason: 'rejected_locked' };
    }

    // 2) 优先级比较（force 跳过）
    const currentPriority = active
      ? this.currentPriority > 0
        ? this.currentPriority
        : PERFORMANCE_PRIORITY[current?.event ?? 'idle'] ?? 0
      : 0;
    if (current && active && !force) {
      if (newPriority < currentPriority) {
        return { accepted: false, reason: 'rejected_lower_priority' };
      }
      if (newPriority === currentPriority) {
        const currentInterruptible = current.interruptible !== false;
        const requestInterruptible = normalizedReq.interruptible !== false;
        // 同优先级：双方均可打断时允许抢占；请求显式不可打断或当前不可打断则拒绝
        if (!currentInterruptible || !requestInterruptible) {
          return { accepted: false, reason: 'rejected_lower_priority' };
        }
      }
      // newPriority > currentPriority：当前已是可打断（锁定分支已处理），直接抢占
    }

    const previous = current;
    const wasBusy = active;

    // 3) 强制抢占会清掉旧队列，避免过期事件在新演出结束后补播
    if (force) {
      this.pendingRequest = null;
      this.pendingEvent = null;
    }

    // 4) 生成并生效新脚本
    const script = this.buildScript(normalizedReq, at, { record: true });
    this.script = script;
    this.currentPriority = newPriority;
    this.scriptStartedAt = at;
    this.completed = false;
    this.longRunning = normalizedReq.longRunning === true;
    this.lastProgressAt = at;
    this.lastContext = {
      mood: normalizedReq.mood,
      bond: normalizedReq.bond,
      vars: normalizedReq.vars,
    };

    const decision: DirectorDecision = { accepted: true, script, reason: 'accepted' };
    if (wasBusy && previous) {
      decision.preempted = previous;
    }
    return decision;
  }

  /** 正常结束当前演出：优先应用排队请求，否则回落 idle 脚本 */
  complete(now?: number): DirectorDecision {
    return this.completeInternal('complete', this.safeNow(now));
  }

  /** 驱动超时判定与长任务进度提示 */
  tick(now?: number): DirectorDecision {
    const at = this.safeNow(now);

    if (this.isTimeoutDue(at)) {
      const decision = this.completeInternal('timeout', at);
      return { ...decision, progressDue: false };
    }

    if (
      this.longRunning &&
      this.isBusy &&
      this.lastProgressAt !== null &&
      at - this.lastProgressAt >= this.tuning.progressIntervalMs
    ) {
      this.lastProgressAt = at;
      return { accepted: false, reason: 'progress', progressDue: true };
    }

    return { accepted: false, reason: 'idle', progressDue: false };
  }

  /** 取消当前演出与排队请求（不生成 idle 脚本） */
  cancel(_now?: number): void {
    this.script = null;
    this.scriptStartedAt = null;
    this.currentPriority = 0;
    this.pendingRequest = null;
    this.pendingEvent = null;
    this.longRunning = false;
    this.lastProgressAt = null;
    this.completed = true;
  }

  /** 标记当前演出是否为长任务，并重置进度计时 */
  setLongRunning(value: boolean, now?: number): void {
    const at = this.safeNow(now);
    this.longRunning = value === true;
    this.lastProgressAt = this.longRunning ? at : null;
  }

  /** 更新导演配置：替换提供的组件，合并并钳制 tuning */
  updateConfig(patch: DirectorConfigPatch): void {
    if (typeof patch !== 'object' || patch === null) return;

    let cooldownTouched = false;
    if (patch.tuning !== undefined) {
      cooldownTouched = hasCooldownTuning(patch.tuning);
      this.tuning = mergePerformanceTuning(this.tuning, patch.tuning);
    }
    if (isUsablePool(patch.pool)) {
      this.pool = patch.pool;
    }
    if (cooldownTouched && isUsablePool(this.pool)) {
      this.pool = this.rebuildPool(this.pool);
    }
    if (isUsableLineBank(patch.lineBank)) {
      this.lineBank = patch.lineBank;
    }
    if ('fallback' in patch) {
      this.fallback = patch.fallback ?? null;
    }
    if ('availableActions' in patch) {
      this.availableActions = resolveAvailableActionSet(patch.availableActions);
    }
  }

  /**
   * 构建一段演出脚本（公开便于测试/编辑器预览）：
   * 优先从候选池选择可用候选并用台词池渲染；候选或素材不可用时生成回退脚本。
   */
  buildScript(
    req: DirectorRequest,
    now: number,
    opts: { fallbackScript?: boolean; record?: boolean } = {},
  ): DirectedPerformanceScript {
    const at = this.safeNow(now);
    const event = this.normalizeEvent(req?.event);
    const mood: MoodState = isRecord(req?.mood) ? req.mood : defaultMood(at);
    const bond: BondState = isRecord(req?.bond) ? req.bond : defaultBond(at);
    const vars = sanitizeVars(req?.vars);
    const requestInterruptible =
      isRecord(req) && typeof req.interruptible === 'boolean' ? req.interruptible : undefined;
    const forceFallback = opts.fallbackScript === true;

    let candidate: PerformanceCandidate | null = null;
    let keys: ResolvedAssetKeys | null = null;

    if (!forceFallback) {
      try {
        const selection = this.pool.select({
          event,
          mood: mood.label,
          level: bond.level,
          isAvailable: (item) => this.resolveKeys(item, mood.label) !== null,
          now: at,
          record: opts.record !== false,
        });
        candidate = selection.candidate;
        if (candidate) {
          keys = this.resolveKeys(candidate, mood.label);
          if (keys === null) candidate = null;
        }
      } catch {
        candidate = null;
        keys = null;
      }
    }

    if (candidate && keys) {
      const effects = Array.isArray(candidate.effects) ? candidate.effects.filter((item) => typeof item === 'string') : [];
      const beats = this.beatsFor(event);
      const durationMs = this.candidateDuration(candidate.durationMs);
      const interruptible = requestInterruptible === false ? false : candidate.interruptible !== false;

      let lineText: string;
      let lineTemplateId: string | undefined;
      let usedFallbackLine = false;
      try {
        const selectOpts = {
          eventType: event,
          mood: mood.label,
          level: bond.level,
          vars,
          ...(candidate.lineTemplateId !== undefined ? { templateId: candidate.lineTemplateId } : {}),
          ...(this.randomProvided ? { random: this.randomFn } : {}),
        };
        const line = this.lineBank.select(selectOpts);
        if (line && line.text.length > 0) {
          lineText = line.text;
          lineTemplateId = line.template.id;
        } else {
          lineText = renderLineTemplate(this.tuning.fallbackLine, vars);
          usedFallbackLine = true;
        }
      } catch {
        lineText = renderLineTemplate(this.tuning.fallbackLine, vars);
        usedFallbackLine = true;
      }

      const candidateCopy = clonePerformanceCandidate(candidate);
      const script: DirectedPerformanceScript = {
        event,
        candidate: candidateCopy,
        lineText,
        beat: { ...beats },
        interruptible,
        fallback: usedFallbackLine,
        candidateId: candidate.id,
        action: candidate.action,
        emotion: candidate.emotion,
        effects,
        actionKey: keys.actionKey,
        emotionKey: keys.emotionKey,
        effectKeys: [...keys.effectKeys],
        vars,
        beats,
        durationMs,
        startedAt: at,
        longRunning: false,
      };
      if (lineTemplateId !== undefined) script.lineTemplateId = lineTemplateId;
      return script;
    }

    return this.buildFallbackScript(event, bond, vars, requestInterruptible, at);
  }

  private buildFallbackScript(
    event: PerformanceEvent,
    bond: BondState,
    vars: Record<string, string>,
    requestInterruptible: boolean | undefined,
    at: number,
  ): DirectedPerformanceScript {
    const maxSegment = isFiniteNumber(this.tuning.maxSegmentDurationMs) ? this.tuning.maxSegmentDurationMs : 1000;
    const durationMs = Math.max(1, Math.min(1000, maxSegment));
    const beats = this.beatsFor(event);
    const lineText = renderLineTemplate(this.tuning.fallbackLine, vars);
    const candidate: PerformanceCandidate = {
      id: `fallback-${event}`,
      event,
      action: 'idle',
      emotion: 'neutral',
      effects: [],
      durationMs,
      weight: 0,
      minLevel: bond.level ?? 'stranger',
      cooldownKey: '',
      interruptible: true,
    };
    return {
      event,
      candidate,
      lineText,
      beat: { ...beats },
      interruptible: requestInterruptible === false ? false : true,
      fallback: true,
      candidateId: `fallback-${event}`,
      action: 'idle',
      emotion: 'neutral',
      effects: [],
      actionKey: 'idle',
      emotionKey: 'neutral',
      effectKeys: [],
      vars,
      beats,
      durationMs,
      startedAt: at,
      longRunning: false,
    };
  }

  private resolveKeys(candidate: PerformanceCandidate, mood: MoodLabel): ResolvedAssetKeys | null {
    if (!candidate) return null;
    if (!this.availableActions.has(candidate.action)) return null;
    try {
      if (this.resolveAssetKeysFn) {
        const keys = this.resolveAssetKeysFn(candidate, mood);
        if (!isRecord(keys)) return null;
        if (typeof keys.actionKey !== 'string' || typeof keys.emotionKey !== 'string') return null;
        if (!Array.isArray(keys.effectKeys)) return null;
        return {
          actionKey: keys.actionKey,
          emotionKey: keys.emotionKey,
          effectKeys: keys.effectKeys.filter((key): key is string => typeof key === 'string'),
        };
      }
      if (this.fallback) {
        const actionKey = this.fallback.resolveAction(candidate.action, mood);
        const emotionKey = this.fallback.resolveEmotion(candidate.emotion, mood);
        if (actionKey === null || emotionKey === null) return null;
        const effects = Array.isArray(candidate.effects) ? candidate.effects : [];
        return {
          actionKey,
          emotionKey,
          effectKeys: this.fallback.resolveEffects(effects, mood),
        };
      }
    } catch {
      return null;
    }
    const effects = Array.isArray(candidate.effects) ? candidate.effects : [];
    return {
      actionKey: candidate.action,
      emotionKey: candidate.emotion,
      effectKeys: effects.filter((item): item is string => typeof item === 'string'),
    };
  }

  private enqueue(req: DirectorRequest, priority: number): void {
    if (this.pendingRequest) {
      const existingPriority = PERFORMANCE_PRIORITY[this.pendingRequest.event] ?? 0;
      // 保留最高优先级；同优先级时后到者覆盖（最新反馈优先）
      if (priority >= existingPriority) {
        this.pendingRequest = req;
        this.pendingEvent = req.event;
      }
      return;
    }
    this.pendingRequest = req;
    this.pendingEvent = req.event;
  }

  private completeInternal(mode: 'complete' | 'timeout', at: number): DirectorDecision {
    const pending = this.pendingRequest;
    this.script = null;
    this.scriptStartedAt = null;
    this.currentPriority = 0;
    this.completed = true;
    this.longRunning = false;
    this.lastProgressAt = null;

    if (pending) {
      this.pendingRequest = null;
      this.pendingEvent = null;
      const script = this.buildScript(pending, at, { record: true });
      this.script = script;
      this.currentPriority = PERFORMANCE_PRIORITY[this.normalizeEvent(pending.event)] ?? 0;
      this.scriptStartedAt = at;
      this.completed = false;
      this.longRunning = pending.longRunning === true;
      this.lastProgressAt = at;
      this.lastContext = { mood: pending.mood, bond: pending.bond, vars: pending.vars };
      return {
        accepted: true,
        script,
        reason: mode === 'timeout' ? 'timeout' : 'queued_applied',
      };
    }

    const context = this.lastContext;
    const idleReq: DirectorRequest = {
      event: 'idle',
      mood: context?.mood ?? defaultMood(at),
      bond: context?.bond ?? defaultBond(at),
      vars: context?.vars,
    };
    const idleScript = this.buildScript(idleReq, at, { record: false });
    idleScript.startedAt = null;
    idleScript.longRunning = false;
    this.script = idleScript;
    this.currentPriority = 0;
    this.scriptStartedAt = null;
    this.completed = true;
    this.longRunning = false;
    this.lastProgressAt = null;
    return { accepted: true, script: idleScript, reason: mode === 'timeout' ? 'timeout' : 'idle' };
  }

  private isTimeoutDue(at: number): boolean {
    if (!this.isBusy || this.scriptStartedAt === null) return false;
    return at - this.scriptStartedAt >= this.tuning.maxSegmentDurationMs;
  }

  private beatsFor(event: PerformanceEvent): PerformanceBeat {
    const base = this.tuning.defaultBeats?.[event] ?? DEFAULT_BEATS[event];
    return {
      lineDelayMs: sanitizeBeatMs(base?.lineDelayMs),
      actionStartMs: sanitizeBeatMs(base?.actionStartMs),
      effectStartMs: sanitizeBeatMs(base?.effectStartMs),
      holdMs: sanitizeBeatMs(base?.holdMs),
    };
  }

  private candidateDuration(rawDuration: unknown): number {
    const maxSegment = isFiniteNumber(this.tuning.maxSegmentDurationMs) ? this.tuning.maxSegmentDurationMs : 6000;
    const base = isFiniteNumber(rawDuration) && rawDuration > 0 ? rawDuration : 1000;
    return Math.max(1, Math.min(base, maxSegment));
  }

  private rebuildPool(source: PerformancePool): PerformancePool {
    let candidates: PerformanceCandidate[] = [];
    let history: PerformanceHistoryRecord[] = [];
    try {
      candidates = [...source.getCandidates()];
      history = [...source.history];
    } catch {
      candidates = [];
      history = [];
    }
    return new PerformancePool(candidates, {
      cooldownWindow: this.tuning.candidateCooldownWindow,
      cooldownWeightFactor: this.tuning.cooldownWeightFactor,
      random: this.randomFn,
      now: this.nowFn,
      history,
    });
  }

  private normalizeEvent(raw: unknown): PerformanceEvent {
    return isPerformanceEvent(raw) ? raw : 'idle';
  }

  private safeNow(now?: number): number {
    if (isFiniteNumber(now)) return now;
    try {
      const value = this.nowFn();
      return isFiniteNumber(value) ? value : 0;
    } catch {
      return 0;
    }
  }
}
