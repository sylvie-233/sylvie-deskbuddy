import type {
  BondState,
  LineTemplate,
  MoodEvent,
  MoodLabel,
  MoodState,
  PerformanceEvent,
  PerformanceTuning,
  PerformanceTuningOverride,
  PetEmotion,
  PetState,
  PetStateHint,
  PhaseSignal,
  PetBusEventMap,
} from '@deskbuddy/types';
import {
  AssetFallback,
  BondModel,
  LineBank,
  MoodModel,
  PerformanceDirector,
  PerformancePool,
  PET_ACTIONS,
  createId,
  createInitialBond,
  isFiniteNumber,
  loadPerformanceConfig,
  mergePerformanceTuning,
  performanceEventForState,
  petBus,
  resolveAvailableActionSet,
} from '@deskbuddy/core';
import type {
  BondUpdate,
  DirectedPerformanceScript,
  DirectorDecision,
  EventMapShape,
  MoodApplyOptions,
  PerformanceHistoryRecord,
  TypedEventBus,
} from '@deskbuddy/core';

/** 满足 TypedEventBus 泛型约束的 petBus 类型别名（PetBusEventMap 为 interface，缺少索引签名） */
export type PetBus = TypedEventBus<EventMapShape<PetBusEventMap>>;

export type RuntimeSource = 'agent' | 'user' | 'system';

/** tuning 覆盖输入：既支持 core 的 override 结构（可只写 mood/bond 的部分字段），也支持 Partial<PerformanceTuning> */
export type RuntimeTuningInput = PerformanceTuningOverride | Partial<PerformanceTuning>;

/** 演出运行时构造参数 */
export interface PerformanceRuntimeOptions {
  /** 自定义候选池；缺省时使用内置默认候选池（可被 tuning 合并） */
  pool?: PerformancePool;
  /** 自定义台词模板；缺省使用内置默认模板 */
  templates?: LineTemplate[];
  /** 用户/编辑器调优覆盖（叠加在默认值之上） */
  tuning?: RuntimeTuningInput;
  /** 初始关系状态；缺省使用陌生关系（0 分） */
  bond?: BondState | null;
  /** 可用资源键集合；给出时严格使用该集合 */
  availableAssets?: Iterable<string>;
  /** 可用动作集合（内置动作或模型 Motion 动作）；缺省为内置 26 动作，同时用于占位动作键生成 */
  availableActions?: Iterable<string>;
  /** 事件总线；缺省使用全局 petBus，传 null 可关闭（便于测试） */
  bus?: PetBus | null;
  now?: () => number;
  random?: () => number;
  onBondChange?: (bond: BondState, promoted: boolean) => void;
  onMoodChange?: (mood: MoodState, previous?: MoodState) => void;
  /** 未显式给出 availableAssets 时，是否启用内置占位资源键（默认 true） */
  placeholderAssets?: boolean;
}

/** 单次阶段应用的可选覆盖 */
export interface RuntimeApplyOptions {
  now?: number;
  source?: RuntimeSource;
  speak?: boolean;
  /** 覆盖本次失败档位（用于测试/外部指定连续失败次数） */
  failureCount?: number;
  longRunning?: boolean;
}

/** applyPhase 返回值 */
export interface RuntimeApplyResult {
  phase: PhaseSignal;
  event: PerformanceEvent;
  script?: DirectedPerformanceScript;
  decision: DirectorDecision;
  mood: MoodState;
  moodChanged: boolean;
  bond: BondState;
  bondUpdate?: BondUpdate;
  queued?: PerformanceEvent;
}

/** complete 返回值（RuntimeApplyResult 风格） */
export interface RuntimeCompleteResult {
  decision: DirectorDecision;
  script?: DirectedPerformanceScript;
  event?: PerformanceEvent;
  state?: PetState;
  mood: MoodState;
  bond: BondState;
}

/** tick 返回值 */
export interface RuntimeTickResult {
  decision: DirectorDecision;
  progressDue: boolean;
  script?: DirectedPerformanceScript;
  emitted: boolean;
  event?: PerformanceEvent;
  state?: PetState;
}

