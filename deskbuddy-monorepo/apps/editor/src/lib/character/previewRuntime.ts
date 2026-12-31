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
  CharacterParameterState,
  compileCharacterModel,
  evaluateCharacterPose,
  evaluateTrackKeys,
  clamp,
  type ActiveActionInfo,
  type CharacterPoseResult,
  type CharacterRuntimeOptions,
  type CompiledCharacterModel,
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

  get blinkActive(): boolean {
    return this.state.blinkActiveState;
  }

  get events(): readonly CharacterMotionEvent[] {
    return this.lastEvents;
  }

  update(deltaMs: number): PreviewPlayerUpdate {
    const result = this.state.update(deltaMs);
    this.lastEvents = [...result.events];
    const pose = this.state.evaluatePose();
    return { parameters: result.parameters, pose, events: result.events };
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
