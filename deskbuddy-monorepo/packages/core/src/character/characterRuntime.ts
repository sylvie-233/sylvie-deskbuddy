import type {
  CharacterExpression,
  CharacterModelDocument,
  CharacterMotion,
  CharacterMotionEvent,
  CharacterParameterDef,
  PetEmotion,
} from '@deskbuddy/types';
import { clamp } from '../guards';
import {
  advanceMotionEvents,
  computeMotionFadeWeight,
  createMotionEventCursor,
  evaluateTrackKeys,
  getMotionTotalDurationMs,
  pickMotionForAction,
  resetMotionEventCursor,
  resolveIdleMotion,
  type MotionEventCursor,
  type MotionSelectContext,
} from './motionMixer';
import {
  applyExpressionParameters,
  ExpressionMixer,
  findExpressionForEmotion,
} from './expressionMixer';
import { SpeakingMouthState } from './mouth';
import { AutoBlinkState } from './blink';
import { PhysicsSimulator, type PhysicsSimulatorSnapshot } from './physics';
import {
  compileCharacterModel,
  createPoseBuffers,
  evaluateCharacterPose,
  type CharacterPoseResult,
  type CompiledCharacterModel,
  type PoseBuffers,
} from './pose';

export interface CharacterRuntimeOptions {
  /** 加权随机与眨眼间隔使用的随机源，返回 [0,1)；默认 Math.random */
  random?: () => number;
  /** 说话口型语速倍率（默认 1，与桌面运行时一致） */
  speechSpeed?: number;
}

/** 参数层调试快照：记录每一层实际写入的参数值及最终 clamp 结果（复用对象，勿长期持有） */
export interface CharacterParameterLayerSnapshot {
  base: Record<string, number>;
  idle: Record<string, number>;
  expression: Record<string, number>;
  action: Record<string, number>;
  physics: Record<string, number>;
  mouth: Record<string, number>;
  blink: Record<string, number>;
  final: Record<string, number>;
  clamped: string[];
}

export interface ActiveActionInfo {
  motionId: string;
  action: string;
  elapsedMs: number;
  totalDurationMs: number;
  weight: number;
}

export interface CharacterUpdateResult {
  /** 最终参数值（复用内部对象，调用方不要长期持有） */
  parameters: Record<string, number>;
  /** 本帧触发的事件（effect 与 expression，按发生顺序） */
  events: CharacterMotionEvent[];
  /** 各层参数来源与最终值（复用内部对象，供编辑器调试面板读取） */
  layers: CharacterParameterLayerSnapshot;
}

interface ActiveActionState {
  motion: CharacterMotion;
  elapsedMs: number;
  totalDurationMs: number;
  cursor: MotionEventCursor;
}

/**
 * 纯逻辑角色参数状态：汇总 6 层优先级（基础值 → 待机动作 → 表情 → 动作 → 外部覆盖 → clamp），
 * 管理待机/动作播放、动作事件、表情淡入淡出、自动眨眼、说话口型与物理模拟。
 * 不接触 Phaser / Electron / DOM，可直接被编辑器预演与单测复用。
 */
export class CharacterParameterState {
  readonly document: CharacterModelDocument;
  readonly compiled: CompiledCharacterModel;
  readonly parameterDefs: Map<string, CharacterParameterDef>;
  readonly parameterDefaults: Record<string, number>;
  readonly idleMotion: CharacterMotion | null;

  private readonly random: () => number;
  private readonly params: Record<string, number>;
  private readonly expressionMixer = new ExpressionMixer();
  private readonly mouthState = new SpeakingMouthState();
  private readonly blink: AutoBlinkState;
  private readonly physics: PhysicsSimulator;
  private readonly physicsOutput: Record<string, number> = {};
  private readonly poseBuffers: PoseBuffers;

  private idleElapsedMs = 0;
  private idleCursor: MotionEventCursor = createMotionEventCursor();
  private activeAction: ActiveActionState | null = null;
  private persistentExpressionId: string | null = null;
  private actionExpressionId: string | null = null;
  private lastEvents: CharacterMotionEvent[] = [];
  private speechSpeed = 1;
  private readonly layers: CharacterParameterLayerSnapshot = {
    base: {},
    idle: {},
    expression: {},
    action: {},
    physics: {},
    mouth: {},
    blink: {},
    final: {},
    clamped: [],
  };