/** updateConfig 支持的配置补丁 */
export interface RuntimeConfigPatch {
  pool?: PerformancePool;
  templates?: LineTemplate[];
  tuning?: RuntimeTuningInput;
  availableAssets?: Iterable<string>;
  /** 可用动作集合；传 null 重置为内置 26 动作 */
  availableActions?: Iterable<string> | null;
}

/** createRuntimeFromFiles 的输入：编辑器导出的原始 JSON（未校验） */
export interface RuntimeConfigFiles {
  pool?: unknown;
  templates?: unknown;
  tuning?: unknown;
}

/** 占位资源键生成参数 */
export interface PlaceholderAssetKeyOptions {
  moods?: readonly MoodLabel[];
  actions?: readonly string[];
  emotions?: readonly PetEmotion[];
  effects?: readonly string[];
  /** 额外原样加入的资源键（会被裁剪、去重） */
  extra?: readonly string[];
}

/** 解析后的资源键：kind[:mood]:name */
export interface ParsedAssetKey {
  kind: string;
  mood?: string;
  name: string;
}

/** 长任务进度气泡文案 */
export const PROGRESS_BUBBLE_TEXT = '还在处理中，稍等我一下下～';

const MOOD_LABEL_LIST: readonly MoodLabel[] = [
  'neutral',
  'calm',
  'happy',
  'excited',
  'confused',
  'surprised',
  'shy',
  'annoyed',
  'sad',
];

// 占位动作键与核心枚举保持一致（新增动作只需更新 @deskbuddy/core 的 PET_ACTIONS）
const PET_ACTION_LIST: readonly string[] = PET_ACTIONS;

const PET_EMOTION_LIST: readonly PetEmotion[] = [
  'neutral',
  'calm',
  'happy',
  'excited',
  'thinking',
  'focused',
  'confused',
  'surprised',
  'shy',
  'annoyed',
  'sad',
];

/** 占位特效默认名（包含默认候选池使用的 hearts / exclaim 别名） */
const DEFAULT_PLACEHOLDER_EFFECTS: readonly string[] = [
  'sparkle',
  'stars',
  'heart',
  'hearts',
  'confetti',
  'question',
  'exclamation',
  'exclaim',
  'sweat',
  'music',
  'dots',
];

function isUsablePool(value: unknown): value is PerformancePool {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<PerformancePool>;
  return (
    typeof candidate.select === 'function' &&
    typeof candidate.getCandidates === 'function' &&
    Array.isArray(candidate.history)
  );
}

