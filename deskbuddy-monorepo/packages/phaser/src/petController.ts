import type {
  PerformanceScript,
  PetAction,
  PetEffectPayload,
  PetEmotion,
  PetPerformPayload,
  PetPerformancePayload,
  PetReadyPayload,
  PetSpeakingPayload,
  PetState,
  PetStateChangePayload,
} from '@deskbuddy/types';
import { DEFAULT_PERFORMANCE_TUNING, PET_EMOTIONS, PET_STATES, PetStateMachine, petBus } from '@deskbuddy/core';
import type { DirectedPerformanceScript } from '@deskbuddy/core';
import type { PetBus } from './performanceRuntime';
import { parseAssetKey, petStateForPerformanceEvent } from './performanceRuntime';
import { normalizePlayableActionName } from './sceneUtils';

/** 控制器调用场景播放动作时的参数 */
export interface PetActionPlaybackOptions {
  durationMs?: number;
  emotion?: PetEmotion;
  effectKeys?: string[];
}

/** 控制器调用场景播放特效时的参数 */
export interface PetEffectPlaybackOptions {
  intensity?: number;
}

/**
 * 场景适配器：控制器只依赖该接口，不直接依赖 Phaser。
 * PetScene 实现它；单测使用内存 fake 即可完整验证调度逻辑。
 */
export interface PetSceneAdapter {
  playAction(actionName: string, opts?: PetActionPlaybackOptions): void;
  playEffect(effectName: string, opts?: PetEffectPlaybackOptions): void;
  setEmotion(emotion: PetEmotion): void;
  setSpeaking?(speaking: boolean): void;
  resetToIdle(): void;
  setInteractionEnabled?(enabled: boolean): void;
  /** 可选：闲置降频开关（场景可据此放慢呼吸/眨眼） */
  setIdleLowFrequency?(enabled: boolean): void;
}

/** 控制器构造参数 */
export interface PetControllerOptions {
  adapter: PetSceneAdapter;
  bus?: PetBus | null;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  idleLowFrequencyMs?: number;
  /** 重复状态/动作防抖窗口，默认 250ms */
  debounceMs?: number;
  /** 可选外部状态机；缺省内部创建 */
  stateMachine?: PetStateMachine;
}

/** 各外在阶段的默认动作映射（状态事件无演出脚本时兜底） */
export const DEFAULT_STATE_ACTION: Record<PetState, PetAction> = {
  idle: 'idle',
  listening: 'nod',
  thinking: 'blink',
  searching: 'search',
  speaking: 'nod',
  success: 'celebrate',
  error: 'blink',
  waiting_confirm: 'wait_confirm',
};

/** 各外在阶段的默认情绪（状态事件未携带 emotion 时兜底） */
const DEFAULT_STATE_EMOTION: Record<PetState, PetEmotion> = {
  idle: 'neutral',
  listening: 'neutral',
  thinking: 'thinking',
  searching: 'focused',
  speaking: 'happy',
  success: 'happy',
  error: 'sad',
  waiting_confirm: 'confused',
};

export const DEFAULT_DEBOUNCE_MS = 250;
const DEFAULT_STATE_ACTION_DURATION_MS = 600;
const CLICK_BLINK_DURATION_MS = 320;
const IDLE_INTERVAL_MULTIPLIER = 3;
const IDLE_INTERVAL_MAX_MS = 15000;