  constructor(document: CharacterModelDocument, options: CharacterRuntimeOptions = {}) {
    this.document = document;
    this.compiled = compileCharacterModel(document);
    this.parameterDefs = this.compiled.parameters;
    this.parameterDefaults = this.compiled.parameterDefaults;
    this.random = options.random ?? Math.random;
    this.idleMotion = resolveIdleMotion(document);
    this.params = {};
    for (const def of document.parameters) this.params[def.id] = def.default;
    this.blink = new AutoBlinkState(document.defaults, this.random, {
      hasEyeParameter: this.parameterDefs.has('eyeOpenLeft') || this.parameterDefs.has('eyeOpenRight'),
    });
    this.physics = new PhysicsSimulator(document.parameters, document.physics);
    this.poseBuffers = createPoseBuffers(this.compiled);
    if (options.speechSpeed !== undefined) this.setSpeechSpeed(options.speechSpeed);
    this.fillDefaultLayers();
  }

  /** 当前参数值（最近一次 update 的结果；构造时为默认值） */
  get parameters(): Readonly<Record<string, number>> {
    return this.params;
  }

  get speaking(): boolean {
    return this.mouthState.isSpeaking;
  }

  get currentAction(): string | null {
    return this.activeAction?.motion.action ?? null;
  }

  get currentMotionId(): string | null {
    return this.activeAction?.motion.id ?? null;
  }

  get idleMotionId(): string | null {
    return this.idleMotion?.id ?? null;
  }

  get activeExpressionId(): string | null {
    return this.expressionMixer.activeExpression?.expression.id ?? null;
  }

  /** 目标表情 id（动作表情事件优先于外部/情绪表情） */
  get targetExpressionId(): string | null {
    return this.actionExpressionId ?? this.persistentExpressionId;
  }

  get activeActionInfo(): ActiveActionInfo | null {
    const action = this.activeAction;
    if (!action) return null;
    return {
      motionId: action.motion.id,
      action: action.motion.action,
      elapsedMs: action.elapsedMs,
      totalDurationMs: action.totalDurationMs,
      weight: computeMotionFadeWeight(action.elapsedMs, action.motion),
    };
  }

  /** 物理项实时 x/v 快照（调试用） */
  get physicsStates(): readonly PhysicsSimulatorSnapshot[] {
    return this.physics.snapshot();
  }

  get blinkActiveState(): boolean {
    return this.blink.blinkActive;
  }

  /** 各层参数来源快照（基础/待机/表情/动作/物理/口型/眨眼/最终值/被 clamp 的参数） */
  get layerSnapshot(): Readonly<CharacterParameterLayerSnapshot> {
    return this.layers;
  }

  get speechSpeedValue(): number {
    return this.speechSpeed;
  }

  /** 设置说话口型语速倍率（>0 的有限数字，非法值回退为 1） */
  setSpeechSpeed(speed: number): void {
    this.speechSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1;
  }

  get events(): readonly CharacterMotionEvent[] {
    return this.lastEvents;
  }

  /** 当前说话的 mouthOpen 目标开合度；未说话返回 null */
  get speakingMouthOpenness(): number | null {
    return this.mouthState.openness;
  }

  /**
   * 播放动作：按 action 与上下文从 motions 中筛选并加权随机。
   * action === 'idle' 时停止当前动作回到待机并返回 true；找不到动作返回 false 且不打断当前动作。
   */
  playAction(action: string, context: MotionSelectContext = {}): boolean {
    if (action === 'idle') {
      this.clearAction();
      return true;
    }
    const motion = pickMotionForAction(this.document.motions, action, {
      ...context,
      random: context.random ?? this.random,
    });
    if (!motion) return false;
    this.startAction(motion);
    return true;
  }

  /** 按 motion id 播放；id 对应待机动作时等价于回到待机 */
  playMotion(motionId: string): boolean {
    const motion = this.document.motions.find((entry) => entry.id === motionId);
    if (!motion) return false;
    if (motion === this.idleMotion || (motion.action === 'idle' && motion.id === this.idleMotion?.id)) {
      this.clearAction();
      return true;
    }
    this.startAction(motion);
    return true;
  }

  /** 仅停止当前动作层（保留待机、表情与物理状态）；旧动作立即切回（动作替换即淡入新动作） */
  stopAction(): void {
    this.clearAction();
  }

  /** 回到待机：清空当前动作与其表情事件，保留外部表情、待机相位与物理状态 */
  resetToIdle(): void {
    this.clearAction();
  }

  /** 设置持久表情（null 清除）；找不到 id 返回 false 且不改变现状 */
  setExpression(expressionId: string | null): boolean {
    if (expressionId === null) {
      this.persistentExpressionId = null;
      this.actionExpressionId = null;
      this.syncExpressionTarget();
      return true;
    }
    const expression = this.document.expressions.find((entry) => entry.id === expressionId);
    if (!expression) return false;
    this.persistentExpressionId = expression.id;
    this.actionExpressionId = null;
    this.syncExpressionTarget();
    return true;
  }

