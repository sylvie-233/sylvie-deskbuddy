/**
 * 编辑器角色预览运行时：
 * - 参数求值与姿态变形全部复用 @deskbuddy/core（与桌面端同源）；
 * - 提供手动参数求值、待机/动作播放（CharacterParameterState）与视图坐标变换；
 * - 不依赖 DOM / WebGL，可在 Node 中单测（E-31 黄金姿态）。
 */
import type {
  CharacterCanvas,
  CharacterModelDocument,
  CharacterMotionEvent,
  CharacterParameterDef,
  PetEmotion,
} from '@deskbuddy/types';
import {
  AutoBlinkState,
  CharacterParameterState,
  applyExpressionParameters,
  compileCharacterModel,
  evaluateCharacterPose,
  evaluateTrackKeys,
  clamp,
  type ActiveActionInfo,
  type CharacterParameterLayerSnapshot,
  type CharacterPoseResult,
  type CharacterRuntimeOptions,
  type CompiledCharacterModel,
  type PhysicsSimulatorSnapshot,
  type MotionSelectContext,
  type PoseBuffers,
} from '@deskbuddy/core';

export interface CharacterViewState {
  /** 相对适配舞台的缩放倍率（0.25~8） */
  zoom: number;
  /** 屏幕像素平移 */
  panX: number;
  panY: number;
}

export const DEFAULT_CHARACTER_VIEW: Readonly<CharacterViewState> = {
  zoom: 1,
  panX: 0,
  panY: 0,
};

export const CHARACTER_VIEW_ZOOM_MIN = 0.25;
export const CHARACTER_VIEW_ZOOM_MAX = 8;

export function clampCharacterViewZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(CHARACTER_VIEW_ZOOM_MAX, Math.max(CHARACTER_VIEW_ZOOM_MIN, zoom));
}

export interface CharacterViewTransform {
  /** 模型单位 → 屏幕 CSS 像素 */
  scale: number;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  originX: number;
  originY: number;
}

/**
 * 计算模型画布到舞台视口的坐标变换（与桌面端 computeCharacterModelFit 口径一致）：
 * screenX = offsetX + (originX + x) * scale
 * screenY = offsetY + (originY - y) * scale
 */
export function computeCharacterViewTransform(
  canvas: CharacterCanvas,
  viewportWidth: number,
  viewportHeight: number,
  view: CharacterViewState = DEFAULT_CHARACTER_VIEW,
): CharacterViewTransform {
  const width = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : canvas.width;
  const height = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : canvas.height;
  const baseScale = Math.min(width / Math.max(1, canvas.width), height / Math.max(1, canvas.height));
  const scale = (Number.isFinite(baseScale) && baseScale > 0 ? baseScale : 1) * clampCharacterViewZoom(view.zoom);
  const panX = Number.isFinite(view.panX) ? view.panX : 0;
  const panY = Number.isFinite(view.panY) ? view.panY : 0;
  return {
    scale,
    offsetX: (width - canvas.width * scale) / 2 + panX,
    offsetY: (height - canvas.height * scale) / 2 + panY,
    width,
    height,
    originX: canvas.originX,
    originY: canvas.originY,
  };
}

/** 模型设计坐标（y 向上）→ 舞台屏幕坐标（y 向下，CSS 像素） */
export function modelToScreen(
  transform: CharacterViewTransform,
  x: number,
  y: number,
): { x: number; y: number } {
  return {
    x: transform.offsetX + (transform.originX + x) * transform.scale,
    y: transform.offsetY + (transform.originY - y) * transform.scale,
  };
}

/** 舞台屏幕坐标 → 模型设计坐标 */
export function screenToModel(
  transform: CharacterViewTransform,
  screenX: number,
  screenY: number,
): { x: number; y: number } {
  return {
    x: (screenX - transform.offsetX) / transform.scale - transform.originX,
    y: transform.originY - (screenY - transform.offsetY) / transform.scale,
  };
}

/** 合并默认值并限制到参数范围；overrides 中未声明的参数忽略 */
export function resolvePreviewParameters(
  document: CharacterModelDocument,
  overrides: Readonly<Record<string, number | undefined>> = {},
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const def of document.parameters) {
    const raw = overrides[def.id];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : def.default;
    result[def.id] = clamp(value, def.min, def.max);
  }
  return result;
}

