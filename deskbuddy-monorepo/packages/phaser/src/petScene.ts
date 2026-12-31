import Phaser from 'phaser';
import type {
  AtlasAnimation,
  AtlasDocument,
  CharacterModelDocument,
  CharacterMotionEvent,
  PetAction,
  PetEmotion,
  PetReadyPayload,
} from '@deskbuddy/types';
import {
  DEFAULT_PERFORMANCE_TUNING,
  PET_EMOTIONS,
  SPEAKING_MOUTH_FRAMES,
  petBus,
} from '@deskbuddy/core';
import type { PetBus } from './performanceRuntime';
import type { CharacterImageLoader } from './characterModelRuntime';
import { CharacterModelRuntime } from './characterModelRuntime';
import type {
  PetActionPlaybackOptions,
  PetEffectPlaybackOptions,
  PetSceneAdapter,
} from './petController';
import {
  buildPhaserAtlasData,
  eventScreenPosition,
  extractAssetName,
  isIdleAtlasAnimationName,
  normalizeAtlasKey,
  normalizePetActionName,
  resolveAtlasImageUrl,
} from './sceneUtils';
import {
  PLACEHOLDER_PALETTE,
  PlaceholderCharacter,
  PlaceholderEffectLayer,
} from './placeholderScene';

/** 默认挂载尺寸（与桌面端宠物窗口设计尺寸一致） */
export const DEFAULT_PET_WIDTH = 300;
export const DEFAULT_PET_HEIGHT = 340;

/** 图集动画在 Phaser AnimationManager 中的键前缀 */
export const ATLAS_ANIMATION_PREFIX = 'atlas:';

/** 按下后移动超过该像素数才视为拖拽，否则视为点击 */
export const DRAG_THRESHOLD_PX = 4;

const CLICK_BLINK_DURATION_MS = 320;
const MIN_ACTION_DURATION_MS = 80;
const MAX_ACTION_DURATION_MS = 15000;
const BLINK_CLOSE_MS = 120;
const MAX_PENDING_EFFECTS = 8;
const PET_EMOTION_SET = new Set<string>(PET_EMOTIONS);

/**
 * 图集 idle 是连续循环，无法像程序化待机的呼吸/眨眼那样靠“间隔”降频：
 * 低频待机时放慢图集 idle 的播放倍率，并以更低的频率触发一次轻量待机提示（轻微缩放）。
 */
const ATLAS_IDLE_LOW_FREQUENCY_TIME_SCALE = 0.55;
const IDLE_HINT_SCALE_FACTOR = 1.025;
const NORMAL_IDLE_HINT_DURATION_MS = 620;
const LOW_FREQUENCY_IDLE_HINT_DURATION_MS = 900;
const NORMAL_IDLE_MIN_INTERVAL_MS = 2600;
const NORMAL_IDLE_MAX_INTERVAL_MS = 4200;
const LOW_FREQUENCY_IDLE_MIN_INTERVAL_MS = 5200;
const LOW_FREQUENCY_IDLE_MAX_INTERVAL_MS = 7600;

const ACTION_DURATIONS: Record<PetAction, number> = {
  idle: 0,
  blink: CLICK_BLINK_DURATION_MS,
  nod: 900,
  wave: 1100,
  point: 1000,
  search: 1400,
  celebrate: 1300,
  wait_confirm: 1400,
  dance: 2600,
  jump: 1100,
  spin: 1400,
  heart: 1700,
  sleep: 2600,
  stretch: 2000,
  bow: 1500,
  sing: 2800,
  clap: 1600,
  think: 1800,
  shy: 1900,
  angry: 1500,
  cry: 2200,
  eat: 2000,
  salute: 1400,
  sneeze: 1300,
  pose: 1800,
  backflip: 1600,
};

/** 可选图集资源：主项目/编辑器导出的 AtlasDocument */
export interface PetAtlasOptions {
  /** 纹理与动画键，默认 'deskbuddy-pet-atlas' */
  key?: string;
  /** 图集位图地址（可为相对路径，配合 baseUrl） */
  imageUrl: string;
  /** 编辑器导出的图集文档 */
  document: AtlasDocument;
  /** 相对 imageUrl 的基准地址 */
  baseUrl?: string;
}

/** 可选角色模型包（Live2D 式数据驱动分层模型）：优先于图集与程序化占位角色 */
export interface PetCharacterModelOptions {
  /** 已通过主进程校验的 model.json 文档 */
  document: CharacterModelDocument;
  /** image name → data URL */
  images: Record<string, string>;
}

/** 角色模型调试快照（只读诊断，供调试与 E2E 断言） */
export interface PetCharacterModelDebugState {
  status: 'none' | 'loading' | 'ready' | 'fallback';
  modelId: string | null;
  meshCount: number;
  currentAction: string | null;
  isActionActive: boolean;
  speaking: boolean;
  placeholderVisible: boolean;
  parameters: Record<string, number> | null;
  /** 运行时初始化失败原因（status=fallback 时有值） */
  error: string | null;
  /** 最近一次播放的特效名（用于确认模型动作事件触发特效） */
  lastEffect: string | null;
}

/** PetScene 构造参数 */
export interface PetSceneOptions {
  width?: number;
  height?: number;
  /** 事件总线；缺省使用全局 petBus，传 null 可关闭（测试/独立预览） */
  bus?: PetBus | null;
  /** 可选图集；缺省或加载失败时使用程序化占位角色 */
  atlas?: PetAtlasOptions;
  /** 可选角色模型包；优先于图集与占位角色，运行失败时回退图集/占位角色 */
  characterModel?: PetCharacterModelOptions;
  /** 可注入模型图片解码器（测试/特殊环境） */
  characterImageLoader?: CharacterImageLoader;
  /** 模型动作事件回调（effect/expression）；effect 已同时交给特效层 */
  onCharacterModelEvent?: (event: CharacterMotionEvent) => void;
  /** 仅使用占位资源（忽略 atlas 与 characterModel） */
  placeholderOnly?: boolean;
  /** 无交互多久后进入待机降频，默认 30000ms */
  idleLowFrequencyMs?: number;
  /** 拖拽移动回调：参数为屏幕坐标增量，主项目接到 window.deskBuddy.pet.moveBy */
  onDragMove?: (dx: number, dy: number) => void;
  /** 拖拽结束回调 */
  onDragEnd?: () => void;
  /** 场景就绪回调 */
  onReady?: (bounds: PetReadyPayload) => void;
  /** 时间源，默认 Date.now */
  now?: () => number;
  /** 场景键，默认 'PetScene' */
  sceneKey?: string;
}

/** 角色命中区域（画布坐标） */
export interface PetCharacterBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

function normalizeDimension(value: number | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.max(32, Math.min(4096, Math.round(value)));
  }
  return fallback;
}

function normalizeNonNegative(value: number | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  return fallback;
}

function normalizeDurationMs(value: number | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.max(MIN_ACTION_DURATION_MS, Math.min(MAX_ACTION_DURATION_MS, Math.round(value)));
  }
  return fallback;
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

/**
 * PetScene（Phaser 4）：
 * - 透明画布上渲染程序化占位角色（PlaceholderCharacter）与特效（PlaceholderEffectLayer）；
 * - 可选加载 AtlasDocument 图集：动作命中图集动画时播放 Sprite，未命中/失败回退占位角色；
 * - 实现 PetSceneAdapter，供不依赖 Phaser 的 PetController 驱动；
 * - 处理待机呼吸/眨眼/尾巴摇摆、低交互降频、点击（blink + 轻微摇摆）与窗口拖拽；
 * - 所有补间、计时器、DOM 监听在动作切换与场景销毁时统一清理，避免叠加或泄漏。
 */
export class PetScene extends Phaser.Scene implements PetSceneAdapter {
  private readonly petWidth: number;
  private readonly petHeight: number;
  private readonly bus: PetBus | null;
  private readonly nowFn: () => number;
  private readonly atlasOptions: PetAtlasOptions | undefined;
  private readonly atlasKey: string;
  private readonly characterModelOptions: PetCharacterModelOptions | undefined;
  private readonly characterImageLoader: CharacterImageLoader | undefined;
  private readonly onCharacterModelEvent: ((event: CharacterMotionEvent) => void) | undefined;
  private readonly idleLowFrequencyMs: number;
  private readonly onDragMove: ((dx: number, dy: number) => void) | undefined;
  private readonly onDragEnd: (() => void) | undefined;
  private readonly onReady: ((bounds: PetReadyPayload) => void) | undefined;

  private character: PlaceholderCharacter | null = null;
  private effects: PlaceholderEffectLayer | null = null;
  private atlasSprite: Phaser.GameObjects.Sprite | null = null;
  private atlasSpriteScale = 1;
  private atlasReady = false;
  private atlasLoadFailed = false;
  private modelRuntime: CharacterModelRuntime | null = null;
  private modelSetupToken = 0;
  private modelFailed = false;
  private modelError: string | null = null;
  private lastEffectName: string | null = null;
  private readonly atlasAnimationMap = new Map<string, string>();
  private hitZone: Phaser.GameObjects.Zone | null = null;
  private canvasElement: HTMLCanvasElement | null = null;

  private created = false;
  private sceneDestroyed = false;
  private resourcesCleaned = false;
  private interactionEnabled = true;

  private currentEmotion: PetEmotion = 'neutral';
  private currentListening = false;
  private currentSpeaking = false;
  private speakingFrameIndex = 0;
  private speakingTimer: Phaser.Time.TimerEvent | null = null;

  private lowFrequency = false;
  private idleThresholdTimer: Phaser.Time.TimerEvent | null = null;
  private readonly idleTweens = new Set<Phaser.Tweens.Tween>();
  private readonly idleTimers = new Set<Phaser.Time.TimerEvent>();
  private idleGeneration = 0;
  private idleActive = false;

  private actionActive = false;
  private actionName: string | null = null;
  private actionToken = 0;
  private readonly actionTweens = new Set<Phaser.Tweens.Tween>();
  private readonly actionTimers = new Set<Phaser.Time.TimerEvent>();
  private actionDecor: Phaser.GameObjects.GameObject[] = [];