function cleanStringList(values: readonly string[] | undefined, fallback: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  const source: readonly string[] = values !== undefined ? values : fallback;
  for (const item of source) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/**
 * 生成占位资源键：
 * - 对 action / emotion / effect 的每个名字生成 `kind:name`、`kind:neutral:name` 与 `kind:<mood>:name`；
 * - 始终补全 `action:idle`、`emotion:idle`、`emotion:neutral`、`effect:idle` 等基础键，
 *   保证 core 的默认回退链 `{kind}:{mood}:{name}` → `{kind}:neutral:{name}` → `{kind}:idle` 可解析；
 * - 输出顺序稳定且去重，便于测试与调试。
 */
export function createPlaceholderAssetKeys(options: PlaceholderAssetKeyOptions = {}): string[] {
  const safeOptions: PlaceholderAssetKeyOptions = options && typeof options === 'object' ? options : {};
  const moods = cleanStringList(safeOptions.moods, MOOD_LABEL_LIST);
  const actions = cleanStringList(safeOptions.actions, PET_ACTION_LIST);
  const emotions = cleanStringList(safeOptions.emotions, PET_EMOTION_LIST);
  const effects = cleanStringList(safeOptions.effects, DEFAULT_PLACEHOLDER_EFFECTS);

  // neutral 回退键始终生成；moods 中的其它心情也生成对应键
  const moodKeys = cleanStringList(['neutral', ...moods], ['neutral']);
  const seen = new Set<string>();
  const keys: string[] = [];
  const push = (key: string): void => {
    if (key.length === 0 || seen.has(key)) return;
    seen.add(key);
    keys.push(key);
  };

  const addKind = (kind: string, names: string[], idleFallback: boolean): void => {
    for (const name of names) {
      push(`${kind}:${name}`);
      push(`${kind}:neutral:${name}`);
      for (const mood of moodKeys) {
        push(`${kind}:${mood}:${name}`);
      }
    }
    if (idleFallback) {
      push(`${kind}:idle`);
      push(`${kind}:neutral:idle`);
    }
  };

  addKind('action', actions, true);
  addKind('emotion', emotions, true);
  addKind('effect', effects, true);
  // emotion:neutral 是 core 回退链 emotion:idle 之外常用的基础键
  push('emotion:neutral');

  const extra = cleanStringList(safeOptions.extra, []);
  for (const key of extra) push(key);

  return keys;
}

/** 内置占位资源键（动作/表情/特效 × 心情），保证默认候选全部可用 */
export const PLACEHOLDER_ASSET_KEYS: string[] = createPlaceholderAssetKeys();

/**
 * 解析资源键：`kind[:mood]:name`。
 * - 两段：`action:idle` → { kind: 'action', name: 'idle' }
 * - 三段及以上：`action:happy:wave` → { kind: 'action', mood: 'happy', name: 'wave' }
 * - 非法输入（空串、缺 kind/name）返回 null。
 */
export function parseAssetKey(key: string): ParsedAssetKey | null {
  if (typeof key !== 'string') return null;
  const trimmed = key.trim();
  if (trimmed.length === 0) return null;
  const parts = trimmed.split(':').map((part) => part.trim());
  if (parts.length < 2) return null;
  const kind = parts[0] ?? '';
  if (kind.length === 0) return null;

  if (parts.length === 2) {
    const name = parts[1] ?? '';
    if (name.length === 0) return null;
    return { kind, name };
  }

  const mood = parts[1] ?? '';
  const name = parts.slice(2).join(':').trim();
  if (name.length === 0) return null;
  if (mood.length === 0) return { kind, name };
  return { kind, mood, name };
}

/** 演出事件 → 外在阶段的反向映射（用于 complete / tick 推送状态） */
const EVENT_TO_STATE: Record<PerformanceEvent, PetState> = {
  receive: 'listening',
  thinking: 'thinking',
  search: 'searching',
  success: 'success',
  error: 'error',
  waiting: 'waiting_confirm',
  idle: 'idle',
  speaking: 'speaking',
};

/** 纯函数：演出事件反查外在阶段 */
export function petStateForPerformanceEvent(event: PerformanceEvent): PetState {
  return EVENT_TO_STATE[event] ?? 'idle';
}

function cloneBondState(bond: BondState): BondState {
  return { ...bond };
}

function sameMoodDisplay(a: MoodState, b: MoodState): boolean {
  return a.label === b.label && a.intensity === b.intensity;
}

/**
 * 阶段信号 → 心情事件。
 * 失败（error）优先按连续失败档位处理；其余按外在阶段映射。
 */
function moodEventForPhase(signal: PhaseSignal, event: PerformanceEvent): MoodEvent | null {
  if (signal.state === 'error' || event === 'error') return 'failure';
  if (signal.state === 'success' || event === 'success') return 'success';
  if (signal.state === 'waiting_confirm' || event === 'waiting') return 'confirm';
  if (signal.state === 'idle' || event === 'idle') return 'idle';
  switch (signal.state) {
    case 'listening':
    case 'thinking':
    case 'searching':
    case 'speaking':
      return 'chat';
    default:
      return null;
  }
}

function stripCooldownTuning(tuning: PerformanceTuning): Partial<PerformanceTuning> {
  return {
    mood: { ...tuning.mood },
    bond: { ...tuning.bond, thresholds: { ...tuning.bond.thresholds } },
    maxSegmentDurationMs: tuning.maxSegmentDurationMs,
    progressIntervalMs: tuning.progressIntervalMs,
    idleLowFrequencyAfterMs: tuning.idleLowFrequencyAfterMs,
    failureEscalation: [...tuning.failureEscalation] as [MoodLabel, MoodLabel, MoodLabel],
    defaultBeats: tuning.defaultBeats,
    assetFallbackChain: [...tuning.assetFallbackChain],
    fallbackLine: tuning.fallbackLine,
    bubbleDurationMs: tuning.bubbleDurationMs,
  };
}

function resolveAvailableAssets(
  options: PerformanceRuntimeOptions,
  availableActions: ReadonlySet<string>,
): Set<string> {
  if (options.availableAssets !== undefined && options.availableAssets !== null) {
    return new Set<string>(options.availableAssets);
  }
  if (options.placeholderAssets !== false) {
    return new Set<string>(createPlaceholderAssetKeys({ actions: [...availableActions] }));
  }
  return new Set<string>();
}

function cloneTemplates(templates: readonly LineTemplate[]): LineTemplate[] {
  return templates.map((template) => {
    const copy: LineTemplate = { ...template };
    if (Array.isArray(template.tags)) copy.tags = [...template.tags];
    return copy;
  });
}

function buildHint(phase: PhaseSignal): PetStateHint {
  const hint: PetStateHint = { state: phase.state };
  if (phase.emotion !== undefined) hint.emotion = phase.emotion;
  if (phase.action !== undefined) hint.action = phase.action;
  if (phase.intensity !== undefined) hint.intensity = phase.intensity;
  return hint;
}

/**
 * 角色演出运行时（纯逻辑，不依赖 Phaser）：
 * - 组合 MoodModel / BondModel / PerformancePool / LineBank / AssetFallback / PerformanceDirector；
 * - applyPhase 应用阶段信号：更新心情、编排演出、通过 petBus 上报状态/演出/心情/关系事件；
 * - complete / tick 驱动导演收尾、超时回落与长任务进度气泡；
 * - 所有时间与随机源均可注入，行为确定、可单测。
 */
export class PerformanceRuntime {
  private readonly nowFn: () => number;
  private readonly randomFn: () => number;
  private readonly bus: PetBus | null;
  private readonly onBondChange?: (bond: BondState, promoted: boolean) => void;
  private readonly onMoodChange?: (mood: MoodState, previous?: MoodState) => void;

  private tuningValue: PerformanceTuning;
  private moodModel: MoodModel;
  private readonly bondModel: BondModel;
  private readonly initialBond: BondState;
  private poolInstance: PerformancePool;
  private lineBankInstance: LineBank;
  private availableAssets: Set<string>;
  private availableActionNames: Set<string>;
  private explicitAvailableAssets: boolean;
  private fallbackInstance: AssetFallback;
  private templates: LineTemplate[];
  private readonly directorInstance: PerformanceDirector;
  private consecutiveFailures = 0;

  constructor(options: PerformanceRuntimeOptions = {}) {
    const safeOptions: PerformanceRuntimeOptions = options && typeof options === 'object' ? options : {};
    this.nowFn = typeof safeOptions.now === 'function' ? safeOptions.now : () => Date.now();
    this.randomFn = typeof safeOptions.random === 'function' ? safeOptions.random : () => Math.random();
    this.bus = safeOptions.bus === undefined ? petBus : safeOptions.bus;
    this.onBondChange = safeOptions.onBondChange;
    this.onMoodChange = safeOptions.onMoodChange;

    const loaded = loadPerformanceConfig({});
    this.tuningValue = mergePerformanceTuning(loaded.tuning, safeOptions.tuning);

    this.templates = safeOptions.templates !== undefined ? cloneTemplates(safeOptions.templates) : loaded.templates;
    this.lineBankInstance = new LineBank(this.templates, { random: this.randomFn });

    if (isUsablePool(safeOptions.pool)) {
      this.poolInstance = safeOptions.pool;
    } else {
      this.poolInstance = new PerformancePool([...loaded.pool.candidates], {
        cooldownWindow: this.tuningValue.candidateCooldownWindow,
        cooldownWeightFactor: this.tuningValue.cooldownWeightFactor,
        random: this.randomFn,
        now: this.nowFn,
        history: [],
      });
    }

    this.moodModel = new MoodModel({
      tuning: this.tuningValue.mood,
      failureEscalation: this.tuningValue.failureEscalation,
      now: this.nowFn,
    });

    const startAt = this.safeNow();
    this.initialBond = cloneBondState(safeOptions.bond ?? createInitialBond(startAt));
    this.bondModel = new BondModel(cloneBondState(this.initialBond), {
      tuning: this.tuningValue.bond,
      now: this.nowFn,
    });

    this.availableActionNames = resolveAvailableActionSet(safeOptions.availableActions);
    this.explicitAvailableAssets =
      safeOptions.availableAssets !== undefined && safeOptions.availableAssets !== null;
    this.availableAssets = resolveAvailableAssets(safeOptions, this.availableActionNames);
    this.fallbackInstance = AssetFallback.forKeys(this.availableAssets, {
      chain: this.tuningValue.assetFallbackChain,
    });

    this.directorInstance = new PerformanceDirector({
      pool: this.poolInstance,
      lineBank: this.lineBankInstance,
      fallback: this.fallbackInstance,
      tuning: stripCooldownTuning(this.tuningValue),
      now: this.nowFn,
      random: this.randomFn,
      availableActions: this.availableActionNames,
    });
  }

  get mood(): MoodState {
    return this.moodModel.state;
  }

  get bond(): BondState {
    return cloneBondState(this.bondModel.state);
  }

  get currentScript(): DirectedPerformanceScript | null {
    return this.directorInstance.current;
  }

  get isBusy(): boolean {
    return this.directorInstance.isBusy;
  }

  get failureCount(): number {
    return this.consecutiveFailures;
  }

  /** 当前生效的调优参数（只读副本） */
  get tuning(): PerformanceTuning {
    return mergePerformanceTuning(this.tuningValue);
  }

  get director(): PerformanceDirector {
    return this.directorInstance;
  }

  get pool(): PerformancePool {
    return this.poolInstance;
  }

  get lineBank(): LineBank {
    return this.lineBankInstance;
  }

  /**
   * 应用一次阶段信号：
   * 1. 计数连续失败并映射心情事件，更新 MoodModel；
   * 2. 通过 PerformanceDirector 决策演出（队列/抢占/回退）；
   * 3. 成功演出时累计关系熟悉度，并广播 petBus 事件。
   */
  applyPhase(signal: PhaseSignal, options: RuntimeApplyOptions = {}): RuntimeApplyResult {
    const phase: PhaseSignal = signal && typeof signal === 'object' ? signal : { state: 'idle' };
    const opts: RuntimeApplyOptions = options && typeof options === 'object' ? options : {};
    const at = this.safeNow(opts.now);
    const source = opts.source ?? 'agent';
    const event: PerformanceEvent = phase.event ?? performanceEventForState(phase.state);

    const isFailure = event === 'error' || phase.state === 'error';
    if (isFailure) this.consecutiveFailures += 1;
    const effectiveFailureCount = opts.failureCount ?? this.consecutiveFailures;

    // ── 1. 心情更新 ────────────────────────────────────────────
    const previousMood = this.moodModel.state;
    const moodEvent = moodEventForPhase(phase, event);
    let moodChanged = false;
    if (moodEvent !== null) {
      const applyOpts: MoodApplyOptions = { now: at };
      if (moodEvent === 'failure') applyOpts.failureCount = effectiveFailureCount;
      if (isFiniteNumber(phase.intensity)) applyOpts.strength = phase.intensity;
      const nextMood = this.moodModel.applyEvent(moodEvent, applyOpts);
      moodChanged = !sameMoodDisplay(previousMood, nextMood);
      if (moodChanged) {
        this.bus?.emit('pet:mood-change', { mood: nextMood, previous: previousMood });
        this.onMoodChange?.(nextMood, previousMood);
      }
    }

    // 成功阶段结束时清零连续失败计数
    if (phase.state === 'success' || event === 'success') {
      this.consecutiveFailures = 0;
    }

    // ── 2. 演出请求 ────────────────────────────────────────────
    const mood = this.moodModel.state;
    const bond = this.bondModel.state;
    const force = phase.force ?? (event === 'error' || event === 'waiting');
    const interruptible = event === 'waiting' ? false : undefined;
    const longRunning =
      phase.longRunning ?? opts.longRunning ?? (phase.state === 'thinking' || phase.state === 'searching');

    const vars = phase.vars && typeof phase.vars === 'object' ? { ...phase.vars } : undefined;
    const hint = buildHint(phase);

    const decision = this.directorInstance.request(
      {
        event,
        mood,
        bond,
        ...(vars !== undefined ? { vars } : {}),
        force,
        ...(interruptible !== undefined ? { interruptible } : {}),
        hint,
        longRunning,
      },
      at,
    );

    let script: DirectedPerformanceScript | undefined;
    let bondUpdate: BondUpdate | undefined;

    if (decision.accepted && decision.script) {
      script = decision.script;

      this.bus?.emit('pet:state-change', {
        state: phase.state,
        emotion: script.emotion,
        action: script.action,
        intensity: this.moodModel.state.intensity,
        source,
      });
      this.bus?.emit('pet:performance', { script, source, speak: opts.speak ?? true });

      // 仅成功演出累计正向互动，避免 idle/error/waiting 刷分
      if (script.event === 'success') {
        const update = this.bondModel.recordInteraction({ positive: true, now: at });
        bondUpdate = update;
        this.emitBondUpdate(update);
      }
    }

    const result: RuntimeApplyResult = {
      phase,
      event,
      decision,
      mood: this.moodModel.state,
      moodChanged,
      bond: this.bondModel.state,
    };
    if (script !== undefined) result.script = script;
    if (bondUpdate !== undefined) result.bondUpdate = bondUpdate;
    if (decision.queued !== undefined) result.queued = decision.queued;
    return result;
  }

  /** 结束当前演出：优先应用排队请求，否则回落 idle 脚本并广播 */
  complete(now?: number): RuntimeCompleteResult {
    const at = this.safeNow(now);
    const decision = this.directorInstance.complete(at);
    const script = decision.script;
    const result: RuntimeCompleteResult = {
      decision,
      mood: this.moodModel.state,
      bond: this.bondModel.state,
    };
    if (script) {
      const state = petStateForPerformanceEvent(script.event);
      this.emitCompletion(script, state);
      result.script = script;
      result.event = script.event;
      result.state = state;
    }
    return result;
  }

  /**
   * 驱动超时回落与长任务进度提示：
   * - 进度到期：广播 pet:bubble（process 气泡）；
   * - 超时或排队请求被应用：广播演出与状态事件。
   */
  tick(now?: number): RuntimeTickResult {
    const at = this.safeNow(now);
    const decision = this.directorInstance.tick(at);
    const progressDue = decision.progressDue === true;

    if (progressDue) {
      this.bus?.emit('pet:bubble', {
        id: createId('bubble'),
        text: PROGRESS_BUBBLE_TEXT,
        kind: 'process',
        at,
        durationMs: this.tuningValue.bubbleDurationMs,
      });
    }

    const result: RuntimeTickResult = { decision, progressDue, emitted: false };
    const script = decision.script;
    if (script) {
      const state = petStateForPerformanceEvent(script.event);
      this.emitCompletion(script, state);
      result.script = script;
      result.event = script.event;
      result.state = state;
      result.emitted = true;
    }
    return result;
  }

  /** 标记当前演出是否为长任务（影响 tick 的进度气泡） */
  setLongRunning(value: boolean, now?: number): void {
    this.directorInstance.setLongRunning(value === true, this.safeNow(now));
  }

  /** 记录一次正向互动：累加熟悉度、广播关系事件并返回更新结果 */
  recordPositiveInteraction(now?: number): BondUpdate {
    const at = this.safeNow(now);
    const update = this.bondModel.recordInteraction({ positive: true, now: at });
    this.emitBondUpdate(update);
    return update;
  }

  /** 开关恋爱向附加表达（不参与评分），变化时广播关系事件 */
  setRomanceEnabled(enabled: boolean): BondState {
    const previous = this.bondModel.state;
    const next = this.bondModel.setRomanceEnabled(Boolean(enabled));
    if (previous.romanceEnabled !== next.romanceEnabled) {
      this.bus?.emit('pet:bond-change', {
        bond: next,
        previousLevel: previous.level,
        promoted: false,
      });
      this.onBondChange?.(next, false);
    }
    return next;
  }

  /**
   * 运行时更新配置：
   * - 合并 tuning 并同步到 MoodModel / BondModel；
   * - 重建 LineBank / PerformancePool / AssetFallback（保留候选池历史）；
   * - 通知 PerformanceDirector 替换组件。
   */
  updateConfig(patch: RuntimeConfigPatch): void {
    if (!patch || typeof patch !== 'object') return;

    const previousEscalation = this.moodModel.failureEscalation;
    const previousMoodTuning = this.moodModel.tuningState;
    const tuningChanged = patch.tuning !== undefined;
    if (tuningChanged && patch.tuning) {
      this.tuningValue = mergePerformanceTuning(this.tuningValue, patch.tuning);
    }

    // 心情模型：tuning 变更同步；失败档位变化时重建并尽量保持当前状态
    if (tuningChanged) {
      const nextEscalation = this.tuningValue.failureEscalation;
      const escalationChanged = previousEscalation.some((label, index) => label !== nextEscalation[index]);
      const moodTuningChanged =
        previousMoodTuning.step !== this.tuningValue.mood.step ||
        previousMoodTuning.inertia !== this.tuningValue.mood.inertia ||
        previousMoodTuning.decayPerMinute !== this.tuningValue.mood.decayPerMinute ||
        previousMoodTuning.baselineIntensity !== this.tuningValue.mood.baselineIntensity;
      if (escalationChanged) {
        const snapshot = this.moodModel.state;
        const replacement = new MoodModel({
          tuning: this.tuningValue.mood,
          baseline: snapshot.baseline,
          baselineIntensity: this.tuningValue.mood.baselineIntensity,
          failureEscalation: nextEscalation,
          now: this.nowFn,
        });
        replacement.reset(snapshot);
        this.moodModel = replacement;
      } else if (moodTuningChanged) {
        this.moodModel.setTuning(this.tuningValue.mood);
      }
      this.bondModel.updateTuning(this.tuningValue.bond);
    }

    // 台词池
    let lineBankChanged = false;
    if (patch.templates !== undefined) {
      this.templates = cloneTemplates(patch.templates);
      this.lineBankInstance = new LineBank(this.templates, { random: this.randomFn });
      lineBankChanged = true;
    }

    // 候选池：tuning 变更也需要按新的冷却参数重建，历史保留
    let poolChanged = false;
    if (patch.pool !== undefined || tuningChanged) {
      const incomingPool = isUsablePool(patch.pool) ? patch.pool : null;
      const sourcePool = incomingPool ?? this.poolInstance;
      const candidates = [...sourcePool.getCandidates()];
      const incomingHistory = incomingPool ? [...incomingPool.history] : [];
      const history: PerformanceHistoryRecord[] =
        incomingHistory.length > 0 ? incomingHistory : [...this.poolInstance.history];
      this.poolInstance = new PerformancePool(candidates, {
        cooldownWindow: this.tuningValue.candidateCooldownWindow,
        cooldownWeightFactor: this.tuningValue.cooldownWeightFactor,
        random: this.randomFn,
        now: this.nowFn,
        history,
      });
      poolChanged = true;
    }

    // 可用动作集合（模型切换时更新）
    let actionsChanged = false;
    if ('availableActions' in patch) {
      this.availableActionNames = resolveAvailableActionSet(patch.availableActions);
      actionsChanged = true;
    }

    // 素材回退解析器
    let fallbackChanged = false;
    if (patch.availableAssets !== undefined && patch.availableAssets !== null) {
      this.availableAssets = new Set<string>(patch.availableAssets);
      this.explicitAvailableAssets = true;
      fallbackChanged = true;
    }
    if (actionsChanged && !this.explicitAvailableAssets) {
      this.availableAssets = new Set<string>(
        createPlaceholderAssetKeys({ actions: [...this.availableActionNames] }),
      );
      fallbackChanged = true;
    }
    if (fallbackChanged || tuningChanged) {
      this.fallbackInstance = AssetFallback.forKeys(this.availableAssets, {
        chain: this.tuningValue.assetFallbackChain,
      });
      fallbackChanged = true;
    }

    if (poolChanged || lineBankChanged || fallbackChanged || tuningChanged || actionsChanged) {
      this.directorInstance.updateConfig({
        ...(poolChanged ? { pool: this.poolInstance } : {}),
        ...(lineBankChanged ? { lineBank: this.lineBankInstance } : {}),
        ...(fallbackChanged ? { fallback: this.fallbackInstance } : {}),
        ...(tuningChanged ? { tuning: stripCooldownTuning(this.tuningValue) } : {}),
        ...(actionsChanged ? { availableActions: this.availableActionNames } : {}),
      });
    }
  }

  /** 重置运行时：心情/关系/失败计数/导演/候选池与台词历史全部回到初始 */
  reset(): void {
    const previousMood = this.moodModel.state;
    const previousBond = this.bondModel.state;

    this.consecutiveFailures = 0;
    const nextMood = this.moodModel.reset();
    const nextBond = this.bondModel.reset(cloneBondState(this.initialBond));
    this.directorInstance.cancel();

    this.poolInstance = new PerformancePool([...this.poolInstance.getCandidates()], {
      cooldownWindow: this.tuningValue.candidateCooldownWindow,
      cooldownWeightFactor: this.tuningValue.cooldownWeightFactor,
      random: this.randomFn,
      now: this.nowFn,
      history: [],
    });
    this.lineBankInstance = new LineBank(this.templates, { random: this.randomFn });
    this.directorInstance.updateConfig({ pool: this.poolInstance, lineBank: this.lineBankInstance });

    if (!sameMoodDisplay(previousMood, nextMood)) {
      this.bus?.emit('pet:mood-change', { mood: nextMood, previous: previousMood });
      this.onMoodChange?.(nextMood, previousMood);
    }
    if (JSON.stringify(previousBond) !== JSON.stringify(nextBond)) {
      this.bus?.emit('pet:bond-change', {
        bond: nextBond,
        previousLevel: previousBond.level,
        promoted: false,
      });
      this.onBondChange?.(nextBond, false);
    }
  }

  /** 从编辑器导出的原始配置加载并校验合并，构造运行时（任何非法项回退默认值） */
  static createRuntimeFromFiles(
    files: RuntimeConfigFiles = {},
    options: PerformanceRuntimeOptions = {},
  ): PerformanceRuntime {
    const safeFiles: RuntimeConfigFiles = files && typeof files === 'object' ? files : {};
    const safeOptions: PerformanceRuntimeOptions = options && typeof options === 'object' ? options : {};
    const loaded = loadPerformanceConfig({
      ...(safeFiles.pool !== undefined ? { pool: safeFiles.pool } : {}),
      ...(safeFiles.templates !== undefined ? { templates: safeFiles.templates } : {}),
      ...(safeFiles.tuning !== undefined ? { tuning: safeFiles.tuning } : {}),
    });
    const nowFn = typeof safeOptions.now === 'function' ? safeOptions.now : () => Date.now();
    const randomFn = typeof safeOptions.random === 'function' ? safeOptions.random : () => Math.random();
    const tuning = mergePerformanceTuning(loaded.tuning, safeOptions.tuning);
    const pool =
      safeOptions.pool !== undefined
        ? safeOptions.pool
        : new PerformancePool(loaded.pool.candidates, {
            cooldownWindow: tuning.candidateCooldownWindow,
            cooldownWeightFactor: tuning.cooldownWeightFactor,
            random: randomFn,
            now: nowFn,
          });
    return new PerformanceRuntime({
      ...safeOptions,
      pool,
      templates: safeOptions.templates !== undefined ? safeOptions.templates : loaded.templates,
      tuning,
    });
  }

  private emitCompletion(script: DirectedPerformanceScript, state: PetState): void {
    this.bus?.emit('pet:performance', { script, source: 'system', speak: true });
    this.bus?.emit('pet:state-change', {
      state,
      emotion: script.emotion,
      action: script.action,
      intensity: this.moodModel.state.intensity,
      source: 'system',
    });
  }

  private emitBondUpdate(update: BondUpdate): void {
    this.bus?.emit('pet:bond-change', {
      bond: update.state,
      previousLevel: update.previousLevel,
      promoted: update.promoted,
    });
    this.onBondChange?.(update.state, update.promoted);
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