/** 以给定参数求值姿态（复用编译结果与缓冲） */
export function evaluatePreviewPose(
  compiled: CompiledCharacterModel,
  parameters: Readonly<Record<string, number>>,
  buffers?: PoseBuffers,
): CharacterPoseResult {
  return evaluateCharacterPose(compiled, parameters, buffers);
}

export interface PreviewPlayerUpdate {
  parameters: Record<string, number>;
  pose: CharacterPoseResult;
  events: CharacterMotionEvent[];
  /** 各层参数来源与最终值（core CharacterParameterState 同源快照） */
  layers: CharacterParameterLayerSnapshot;
}

/** 编辑器预览语速倍率范围（桌面运行时为 1） */
export const PREVIEW_SPEECH_SPEED_MIN = 0.25;
export const PREVIEW_SPEECH_SPEED_MAX = 3;
export const PREVIEW_SPEECH_SPEED_STEP = 0.25;
export const DEFAULT_PREVIEW_SPEECH_SPEED = 1;

export function clampPreviewSpeechSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return DEFAULT_PREVIEW_SPEECH_SPEED;
  return Math.min(PREVIEW_SPEECH_SPEED_MAX, Math.max(PREVIEW_SPEECH_SPEED_MIN, speed));
}

/** 创建与桌面运行时同源的自动眨眼状态（按文档参数判断是否声明眼睛参数） */
export function createPreviewBlinkState(
  document: CharacterModelDocument,
  random: () => number = Math.random,
): AutoBlinkState {
  const ids = new Set(document.parameters.map((def) => def.id));
  return new AutoBlinkState(document.defaults, random, {
    hasEyeParameter: ids.has('eyeOpenLeft') || ids.has('eyeOpenRight'),
  });
}

export interface ManualPreviewComposeOptions {
  /** 预览表情（满权重，位于基础层/动作层之间，与运行时层级一致） */
  expressionId?: string | null;
  /** 暂停时间轴时当前动作（按 timeMs 采样其轨道） */
  motionId?: string | null;
  motionTimeMs?: number;
  /** 模拟口型开合度 0..1（覆盖 mouthOpen），null/undefined 不覆盖 */
  mouthOpenness?: number | null;
  /** 自动眨眼开合度 0..1（覆盖 eyeOpenLeft/eyeOpenRight），null/undefined 不覆盖 */
  eyeOpenness?: number | null;
  /** 物理输出参数（覆盖对应输出参数，输入驱动由调用方模拟器计算） */
  physicsOutput?: Readonly<Record<string, number>> | null;
}

export interface ManualPreviewComposeResult {
  parameters: Record<string, number>;
  layers: CharacterParameterLayerSnapshot;
}

/**
 * 手动预览参数合成（基础/滑杆 → 表情 → 暂停动作 → 物理 → 口型 → 眨眼 → clamp），
 * 与 core CharacterParameterState 的层优先级与覆盖规则保持一致，并输出每层来源用于调试面板。
 */