  private pendingAction: { actionName: string; opts: PetActionPlaybackOptions | undefined } | null = null;
  private pendingEffects: Array<{ effectName: string; opts: PetEffectPlaybackOptions | undefined }> = [];

  private dragging = false;
  private dragged = false;
  private dragDistance = 0;
  private dragLastScreen = { x: 0, y: 0 };

  private randomState = 0x2f6e2b1;

  constructor(options: PetSceneOptions = {}) {
    const width = normalizeDimension(options.width, DEFAULT_PET_WIDTH);
    const height = normalizeDimension(options.height, DEFAULT_PET_HEIGHT);
    const sceneKey =
      typeof options.sceneKey === 'string' && options.sceneKey.trim().length > 0
        ? options.sceneKey.trim()
        : 'PetScene';
    super({ key: sceneKey });

    this.petWidth = width;
    this.petHeight = height;
    this.bus = options.bus === undefined ? petBus : options.bus;
    this.nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
    this.atlasOptions = options.placeholderOnly ? undefined : options.atlas;
    this.atlasKey = normalizeAtlasKey(this.atlasOptions?.key);
    this.characterModelOptions = options.placeholderOnly ? undefined : options.characterModel;
    this.characterImageLoader = options.characterImageLoader;
    this.onCharacterModelEvent = options.onCharacterModelEvent;
    this.idleLowFrequencyMs = normalizeNonNegative(
      options.idleLowFrequencyMs,
      DEFAULT_PERFORMANCE_TUNING.idleLowFrequencyAfterMs,
    );
    this.onDragMove = options.onDragMove;
    this.onDragEnd = options.onDragEnd;
    this.onReady = options.onReady;
  }

  get petCanvasWidth(): number {
    return this.petWidth;
  }

  get petCanvasHeight(): number {
    return this.petHeight;
  }

  get isSceneReady(): boolean {
    return this.created && !this.sceneDestroyed;
  }

  get isInteractionEnabled(): boolean {
    return this.interactionEnabled;
  }

  get isLowFrequency(): boolean {
    return this.lowFrequency;
  }

  get isActionActive(): boolean {
    return this.actionActive;
  }

  /** 角色模型运行时状态快照（只读，不修改任何状态；供调试与 E2E） */
  getCharacterModelDebugState(): PetCharacterModelDebugState {
    const options = this.characterModelOptions;
    const runtime = this.modelRuntime;
    let status: PetCharacterModelDebugState['status'] = 'none';
    if (options) {
      status = runtime ? 'ready' : this.modelFailed ? 'fallback' : 'loading';
    }
    return {
      status,
      modelId: options?.document.modelId ?? null,
      meshCount: runtime?.meshCount ?? 0,
      currentAction: this.currentAction,
      isActionActive: this.isActionActive,
      speaking: this.currentSpeaking,
      placeholderVisible: this.character?.visible ?? false,
      parameters: runtime ? { ...runtime.parameters } : null,
      error: this.modelError,
      lastEffect: this.lastEffectName,
    };
  }

  get currentAction(): string | null {
    return this.actionName;
  }

  /** 角色命中区域（画布坐标）；未创建时按设计尺寸估算 */
  get characterBounds(): PetCharacterBounds {
    const baseX = this.character?.baseX ?? this.petWidth / 2;
    const baseY = this.character?.baseY ?? Math.round(this.petHeight * 0.52);
    const left = Math.max(0, Math.round(baseX - 112));
    const top = Math.max(0, Math.round(baseY - 170));
    const right = Math.min(this.petWidth, Math.round(baseX + 146));
    const bottom = Math.min(this.petHeight, Math.round(baseY + 160));
    return {
      x: left,
      y: top,
      width: Math.max(1, right - left),
      height: Math.max(1, bottom - top),
    };
  }

  // ── Phaser 生命周期 ────────────────────────────────────────────────────

  preload(): void {
    if (this.sceneDestroyed || !this.atlasOptions) return;
    try {
      const document = this.atlasOptions.document;
      if (!document || !Array.isArray(document.frames) || document.frames.length === 0) return;
      const imageUrl = resolveAtlasImageUrl(this.atlasOptions);
      if (!imageUrl) return;
      this.load.once('loaderror', this.handleAtlasLoadError, this);
      this.load.atlas({
        key: this.atlasKey,
        textureURL: imageUrl,
        atlasURL: buildPhaserAtlasData(document),
      });
    } catch {
      this.atlasLoadFailed = true;
    }
  }

  create(): void {
    if (this.sceneDestroyed) return;
    this.created = true;
    this.setupCanvas();

    this.character = new PlaceholderCharacter(this, {
      width: this.petWidth,
      height: this.petHeight,
    });
    this.effects = new PlaceholderEffectLayer(this, this.character.baseX, this.character.baseY);

    this.setupAtlas();
    void this.setupCharacterModel();
    this.setupInput();

    this.character.setEmotion(this.currentEmotion);
    this.character.setSpeaking(this.currentSpeaking);
    this.character.setListening(this.currentListening);

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.handleSceneShutdown, this);

    this.scheduleIdleThreshold();
    this.startIdleLoop();
    if (this.currentSpeaking) this.startSpeakingLoop();

    // 场景创建完成即广播一次 pet:ready（宿主若此前手动 emitReady 过，会再次收到，保证就绪通知不丢失）
    this.emitReady();