  /** 按 PetEmotion 映射到模型表情；没有匹配时清除表情（仅保留默认值+动作） */
  setEmotion(emotion: PetEmotion | null): CharacterExpression | null {
    if (emotion === null) {
      this.setExpression(null);
      return null;
    }
    const expression = findExpressionForEmotion(this.document.expressions, emotion);
    if (!expression) {
      this.setExpression(null);
      return null;
    }
    this.setExpression(expression.id);
    return expression;
  }

  setSpeaking(speaking: boolean): void {
    this.mouthState.setSpeaking(speaking);
  }

  reset(): void {
    this.activeAction = null;
    this.actionExpressionId = null;
    this.persistentExpressionId = null;
    this.expressionMixer.reset();
    this.idleElapsedMs = 0;
    resetMotionEventCursor(this.idleCursor);
    this.mouthState.reset();
    this.blink.reset();
    this.physics.reset();
    this.lastEvents = [];
    for (const def of this.document.parameters) this.params[def.id] = def.default;
    this.fillDefaultLayers();
  }

  /**
   * 推进 deltaMs 毫秒，返回最终参数与触发事件。结果对象与事件数组会复用内部缓冲。
   */
  update(deltaMs: number): CharacterUpdateResult {
    const dt = Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs : 0;
    const fired: CharacterMotionEvent[] = [];

    // 1) 推进时间轴与事件
    const idle = this.idleMotion;
    let idleLocalMs = 0;
    let idleWeight = 0;
    if (idle) {
      const prevIdle = this.idleElapsedMs;
      const nextIdle = prevIdle + dt;
      const idleEvents = advanceMotionEvents(idle, this.idleCursor, prevIdle, nextIdle, {
        loop: true,
      });
      this.idleElapsedMs = nextIdle;
      idleLocalMs = idle.durationMs > 0 ? nextIdle % idle.durationMs : 0;
      idleWeight = computeMotionFadeWeight(nextIdle, idle, { forceInfiniteLoop: true });
      for (const event of idleEvents) {
        if (event.type === 'expression') {
          if (this.document.expressions.some((entry) => entry.id === event.expressionId)) {
            this.persistentExpressionId = event.expressionId;
          }
        }
        fired.push(event);
      }
    }

    let actionLocalMs = 0;
    let actionWeight = 0;
    if (this.activeAction) {
      const action = this.activeAction;
      const prevElapsed = action.elapsedMs;
      const nextElapsed = prevElapsed + dt;
      const loop = action.motion.loop === true;
      const actionEvents = advanceMotionEvents(
        action.motion,
        action.cursor,
        prevElapsed,
        nextElapsed,
        {
          loop,
          totalDurationMs: action.totalDurationMs,
        },
      );
      action.elapsedMs = nextElapsed;
      for (const event of actionEvents) {
        if (event.type === 'expression') {
          if (this.document.expressions.some((entry) => entry.id === event.expressionId)) {
            this.actionExpressionId = event.expressionId;
          }
        }
        fired.push(event);
      }
      if (Number.isFinite(action.totalDurationMs) && nextElapsed >= action.totalDurationMs) {
        // 动作结束：本帧起回落至待机，其表情事件一并失效
        this.activeAction = null;
        this.actionExpressionId = null;
      } else {
        const duration = action.motion.durationMs;
        actionLocalMs = loop && duration > 0 ? nextElapsed % duration : Math.min(nextElapsed, duration);
        actionWeight = computeMotionFadeWeight(nextElapsed, action.motion);
      }
    }
    this.syncExpressionTarget();
    this.expressionMixer.update(dt);

    // 2) 基础值
    const layers = this.layers;
    clearRecord(layers.base);
    clearRecord(layers.idle);
    clearRecord(layers.expression);
    clearRecord(layers.action);
    clearRecord(layers.physics);
    clearRecord(layers.mouth);
    clearRecord(layers.blink);
    clearRecord(layers.final);
    layers.clamped.length = 0;
    for (const def of this.document.parameters) {
      this.params[def.id] = def.default;
      layers.base[def.id] = def.default;
    }

    // 3) 待机动作层
    if (idle && idleWeight > 0) {
      this.applyMotionTracks(this.params, idle, idleLocalMs, idleWeight, layers.idle);
    }

    // 4) 表情层
    const activeExpression = this.expressionMixer.activeExpression;
    if (activeExpression && activeExpression.weight > 0) {
      applyExpressionParameters(
        this.params,
        activeExpression.expression,
        activeExpression.weight,
        this.parameterDefs,
      );
      for (const [parameterId, targetRaw] of Object.entries(activeExpression.expression.parameters)) {
        const def = this.parameterDefs.get(parameterId);
        if (!def || !Number.isFinite(targetRaw)) continue;
        layers.expression[parameterId] = this.params[parameterId] ?? def.default;
      }
    }

    // 5) 动作层
    if (this.activeAction && actionWeight > 0) {
      this.applyMotionTracks(
        this.params,
        this.activeAction.motion,
        actionLocalMs,
        actionWeight,
        layers.action,
      );
    }

    // 6) 物理输出（基于外部覆盖之前的层值求 drive；先写物理，再写口型/眨眼保证顶层覆盖）
    if (this.physics.entryCount > 0) {
      this.physics.step(dt, this.params, this.physicsOutput);
      for (const outputId of this.physics.outputParameters) {
        const value = this.physicsOutput[outputId];
        if (typeof value === 'number') {
          this.params[outputId] = value;
          layers.physics[outputId] = value;
        }
      }
    }

    // 7) 说话口型覆盖（语速倍率只影响口型推进，不改变其他参数）
    const mouthOpenness = this.mouthState.update(dt * this.speechSpeed);
    if (mouthOpenness !== null && this.parameterDefs.has('mouthOpen')) {
      this.params.mouthOpen = mouthOpenness;
      layers.mouth.mouthOpen = mouthOpenness;
    }

    // 8) 自动眨眼覆盖
    const eyeOpenness = this.blink.update(dt);
    if (eyeOpenness !== null) {
      if (this.parameterDefs.has('eyeOpenLeft')) {
        this.params.eyeOpenLeft = eyeOpenness;
        layers.blink.eyeOpenLeft = eyeOpenness;
      }
      if (this.parameterDefs.has('eyeOpenRight')) {
        this.params.eyeOpenRight = eyeOpenness;
        layers.blink.eyeOpenRight = eyeOpenness;
      }
    }

    // 9) Clamp
    for (const def of this.document.parameters) {
      const before = this.params[def.id] ?? def.default;
      const value = clamp(before, def.min, def.max);
      if (value !== before) layers.clamped.push(def.id);
      this.params[def.id] = value;
      layers.final[def.id] = value;
    }

    this.lastEvents = fired;
    return { parameters: this.params, events: fired, layers };
  }