function normalizeNonNegative(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function normalizeDelayMs(value: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function isPetStateValue(value: unknown): value is PetState {
  return typeof value === 'string' && (PET_STATES as readonly string[]).includes(value);
}

function isPetEmotionValue(value: unknown): value is PetEmotion {
  return typeof value === 'string' && (PET_EMOTIONS as readonly string[]).includes(value);
}

/**
 * 计算闲置后的基础间隔（呼吸/眨眼/摇摆）：
 * - 未达阈值：使用 baseMs；
 * - 达到阈值后：放慢为 min(baseMs * 3, 15000) 毫秒。
 * 非法/非正数按 0 处理，阈值与闲置时长钳制为非负有限数。
 */
export function computeIdleInterval(baseMs: number, idleForMs: number, thresholdMs: number): number {
  const base = typeof baseMs === 'number' && Number.isFinite(baseMs) && baseMs > 0 ? baseMs : 0;
  if (base <= 0) return 0;
  const idleFor = typeof idleForMs === 'number' && Number.isFinite(idleForMs) ? Math.max(0, idleForMs) : 0;
  const threshold =
    typeof thresholdMs === 'number' && Number.isFinite(thresholdMs) ? Math.max(0, thresholdMs) : 0;
  if (idleFor < threshold) return base;
  return Math.min(base * IDLE_INTERVAL_MULTIPLIER, IDLE_INTERVAL_MAX_MS);
}

/** 解析资源键尾部名称；两段/三段键都取 name；无冒号的普通名字原样返回 */
function parseAssetName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = parseAssetKey(trimmed);
  if (parsed && parsed.name.length > 0) return parsed.name;
  if (trimmed.includes(':')) return null;
  return trimmed;
}

function asDirected(script: PerformanceScript | DirectedPerformanceScript): Partial<DirectedPerformanceScript> {
  return script as Partial<DirectedPerformanceScript>;
}

function resolveActionName(
  script: PerformanceScript | DirectedPerformanceScript,
  directed: Partial<DirectedPerformanceScript>,
): string {
  const fromKey = parseAssetName(directed.actionKey);
  if (fromKey) return fromKey;
  if (typeof directed.action === 'string' && directed.action.trim().length > 0) {
    return directed.action.trim();
  }
  const fromCandidate = parseAssetName(script.candidate?.action);
  if (fromCandidate) return fromCandidate;
  return 'idle';
}

/** 导演空回落脚本（事件非 idle、无可用候选，动作回退 idle）不应打断当前正在播放的动作 */
function isFallbackIdleScript(
  script: PerformanceScript | DirectedPerformanceScript,
  actionName: string,
): boolean {
  if (actionName !== 'idle' || script.event === 'idle') return false;
  const candidateId = asDirected(script).candidateId ?? script.candidate?.id;
  return typeof candidateId === 'string' && candidateId.startsWith('fallback-');
}

function resolveEmotion(
  script: PerformanceScript | DirectedPerformanceScript,
  directed: Partial<DirectedPerformanceScript>,
): PetEmotion {
  const candidates: unknown[] = [
    parseAssetName(directed.emotionKey),
    directed.emotion,
    script.candidate?.emotion,
  ];
  for (const raw of candidates) {
    if (isPetEmotionValue(raw)) return raw;
  }
  return 'neutral';
}

function resolveEffectNames(
  script: PerformanceScript | DirectedPerformanceScript,
  directed: Partial<DirectedPerformanceScript>,
): string[] {
  const rawList: unknown[] = Array.isArray(directed.effectKeys)
    ? directed.effectKeys
    : Array.isArray(script.candidate?.effects)
      ? script.candidate.effects
      : [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawList) {
    const name = parseAssetName(raw);
    if (name === null || seen.has(name)) continue;
    seen.add(name);
    result.push(name);
  }
  return result;
}

function resolveDurationMs(
  script: PerformanceScript | DirectedPerformanceScript,
  directed: Partial<DirectedPerformanceScript>,
): number {
  const raw = directed.durationMs ?? script.candidate?.durationMs;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  return 1000;
}

/**
 * PetController（不依赖 Phaser）：
 * - 订阅 petBus 的演出/状态/特效/说话/点击/拖拽事件，驱动 PetSceneAdapter；
 * - 按 PerformanceBeat 节拍调度动作与特效，新演出会取消旧演出尚未触发的定时器（不叠加）；
 * - 相同状态/动作在防抖窗口内重复触发会被忽略；
 * - 闲置达到阈值时通知场景降频（若适配器支持），有交互时恢复；
 * - dispose 清理全部定时器与事件订阅。
 */
export class PetController {
  private readonly adapter: PetSceneAdapter;
  private readonly bus: PetBus | null;
  private readonly nowFn: () => number;
  private readonly setTimerFn: (fn: () => void, ms: number) => unknown;
  private readonly clearTimerFn: (handle: unknown) => void;
  private readonly idleLowFrequencyMs: number;
  private readonly debounceMs: number;
  private readonly stateMachine: PetStateMachine;
  private readonly unsubscribers: Array<() => void> = [];
  private readonly timers = new Map<number, unknown>();
  private readonly lastActionAt = new Map<string, number>();

  private nextTimerId = 0;
  private disposed = false;
  private ready = false;
  private speaking = false;
  private activeScriptValue: PerformanceScript | DirectedPerformanceScript | null = null;
  private scriptToken = 0;
  private lastInteractionAt: number;
  private lowFrequencyActive = false;
  private idleTimerId: number | null = null;

  constructor(options: PetControllerOptions) {
    this.adapter = options.adapter;
    this.bus = options.bus === undefined ? petBus : options.bus;
    this.nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
    this.setTimerFn =
      typeof options.setTimer === 'function'
        ? options.setTimer
        : (fn, ms) => globalThis.setTimeout(fn, ms);
    this.clearTimerFn =
      typeof options.clearTimer === 'function'
        ? options.clearTimer
        : (handle) => {
            if (handle !== undefined && handle !== null) {
              globalThis.clearTimeout(handle as number);
            }
          };
    this.idleLowFrequencyMs = normalizeNonNegative(
      options.idleLowFrequencyMs,
      DEFAULT_PERFORMANCE_TUNING.idleLowFrequencyAfterMs,
    );
    this.debounceMs = normalizeNonNegative(options.debounceMs, DEFAULT_DEBOUNCE_MS);
    this.stateMachine = options.stateMachine ?? new PetStateMachine({ now: this.nowFn });
    this.lastInteractionAt = this.nowFn();
    this.subscribe();
    this.scheduleIdleLowFrequency();
  }

  get state(): PetState {
    return this.stateMachine.state;
  }

  get isReady(): boolean {
    return this.ready;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  get activeScript(): PerformanceScript | DirectedPerformanceScript | null {
    return this.activeScriptValue;
  }

  get isSpeaking(): boolean {
    return this.speaking;
  }

  /**
   * 处理一段演出脚本：
   * - 立即切换表情；按 effectStartMs 调度特效；
   * - 非 idle 事件按 actionStartMs 调度动作（为 0 时立即播放）；
   * - idle 事件在 actionStartMs 后回落待机；
   * - 新脚本会取消上一脚本所有尚未触发的定时器，避免动作/特效叠加。
   */
  handleScript(
    script: PerformanceScript | DirectedPerformanceScript,
    payload?: { source?: string; speak?: boolean },
  ): void {
    if (this.disposed || !script || typeof script !== 'object') return;

    this.clearAllTimers();
    const token = ++this.scriptToken;
    const at = this.nowFn();
    this.touchInteraction(at);

    const directed = asDirected(script);
    const event = script.event;
    const state = petStateForPerformanceEvent(event);
    this.syncStateMachine(state, at);
    this.activeScriptValue = script;

    const beats = script.beat ?? directed.beats ?? { lineDelayMs: 0, actionStartMs: 0, effectStartMs: 0, holdMs: 0 };
    const actionStartMs = normalizeDelayMs(beats.actionStartMs);
    const effectStartMs = normalizeDelayMs(beats.effectStartMs);
    const holdMs = normalizeDelayMs(beats.holdMs);

    const actionName = resolveActionName(script, directed);
    const emotion = resolveEmotion(script, directed);
    const effectNames = resolveEffectNames(script, directed);
    const durationMs = resolveDurationMs(script, directed);

    // 1) 表情立即生效
    this.adapter.setEmotion(emotion);

    // 2) 说话类演出：按 payload.speak 决定是否开始播报动画
    if (event === 'speaking') {
      const speakOn = payload?.speak !== false;
      this.speaking = speakOn;
      this.adapter.setSpeaking?.(speakOn);
    }

    // 3) 特效按 effectStartMs 调度
    for (const effectName of effectNames) {
      this.schedule(() => {
        if (this.disposed || token !== this.scriptToken) return;
        this.adapter.playEffect(effectName);
      }, effectStartMs);
    }

    // 4) 动作 / 待机回落
    if (event === 'idle') {
      const runIdle = (): void => {
        if (this.disposed || token !== this.scriptToken) return;
        if (this.activeScriptValue === script) this.activeScriptValue = null;
        this.adapter.resetToIdle();
      };
      if (actionStartMs <= 0) {
        runIdle();
      } else {
        this.schedule(runIdle, actionStartMs);
      }
      return;
    }

    if (isFallbackIdleScript(script, actionName)) {
      // 空回落只保留表情/特效/台词节拍，避免把模型自定义动作截断为待机
    } else {
      const playAction = (): void => {
        if (this.disposed || token !== this.scriptToken) return;
        this.adapter.playAction(actionName, {
          durationMs,
          emotion,
          effectKeys: [...effectNames],
        });
      };

      if (actionStartMs <= 0) {
        playAction();
      } else {
        this.schedule(playAction, actionStartMs);
      }
    }

    // 段落结束后释放 activeScript 标记（场景自身会在动作时长结束后回待机）
    const totalMs = Math.max(actionStartMs + durationMs + holdMs, effectStartMs);
    this.schedule(() => {
      if (this.disposed || token !== this.scriptToken) return;
      if (this.activeScriptValue === script) this.activeScriptValue = null;
    }, totalMs);
  }

  /**
   * 处理 pet:perform：直接委托场景播放一次指定动作 + 可选特效/情绪。
   * 用于用户点击回应、待机主动演出、聊天表演指令以及模型建议的表演，
   * 会取消尚未触发的旧脚本定时器，避免动作叠加。
   */
  handlePerform(payload: PetPerformPayload): void {
    if (this.disposed || !payload || typeof payload !== 'object') return;
    const at = this.nowFn();
    this.clearAllTimers();
    this.scriptToken += 1;
    this.activeScriptValue = null;
    this.touchInteraction(at);

    const emotion = isPetEmotionValue(payload.emotion) ? payload.emotion : undefined;
    if (emotion !== undefined) this.adapter.setEmotion(emotion);

    if (typeof payload.effect === 'string' && payload.effect.trim().length > 0) {
      const effectName = parseAssetName(payload.effect);
      if (effectName !== null) {
        const intensity =
          typeof payload.intensity === 'number' && Number.isFinite(payload.intensity)
            ? Math.min(1, Math.max(0, payload.intensity))
            : undefined;
        if (intensity !== undefined) {
          this.adapter.playEffect(effectName, { intensity });
        } else {
          this.adapter.playEffect(effectName);
        }
      }
    }

    const action = normalizePlayableActionName(payload.action);
    if (action === 'idle') {
      this.adapter.resetToIdle();
      return;
    }
    const opts: PetActionPlaybackOptions = {};
    if (typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs) && payload.durationMs > 0) {
      opts.durationMs = payload.durationMs;
    }
    if (emotion !== undefined) opts.emotion = emotion;
    this.adapter.playAction(action, opts);
  }

  /** 处理 pet:state-change：同步状态机、切换表情，并在无演出接管时播放默认动作 */
  handleStateChange(payload: PetStateChangePayload): void {
    if (this.disposed || !payload || !isPetStateValue(payload.state)) return;
    const state = payload.state;
    const at = this.nowFn();
    this.touchInteraction(at);
    this.syncStateMachine(state, at);

    const action =
      payload.action !== undefined
        ? normalizePlayableActionName(payload.action)
        : (DEFAULT_STATE_ACTION[state] ?? 'idle');
    const fallbackEmotion = DEFAULT_STATE_EMOTION[state];
    const emotion: PetEmotion | undefined = payload.emotion ?? fallbackEmotion;
    if (emotion !== undefined) this.adapter.setEmotion(emotion);

    // 延迟 0ms 播放默认动作：若同一轮同步流程紧随 pet:performance，
    // 新脚本会清掉该定时器，避免默认动作与演出动作重复/抢占。
    this.schedule(() => {
      if (this.disposed) return;
      const key = `state:${state}:${action}`;
      if (this.shouldDebounce(key, this.nowFn())) return;
      if (state === 'idle') {
        this.activeScriptValue = null;
        this.adapter.resetToIdle();
        return;
      }
      // 非 idle 阶段携带 idle 动作（无可用候选的空回落）不打断当前动作
      if (action === 'idle') return;
      const opts: PetActionPlaybackOptions = { durationMs: DEFAULT_STATE_ACTION_DURATION_MS };
      if (emotion !== undefined) opts.emotion = emotion;
      this.adapter.playAction(action, opts);
    }, 0);
  }

  /** 处理 pet:clicked：更新交互时间并播放点击反馈（blink，带防抖） */
  handleClicked(at?: number): void {
    if (this.disposed) return;
    const eventAt = typeof at === 'number' && Number.isFinite(at) ? at : this.nowFn();
    this.touchInteraction(eventAt);
    if (this.shouldDebounce('clicked:blink', eventAt)) return;
    this.adapter.playAction('blink', { durationMs: CLICK_BLINK_DURATION_MS });
  }

  /** 处理 pet:play-effect：解析特效键名并播放 */
  handlePlayEffect(payload: PetEffectPayload): void {
    if (this.disposed || !payload || typeof payload.effect !== 'string') return;
    const name = parseAssetName(payload.effect);
    if (name === null) return;
    this.touchInteraction(this.nowFn());
    if (typeof payload.intensity === 'number' && Number.isFinite(payload.intensity)) {
      this.adapter.playEffect(name, { intensity: payload.intensity });
    } else {
      this.adapter.playEffect(name);
    }
  }

  /** 处理 pet:speaking：切换说话状态 */
  handleSpeaking(payload: PetSpeakingPayload): void {
    if (this.disposed || !payload) return;
    const speaking = payload.speaking === true;
    this.speaking = speaking;
    this.touchInteraction(this.nowFn());
    this.adapter.setSpeaking?.(speaking);
  }

  /** 处理 pet:ready：标记场景就绪并重置闲置计时 */
  handleReady(_payload: PetReadyPayload): void {
    if (this.disposed) return;
    this.ready = true;
    this.touchInteraction(this.nowFn());
  }

  /** 启用/禁用交互（透传给场景适配器） */
  setInteractionEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.adapter.setInteractionEnabled?.(Boolean(enabled));
  }

  /** 释放全部定时器并取消事件订阅；可重复调用 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scriptToken += 1;
    this.clearAllTimers();
    for (const unsubscribe of this.unsubscribers) {
      try {
        unsubscribe();
      } catch {
        // 忽略取消订阅异常，保证销毁流程完整
      }
    }
    this.unsubscribers.length = 0;
    this.lastActionAt.clear();
    this.activeScriptValue = null;
    this.lowFrequencyActive = false;
  }

  private subscribe(): void {
    const bus = this.bus;
    if (!bus) return;
    this.unsubscribers.push(
      bus.on('pet:performance', (payload) => this.handlePerformancePayload(payload)),
      bus.on('pet:perform', (payload) => this.handlePerform(payload)),
      bus.on('pet:state-change', (payload) => this.handleStateChange(payload)),
      bus.on('pet:play-effect', (payload) => this.handlePlayEffect(payload)),
      bus.on('pet:speaking', (payload) => this.handleSpeaking(payload)),
      bus.on('pet:ready', (payload) => this.handleReady(payload)),
      bus.on('pet:clicked', (payload) => this.handleClicked(payload?.at)),
      bus.on('pet:drag-start', (payload) => {
        if (!this.disposed) this.touchInteraction(payload?.at);
      }),
      bus.on('pet:drag-end', (payload) => {
        if (!this.disposed) this.touchInteraction(payload?.at);
      }),
    );
  }

  private handlePerformancePayload(payload: PetPerformancePayload): void {
    if (this.disposed || !payload || !payload.script) return;
    const scriptPayload: { source?: string; speak?: boolean } = {};
    if (payload.source !== undefined) scriptPayload.source = payload.source;
    if (payload.speak !== undefined) scriptPayload.speak = payload.speak;
    this.handleScript(payload.script, scriptPayload);
  }

  private syncStateMachine(state: PetState, at: number): void {
    try {
      this.stateMachine.request(state, { at, force: true });
    } catch {
      // 状态机防御：异常不影响演出调度
    }
  }

  private shouldDebounce(key: string, at: number): boolean {
    const previous = this.lastActionAt.get(key);
    if (previous !== undefined && at >= previous && at - previous < this.debounceMs) {
      return true;
    }
    this.lastActionAt.set(key, at);
    return false;
  }

  /** 调度一次性定时器；返回内部 id，可在回调内触发其它定时器 */
  private schedule(fn: () => void, delayMs: number): number {
    const id = ++this.nextTimerId;
    const delay = normalizeDelayMs(delayMs);
    let handle: unknown;
    // 先占位，兼容“延迟 0 时同步执行回调”的注入调度器
    this.timers.set(id, undefined);
    try {
      handle = this.setTimerFn(() => {
        if (!this.timers.has(id)) return;
        this.timers.delete(id);
        if (this.disposed) return;
        fn();
      }, delay);
    } catch {
      this.timers.delete(id);
      return id;
    }
    if (this.timers.has(id)) {
      this.timers.set(id, handle);
    } else {
      // 回调已同步执行完毕：清理可能残留的句柄
      try {
        this.clearTimerFn(handle);
      } catch {
        // 忽略
      }
    }
    return id;
  }

  private cancelTimer(id: number): void {
    if (!this.timers.has(id)) return;
    const handle = this.timers.get(id);
    this.timers.delete(id);
    try {
      this.clearTimerFn(handle);
    } catch {
      // 忽略
    }
  }

  private clearAllTimers(): void {
    const entries = Array.from(this.timers.entries());
    this.timers.clear();
    this.idleTimerId = null;
    for (const [, handle] of entries) {
      try {
        this.clearTimerFn(handle);
      } catch {
        // 忽略
      }
    }
  }

  /**
   * 记录一次交互：更新最近交互时间、关闭闲置降频并重新计时。
   */
  private touchInteraction(at?: number): void {
    if (this.disposed) return;
    const timestamp = typeof at === 'number' && Number.isFinite(at) ? at : this.nowFn();
    this.lastInteractionAt = timestamp;
    if (this.lowFrequencyActive) {
      this.lowFrequencyActive = false;
      this.adapter.setIdleLowFrequency?.(false);
    }
    this.scheduleIdleLowFrequency();
  }

  private scheduleIdleLowFrequency(): void {
    if (this.disposed) return;
    if (typeof this.adapter.setIdleLowFrequency !== 'function') return;
    if (this.idleTimerId !== null) {
      this.cancelTimer(this.idleTimerId);
      this.idleTimerId = null;
    }
    const threshold = this.idleLowFrequencyMs;
    this.idleTimerId = this.schedule(() => {
      this.idleTimerId = null;
      this.handleIdleThreshold();
    }, threshold);
  }

  private handleIdleThreshold(): void {
    if (this.disposed) return;
    const threshold = this.idleLowFrequencyMs;
    const elapsed = this.nowFn() - this.lastInteractionAt;
    if (elapsed >= threshold) {
      this.setLowFrequency(true);
      return;
    }
    // 时间源未推进到阈值：按剩余时间补排一次
    const remaining = Math.max(0, threshold - Math.max(0, elapsed));
    this.idleTimerId = this.schedule(() => {
      this.idleTimerId = null;
      this.handleIdleThreshold();
    }, remaining);
  }

  private setLowFrequency(enabled: boolean): void {
    if (this.lowFrequencyActive === enabled) return;
    this.lowFrequencyActive = enabled;
    this.adapter.setIdleLowFrequency?.(enabled);
  }
}