    const pendingEffects = this.pendingEffects;
    this.pendingEffects = [];
    for (const pending of pendingEffects) {
      this.effects.play(pending.effectName, pending.opts ?? {});
    }
    const pendingAction = this.pendingAction;
    this.pendingAction = null;
    if (pendingAction) {
      this.playAction(pendingAction.actionName, pendingAction.opts);
    }
  }

  // ── 公共 API（PetSceneAdapter 实现 + 场景控制）──────────────────────────

  /**
   * 尝试播放图集动画（动作名或资源键名）。
   * 成功返回 true；图集未就绪或无对应动画时返回 false，且不改变当前待机状态，
   * 调用方可自行回退到 playAction() 的程序化占位动作。
   * 传入 idle 时，若图集存在 idle 动画则切换为图集 idle 循环（隐藏程序化占位角色）并返回 true；
   * 若图集未就绪或缺少 idle 动画则返回 false，且保持当前待机方式不变。
   */
  playAtlasAnimation(actionName: string): boolean {
    if (this.sceneDestroyed || !this.created) return false;
    // 模型模式优先：不再切回图集
    if (this.modelRuntime) return false;
    const normalized = normalizePetActionName(actionName);

    if (normalized === 'idle') {
      if (!this.resolveAtlasIdleAnimationKey()) return false;
      this.markActivity();
      this.cancelAction();
      this.stopIdleLoop();
      // startIdleLoop 会优先播放图集 idle，播放异常时回退程序化待机（此时返回 false）
      return this.startIdleLoop();
    }

    if (!this.atlasReady || !this.atlasAnimationMap.has(normalized)) return false;

    this.markActivity();
    this.cancelAction();
    this.stopIdleLoop();
    this.character?.resetPose();

    const token = this.actionToken;
    this.actionActive = true;
    this.actionName = normalized;
    if (!this.tryPlayAtlasAnimation(normalized)) {
      this.actionActive = false;
      this.actionName = null;
      this.startIdleLoop();
      return false;
    }
    const duration = ACTION_DURATIONS[normalized];
    this.addActionTimer(duration, () => this.finishAction(), token);
    return true;
  }

  /**
   * 播放动作：
   * - 先尝试图集动画（若可用），否则回退为程序化占位动作；
   * - 新动作会取消旧动作的补间与计时器，不会叠加；
   * - 动作持续 opts.durationMs（缺省按动作类型）后自动回到待机。
   * 注：opts.effectKeys 仅为与 PetSceneAdapter 契约对齐而接收；特效由 PetController
   * 按节拍单独调用 playEffect()，场景不会在此重复播放，避免同一特效叠加两次。
   */
  playAction(actionName: string, opts?: PetActionPlaybackOptions): void {
    if (this.sceneDestroyed) return;
    const requestedEmotion =
      opts?.emotion && PET_EMOTION_SET.has(opts.emotion) ? opts.emotion : null;

    // 模型包加载中：暂存最近一次动作请求，首帧就绪后播放（期间不回退到占位动作）
    if (this.characterModelOptions && !this.modelFailed && !this.modelRuntime) {
      this.markActivity();
      this.pendingAction = { actionName, opts };
      if (requestedEmotion) this.applyEmotion(requestedEmotion);
      return;
    }

    if (this.modelRuntime) {
      this.playModelAction(actionName, requestedEmotion);
      return;
    }

    if (!this.created) {
      this.pendingAction = { actionName, opts };
      return;
    }

    const normalized = normalizePetActionName(actionName);
    const duration = normalizeDurationMs(opts?.durationMs, ACTION_DURATIONS[normalized]);

    this.markActivity();
    this.cancelAction();
    this.stopIdleLoop();
    this.character?.resetPose();
    if (requestedEmotion) this.applyEmotion(requestedEmotion);

    if (normalized === 'idle') {
      this.startIdleLoop();
      return;
    }

    const token = this.actionToken;
    this.actionActive = true;
    this.actionName = normalized;

    if (this.atlasReady && this.tryPlayAtlasAnimation(normalized)) {
      this.addActionTimer(duration, () => this.finishAction(), token);
      return;
    }

    this.showProceduralCharacter();
    this.startProceduralAction(normalized, duration, token);
    this.addActionTimer(Math.max(duration, MIN_ACTION_DURATION_MS), () => this.finishAction(), token);
  }

  playEffect(effectName: string, opts?: PetEffectPlaybackOptions): void {
    if (this.sceneDestroyed) return;
    if (!this.created) {
      this.pendingEffects.push({ effectName, opts });
      if (this.pendingEffects.length > MAX_PENDING_EFFECTS) this.pendingEffects.shift();
      return;
    }
    this.markActivity();
    this.lastEffectName = effectName;
    this.effects?.play(effectName, opts ?? {});
  }

  setEmotion(emotion: PetEmotion): void {
    if (this.sceneDestroyed) return;
    if (!PET_EMOTION_SET.has(emotion)) return;
    this.applyEmotion(emotion);
  }

  setSpeaking(speaking: boolean): void {
    if (this.sceneDestroyed) return;
    const next = Boolean(speaking);
    if (!this.created) {
      this.currentSpeaking = next;
      return;
    }
    this.markActivity();
    this.currentSpeaking = next;
    if (this.modelRuntime) {
      // 模型模式下口型由 core 的 SpeakingMouthState 覆盖 mouthOpen 参数
      this.stopSpeakingTimerOnly();
      this.modelRuntime.setSpeaking(next);
      return;
    }
    if (this.characterModelOptions && !this.modelFailed) {
      // 模型包加载中：等待首帧就绪后同步说话状态，不驱动占位口型
      this.stopSpeakingTimerOnly();
      return;
    }
    if (next) {
      // 已在说话时保持当前口型节拍，避免重复事件导致口型频繁从头开始
      if (!this.speakingTimer) this.startSpeakingLoop();
    } else {
      this.stopSpeakingAnimation();
    }
  }

  setListening(listening: boolean): void {
    if (this.sceneDestroyed) return;
    this.markActivity();
    this.currentListening = Boolean(listening);
    this.character?.setListening(this.currentListening);
  }

  resetToIdle(): void {
    if (this.sceneDestroyed) return;
    // 加载中/待创建时同样清除已排队的动作，避免模型就绪后补播已取消的动作
    this.pendingAction = null;
    if (!this.created) return;
    this.markActivity();
    this.cancelAction();
    this.stopSpeakingAnimation();
    this.currentListening = false;
    this.character?.setListening(false);
    this.startIdleLoop();
  }

  setInteractionEnabled(enabled: boolean): void {
    if (this.sceneDestroyed) return;
    const next = Boolean(enabled);
    this.interactionEnabled = next;
    if (next) {
      this.hitZone?.setInteractive({ useHandCursor: true });
      if (this.canvasElement) this.canvasElement.style.cursor = '';
    } else {
      this.cancelDragState();
      this.hitZone?.disableInteractive();
      if (this.canvasElement) this.canvasElement.style.cursor = 'default';
    }
  }

  /** 待机降频开关：放慢呼吸、尾巴摇摆与眨眼频率；不影响当前动作，动作结束后按新频率待机 */
  setIdleLowFrequency(enabled: boolean): void {
    if (this.sceneDestroyed) return;
    const next = Boolean(enabled);
    if (this.lowFrequency === next) return;
    this.lowFrequency = next;
    if (next) {
      this.restartIdleIfIdle();
    } else {
      this.scheduleIdleThreshold();
      this.restartIdleIfIdle();
    }
  }

  /** 主动广播 pet:ready 并触发 onReady 回调（可重复调用） */
  emitReady(): void {
    if (this.sceneDestroyed) return;
    const payload: PetReadyPayload = { width: this.petWidth, height: this.petHeight };
    this.bus?.emit('pet:ready', payload);
    if (this.onReady) {
      try {
        this.onReady(payload);
      } catch {
        // 忽略宿主回调异常，避免阻断场景创建
      }
    }
  }

  /** 清理全部补间/计时器/DOM 监听与显示对象；可重复调用 */
  destroyScene(): void {
    if (this.resourcesCleaned) return;
    this.cleanupResources();
  }

  /** 每帧驱动模型运行时；动作自然结束后同步场景的动作状态 */
  override update(_time: number, delta: number): void {
    if (this.sceneDestroyed || !this.created) return;
    const runtime = this.modelRuntime;
    if (!runtime) return;
    const dt = typeof delta === 'number' && Number.isFinite(delta) && delta > 0 ? Math.min(delta, 1000) : 0;
    try {
      runtime.update(dt);
    } catch {
      // 单帧求值异常不应中断场景循环；运行时内部状态保持上一帧
    }
    if (this.actionActive && !runtime.isActionActive) {
      this.actionActive = false;
      this.actionName = null;
      this.startIdleLoop();
    }
  }

  // ── 角色模型包接入 ─────────────────────────────────────────────────────

  /**
   * 播放模型动作：动作名直接透传给模型 Motion（支持自定义动作），
   * 模型未定义该动作时不回退到程序化占位动作，仅保留表情/台词并回到待机。
   */
  private playModelAction(actionName: string, requestedEmotion: PetEmotion | null): void {
    const runtime = this.modelRuntime;
    if (!runtime) return;
    this.markActivity();
    this.cancelAction();
    this.stopIdleLoop();
    if (requestedEmotion) this.applyEmotion(requestedEmotion);

    const rawName = extractAssetName(actionName);
    if (!rawName) {
      this.startIdleLoop();
      return;
    }
    const normalized = normalizePetActionName(actionName);
    let played = runtime.playAction(rawName);
    if (!played) {
      const lower = rawName.toLowerCase();
      if (lower !== rawName) played = runtime.playAction(lower);
      if (!played && normalized !== 'idle') played = runtime.playAction(normalized);
    }
    if (!played) {
      this.startIdleLoop();
      return;
    }
    const current = runtime.currentAction;
    if (!current || current === 'idle') {
      this.startIdleLoop();
      return;
    }
    this.actionActive = true;
    this.actionName = current;
  }

  /** 异步创建模型运行时（图片解码 + 纹理 + Mesh2D）；失败时回退图集/程序化占位角色 */
  private async setupCharacterModel(): Promise<void> {
    const options = this.characterModelOptions;
    if (!options) return;
    const token = ++this.modelSetupToken;
    this.modelError = null;
    try {
      const runtime = await CharacterModelRuntime.create({
        scene: this,
        document: options.document,
        images: options.images,
        width: this.petWidth,
        height: this.petHeight,
        ...(this.characterImageLoader ? { imageLoader: this.characterImageLoader } : {}),
        onEvent: (event) => {
          if (this.sceneDestroyed) return;
          if (event.type === 'effect') {
            this.lastEffectName = event.effect;
            this.effects?.play(event.effect, {});
          }
          try {
            this.onCharacterModelEvent?.(event);
          } catch {
            // 忽略宿主事件回调异常
          }
        },
      });
      if (this.sceneDestroyed || token !== this.modelSetupToken) {
        runtime.destroy();
        return;
      }
      this.modelRuntime = runtime;
      this.modelError = null;
      this.stopIdleLoop();
      this.stopSpeakingTimerOnly();
      this.cancelAction();
      runtime.setEmotion(this.currentEmotion);
      runtime.setSpeaking(this.currentSpeaking);
      this.hideNonModelLayers();
      const pending = this.pendingAction;
      this.pendingAction = null;
      if (pending) {
        this.playAction(pending.actionName, pending.opts);
      } else {
        this.startIdleLoop();
      }
    } catch (error) {
      if (this.sceneDestroyed || token !== this.modelSetupToken) return;
      this.modelFailed = true;
      this.modelError = error instanceof Error ? error.message : String(error);
      // 若异常发生在模型运行时已赋值之后，先销毁并恢复占位层，避免留下半初始化的混合状态
      if (this.modelRuntime) {
        try {
          this.modelRuntime.destroy();
        } catch {
          // 忽略销毁异常
        }
        this.modelRuntime = null;
      }
      const detail = error instanceof Error ? error.message : String(error);
      console.warn('[deskbuddy] 角色模型运行时初始化失败，回退图集/程序化占位角色：', detail);
      this.character?.setEmotion(this.currentEmotion);
      this.showProceduralCharacter();
      const pending = this.pendingAction;
      this.pendingAction = null;
      if (pending) {
        this.playAction(pending.actionName, pending.opts);
        if (this.currentSpeaking) this.startSpeakingLoop();
      } else {
        if (this.currentSpeaking) this.startSpeakingLoop();
        this.startIdleLoop();
      }
    }
  }

  // ── 画布、图集与输入初始化 ─────────────────────────────────────────────

  private handleAtlasLoadError(): void {
    this.atlasLoadFailed = true;
    this.atlasReady = false;
  }

  private setupCanvas(): void {
    const canvas = this.game?.canvas as HTMLCanvasElement | null | undefined;
    if (!canvas) return;
    canvas.style.display = 'block';
    canvas.style.background = 'transparent';
    canvas.style.backgroundColor = 'transparent';
    canvas.style.userSelect = 'none';
    canvas.style.touchAction = 'none';
    canvas.style.outline = 'none';
    canvas.addEventListener('contextmenu', this.handleContextMenu);
    this.canvasElement = canvas;
  }

  private setupAtlas(): void {
    const atlas = this.atlasOptions;
    if (!atlas || this.atlasLoadFailed) return;
    if (!this.textures.exists(this.atlasKey)) return;

    let sprite: Phaser.GameObjects.Sprite | null = null;
    try {
      const document = atlas.document;
      const texture = this.textures.get(this.atlasKey);
      const frameNames = new Set(texture.getFrameNames(false));
      const animations: AtlasAnimation[] = Array.isArray(document.animations)
        ? document.animations
        : [];

      for (const animation of animations) {
        if (!animation || typeof animation.name !== 'string' || animation.name.trim().length === 0) {
          continue;
        }
        if (!Array.isArray(animation.frames) || animation.frames.length === 0) continue;
        if (!animation.frames.every((frameName) => frameNames.has(frameName))) continue;
        const animationKey = `${ATLAS_ANIMATION_PREFIX}${animation.name}`;
        const actionTag = animation.tags?.action;
        const idleAnimation = isIdleAtlasAnimationName(animation.name, actionTag);
        if (!this.anims.exists(animationKey)) {
          const frames: Phaser.Types.Animations.AnimationFrame[] = animation.frames.map(
            (frameName, index) => {
              const frameConfig: Phaser.Types.Animations.AnimationFrame = {
                key: this.atlasKey,
                frame: frameName,
              };
              const duration = animation.frameDurations?.[index];
              if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
                frameConfig.duration = duration;
              }
              return frameConfig;
            },
          );
          const fps =
            typeof animation.fps === 'number' && Number.isFinite(animation.fps) && animation.fps > 0
              ? animation.fps
              : 12;
          // 待机动画始终循环；其余动画按 loop/loopCount 决定重复次数
          const repeat = idleAnimation
            ? -1
            : animation.loop
              ? -1
              : Math.max(
                  0,
                  (typeof animation.loopCount === 'number' && animation.loopCount > 0
                    ? animation.loopCount
                    : 1) - 1,
                );
          this.anims.create({
            key: animationKey,
            frames,
            frameRate: fps,
            repeat,
          });
        }
        if (this.anims.exists(animationKey)) {
          const nameKey = animation.name.trim().toLowerCase();
          this.atlasAnimationMap.set(nameKey, animationKey);
          if (typeof actionTag === 'string' && actionTag.trim().length > 0) {
            this.atlasAnimationMap.set(actionTag.trim().toLowerCase(), animationKey);
          }
          // 名称或 tags.action 任一命中 idle 时，统一登记到标准键 'idle' 供待机查询
          if (idleAnimation) {
            this.atlasAnimationMap.set('idle', animationKey);
          }
        }
      }

      if (this.atlasAnimationMap.size === 0) return;

      let maxFrameWidth = 0;
      let maxFrameHeight = 0;
      for (const frame of document.frames) {
        if (frame.w > maxFrameWidth) maxFrameWidth = frame.w;
        if (frame.h > maxFrameHeight) maxFrameHeight = frame.h;
      }
      this.atlasSpriteScale = 1;
      if (maxFrameWidth > 0 && maxFrameHeight > 0) {
        this.atlasSpriteScale = Math.min(
          1,
          this.petWidth / maxFrameWidth,
          this.petHeight / maxFrameHeight,
        );
      }

      sprite = this.add
        .sprite(this.petWidth / 2, this.petHeight / 2, this.atlasKey)
        .setOrigin(0.5, 0.5)
        .setDepth(10)
        .setVisible(false);
      const firstFrameName = document.frames[0]?.name;
      if (firstFrameName && texture.has(firstFrameName)) {
        sprite.setFrame(firstFrameName);
      }
      this.atlasSprite = sprite;
      this.atlasReady = true;
    } catch {
      this.atlasReady = false;
      this.atlasAnimationMap.clear();
      if (sprite) {
        try {
          sprite.destroy();
        } catch {
          // 忽略图集初始化失败后的清理异常
        }
      }
      this.atlasSprite = null;
    }
  }

  private setupInput(): void {
    const bounds = this.characterBounds;
    const zone = this.add
      .zone(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, bounds.width, bounds.height)
      .setOrigin(0.5, 0.5)
      .setDepth(100);
    zone.setInteractive({ useHandCursor: true });
    zone.on('pointerdown', this.handlePointerDown, this);
    if (!this.interactionEnabled) zone.disableInteractive();
    this.hitZone = zone;

    if (typeof window !== 'undefined') {
      window.addEventListener('pointermove', this.handleWindowPointerMove, { passive: false });
      window.addEventListener('pointerup', this.handleWindowPointerUp);
      window.addEventListener('pointercancel', this.handleWindowPointerCancel);
      window.addEventListener('blur', this.handleWindowPointerCancel);
    }
  }

  // ── 输入与拖拽 ────────────────────────────────────────────────────────

  private handlePointerDown(pointer: Phaser.Input.Pointer): void {
    if (!this.interactionEnabled || this.sceneDestroyed || !pointer) return;
    if (pointer.rightButtonDown()) return;
    if (this.dragging) return;
    this.dragging = true;
    this.dragged = false;
    this.dragDistance = 0;
    this.dragLastScreen = this.pointerScreenPosition(pointer);
    this.markActivity();
    const at = this.nowFn();
    this.bus?.emit('pet:drag-start', { at });
  }

  private pointerScreenPosition(pointer: Phaser.Input.Pointer): { x: number; y: number } {
    return eventScreenPosition(pointer.event) ?? { x: pointer.x, y: pointer.y };
  }

  private readonly handleWindowPointerMove = (event: PointerEvent): void => {
    if (!this.dragging || this.sceneDestroyed) return;
    const screen = eventScreenPosition(event);
    if (!screen) return;
    const dx = screen.x - this.dragLastScreen.x;
    const dy = screen.y - this.dragLastScreen.y;
    this.dragLastScreen = screen;
    if (dx === 0 && dy === 0) return;
    this.dragDistance += Math.hypot(dx, dy);
    if (!this.dragged && this.dragDistance > DRAG_THRESHOLD_PX) {
      this.dragged = true;
    }
    if (event.cancelable) event.preventDefault();
    if (this.onDragMove) {
      try {
        this.onDragMove(dx, dy);
      } catch {
        // 忽略宿主 moveBy 异常，保证拖拽手势继续
      }
    }
  };

  private readonly handleWindowPointerUp = (event: PointerEvent): void => {
    if (!this.dragging || this.sceneDestroyed) return;
    const wasDragged = this.dragged;
    const screen = eventScreenPosition(event) ?? this.dragLastScreen;
    this.cancelDragState();
    this.markActivity();
    const at = this.nowFn();
    if (wasDragged) {
      this.bus?.emit('pet:drag-end', { x: Math.round(screen.x), y: Math.round(screen.y), at });
      if (this.onDragEnd) {
        try {
          this.onDragEnd();
        } catch {
          // 忽略宿主拖拽结束回调异常
        }
      }
      return;
    }
    this.bus?.emit('pet:clicked', { at });
    // 控制器通常会响应 pet:clicked 播放 blink；独立使用场景时由场景自己触发点击反馈
    if (!this.actionActive) {
      this.playAction('blink', { durationMs: CLICK_BLINK_DURATION_MS });
    }
  };

  private readonly handleWindowPointerCancel = (): void => {
    this.cancelDragState();
  };

  private readonly handleContextMenu = (event: Event): void => {
    event.preventDefault();
  };

  private cancelDragState(): void {
    this.dragging = false;
    this.dragged = false;
    this.dragDistance = 0;
  }

  // ── 待机循环与低交互降频 ───────────────────────────────────────────────

  private markActivity(): void {
    if (!this.created || this.sceneDestroyed) return;
    if (this.lowFrequency) {
      this.lowFrequency = false;
      this.restartIdleIfIdle();
    }
    this.scheduleIdleThreshold();
  }

  private scheduleIdleThreshold(): void {
    if (!this.created || this.sceneDestroyed) return;
    if (this.idleThresholdTimer) {
      this.idleThresholdTimer.remove(false);
      this.idleThresholdTimer = null;
    }
    this.idleThresholdTimer = this.time.delayedCall(this.idleLowFrequencyMs, () => {
      this.idleThresholdTimer = null;
      if (this.sceneDestroyed || this.lowFrequency) return;
      this.lowFrequency = true;
      this.restartIdleIfIdle();
    });
  }

  private restartIdleIfIdle(): void {
    if (!this.created || this.sceneDestroyed || this.actionActive) return;
    this.startIdleLoop();
  }

  private startIdleLoop(): boolean {
    if (!this.created || this.sceneDestroyed || this.actionActive) return false;
    this.stopIdleLoop();
    // 模型模式：待机由模型运行时内部的 idle motion + 自动眨眼驱动，隐藏图集/占位角色
    if (this.modelRuntime) {
      this.hideNonModelLayers();
      this.idleActive = true;
      return true;
    }
    const character = this.character;
    if (!character) return false;

    // 图集就绪且存在完整 idle 动画时，待机优先显示图集 idle 循环并隐藏程序化占位角色；
    // 图集缺失/加载失败/无 idle 动画/播放异常时回退到下方程序化待机，保证角色不空白。
    if (this.tryPlayAtlasIdleAnimation()) {
      this.idleActive = true;
      // 图集 idle 连续循环本身无法按间隔节流：低频待机通过放慢播放倍率（见
      // ATLAS_IDLE_LOW_FREQUENCY_TIME_SCALE）并降低下方待机提示的触发频率来体现，
      // 与程序化待机共用同一套 idleGeneration / idleTimers 清理机制。
      this.scheduleNextIdleHint(this.idleGeneration);
      return true;
    }

    this.showProceduralCharacter();
    character.resetPose();

    this.idleActive = true;
    const generation = this.idleGeneration;
    const slow = this.lowFrequency;

    const breathe = this.tweens.add({
      targets: character.root,
      y: { from: character.baseY, to: character.baseY - (slow ? 2.5 : 3.5) },
      scaleY: { from: 1, to: 1.035 },
      scaleX: { from: 1, to: 0.987 },
      duration: slow ? 2600 : 1300,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });
    this.idleTweens.add(breathe);

    const tail = this.tweens.add({
      targets: character.tail,
      angle: slow ? 5 : 8,
      duration: slow ? 2200 : 1200,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });
    this.idleTweens.add(tail);

    this.scheduleNextIdleBlink(generation);
    return false;
  }

  private stopIdleLoop(): void {
    this.idleGeneration += 1;
    this.idleActive = false;
    for (const timer of this.idleTimers) {
      try {
        timer.remove(false);
      } catch {
        // 忽略已触发计时器
      }
    }
    this.idleTimers.clear();
    for (const tween of this.idleTweens) {
      try {
        tween.stop();
      } catch {
        // 忽略已移除补间
      }
    }
    this.idleTweens.clear();
  }

  private scheduleIdleTimer(
    delayMs: number,
    generation: number,
    callback: () => void,
  ): Phaser.Time.TimerEvent {
    const timer = this.time.delayedCall(Math.max(20, delayMs), () => {
      this.idleTimers.delete(timer);
      if (this.sceneDestroyed || !this.idleActive || generation !== this.idleGeneration) return;
      callback();
    });
    this.idleTimers.add(timer);
    return timer;
  }

  private scheduleNextIdleBlink(generation: number): void {
    if (!this.idleActive || generation !== this.idleGeneration) return;
    const delay = this.lowFrequency
      ? this.randomRange(LOW_FREQUENCY_IDLE_MIN_INTERVAL_MS, LOW_FREQUENCY_IDLE_MAX_INTERVAL_MS)
      : this.randomRange(NORMAL_IDLE_MIN_INTERVAL_MS, NORMAL_IDLE_MAX_INTERVAL_MS);
    this.scheduleIdleTimer(delay, generation, () => this.runIdleBlink(generation));
  }

  private runIdleBlink(generation: number): void {
    const character = this.character;
    if (!character) return;
    character.setBlink(true);
    this.scheduleIdleTimer(BLINK_CLOSE_MS, generation, () => {
      if (this.sceneDestroyed || generation !== this.idleGeneration) return;
      this.character?.setBlink(false);
      this.scheduleNextIdleBlink(generation);
    });
  }

  /**
   * 图集 idle 待机提示：与程序化待机眨眼相同的节拍（低频时进一步拉长间隔），
   * 触发一次短暂缩放以维持“低频触发待机提示”的语义；无动作时持续循环，
   * 由 stopIdleLoop 统一清理计时器与补间。
   */
  private scheduleNextIdleHint(generation: number): void {
    if (!this.idleActive || generation !== this.idleGeneration) return;
    const delay = this.lowFrequency
      ? this.randomRange(LOW_FREQUENCY_IDLE_MIN_INTERVAL_MS, LOW_FREQUENCY_IDLE_MAX_INTERVAL_MS)
      : this.randomRange(NORMAL_IDLE_MIN_INTERVAL_MS, NORMAL_IDLE_MAX_INTERVAL_MS);
    this.scheduleIdleTimer(delay, generation, () => this.runIdleHint(generation));
  }

  private runIdleHint(generation: number): void {
    const sprite = this.atlasSprite;
    if (!sprite || !sprite.visible || !this.idleActive || generation !== this.idleGeneration) {
      return;
    }
    const baseScale = this.atlasSpriteScale;
    const tween: Phaser.Tweens.Tween = this.tweens.add({
      targets: sprite,
      scaleX: { from: baseScale, to: baseScale * IDLE_HINT_SCALE_FACTOR },
      scaleY: { from: baseScale, to: baseScale * IDLE_HINT_SCALE_FACTOR },
      duration: this.lowFrequency
        ? LOW_FREQUENCY_IDLE_HINT_DURATION_MS
        : NORMAL_IDLE_HINT_DURATION_MS,
      yoyo: true,
      ease: 'Sine.easeInOut',
      onComplete: () => {
        this.idleTweens.delete(tween);
        if (!this.idleActive || generation !== this.idleGeneration) return;
        try {
          sprite.setScale(baseScale);
        } catch {
          // 忽略精灵已销毁异常
        }
        this.scheduleNextIdleHint(generation);
      },
    });
    this.idleTweens.add(tween);
  }

  // ── 说话 / 表情 / 图集切换 ─────────────────────────────────────────────

  private applyEmotion(emotion: PetEmotion): void {
    this.currentEmotion = emotion;
    this.character?.setEmotion(emotion);
    this.modelRuntime?.setEmotion(emotion);
  }

  private startSpeakingLoop(): void {
    if (this.sceneDestroyed || !this.currentSpeaking) return;
    this.stopSpeakingTimerOnly();
    this.character?.setSpeaking(true);
    this.speakingFrameIndex = 0;
    const first = SPEAKING_MOUTH_FRAMES[0];
    this.character?.setMouthOpenness?.(first?.openness ?? 1);
    this.scheduleSpeakingTick(first?.durationMs ?? 120);
  }

  private scheduleSpeakingTick(delayMs: number): void {
    this.speakingTimer = this.time.delayedCall(delayMs, () => {
      this.speakingTimer = null;
      if (this.sceneDestroyed || !this.currentSpeaking) return;
      this.speakingFrameIndex = (this.speakingFrameIndex + 1) % SPEAKING_MOUTH_FRAMES.length;
      const frame = SPEAKING_MOUTH_FRAMES[this.speakingFrameIndex];
      this.character?.setMouthOpenness?.(frame?.openness ?? 0.5);
      this.scheduleSpeakingTick(frame?.durationMs ?? 110);
    });
  }

  private stopSpeakingTimerOnly(): void {
    if (this.speakingTimer) {
      try {
        this.speakingTimer.remove(false);
      } catch {
        // 忽略已触发计时器
      }
      this.speakingTimer = null;
    }
  }

  private stopSpeakingAnimation(): void {
    this.stopSpeakingTimerOnly();
    this.currentSpeaking = false;
    this.speakingFrameIndex = 0;
    this.character?.setSpeaking(false);
    this.character?.setMouthOpenness?.(0);
    this.modelRuntime?.setSpeaking(false);
  }

  private hideNonModelLayers(): void {
    if (this.atlasSprite) {
      try {
        this.atlasSprite.stop();
      } catch {
        // 忽略已停止动画
      }
      this.atlasSprite.setVisible(false);
    }
    this.character?.setVisible(false);
  }

  private showProceduralCharacter(): void {
    if (this.atlasSprite) {
      try {
        this.atlasSprite.stop();
      } catch {
        // 忽略已停止动画
      }
      this.atlasSprite.setVisible(false);
    }
    if (this.modelRuntime) {
      this.character?.setVisible(false);
      return;
    }
    this.character?.setVisible(true);
  }

  /** 解析已注册且图集就绪的 idle 图集动画键；缺失或帧不完整（未注册）时返回 null */
  private resolveAtlasIdleAnimationKey(): string | null {
    if (!this.atlasReady || !this.atlasSprite) return null;
    const animationKey = this.atlasAnimationMap.get('idle');
    if (!animationKey || !this.anims.exists(animationKey)) return null;
    return animationKey;
  }

  /** 播放图集 idle 循环并隐藏程序化占位角色；播放失败时回退程序化角色并返回 false */
  private tryPlayAtlasIdleAnimation(): boolean {
    if (this.modelRuntime) return false;
    if (!this.atlasReady || !this.atlasSprite || !this.character) return false;
    const animationKey = this.resolveAtlasIdleAnimationKey();
    if (!animationKey) return false;
    const sprite = this.atlasSprite;
    this.character.setVisible(false);
    sprite.setVisible(true).setAlpha(1).setAngle(0).setScale(this.atlasSpriteScale);
    try {
      // 强制无限循环：即使图集动画元数据 loop=false，待机展示也保持循环；
      // 低频待机时降低 timeScale 放慢循环播放。
      sprite.play({
        key: animationKey,
        repeat: -1,
        timeScale: this.lowFrequency ? ATLAS_IDLE_LOW_FREQUENCY_TIME_SCALE : 1,
      });
    } catch {
      this.showProceduralCharacter();
      return false;
    }
    return true;
  }

  private tryPlayAtlasAnimation(actionName: PetAction): boolean {
    if (this.modelRuntime) return false;
    if (!this.atlasReady || !this.atlasSprite || !this.character) return false;
    const animationKey = this.atlasAnimationMap.get(actionName.toLowerCase());
    if (!animationKey || !this.anims.exists(animationKey)) return false;
    const sprite = this.atlasSprite;
    this.character.setVisible(false);
    sprite.setVisible(true).setAlpha(1).setAngle(0).setScale(this.atlasSpriteScale);
    try {
      // 显式复位 timeScale：避免低频待机时图集 idle 放慢播放后，后续动作仍以慢速播放
      sprite.play({ key: animationKey, timeScale: 1 });
    } catch {
      this.showProceduralCharacter();
      return false;
    }
    return true;
  }

  // ── 动作实现 ───────────────────────────────────────────────────────────

  private addActionTween(config: Phaser.Types.Tweens.TweenBuilderConfig): Phaser.Tweens.Tween {
    const tween = this.tweens.add(config);
    this.actionTweens.add(tween);
    return tween;
  }

  private addActionTimer(
    delayMs: number,
    callback: () => void,
    token: number,
  ): Phaser.Time.TimerEvent {
    const timer = this.time.delayedCall(Math.max(0, delayMs), () => {
      this.actionTimers.delete(timer);
      if (this.sceneDestroyed || token !== this.actionToken) return;
      callback();
    });
    this.actionTimers.add(timer);
    return timer;
  }

  private createActionDecor(
    draw: (g: Phaser.GameObjects.Graphics) => void,
  ): Phaser.GameObjects.Graphics {
    const character = this.character;
    const g = this.add.graphics();
    g.setDepth(19);
    if (character) g.setPosition(character.baseX, character.baseY);
    draw(g);
    this.actionDecor.push(g);
    return g;
  }

  private createActionDecorText(
    symbol: string,
    color: string,
    fontSize: number,
    x: number,
    y: number,
  ): Phaser.GameObjects.Text {
    const label = this.add.text(x, y, symbol, {
      fontFamily: 'Arial, "Segoe UI", sans-serif',
      fontSize: `${Math.round(fontSize)}px`,
      fontStyle: 'bold',
      color,
    });
    label.setOrigin(0.5).setDepth(19);
    this.actionDecor.push(label);
    return label;
  }

  private startProceduralAction(name: PetAction, durationMs: number, token: number): void {
    const character = this.character;
    if (!character) return;
    const headY = character.headBaseY;
    const baseY = character.baseY;
    const baseX = character.baseX;

    switch (name) {
      case 'blink': {
        character.setBlink(true);
        const closeMs = Math.min(140, Math.max(70, Math.round(durationMs * 0.42)));
        this.addActionTimer(
          closeMs,
          () => {
            character.setBlink(false);
          },
          token,
        );
        this.addActionTween({
          targets: character.head,
          angle: { from: -4, to: 4 },
          duration: clampNumber(durationMs * 0.24, 60, 130),
          yoyo: true,
          repeat: 1,
          ease: 'Sine.easeInOut',
        });
        break;
      }
      case 'nod': {
        const repeat = durationMs >= 1000 ? 2 : 1;
        const leg = clampNumber(durationMs / (repeat * 2 + 1), 120, 260);
        this.addActionTween({
          targets: character.head,
          y: { from: headY, to: headY + 14 },
          duration: leg,
          yoyo: true,
          repeat,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          y: { from: baseY, to: baseY + 5 },
          duration: leg,
          yoyo: true,
          repeat,
          ease: 'Sine.easeInOut',
        });
        break;
      }
      case 'wave': {
        const waveRepeat = durationMs >= 1200 ? 2 : 1;
        // 绕肩部旋转使手臂贴住身体抬起，避免袖子与肩膀脱节
        this.addActionTween({
          targets: character.pawRight,
          angle: -120,
          duration: 200,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          angle: { from: -120, to: -145 },
          duration: 150,
          delay: 200,
          yoyo: true,
          repeat: waveRepeat,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.head,
          angle: { from: 0, to: -4 },
          duration: 180,
          delay: 170,
          yoyo: true,
          repeat: 1,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          y: { from: baseY, to: baseY - 5 },
          duration: 190,
          delay: 180,
          yoyo: true,
          repeat: 1,
          ease: 'Sine.easeInOut',
        });
        break;
      }
      case 'point': {
        const hold = Math.max(80, durationMs - 440);
        this.addActionTween({
          targets: character.pawRight,
          angle: -85,
          duration: 200,
          hold,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.head,
          angle: { from: 0, to: 6 },
          duration: 220,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        break;
      }
      case 'search': {
        const repeat = durationMs >= 1100 ? 1 : 0;
        this.addActionTween({
          targets: character.head,
          angle: { from: 0, to: -9 },
          duration: 280,
          yoyo: true,
          repeat,
          ease: 'Sine.easeInOut',
        });
        const magnifier = this.createActionDecor((g) => {
          g.fillStyle(PLACEHOLDER_PALETTE.white, 0.72);
          g.fillCircle(0, 0, 16);
          g.lineStyle(5, PLACEHOLDER_PALETTE.outfitDark, 0.95);
          g.strokeCircle(0, 0, 16);
          g.lineStyle(7, PLACEHOLDER_PALETTE.outline, 0.9);
          g.lineBetween(12, 12, 28, 28);
          g.lineStyle(3, PLACEHOLDER_PALETTE.white, 0.9);
          g.beginPath();
          g.arc(0, 0, 9, Math.PI * 1.05, Math.PI * 1.45);
          g.strokePath();
        });
        magnifier.setPosition(baseX + 50, baseY - 130);
        const sweepDuration = clampNumber(durationMs * 0.34, 240, 420);
        this.addActionTween({
          targets: magnifier,
          x: { from: baseX + 50, to: baseX + 102 },
          duration: sweepDuration,
          yoyo: true,
          repeat,
          ease: 'Sine.easeInOut',
        });
        break;
      }
      case 'celebrate': {
        const jumpDuration = clampNumber(durationMs * 0.22, 170, 300);
        this.addActionTween({
          targets: character.root,
          y: { from: baseY, to: baseY - 38 },
          duration: jumpDuration,
          yoyo: true,
          repeat: 1,
          hold: 40,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.root,
          angle: { from: 0, to: 360 },
          duration: clampNumber(durationMs * 0.5, 360, 650),
          ease: 'Cubic.easeInOut',
        });
        this.addActionTween({
          targets: character.pawLeft,
          angle: 150,
          duration: jumpDuration,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          angle: -150,
          duration: jumpDuration,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.effects?.play('stars', { intensity: 1.15 });
        break;
      }
      case 'wait_confirm': {
        const hold = Math.max(100, durationMs - 680);
        this.addActionTween({
          targets: character.head,
          angle: { from: 0, to: 9 },
          duration: 260,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawLeft,
          x: -30,
          y: 30,
          angle: 140,
          duration: 240,
          hold,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        const question = this.createActionDecorText(
          '?',
          '#8e7bd0',
          42,
          baseX + 74,
          baseY - 136,
        );
        question.setAngle(10);
        this.addActionTween({
          targets: question,
          y: { from: baseY - 136, to: baseY - 150 },
          duration: 420,
          yoyo: true,
          repeat: -1,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: question,
          angle: { from: 10, to: 18 },
          duration: 560,
          yoyo: true,
          repeat: -1,
          ease: 'Sine.easeInOut',
        });
        break;
      }
      case 'dance': {
        const cycles = 3;
        const leg = clampNumber(durationMs / (cycles * 2), 180, 420);
        this.addActionTween({
          targets: character.root,
          x: { from: baseX - 18, to: baseX + 18 },
          duration: leg,
          yoyo: true,
          repeat: cycles - 1,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          angle: { from: -7, to: 7 },
          duration: leg,
          yoyo: true,
          repeat: cycles - 1,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          y: { from: baseY, to: baseY - 10 },
          duration: leg / 2,
          yoyo: true,
          repeat: cycles * 2 - 1,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawLeft,
          angle: { from: character.pawLeftBaseAngle, to: 150 },
          duration: leg,
          yoyo: true,
          repeat: cycles - 1,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          angle: { from: character.pawRightBaseAngle, to: -150 },
          duration: leg,
          yoyo: true,
          repeat: cycles - 1,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.head,
          angle: { from: -8, to: 8 },
          duration: leg,
          yoyo: true,
          repeat: cycles - 1,
          ease: 'Sine.easeInOut',
        });
        const notes = [
          { x: -84, y: -148, symbol: '♪', color: '#8e7bd0', delay: 0 },
          { x: 96, y: -128, symbol: '♫', color: '#ff8f6b', delay: Math.round(leg * 0.6) },
          { x: -112, y: -96, symbol: '♪', color: '#ff9fb5', delay: Math.round(leg * 1.2) },
        ];
        for (const note of notes) {
          const label = this.createActionDecorText(
            note.symbol,
            note.color,
            30,
            baseX + note.x,
            baseY + note.y,
          );
          label.setAlpha(0);
          this.addActionTween({
            targets: label,
            y: { from: baseY + note.y, to: baseY + note.y - 34 },
            alpha: { from: 0, to: 1 },
            duration: Math.max(220, leg),
            delay: note.delay,
            yoyo: true,
            repeat: 1,
            ease: 'Sine.easeInOut',
          });
        }
        break;
      }
      case 'jump': {
        const leg = clampNumber(durationMs * 0.2, 160, 260);
        this.addActionTween({
          targets: character.root,
          scaleY: { from: 1, to: 0.9 },
          scaleX: { from: 1, to: 1.06 },
          duration: Math.round(leg * 0.5),
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          y: { from: baseY, to: baseY - 64 },
          duration: leg,
          delay: Math.round(leg * 0.3),
          yoyo: true,
          repeat: 1,
          ease: 'Quad.easeOut',
        });
        this.addActionTween({
          targets: character.pawLeft,
          angle: 150,
          duration: leg,
          delay: Math.round(leg * 0.3),
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          angle: -150,
          duration: leg,
          delay: Math.round(leg * 0.3),
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.head,
          angle: { from: 0, to: -6 },
          duration: leg,
          delay: Math.round(leg * 0.3),
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        break;
      }
      case 'spin': {
        const half = clampNumber(durationMs * 0.24, 240, 420);
        this.addActionTween({
          targets: character.root,
          scaleX: { from: 1, to: -1 },
          duration: half,
          yoyo: true,
          repeat: 1,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          y: { from: baseY, to: baseY - 12 },
          duration: half,
          yoyo: true,
          repeat: 3,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawLeft,
          angle: 120,
          duration: half,
          yoyo: true,
          repeat: 3,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          angle: -120,
          duration: half,
          yoyo: true,
          repeat: 3,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.head,
          angle: { from: -5, to: 5 },
          duration: half,
          yoyo: true,
          repeat: 3,
          ease: 'Sine.easeInOut',
        });
        break;
      }
      case 'heart': {
        const move = clampNumber(durationMs * 0.22, 240, 360);
        const hold = Math.max(100, durationMs - move * 2 - 160);
        this.addActionTween({
          targets: character.pawLeft,
          x: -16,
          y: 6,
          angle: 128,
          duration: move,
          hold,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          x: 16,
          y: 6,
          angle: -128,
          duration: move,
          hold,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.head,
          angle: { from: 0, to: -8 },
          duration: move,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          scaleY: { from: 1, to: 0.97 },
          duration: move,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        const hearts = [
          { x: -46, y: -144, size: 38, color: '#ff6b9d', delay: Math.round(move * 0.5) },
          { x: 54, y: -132, size: 28, color: '#ff9fb5', delay: Math.round(move * 0.9) },
        ];
        for (const heart of hearts) {
          const label = this.createActionDecorText(
            '♥',
            heart.color,
            heart.size,
            baseX + heart.x,
            baseY + heart.y,
          );
          label.setAlpha(0).setScale(0.6);
          this.addActionTween({
            targets: label,
            y: { from: baseY + heart.y, to: baseY + heart.y - 30 },
            alpha: { from: 0, to: 1 },
            scale: { from: 0.6, to: 1.1 },
            duration: Math.max(240, move),
            delay: heart.delay,
            yoyo: true,
            repeat: 1,
            ease: 'Sine.easeInOut',
          });
        }
        break;
      }
      case 'sleep': {
        character.setBlink(true);
        this.addActionTimer(
          Math.max(80, durationMs - 180),
          () => {
            if (token === this.actionToken) character.setBlink(false);
          },
          token,
        );
        this.addActionTween({
          targets: character.head,
          angle: { from: 0, to: 11 },
          y: { from: headY, to: headY + 8 },
          duration: 420,
          hold: Math.max(200, durationMs - 1100),
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          scaleY: { from: 1, to: 0.96 },
          scaleX: { from: 1, to: 1.02 },
          duration: 520,
          hold: Math.max(200, durationMs - 1200),
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawLeft,
          angle: 12,
          y: 74,
          duration: 380,
          hold: Math.max(200, durationMs - 1000),
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          angle: -12,
          y: 74,
          duration: 380,
          hold: Math.max(200, durationMs - 1000),
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        const zs = [
          { x: 52, y: -118, size: 30, delay: 200 },
          { x: 78, y: -148, size: 24, delay: 600 },
          { x: 102, y: -174, size: 20, delay: 1000 },
        ];
        for (const z of zs) {
          const label = this.createActionDecorText(
            'z',
            '#9b85d6',
            z.size,
            baseX + z.x,
            baseY + z.y,
          );
          label.setAlpha(0);
          this.addActionTween({
            targets: label,
            y: { from: baseY + z.y, to: baseY + z.y - 20 },
            alpha: { from: 0, to: 1 },
            duration: 520,
            delay: z.delay,
            yoyo: true,
            ease: 'Sine.easeInOut',
          });
        }
        break;
      }
      case 'stretch': {
        const up = clampNumber(durationMs * 0.3, 300, 520);
        const hold = Math.max(120, durationMs - up * 2 - 160);
        this.addActionTween({
          targets: character.root,
          scaleY: { from: 1, to: 1.12 },
          scaleX: { from: 1, to: 0.94 },
          y: { from: baseY, to: baseY - 14 },
          duration: up,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawLeft,
          angle: 158,
          y: 46,
          duration: up,
          hold,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          angle: -158,
          y: 46,
          duration: up,
          hold,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.head,
          angle: { from: 0, to: -4 },
          y: { from: headY, to: headY - 8 },
          duration: up,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        const yawn = this.createActionDecorText('～', '#8e7bd0', 30, baseX + 56, baseY - 132);
        yawn.setAlpha(0);
        this.addActionTween({
          targets: yawn,
          y: { from: baseY - 132, to: baseY - 148 },
          alpha: { from: 0, to: 1 },
          duration: up,
          delay: up,
          yoyo: true,
          repeat: 1,
          ease: 'Sine.easeInOut',
        });
        break;
      }
      case 'bow': {
        const lean = clampNumber(durationMs * 0.24, 260, 420);
        const hold = Math.max(160, durationMs - lean * 2 - 200);
        this.addActionTween({
          targets: character.root,
          angle: { from: 0, to: 16 },
          duration: lean,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.head,
          angle: { from: 0, to: 14 },
          y: { from: headY, to: headY + 10 },
          duration: lean,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawLeft,
          angle: 10,
          x: -40,
          y: 58,
          duration: lean,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          angle: -10,
          x: 40,
          y: 58,
          duration: lean,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        break;
      }
      case 'sing': {
        character.setBlink(true);
        this.addActionTimer(
          Math.max(80, durationMs - 220),
          () => {
            if (token === this.actionToken) character.setBlink(false);
          },
          token,
        );
        const leg = clampNumber(durationMs / 6, 220, 420);
        this.addActionTween({
          targets: character.root,
          angle: { from: -5, to: 5 },
          duration: leg,
          yoyo: true,
          repeat: 2,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          y: { from: baseY, to: baseY - 8 },
          duration: leg,
          yoyo: true,
          repeat: 2,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.head,
          angle: { from: -7, to: 7 },
          duration: leg,
          yoyo: true,
          repeat: 2,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          x: 34,
          y: 0,
          angle: -148,
          duration: 240,
          hold: Math.max(300, durationMs - 700),
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.pawLeft,
          angle: { from: character.pawLeftBaseAngle, to: 120 },
          duration: leg,
          yoyo: true,
          repeat: 2,
          ease: 'Sine.easeInOut',
        });
        const notes = [
          { x: -82, y: -150, symbol: '♪', color: '#8e7bd0', delay: 160 },
          { x: 84, y: -136, symbol: '♫', color: '#ff8f6b', delay: Math.round(leg * 0.8) },
          { x: -58, y: -172, symbol: '♬', color: '#ff9fb5', delay: Math.round(leg * 1.4) },
          { x: 104, y: -168, symbol: '♪', color: '#8e7bd0', delay: Math.round(leg * 2) },
        ];
        for (const note of notes) {
          const label = this.createActionDecorText(
            note.symbol,
            note.color,
            28,
            baseX + note.x,
            baseY + note.y,
          );
          label.setAlpha(0);
          this.addActionTween({
            targets: label,
            y: { from: baseY + note.y, to: baseY + note.y - 30 },
            alpha: { from: 0, to: 1 },
            duration: Math.max(240, leg),
            delay: note.delay,
            yoyo: true,
            repeat: 1,
            ease: 'Sine.easeInOut',
          });
        }
        break;
      }
      case 'clap': {
        const half = clampNumber(durationMs * 0.12, 110, 180);
        this.addActionTween({
          targets: character.pawLeft,
          x: { from: character.pawLeftBaseX, to: -14 },
          y: { from: character.pawLeftBaseY, to: 16 },
          angle: { from: character.pawLeftBaseAngle, to: 132 },
          duration: half,
          yoyo: true,
          repeat: 4,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          x: { from: character.pawRightBaseX, to: 14 },
          y: { from: character.pawRightBaseY, to: 16 },
          angle: { from: character.pawRightBaseAngle, to: -132 },
          duration: half,
          yoyo: true,
          repeat: 4,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          y: { from: baseY, to: baseY - 7 },
          duration: half,
          yoyo: true,
          repeat: 4,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.head,
          angle: { from: -4, to: 4 },
          duration: half,
          yoyo: true,
          repeat: 4,
          ease: 'Sine.easeInOut',
        });
        const sparks = [
          { x: -50, y: -136, delay: 0 },
          { x: 54, y: -150, delay: half },
        ];
        for (const spark of sparks) {
          const label = this.createActionDecorText(
            '✦',
            '#ffc857',
            24,
            baseX + spark.x,
            baseY + spark.y,
          );
          label.setAlpha(0);
          this.addActionTween({
            targets: label,
            scale: { from: 0.6, to: 1.15 },
            alpha: { from: 0, to: 1 },
            duration: half * 2,
            delay: spark.delay,
            yoyo: true,
            repeat: 1,
            ease: 'Sine.easeInOut',
          });
        }
        break;
      }
      case 'think': {
        const move = clampNumber(durationMs * 0.24, 240, 380);
        const hold = Math.max(140, durationMs - move * 2 - 200);
        this.addActionTween({
          targets: character.pawRight,
          x: 22,
          y: 2,
          angle: -150,
          duration: move,
          hold,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.head,
          angle: { from: 0, to: -9 },
          y: { from: headY, to: headY + 2 },
          duration: move,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          scaleY: { from: 1, to: 0.97 },
          duration: move,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        const question = this.createActionDecorText(
          '?',
          '#8e7bd0',
          38,
          baseX + 70,
          baseY - 142,
        );
        question.setAlpha(0).setAngle(8);
        this.addActionTween({
          targets: question,
          y: { from: baseY - 142, to: baseY - 156 },
          alpha: { from: 0, to: 1 },
          duration: 360,
          delay: Math.round(move * 0.6),
          yoyo: true,
          repeat: 2,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: question,
          angle: { from: 8, to: 16 },
          duration: 460,
          yoyo: true,
          repeat: 2,
          ease: 'Sine.easeInOut',
        });
        break;
      }
      case 'shy': {
        const move = clampNumber(durationMs * 0.22, 220, 340);
        const hold = Math.max(160, durationMs - move * 2 - 220);
        this.addActionTween({
          targets: character.pawLeft,
          x: -22,
          y: -4,
          angle: 140,
          duration: move,
          hold,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          x: 22,
          y: -4,
          angle: -140,
          duration: move,
          hold,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.head,
          angle: { from: 0, to: 8 },
          y: { from: headY, to: headY + 5 },
          duration: move,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          angle: { from: 0, to: 3 },
          duration: move * 0.8,
          yoyo: true,
          repeat: 2,
          ease: 'Sine.easeInOut',
        });
        const hearts = [
          { x: -44, y: -136, size: 22, color: '#ff9fb5', delay: Math.round(move * 0.7) },
          { x: 48, y: -150, size: 18, color: '#ff6b9d', delay: Math.round(move * 1.3) },
        ];
        for (const heart of hearts) {
          const label = this.createActionDecorText(
            '♥',
            heart.color,
            heart.size,
            baseX + heart.x,
            baseY + heart.y,
          );
          label.setAlpha(0);
          this.addActionTween({
            targets: label,
            y: { from: baseY + heart.y, to: baseY + heart.y - 24 },
            alpha: { from: 0, to: 1 },
            duration: move * 1.6,
            delay: heart.delay,
            yoyo: true,
            repeat: 1,
            ease: 'Sine.easeInOut',
          });
        }
        break;
      }
      case 'angry': {
        const stomp = clampNumber(durationMs * 0.12, 90, 150);
        this.addActionTween({
          targets: character.root,
          x: { from: baseX - 7, to: baseX + 7 },
          duration: stomp,
          yoyo: true,
          repeat: 5,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          scaleY: { from: 1, to: 0.94 },
          scaleX: { from: 1, to: 1.04 },
          duration: stomp,
          yoyo: true,
          repeat: 2,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.head,
          angle: { from: -5, to: 5 },
          duration: stomp * 1.4,
          yoyo: true,
          repeat: 3,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawLeft,
          x: -50,
          y: 46,
          angle: 58,
          duration: 200,
          hold: Math.max(200, durationMs - 500),
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          x: 50,
          y: 46,
          angle: -58,
          duration: 200,
          hold: Math.max(200, durationMs - 500),
          yoyo: true,
          ease: 'Back.easeOut',
        });
        const vein = this.createActionDecor((g) => {
          const p = PLACEHOLDER_PALETTE;
          g.lineStyle(5, p.anger, 0.95);
          g.lineBetween(48, -138, 64, -122);
          g.lineBetween(64, -138, 48, -122);
          g.lineBetween(68, -126, 82, -112);
          g.lineBetween(82, -126, 68, -112);
        });
        vein.setPosition(baseX, baseY);
        this.addActionTween({
          targets: vein,
          scale: { from: 0.75, to: 1.15 },
          duration: 180,
          delay: 160,
          yoyo: true,
          repeat: 2,
          ease: 'Sine.easeInOut',
        });
        break;
      }
      case 'cry': {
        const rub = clampNumber(durationMs * 0.12, 130, 220);
        this.addActionTween({
          targets: character.head,
          angle: { from: 0, to: 10 },
          y: { from: headY, to: headY + 8 },
          duration: 280,
          hold: Math.max(200, durationMs - 800),
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawLeft,
          x: -24,
          y: -8,
          angle: 136,
          duration: 180,
          yoyo: true,
          repeat: 4,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          x: 24,
          y: -8,
          angle: -136,
          duration: 180,
          delay: 90,
          yoyo: true,
          repeat: 4,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          x: { from: baseX - 3, to: baseX + 3 },
          duration: rub,
          yoyo: true,
          repeat: 4,
          ease: 'Sine.easeInOut',
        });
        const tears = [
          { x: -26, delay: 180 },
          { x: 26, delay: 360 },
        ];
        for (const tear of tears) {
          const drop = this.createActionDecor((g) => {
            g.fillStyle(PLACEHOLDER_PALETTE.tear, 0.95);
            g.fillCircle(0, 6, 5);
            g.fillTriangle(-4.5, 2, 4.5, 2, 0, -9);
          });
          drop.setPosition(baseX + tear.x, baseY - 26);
          drop.setAlpha(0);
          this.addActionTween({
            targets: drop,
            y: { from: baseY - 26, to: baseY + 14 },
            alpha: { from: 0, to: 0.95 },
            duration: 520,
            delay: tear.delay,
            yoyo: true,
            repeat: 1,
            ease: 'Sine.easeIn',
          });
        }
        break;
      }
      case 'eat': {
        const bite = clampNumber(durationMs * 0.16, 180, 280);
        this.addActionTween({
          targets: character.pawRight,
          x: 22,
          y: 2,
          angle: -146,
          duration: bite,
          yoyo: true,
          repeat: 4,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.head,
          y: { from: headY, to: headY + 4 },
          angle: { from: 0, to: 4 },
          duration: bite,
          yoyo: true,
          repeat: 4,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          scaleY: { from: 1, to: 0.97 },
          duration: bite,
          yoyo: true,
          repeat: 4,
          ease: 'Sine.easeInOut',
        });
        const cookie = this.createActionDecor((g) => {
          const p = PLACEHOLDER_PALETTE;
          g.fillStyle(p.starGold, 1);
          g.fillCircle(0, 0, 17);
          g.fillStyle(p.outfitDark, 0.9);
          g.fillCircle(-6, -5, 2.4);
          g.fillCircle(7, -2, 2.2);
          g.fillCircle(1, 7, 2.2);
          g.fillCircle(-4, 8, 1.8);
        });
        cookie.setPosition(baseX + 38, baseY - 82);
        this.addActionTween({
          targets: cookie,
          scale: { from: 1, to: 0.35 },
          alpha: { from: 1, to: 0 },
          duration: bite * 2,
          delay: bite,
          yoyo: true,
          repeat: 2,
          ease: 'Sine.easeInOut',
        });
        break;
      }
      case 'salute': {
        const raise = clampNumber(durationMs * 0.16, 170, 260);
        const hold = Math.max(180, durationMs - raise * 2 - 200);
        this.addActionTween({
          targets: character.pawRight,
          x: 30,
          y: -8,
          angle: -158,
          duration: raise,
          hold,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.root,
          scaleY: { from: 1, to: 1.04 },
          duration: raise,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.head,
          angle: { from: 0, to: -3 },
          duration: raise,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawLeft,
          x: -58,
          y: 62,
          angle: 12,
          duration: raise,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        break;
      }
      case 'sneeze': {
        this.addActionTween({
          targets: character.head,
          angle: { from: 0, to: -14 },
          y: { from: headY, to: headY - 6 },
          duration: 240,
          hold: 120,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          x: { from: baseX - 6, to: baseX + 6 },
          duration: 70,
          delay: 300,
          yoyo: true,
          repeat: 3,
          ease: 'Sine.easeInOut',
        });
        this.addActionTween({
          targets: character.pawLeft,
          angle: 130,
          duration: 180,
          delay: 280,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          angle: -130,
          duration: 180,
          delay: 280,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        const achoo = this.createActionDecorText(
          '阿嚏！',
          '#ff6b9d',
          26,
          baseX + 62,
          baseY - 146,
        );
        achoo.setAlpha(0).setAngle(-8);
        this.addActionTween({
          targets: achoo,
          alpha: { from: 0, to: 1 },
          scale: { from: 0.7, to: 1.1 },
          duration: 220,
          delay: 320,
          yoyo: true,
          repeat: 1,
          ease: 'Back.easeOut',
        });
        break;
      }
      case 'pose': {
        const move = clampNumber(durationMs * 0.16, 180, 260);
        const hold = Math.max(240, durationMs - move * 2 - 260);
        this.addActionTween({
          targets: character.pawRight,
          x: 42,
          y: -10,
          angle: -162,
          duration: move,
          hold,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.pawLeft,
          x: -50,
          y: 48,
          angle: 62,
          duration: move,
          hold,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.root,
          angle: { from: 0, to: -5 },
          duration: move,
          hold,
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.head,
          angle: { from: 0, to: 7 },
          duration: move,
          hold,
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        const shine = this.createActionDecorText(
          '★',
          '#ffc857',
          34,
          baseX + 68,
          baseY - 136,
        );
        shine.setAlpha(0);
        this.addActionTween({
          targets: shine,
          scale: { from: 0.5, to: 1.2 },
          alpha: { from: 0, to: 1 },
          duration: 260,
          delay: Math.round(move * 0.8),
          yoyo: true,
          repeat: 2,
          ease: 'Sine.easeInOut',
        });
        this.addActionTimer(
          Math.round(durationMs * 0.5),
          () => {
            if (token !== this.actionToken) return;
            character.setBlink(true);
            this.addActionTimer(
              140,
              () => {
                if (token === this.actionToken) character.setBlink(false);
              },
              token,
            );
          },
          token,
        );
        break;
      }
      case 'backflip': {
        const flip = clampNumber(durationMs * 0.66, 620, 960);
        this.addActionTween({
          targets: character.root,
          angle: { from: 0, to: 360 },
          duration: flip,
          ease: 'Cubic.easeInOut',
        });
        this.addActionTween({
          targets: character.root,
          y: { from: baseY, to: baseY - 88 },
          duration: Math.round(flip * 0.5),
          yoyo: true,
          ease: 'Quad.easeOut',
        });
        this.addActionTween({
          targets: character.pawLeft,
          angle: 155,
          duration: Math.round(flip * 0.4),
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.pawRight,
          angle: -155,
          duration: Math.round(flip * 0.4),
          yoyo: true,
          ease: 'Back.easeOut',
        });
        this.addActionTween({
          targets: character.head,
          scaleY: { from: 1, to: 0.94 },
          duration: Math.round(flip * 0.5),
          yoyo: true,
          ease: 'Sine.easeInOut',
        });
        break;
      }
      case 'idle':
      default: {
        this.addActionTween({
          targets: character.root,
          scaleY: { from: 1, to: 0.94 },
          scaleX: { from: 1, to: 1.04 },
          duration: 160,
          yoyo: true,
          repeat: 1,
          ease: 'Sine.easeInOut',
        });
        break;
      }
    }
  }

  private finishAction(): void {
    if (this.sceneDestroyed) return;
    this.cancelAction();
    this.startIdleLoop();
  }

  /** 取消当前动作并恢复中立姿态；不自动重启待机（由调用方决定） */
  private cancelAction(): void {
    this.actionToken += 1;
    for (const timer of this.actionTimers) {
      try {
        timer.remove(false);
      } catch {
        // 忽略已触发计时器
      }
    }
    this.actionTimers.clear();
    for (const tween of this.actionTweens) {
      try {
        tween.stop();
      } catch {
        // 忽略已移除补间
      }
    }
    this.actionTweens.clear();
    for (const decor of this.actionDecor) {
      try {
        decor.destroy();
      } catch {
        // 忽略已销毁装饰对象
      }
    }
    this.actionDecor = [];

    if (this.atlasSprite) {
      try {
        this.atlasSprite.stop();
      } catch {
        // 忽略已停止动画
      }
      this.atlasSprite.setVisible(false);
    }
    if (this.modelRuntime) {
      // 模型模式：停止模型动作层并保持占位角色隐藏，待机由模型 idle motion 接管
      try {
        this.modelRuntime.stopAction();
      } catch {
        // 忽略已销毁运行时
      }
      this.character?.setVisible(false);
    } else {
      this.character?.setVisible(true);
      this.character?.resetPose();
    }
    this.actionActive = false;
    this.actionName = null;
  }

  // ── 资源清理 ───────────────────────────────────────────────────────────

  private handleSceneShutdown(): void {
    this.cleanupResources();
  }

  private removeDomListeners(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointermove', this.handleWindowPointerMove);
      window.removeEventListener('pointerup', this.handleWindowPointerUp);
      window.removeEventListener('pointercancel', this.handleWindowPointerCancel);
      window.removeEventListener('blur', this.handleWindowPointerCancel);
    }
    if (this.canvasElement) {
      try {
        this.canvasElement.removeEventListener('contextmenu', this.handleContextMenu);
      } catch {
        // 忽略已失效画布
      }
      this.canvasElement = null;
    }
  }

  private cleanupResources(): void {
    if (this.resourcesCleaned) return;
    this.resourcesCleaned = true;
    this.sceneDestroyed = true;
    this.created = false;

    this.cancelDragState();
    this.removeDomListeners();
    this.stopSpeakingTimerOnly();
    this.stopIdleLoop();
    if (this.idleThresholdTimer) {
      try {
        this.idleThresholdTimer.remove(false);
      } catch {
        // 忽略已触发计时器
      }
      this.idleThresholdTimer = null;
    }
    this.cancelAction();

    try {
      this.effects?.destroy();
    } catch {
      // 忽略特效层销毁异常
    }
    this.effects = null;
    try {
      this.character?.destroy();
    } catch {
      // 忽略角色销毁异常
    }
    this.character = null;
    try {
      this.atlasSprite?.destroy();
    } catch {
      // 忽略图集精灵销毁异常
    }
    this.atlasSprite = null;
    this.modelSetupToken += 1;
    try {
      this.modelRuntime?.destroy();
    } catch {
      // 忽略模型运行时销毁异常
    }
    this.modelRuntime = null;
    try {
      this.hitZone?.destroy();
    } catch {
      // 忽略命中区域销毁异常
    }
    this.hitZone = null;
    this.pendingAction = null;
    this.pendingEffects = [];

    try {
      this.tweens?.killAll();
    } catch {
      // 场景已销毁时忽略
    }
    try {
      this.events?.off(Phaser.Scenes.Events.SHUTDOWN, this.handleSceneShutdown, this);
    } catch {
      // 场景已销毁时忽略
    }
    try {
      this.time?.removeAllEvents();
    } catch {
      // 场景已销毁时忽略
    }
    try {
      this.input?.removeAllListeners();
    } catch {
      // 场景已销毁时忽略
    }
  }

  // ── 杂项 ───────────────────────────────────────────────────────────────

  private nextRandom(): number {
    this.randomState = (Math.imul(this.randomState, 1664525) + 1013904223) >>> 0;
    return this.randomState / 0x100000000;
  }

  private randomRange(min: number, max: number): number {
    return min + (max - min) * this.nextRandom();
  }
}