export function composeManualPreview(
  document: CharacterModelDocument,
  compiled: CompiledCharacterModel,
  baseOverrides: Readonly<Record<string, number | undefined>>,
  options: ManualPreviewComposeOptions = {},
): ManualPreviewComposeResult {
  const parameters: Record<string, number> = {};
  const layers: CharacterParameterLayerSnapshot = {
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

  // 1) 基础值（参数滑杆覆盖 / 默认值）
  for (const def of document.parameters) {
    const raw = baseOverrides[def.id];
    const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : def.default;
    const clamped = clamp(value, def.min, def.max);
    parameters[def.id] = clamped;
    layers.base[def.id] = clamped;
  }

  // 2) 表情层（满权重）
  const expressionId = options.expressionId ?? null;
  if (expressionId) {
    const expression = document.expressions.find((item) => item.id === expressionId);
    if (expression) {
      applyExpressionParameters(parameters, expression, 1, compiled.parameters);
      for (const [parameterId, targetRaw] of Object.entries(expression.parameters)) {
        const def = compiled.parameters.get(parameterId);
        if (!def || !Number.isFinite(targetRaw)) continue;
        layers.expression[parameterId] = parameters[parameterId] ?? def.default;
      }
    }
  }

  // 3) 动作层（暂停时间轴采样，权衡 override/add 与运行时一致）
  const motionId = options.motionId ?? null;
  if (motionId) {
    const motion = document.motions.find((item) => item.id === motionId);
    if (motion) {
      const duration = motion.durationMs > 0 ? motion.durationMs : 0;
      let time = Number.isFinite(options.motionTimeMs) ? Math.max(0, options.motionTimeMs ?? 0) : 0;
      if (motion.loop && duration > 0) time = time % duration;
      else time = Math.min(time, duration);
      for (let pass = 0; pass < 2; pass += 1) {
        const wantAdd = pass === 1;
        for (const track of motion.tracks) {
          const isAdd = track.mode === 'add';
          if (isAdd !== wantAdd) continue;
          const def = compiled.parameters.get(track.parameter);
          if (!def) continue;
          const target = evaluateTrackKeys(track.keys, time);
          if (target === null) continue;
          const lower = parameters[track.parameter] ?? def.default;
          const value = clamp(isAdd ? lower + target : target, def.min, def.max);
          parameters[track.parameter] = value;
          layers.action[track.parameter] = value;
        }
      }
    }
  }

  // 4) 物理输出层
  if (options.physicsOutput) {
    for (const [parameterId, raw] of Object.entries(options.physicsOutput)) {
      const def = compiled.parameters.get(parameterId);
      if (!def || typeof raw !== 'number' || !Number.isFinite(raw)) continue;
      parameters[parameterId] = raw;
      layers.physics[parameterId] = raw;
    }
  }

  // 5) 说话口型覆盖（先写原始值，最终统一 clamp 以与运行时调试快照一致）
  const mouthOpenness = options.mouthOpenness;
  if (typeof mouthOpenness === 'number' && Number.isFinite(mouthOpenness)) {
    if (compiled.parameters.has('mouthOpen')) {
      parameters.mouthOpen = mouthOpenness;
      layers.mouth.mouthOpen = mouthOpenness;
    }
  }

  // 6) 自动眨眼覆盖
  const eyeOpenness = options.eyeOpenness;
  if (typeof eyeOpenness === 'number' && Number.isFinite(eyeOpenness)) {
    for (const eyeId of ['eyeOpenLeft', 'eyeOpenRight']) {
      if (!compiled.parameters.has(eyeId)) continue;
      parameters[eyeId] = eyeOpenness;
      layers.blink[eyeId] = eyeOpenness;
    }
  }

  // 7) 最终 clamp 与记录
  for (const def of document.parameters) {
    const before = parameters[def.id] ?? def.default;
    const value = clamp(before, def.min, def.max);
    if (value !== before) layers.clamped.push(def.id);
    parameters[def.id] = value;
    layers.final[def.id] = value;
  }

  return { parameters, layers };
}

/** 舞台调试面板使用的预览快照（由 rAF 节流写入 UI store） */
export interface PreviewDebugSnapshot {
  mode: 'manual' | 'idle' | 'motion' | 'paused';
  motionId: string | null;
  timeMs: number;
  speaking: boolean;
  speechSpeed: number;
  blinkActive: boolean;
  parameters: Record<string, number>;
  layers: CharacterParameterLayerSnapshot;
  /** 物理项实时 x/v 调试值（固定步长模拟器当前状态） */
  physicsStates: PhysicsSimulatorSnapshot[];
}

/** 动作播放器：包装 core CharacterParameterState，供舞台播放待机/动作/口型预览 */
export class CharacterPreviewPlayer {
  readonly state: CharacterParameterState;
  private lastEvents: CharacterMotionEvent[] = [];

  constructor(document: CharacterModelDocument, options: CharacterRuntimeOptions = {}) {
    this.state = new CharacterParameterState(document, options);
  }

  get document(): CharacterModelDocument {
    return this.state.document;
  }

  get parameters(): Readonly<Record<string, number>> {
    return this.state.parameters;
  }

  get currentAction(): string | null {
    return this.state.currentAction;
  }

  get currentMotionId(): string | null {
    return this.state.currentMotionId;
  }

  get idleMotionId(): string | null {
    return this.state.idleMotionId;
  }

  get activeActionInfo(): ActiveActionInfo | null {
    return this.state.activeActionInfo;
  }

  get activeExpressionId(): string | null {
    return this.state.activeExpressionId;
  }

  get speaking(): boolean {
    return this.state.speaking;
  }

  get layers(): Readonly<CharacterParameterLayerSnapshot> {
    return this.state.layerSnapshot;
  }

  get speechSpeed(): number {
    return this.state.speechSpeedValue;
  }

  setSpeechSpeed(speed: number): void {
    this.state.setSpeechSpeed(speed);
  }

  get blinkActive(): boolean {
    return this.state.blinkActiveState;
  }

  get physicsStates(): readonly PhysicsSimulatorSnapshot[] {
    return this.state.physicsStates;
  }

  get events(): readonly CharacterMotionEvent[] {
    return this.lastEvents;
  }

  update(deltaMs: number): PreviewPlayerUpdate {
    const result = this.state.update(deltaMs);
    this.lastEvents = [...result.events];
    const pose = this.state.evaluatePose();
    return {
      parameters: result.parameters,
      pose,
      events: result.events,
      layers: result.layers,
    };
  }

  evaluateCurrentPose(): CharacterPoseResult {
    return this.state.evaluatePose();
  }

  playAction(action: string, context: MotionSelectContext = {}): boolean {
    return this.state.playAction(action, context);
  }

  playMotion(motionId: string): boolean {
    return this.state.playMotion(motionId);
  }

  stopAction(): void {
    this.state.stopAction();
  }

  resetToIdle(): void {
    this.state.resetToIdle();
  }

  setExpression(expressionId: string | null): boolean {
    return this.state.setExpression(expressionId);
  }

  setEmotion(emotion: PetEmotion | null): boolean {
    return this.state.setEmotion(emotion) !== null;
  }

  setSpeaking(speaking: boolean): void {
    this.state.setSpeaking(speaking);
  }

  reset(): void {
    this.state.reset();
    this.lastEvents = [];
  }
}

export function createPreviewPlayer(
  document: CharacterModelDocument,
  options?: CharacterRuntimeOptions,
): CharacterPreviewPlayer {
  return new CharacterPreviewPlayer(document, options);
}

/** 单点/整段参数轨迹求值（不改变 Player 状态，供时间轴与关键形预览使用） */
export function sampleMotionParametersAt(
  document: CharacterModelDocument,
  motionId: string,
  timeMs: number,
  baseOverrides: Readonly<Record<string, number | undefined>> = {},
): Record<string, number> | null {
  const motion = document.motions.find((item) => item.id === motionId);
  if (!motion) return null;
  const defs = new Map<string, CharacterParameterDef>(document.parameters.map((def) => [def.id, def]));
  const layer = resolvePreviewParameters(document, baseOverrides);
  const duration = motion.durationMs > 0 ? motion.durationMs : 0;
  let time = Number.isFinite(timeMs) ? Math.max(0, timeMs) : 0;
  if (motion.loop && duration > 0) time = time % duration;
  else time = Math.min(time, duration);

  for (let pass = 0; pass < 2; pass += 1) {
    const wantAdd = pass === 1;
    for (const track of motion.tracks) {
      const isAdd = track.mode === 'add';
      if (isAdd !== wantAdd) continue;
      const def = defs.get(track.parameter);
      if (!def) continue;
      const target = evaluateTrackKeys(track.keys, time);
      if (target === null) continue;
      const lower = layer[track.parameter] ?? def.default;
      layer[track.parameter] = clamp(isAdd ? lower + target : target, def.min, def.max);
    }
  }
  return layer;
}

/** 编译并求值：供 E-31 与预览测试使用的便捷入口 */
export function evaluateDocumentPose(
  document: CharacterModelDocument,
  parameters?: Readonly<Record<string, number>>,
): { compiled: CompiledCharacterModel; pose: CharacterPoseResult; parameters: Record<string, number> } {
  const compiled = compileCharacterModel(document);
  const resolved = resolvePreviewParameters(document, parameters ?? {});
  const pose = evaluateCharacterPose(compiled, resolved);
  return { compiled, pose, parameters: resolved };
}

/** 将姿态顶点快照取整到固定精度（黄金姿态跨端比较用） */
export function capturePoseVertices(pose: CharacterPoseResult, digits = 4): number[][] {
  const factor = 10 ** digits;
  const round = (value: number): number => Math.round(value * factor) / factor;
  return pose.meshVertices.map((vertices) => Array.from(vertices, round));
}

/** 将变形器姿态快照取整到固定精度 */
export function captureDeformerPoses(pose: CharacterPoseResult, digits = 4): number[][] {
  const factor = 10 ** digits;
  const round = (value: number): number => Math.round(value * factor) / factor;
  return pose.deformerPoses.map((values) => Array.from(values, round));
}