  /** 求值当前参数对应的变形器姿态与网格顶点（模型设计坐标 y 向上） */
  evaluatePose(): CharacterPoseResult {
    return evaluateCharacterPose(this.compiled, this.params, this.poseBuffers);
  }

  private startAction(motion: CharacterMotion): void {
    this.activeAction = {
      motion,
      elapsedMs: 0,
      totalDurationMs: getMotionTotalDurationMs(motion),
      cursor: createMotionEventCursor(),
    };
    this.actionExpressionId = null;
    this.syncExpressionTarget();
  }

  private clearAction(): void {
    if (!this.activeAction && this.actionExpressionId === null) return;
    this.activeAction = null;
    this.actionExpressionId = null;
    this.syncExpressionTarget();
  }

  private syncExpressionTarget(): void {
    const targetId = this.actionExpressionId ?? this.persistentExpressionId;
    const expression =
      targetId === null
        ? null
        : this.document.expressions.find((entry) => entry.id === targetId) ?? null;
    this.expressionMixer.setTarget(expression);
  }

  private applyMotionTracks(
    layer: Record<string, number>,
    motion: CharacterMotion,
    timeMs: number,
    weight: number,
    trace?: Record<string, number>,
  ): void {
    // 先 override 后 add，保证叠加轨道作用在覆盖结果之上
    for (let pass = 0; pass < 2; pass += 1) {
      const wantAdd = pass === 1;
      for (const track of motion.tracks) {
        const isAdd = track.mode === 'add';
        if (isAdd !== wantAdd) continue;
        const def = this.parameterDefs.get(track.parameter);
        if (!def) continue;
        const target = evaluateTrackKeys(track.keys, timeMs);
        if (target === null) continue;
        const lower = layer[track.parameter] ?? def.default;
        const next = isAdd
          ? lower + target * weight
          : lower + (target - lower) * weight;
        const value = clamp(next, def.min, def.max);
        layer[track.parameter] = value;
        if (trace) trace[track.parameter] = value;
      }
    }
  }

  private fillDefaultLayers(): void {
    const layers = this.layers;
    clearRecord(layers.base);
    clearRecord(layers.idle);
    clearRecord(layers.expression);
    clearRecord(layers.action);
    clearRecord(layers.physics);
    clearRecord(layers.mouth);
    clearRecord(layers.blink);
    clearRecord(layers.final);
    layers.clamped.length = 0;
    for (const def of this.document.parameters) {
      layers.base[def.id] = def.default;
      layers.final[def.id] = def.default;
    }
  }
}

function clearRecord(record: Record<string, number>): void {
  for (const key of Object.keys(record)) delete record[key];
}
