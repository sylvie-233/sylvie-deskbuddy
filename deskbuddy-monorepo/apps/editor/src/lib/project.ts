import type {
  AffinityLevel,
  AssetMappingConfig,
  AtlasAnimationTags,
  BondTuning,
  LineTemplate,
  MoodLabel,
  MoodTuning,
  PerformanceBeat,
  PerformanceCandidate,
  PerformanceContentConfig,
  PerformanceEvent,
  PerformanceTuningOverride,
} from '@deskbuddy/types';
import { createDefaultPerformanceContentConfig } from '@deskbuddy/core';
import {
  DEFAULT_ASSET_FALLBACK_CHAIN,
  EDITOR_FORMAT_VERSION,
  PET_ACTIONS,
  affinityLevelIndex,
} from './constants';
import { createDefaultDeformConfig, type DeformReservedConfig } from './deform';
import { trimBounds, type PixelDataLike, type Rect } from './imageOps';
import {
  createEmptyCharacterModelProject,
  type CharacterModelProject,
} from './character/projectModel';

export type { DeformReservedConfig } from './deform';

/** 帧/切图资源：x,y,w,h 为原画中的裁剪区域（源像素坐标） */
export interface FrameAsset {
  id: string;
  name: string;
  sourceId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 锚点/原点，归一化 0~1 */
  anchor: { x: number; y: number };
}

/** 导入的原画（dataUrl 供 UI 用 Canvas 绘制，纯逻辑层不解析图片） */
export interface SpriteSource {
  id: string;
  name: string;
  width: number;
  height: number;
  dataUrl: string;
}

/** 序列帧动画：绑定事件 / 心情 / 最低关系阶段等标签 */
export interface AnimationAsset {
  id: string;
  name: string;
  frameIds: string[];
  fps: number;
  frameDurations?: number[];
  loop: boolean;
  loopCount?: number;
  tags: AtlasAnimationTags;
}

/** 编辑器工程模型（保存为 .dbproj.json） */
export interface EditorProject {
  formatVersion: string;
  name: string;
  updatedAt: number;
  sources: SpriteSource[];
  frames: FrameAsset[];
  animations: AnimationAsset[];
  candidates: PerformanceCandidate[];
  lineTemplates: LineTemplate[];
  tuningOverride: PerformanceTuningOverride;
  assetMapping: AssetMappingConfig;
  deform: DeformReservedConfig;
  /** 演出全外置内容（待机演出 / 点击回应 / 表演指令 / 快捷指令）；旧工程缺省内置默认 */
  performanceContent: PerformanceContentConfig;
  /** Live2D 式角色模型工程（文档 + 内嵌图片）；旧工程缺省为空模型 */
  characterModel: CharacterModelProject;
}

export type MappingKind = 'actions' | 'emotions' | 'effects';

// ─────────────────────────────────────────────────────────────
// ID 与基础克隆
// ─────────────────────────────────────────────────────────────

let idCounter = 0;

/**
 * 生成带前缀的唯一 ID（不依赖 Date.now，便于纯逻辑测试）。
 * random 可注入；同一次运行内通过递增计数器保证不重复。
 */
export function createId(prefix: string, random: () => number = Math.random): string {
  idCounter = (idCounter + 1) % 0x100000;
  let sample: number;
  try {
    sample = random();
  } catch {
    sample = 0;
  }
  const safe = Number.isFinite(sample) ? Math.min(1 - 1e-9, Math.max(0, sample)) : 0;
  const randomPart = Math.floor(safe * 0x7fffffff).toString(36);
  return `${prefix}_${randomPart}${idCounter.toString(36)}`;
}

function uniqueId(prefix: string, exists: (id: string) => boolean, random?: () => number): string {
  let id = createId(prefix, random);
  let guard = 0;
  while (exists(id) && guard < 10000) {
    id = createId(prefix, random);
    guard += 1;
  }
  return id;
}

function cloneSource(source: SpriteSource): SpriteSource {
  return { ...source };
}

function cloneFrame(frame: FrameAsset): FrameAsset {
  return { ...frame, anchor: { ...frame.anchor } };
}

function cloneAnimation(animation: AnimationAsset): AnimationAsset {
  const copy: AnimationAsset = {
    ...animation,
    frameIds: [...animation.frameIds],
    tags: { ...animation.tags },
  };
  if (Array.isArray(animation.frameDurations)) copy.frameDurations = [...animation.frameDurations];
  return copy;
}

function cloneCandidate(candidate: PerformanceCandidate): PerformanceCandidate {
  const copy: PerformanceCandidate = { ...candidate };
  if (Array.isArray(candidate.effects)) copy.effects = [...candidate.effects];
  if (Array.isArray(candidate.moods)) copy.moods = [...candidate.moods];
  if (Array.isArray(candidate.tags)) copy.tags = [...candidate.tags];
  return copy;
}

function cloneTemplate(template: LineTemplate): LineTemplate {
  const copy: LineTemplate = { ...template };
  if (Array.isArray(template.tags)) copy.tags = [...template.tags];
  return copy;
}

function clampIndex(value: number, max: number): number {
  if (!Number.isFinite(value)) return max;
  return Math.min(max, Math.max(0, Math.floor(value)));
}

// ─────────────────────────────────────────────────────────────
// 工程创建
// ─────────────────────────────────────────────────────────────

/** 创建空白工程；now 由调用方注入，保证纯函数可测 */
export function createEmptyProject(name = '未命名工程', now = 0): EditorProject {
  return {
    formatVersion: EDITOR_FORMAT_VERSION,
    name,
    updatedAt: now,
    sources: [],
    frames: [],
    animations: [],
    candidates: [],
    lineTemplates: [],
    tuningOverride: {},
    assetMapping: {
      actions: {},
      emotions: {},
      effects: {},
      fallbackChain: [...DEFAULT_ASSET_FALLBACK_CHAIN],
    },
    deform: createDefaultDeformConfig(),
    performanceContent: createDefaultPerformanceContentConfig(),
    characterModel: createEmptyCharacterModelProject(),
  };
}

// ─────────────────────────────────────────────────────────────
// 原画与帧操作（均为纯函数，返回新工程）
// ─────────────────────────────────────────────────────────────

export function addSource(project: EditorProject, source: SpriteSource): EditorProject {
  return { ...project, sources: [...project.sources, cloneSource(source)] };
}

/** 删除原画，并联动移除其所有帧以及动画中的帧引用 */
export function removeSource(project: EditorProject, sourceId: string): EditorProject {
  const removedFrameIds = new Set(
    project.frames.filter((frame) => frame.sourceId === sourceId).map((frame) => frame.id),
  );
  return {
    ...project,
    sources: project.sources.filter((source) => source.id !== sourceId),
    frames: project.frames.filter((frame) => frame.sourceId !== sourceId),
    animations: project.animations.map((animation) =>
      removedFrameIds.size > 0 ? removeFrameIdsFromAnimation(animation, removedFrameIds) : cloneAnimation(animation),
    ),
  };
}

export function addFrame(project: EditorProject, frame: FrameAsset): EditorProject {
  return { ...project, frames: [...project.frames, cloneFrame(frame)] };
}

/** 删除帧，并联动从所有动画中移除该帧（含对应单帧时长） */
export function removeFrame(project: EditorProject, frameId: string): EditorProject {
  const removeIds = new Set([frameId]);
  return {
    ...project,
    frames: project.frames.filter((frame) => frame.id !== frameId),
    animations: project.animations.map((animation) => removeFrameIdsFromAnimation(animation, removeIds)),
  };
}

function validateFrameName(project: EditorProject, frameId: string, rawName: string): string {
  const name = rawName.trim();
  if (name.length === 0) {
    throw new Error('帧名不能为空');
  }
  const duplicate = project.frames.some((frame) => frame.id !== frameId && frame.name.trim() === name);
  if (duplicate) {
    throw new Error(`帧名「${name}」已存在`);
  }
  return name;
}

/** 重命名帧（唯一名约束；重名或空名抛 Error） */
export function renameFrame(project: EditorProject, frameId: string, name: string): EditorProject {
  const target = project.frames.find((frame) => frame.id === frameId);
  if (!target) return project;
  const nextName = validateFrameName(project, frameId, name);
  if (nextName === target.name) return project;
  return {
    ...project,
    frames: project.frames.map((frame) => (frame.id === frameId ? { ...frame, name: nextName } : frame)),
  };
}

/** 按给定 id 顺序重排帧；未出现在 orderedIds 的帧保持原有相对顺序追加在后 */
export function reorderFrames(project: EditorProject, orderedIds: readonly string[]): EditorProject {
  const byId = new Map(project.frames.map((frame) => [frame.id, frame]));
  const used = new Set<string>();
  const ordered: FrameAsset[] = [];
  for (const id of orderedIds) {
    const frame = byId.get(id);
    if (frame && !used.has(id)) {
      used.add(id);
      ordered.push(frame);
    }
  }
  for (const frame of project.frames) {
    if (!used.has(frame.id)) ordered.push(frame);
  }
  return { ...project, frames: ordered };
}

/** 局部更新帧字段（id 不可改；name 变更同样遵守唯一性） */
export function updateFrame(
  project: EditorProject,
  frameId: string,
  patch: Partial<Omit<FrameAsset, 'id'>>,
): EditorProject {
  const target = project.frames.find((frame) => frame.id === frameId);
  if (!target) return project;
  const next: FrameAsset = { ...target, anchor: { ...target.anchor } };
  if (patch.name !== undefined) {
    next.name = validateFrameName(project, frameId, patch.name);
  }
  if (patch.sourceId !== undefined) next.sourceId = patch.sourceId;
  if (patch.x !== undefined) next.x = patch.x;
  if (patch.y !== undefined) next.y = patch.y;
  if (patch.w !== undefined) next.w = patch.w;
  if (patch.h !== undefined) next.h = patch.h;
  if (patch.anchor !== undefined) next.anchor = { x: patch.anchor.x, y: patch.anchor.y };
  return {
    ...project,
    frames: project.frames.map((frame) => (frame.id === frameId ? next : frame)),
  };
}

/** 设置帧锚点（归一化坐标，合法性由校验器检查） */
export function setFrameAnchor(
  project: EditorProject,
  frameId: string,
  anchor: { x: number; y: number },
): EditorProject {
  return updateFrame(project, frameId, { anchor });
}

/**
 * 将帧的裁剪范围收缩到给定边界（原画源像素坐标，与 FrameAsset.x/y/w/h 同坐标系）。
 * 边界会与当前帧区域及原画范围求交；交集为空时原样返回。
 */
export function trimFrameToBounds(project: EditorProject, frameId: string, bounds: Rect): EditorProject {
  const target = project.frames.find((frame) => frame.id === frameId);
  if (!target || !bounds) return project;
  if (!Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) return project;
  if (!Number.isFinite(bounds.w) || !Number.isFinite(bounds.h) || bounds.w <= 0 || bounds.h <= 0) {
    return project;
  }

  let minX = Math.max(target.x, Math.floor(bounds.x));
  let minY = Math.max(target.y, Math.floor(bounds.y));
  let maxX = Math.min(target.x + target.w, Math.ceil(bounds.x + bounds.w));
  let maxY = Math.min(target.y + target.h, Math.ceil(bounds.y + bounds.h));

  const source = project.sources.find((item) => item.id === target.sourceId);
  if (source) {
    minX = Math.max(minX, 0);
    minY = Math.max(minY, 0);
    maxX = Math.min(maxX, Math.floor(source.width));
    maxY = Math.min(maxY, Math.floor(source.height));
  }

  if (maxX <= minX || maxY <= minY) return project;
  const w = maxX - minX;
  const h = maxY - minY;
  if (w === target.w && h === target.h && minX === target.x && minY === target.y) return project;
  return updateFrame(project, frameId, { x: minX, y: minY, w, h });
}

/**
 * 透明边距裁剪：
 * - pixels 为 UI 解码后的 RGBA 像素数据；纯逻辑层无法从 dataUrl 取像素，因此未传 pixels 时原样返回；
 * - 支持整张原画坐标（尺寸匹配原画或覆盖帧区域）或已裁剪的帧局部像素（尺寸等于帧宽高）；
 * - 内部调用 imageOps.trimBounds，再交给 trimFrameToBounds 更新帧矩形。
 */
export function trimFrame(
  project: EditorProject,
  frameId: string,
  threshold = 1,
  pixels?: PixelDataLike,
): EditorProject {
  if (!pixels) return project;
  const target = project.frames.find((frame) => frame.id === frameId);
  if (!target) return project;

  let searchRect: Rect;
  let offsetX = 0;
  let offsetY = 0;
  const isLocalFramePixels = pixels.width === target.w && pixels.height === target.h;
  if (isLocalFramePixels) {
    searchRect = { x: 0, y: 0, w: target.w, h: target.h };
  } else if (pixels.width >= target.x + target.w && pixels.height >= target.y + target.h) {
    searchRect = { x: target.x, y: target.y, w: target.w, h: target.h };
  } else {
    return project;
  }

  const trimmed = trimBounds(pixels, { threshold, rect: searchRect });
  if (!trimmed) return project;
  offsetX = isLocalFramePixels ? target.x : 0;
  offsetY = isLocalFramePixels ? target.y : 0;
  return trimFrameToBounds(project, frameId, {
    x: trimmed.x + offsetX,
    y: trimmed.y + offsetY,
    w: trimmed.w,
    h: trimmed.h,
  });
}

// ─────────────────────────────────────────────────────────────
// 动画操作
// ─────────────────────────────────────────────────────────────

function removeFrameIdsFromAnimation(animation: AnimationAsset, removeIds: ReadonlySet<string>): AnimationAsset {
  const keepIndexes: number[] = [];
  animation.frameIds.forEach((frameId, index) => {
    if (!removeIds.has(frameId)) keepIndexes.push(index);
  });
  if (keepIndexes.length === animation.frameIds.length) return cloneAnimation(animation);

  const next: AnimationAsset = {
    ...animation,
    frameIds: keepIndexes.map((index) => animation.frameIds[index]).filter((id): id is string => id !== undefined),
    tags: { ...animation.tags },
  };
  if (Array.isArray(animation.frameDurations)) {
    const durations = animation.frameDurations;
    const fallbackDuration = animation.fps > 0 ? Math.round(1000 / animation.fps) : 1000;
    next.frameDurations = keepIndexes.map((index) => durations[index] ?? fallbackDuration);
  }
  if (animation.loopCount !== undefined) next.loopCount = animation.loopCount;
  return next;
}

function nextAnimationName(project: EditorProject): string {
  const existing = new Set(project.animations.map((animation) => animation.name.trim()));
  let index = 1;
  let name = `动画 ${index}`;
  while (existing.has(name)) {
    index += 1;
    name = `动画 ${index}`;
  }
  return name;
}

function validateAnimationName(project: EditorProject, animationId: string, rawName: string): string {
  const name = rawName.trim();
  if (name.length === 0) throw new Error('动画名不能为空');
  const duplicate = project.animations.some(
    (animation) => animation.id !== animationId && animation.name.trim() === name,
  );
  if (duplicate) throw new Error(`动画名「${name}」已存在`);
  return name;
}

/** 新建动画：默认标签 { event:'idle', mood:'calm', minLevel:'stranger' }，帧率 8，循环播放 */
export function addAnimation(project: EditorProject, name?: string): EditorProject {
  let resolvedName: string;
  if (name !== undefined) {
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      resolvedName = nextAnimationName(project);
    } else {
      const duplicate = project.animations.some((animation) => animation.name.trim() === trimmed);
      if (duplicate) throw new Error(`动画名「${trimmed}」已存在`);
      resolvedName = trimmed;
    }
  } else {
    resolvedName = nextAnimationName(project);
  }

  const id = uniqueId('anim', (candidate) => project.animations.some((animation) => animation.id === candidate));
  const animation: AnimationAsset = {
    id,
    name: resolvedName,
    frameIds: [],
    fps: 8,
    loop: true,
    tags: { event: 'idle', mood: 'calm', minLevel: 'stranger' },
  };
  return { ...project, animations: [...project.animations, animation] };
}

export function removeAnimation(project: EditorProject, animationId: string): EditorProject {
  return { ...project, animations: project.animations.filter((animation) => animation.id !== animationId) };
}

/** 重命名动画（唯一名约束；重名或空名抛 Error） */
export function renameAnimation(project: EditorProject, animationId: string, name: string): EditorProject {
  const target = project.animations.find((animation) => animation.id === animationId);
  if (!target) return project;
  const nextName = validateAnimationName(project, animationId, name);
  if (nextName === target.name) return project;
  return {
    ...project,
    animations: project.animations.map((animation) =>
      animation.id === animationId ? { ...cloneAnimation(animation), name: nextName } : animation,
    ),
  };
}

/** 局部更新动画字段；可选字段显式传 undefined 表示移除（如取消 loopCount/frameDurations） */
export function updateAnimation(
  project: EditorProject,
  animationId: string,
  patch: Partial<Omit<AnimationAsset, 'id'>>,
): EditorProject {
  const target = project.animations.find((animation) => animation.id === animationId);
  if (!target) return project;
  const next = cloneAnimation(target);

  if (patch.name !== undefined) {
    next.name = validateAnimationName(project, animationId, patch.name);
  }
  if (patch.frameIds !== undefined) next.frameIds = [...patch.frameIds];
  if (patch.fps !== undefined) next.fps = patch.fps;
  if (patch.loop !== undefined) next.loop = patch.loop;
  if (patch.tags !== undefined) next.tags = { ...target.tags, ...patch.tags };
  if ('frameDurations' in patch) {
    if (patch.frameDurations === undefined) delete next.frameDurations;
    else next.frameDurations = [...patch.frameDurations];
  }
  if ('loopCount' in patch) {
    if (patch.loopCount === undefined) delete next.loopCount;
    else next.loopCount = patch.loopCount;
  }

  return {
    ...project,
    animations: project.animations.map((animation) => (animation.id === animationId ? next : animation)),
  };
}

/** 向动画追加帧（可指定插入下标）；帧不存在时原样返回 */
export function addFrameToAnimation(
  project: EditorProject,
  animationId: string,
  frameId: string,
  index?: number,
): EditorProject {
  const target = project.animations.find((animation) => animation.id === animationId);
  if (!target) return project;
  if (!project.frames.some((frame) => frame.id === frameId)) return project;

  const next = cloneAnimation(target);
  const insertAt = index === undefined ? next.frameIds.length : clampIndex(index, next.frameIds.length);
  next.frameIds.splice(insertAt, 0, frameId);
  if (next.frameDurations) {
    const defaultDuration = next.fps > 0 ? Math.round(1000 / next.fps) : 1000;
    const durationIndex = Math.min(insertAt, next.frameDurations.length);
    next.frameDurations.splice(durationIndex, 0, defaultDuration);
  }
  return {
    ...project,
    animations: project.animations.map((animation) => (animation.id === animationId ? next : animation)),
  };
}

/**
 * 从动画移除帧：target 为帧 id 时移除首个匹配项，为数字时按下标移除。
 * 同步维护 frameDurations 对齐。
 */
export function removeFrameFromAnimation(
  project: EditorProject,
  animationId: string,
  target: string | number,
): EditorProject {
  const animation = project.animations.find((item) => item.id === animationId);
  if (!animation) return project;
  let removeIndex = -1;
  if (typeof target === 'number') {
    if (Number.isInteger(target) && target >= 0 && target < animation.frameIds.length) {
      removeIndex = target;
    }
  } else {
    removeIndex = animation.frameIds.indexOf(target);
  }
  if (removeIndex < 0) return project;

  const next = cloneAnimation(animation);
  next.frameIds.splice(removeIndex, 1);
  if (next.frameDurations) next.frameDurations.splice(removeIndex, 1);
  return {
    ...project,
    animations: project.animations.map((item) => (item.id === animationId ? next : item)),
  };
}

/** 按帧 id 重排动画帧；未提及的帧保持原顺序追加在后（保留重复帧）。 */
export function reorderAnimationFrames(
  project: EditorProject,
  animationId: string,
  orderedFrameIds: readonly string[],
): EditorProject {
  const animation = project.animations.find((item) => item.id === animationId);
  if (!animation) return project;

  const indexBuckets = new Map<string, number[]>();
  animation.frameIds.forEach((frameId, index) => {
    const bucket = indexBuckets.get(frameId);
    if (bucket) bucket.push(index);
    else indexBuckets.set(frameId, [index]);
  });

  const used = new Set<number>();
  const resultIndexes: number[] = [];
  for (const frameId of orderedFrameIds) {
    const bucket = indexBuckets.get(frameId);
    if (!bucket) continue;
    const nextIndex = bucket.find((index) => !used.has(index));
    if (nextIndex === undefined) continue;
    used.add(nextIndex);
    resultIndexes.push(nextIndex);
  }
  animation.frameIds.forEach((_frameId, index) => {
    if (!used.has(index)) resultIndexes.push(index);
  });

  const next = cloneAnimation(animation);
  next.frameIds = resultIndexes
    .map((index) => animation.frameIds[index])
    .filter((id): id is string => id !== undefined);
  if (Array.isArray(animation.frameDurations)) {
    const durations = animation.frameDurations;
    const fallbackDuration = animation.fps > 0 ? Math.round(1000 / animation.fps) : 1000;
    next.frameDurations = resultIndexes.map((index) => durations[index] ?? fallbackDuration);
  }
  return {
    ...project,
    animations: project.animations.map((item) => (item.id === animationId ? next : item)),
  };
}

/** 在动画内移动单帧位置（fromIndex → toIndex），同步 frameDurations */
export function moveFrameInAnimation(
  project: EditorProject,
  animationId: string,
  fromIndex: number,
  toIndex: number,
): EditorProject {
  const animation = project.animations.find((item) => item.id === animationId);
  if (!animation) return project;
  const length = animation.frameIds.length;
  if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return project;
  if (fromIndex < 0 || fromIndex >= length) return project;
  const targetIndex = clampIndex(toIndex, Math.max(0, length - 1));
  if (fromIndex === targetIndex) return project;

  const next = cloneAnimation(animation);
  const [moved] = next.frameIds.splice(fromIndex, 1);
  if (moved === undefined) return project;
  next.frameIds.splice(targetIndex, 0, moved);
  if (next.frameDurations && fromIndex < next.frameDurations.length) {
    const [movedDuration] = next.frameDurations.splice(fromIndex, 1);
    if (movedDuration !== undefined) {
      const insertAt = Math.min(targetIndex, next.frameDurations.length);
      next.frameDurations.splice(insertAt, 0, movedDuration);
    }
  }
  return {
    ...project,
    animations: project.animations.map((item) => (item.id === animationId ? next : item)),
  };
}

// ─────────────────────────────────────────────────────────────
// 演出候选操作
// ─────────────────────────────────────────────────────────────

/** 创建默认候选（不修改工程）；id 保证在 project 内唯一 */
export function buildCandidate(project: EditorProject, preset: Partial<PerformanceCandidate> = {}): PerformanceCandidate {
  const event: PerformanceEvent = preset.event ?? 'success';
  const requestedId = typeof preset.id === 'string' && preset.id.trim().length > 0 ? preset.id.trim() : '';
  const id =
    requestedId && !project.candidates.some((candidate) => candidate.id === requestedId)
      ? requestedId
      : uniqueId('cand', (candidateId) => project.candidates.some((candidate) => candidate.id === candidateId));

  const candidate: PerformanceCandidate = {
    id,
    event,
    action: preset.action ?? PET_ACTIONS[0] ?? 'idle',
    emotion: preset.emotion ?? 'neutral',
    effects: Array.isArray(preset.effects) ? [...preset.effects] : [],
    lineTemplateId: preset.lineTemplateId ?? '',
    durationMs: preset.durationMs ?? 2400,
    weight: preset.weight ?? 1,
    minLevel: preset.minLevel ?? 'stranger',
    cooldownKey: preset.cooldownKey ?? event,
    interruptible: preset.interruptible ?? true,
  };
  if (Array.isArray(preset.moods)) candidate.moods = [...preset.moods];
  if (Array.isArray(preset.tags)) candidate.tags = [...preset.tags];
  return candidate;
}

export function addCandidate(project: EditorProject, preset: Partial<PerformanceCandidate> = {}): EditorProject {
  return { ...project, candidates: [...project.candidates, buildCandidate(project, preset)] };
}

export function removeCandidate(project: EditorProject, candidateId: string): EditorProject {
  return { ...project, candidates: project.candidates.filter((candidate) => candidate.id !== candidateId) };
}

export function updateCandidate(
  project: EditorProject,
  candidateId: string,
  patch: Partial<Omit<PerformanceCandidate, 'id'>>,
): EditorProject {
  const target = project.candidates.find((candidate) => candidate.id === candidateId);
  if (!target) return project;
  const next = cloneCandidate(target);

  if (patch.event !== undefined) next.event = patch.event;
  if (patch.action !== undefined) next.action = patch.action;
  if (patch.emotion !== undefined) next.emotion = patch.emotion;
  if (patch.durationMs !== undefined) next.durationMs = patch.durationMs;
  if (patch.weight !== undefined) next.weight = patch.weight;
  if (patch.minLevel !== undefined) next.minLevel = patch.minLevel;
  if (patch.cooldownKey !== undefined) next.cooldownKey = patch.cooldownKey;
  if (patch.interruptible !== undefined) next.interruptible = patch.interruptible;
  if ('lineTemplateId' in patch) {
    if (patch.lineTemplateId === undefined) delete next.lineTemplateId;
    else next.lineTemplateId = patch.lineTemplateId;
  }
  if ('effects' in patch) {
    if (patch.effects === undefined) delete next.effects;
    else next.effects = [...patch.effects];
  }
  if ('moods' in patch) {
    if (patch.moods === undefined) delete next.moods;
    else next.moods = [...patch.moods];
  }
  if ('tags' in patch) {
    if (patch.tags === undefined) delete next.tags;
    else next.tags = [...patch.tags];
  }

  return {
    ...project,
    candidates: project.candidates.map((candidate) => (candidate.id === candidateId ? next : candidate)),
  };
}

/** 复制候选（新唯一 id，插入在原项之后） */
export function duplicateCandidate(project: EditorProject, candidateId: string): EditorProject {
  const index = project.candidates.findIndex((candidate) => candidate.id === candidateId);
  if (index < 0) return project;
  const source = project.candidates[index];
  if (!source) return project;
  const copy = cloneCandidate(source);
  copy.id = uniqueId('cand', (candidateIdCheck) =>
    project.candidates.some((candidate) => candidate.id === candidateIdCheck),
  );
  const nextCandidates = [...project.candidates];
  nextCandidates.splice(index + 1, 0, copy);
  return { ...project, candidates: nextCandidates };
}

// ─────────────────────────────────────────────────────────────
// 台词模板操作
// ─────────────────────────────────────────────────────────────

/** 创建默认台词模板（不修改工程）；id 在 project 内唯一 */
export function buildLineTemplate(project: EditorProject, preset: Partial<LineTemplate> = {}): LineTemplate {
  const requestedId = typeof preset.id === 'string' && preset.id.trim().length > 0 ? preset.id.trim() : '';
  const id =
    requestedId && !project.lineTemplates.some((template) => template.id === requestedId)
      ? requestedId
      : uniqueId('line', (templateId) => project.lineTemplates.some((template) => template.id === templateId));

  const template: LineTemplate = {
    id,
    eventType: preset.eventType ?? 'success',
    mood: preset.mood ?? 'neutral',
    minLevel: preset.minLevel ?? 'stranger',
    text: preset.text ?? '在这里填写台词',
  };
  if (Array.isArray(preset.tags)) template.tags = [...preset.tags];
  return template;
}

export function addLineTemplate(project: EditorProject, preset: Partial<LineTemplate> = {}): EditorProject {
  return { ...project, lineTemplates: [...project.lineTemplates, buildLineTemplate(project, preset)] };
}

/**
 * 删除台词模板：不自动清空引用它的候选 lineTemplateId，
 * 保留悬空引用交给校验器报告 DANGLING_LINE_TEMPLATE，避免静默丢失绑定信息。
 */
export function removeLineTemplate(project: EditorProject, templateId: string): EditorProject {
  return {
    ...project,
    lineTemplates: project.lineTemplates.filter((template) => template.id !== templateId),
  };
}

export function updateLineTemplate(
  project: EditorProject,
  templateId: string,
  patch: Partial<Omit<LineTemplate, 'id'>>,
): EditorProject {
  const target = project.lineTemplates.find((template) => template.id === templateId);
  if (!target) return project;
  const next = cloneTemplate(target);
  if (patch.eventType !== undefined) next.eventType = patch.eventType;
  if (patch.mood !== undefined) next.mood = patch.mood;
  if (patch.minLevel !== undefined) next.minLevel = patch.minLevel;
  if (patch.text !== undefined) next.text = patch.text;
  if ('tags' in patch) {
    if (patch.tags === undefined) delete next.tags;
    else next.tags = [...patch.tags];
  }
  return {
    ...project,
    lineTemplates: project.lineTemplates.map((template) => (template.id === templateId ? next : template)),
  };
}

/** 复制台词模板（新唯一 id，插入在原项之后） */
export function duplicateLineTemplate(project: EditorProject, templateId: string): EditorProject {
  const index = project.lineTemplates.findIndex((template) => template.id === templateId);
  if (index < 0) return project;
  const source = project.lineTemplates[index];
  if (!source) return project;
  const copy = cloneTemplate(source);
  copy.id = uniqueId('line', (checkId) =>
    project.lineTemplates.some((template) => template.id === checkId),
  );
  const nextTemplates = [...project.lineTemplates];
  nextTemplates.splice(index + 1, 0, copy);
  return { ...project, lineTemplates: nextTemplates };
}

// ─────────────────────────────────────────────────────────────
// 素材映射与调优覆盖
// ─────────────────────────────────────────────────────────────

export function setMappingEntry(
  project: EditorProject,
  kind: MappingKind,
  key: string,
  value: string,
): EditorProject {
  const trimmedKey = key.trim();
  if (trimmedKey.length === 0) return project;
  const mapping: AssetMappingConfig = {
    ...project.assetMapping,
    actions: { ...project.assetMapping.actions },
    emotions: { ...project.assetMapping.emotions },
    effects: { ...project.assetMapping.effects },
    fallbackChain: [...project.assetMapping.fallbackChain],
  };
  mapping[kind] = { ...mapping[kind], [trimmedKey]: value.trim() };
  return { ...project, assetMapping: mapping };
}

export function removeMappingEntry(project: EditorProject, kind: MappingKind, key: string): EditorProject {
  const trimmedKey = key.trim();
  const current = project.assetMapping[kind] ?? {};
  if (!Object.prototype.hasOwnProperty.call(current, trimmedKey)) return project;
  const nextTable: Record<string, string> = {};
  for (const [entryKey, entryValue] of Object.entries(current)) {
    if (entryKey !== trimmedKey) nextTable[entryKey] = entryValue;
  }
  return {
    ...project,
    assetMapping: {
      ...project.assetMapping,
      actions: { ...project.assetMapping.actions },
      emotions: { ...project.assetMapping.emotions },
      effects: { ...project.assetMapping.effects },
      fallbackChain: [...project.assetMapping.fallbackChain],
      [kind]: nextTable,
    },
  };
}

export function setFallbackChain(project: EditorProject, chain: readonly string[]): EditorProject {
  return {
    ...project,
    assetMapping: {
      ...project.assetMapping,
      actions: { ...project.assetMapping.actions },
      emotions: { ...project.assetMapping.emotions },
      effects: { ...project.assetMapping.effects },
      fallbackChain: [...chain],
    },
  };
}

function assignDefined<T extends object>(target: T, patch: Partial<T>): T {
  const result = { ...target };
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (value !== undefined) {
      (result as Record<string, unknown>)[key] = value;
    }
  }
  return result;
}

function mergeBeatPatch(
  current: PerformanceTuningOverride['defaultBeats'],
  patch: NonNullable<PerformanceTuningOverride['defaultBeats']>,
): NonNullable<PerformanceTuningOverride['defaultBeats']> {
  const result: NonNullable<PerformanceTuningOverride['defaultBeats']> = { ...(current ?? {}) };
  for (const [event, beatPatch] of Object.entries(patch)) {
    if (!beatPatch) continue;
    const eventKey = event as PerformanceEvent;
    const existing = result[eventKey];
    result[eventKey] = {
      ...(existing ?? {}),
      ...assignDefined<Partial<PerformanceBeat>>({}, beatPatch),
    };
  }
  return result;
}

/** 合并调优覆盖（深合并 mood / bond / defaultBeats；显式 undefined 不覆盖旧值） */
export function mergeTuningOverride(
  current: PerformanceTuningOverride,
  patch: PerformanceTuningOverride,
): PerformanceTuningOverride {
  const next: PerformanceTuningOverride = { ...current };
  const defined = assignDefined<PerformanceTuningOverride>({}, patch);
  for (const [key, value] of Object.entries(defined)) {
    if (key === 'mood' || key === 'bond' || key === 'defaultBeats') continue;
    (next as Record<string, unknown>)[key] = value;
  }
  if (patch.mood) {
    next.mood = { ...(current.mood ?? {}), ...assignDefined<Partial<MoodTuning>>({}, patch.mood) };
  }
  if (patch.bond) {
    const mergedBond: Partial<BondTuning> = {
      ...(current.bond ?? {}),
      ...assignDefined<Partial<BondTuning>>({}, patch.bond),
    };
    if (patch.bond.thresholds) {
      mergedBond.thresholds = {
        ...(current.bond?.thresholds ?? {}),
        ...assignDefined<Partial<BondTuning['thresholds']>>({}, patch.bond.thresholds),
      } as BondTuning['thresholds'];
    }
    next.bond = mergedBond;
  }
  if (patch.defaultBeats) {
    next.defaultBeats = mergeBeatPatch(current.defaultBeats, patch.defaultBeats);
  }
  if (patch.failureEscalation) {
    next.failureEscalation = [
      patch.failureEscalation[0],
      patch.failureEscalation[1],
      patch.failureEscalation[2],
    ] as [MoodLabel, MoodLabel, MoodLabel];
  }
  if (patch.assetFallbackChain) next.assetFallbackChain = [...patch.assetFallbackChain];
  return next;
}

export function updateTuningOverride(project: EditorProject, patch: PerformanceTuningOverride): EditorProject {
  return { ...project, tuningOverride: mergeTuningOverride(project.tuningOverride, patch) };
}

// ─────────────────────────────────────────────────────────────
// 分组与可用性辅助（UI 按「事件 × 心情 × 关系阶段」组织）
// ─────────────────────────────────────────────────────────────

/** 候选心情分组键：无心情限制（缺省或空数组）归入 'any'；否则取第一个心情 */
export type GroupKey = MoodLabel | 'any';

export type CandidateGroupTree = Partial<
  Record<PerformanceEvent, Partial<Record<GroupKey, Record<AffinityLevel, PerformanceCandidate[]>>>>
>;

export interface GroupCandidatesFilters {
  event?: PerformanceEvent;
  mood?: GroupKey;
  level?: AffinityLevel;
  search?: string;
  tag?: string;
}

function createLevelBuckets<T>(): Record<AffinityLevel, T[]> {
  return {
    stranger: [],
    familiar: [],
    trusted: [],
    close: [],
  };
}

export function candidateMoodKey(candidate: PerformanceCandidate): GroupKey {
  const moods = candidate.moods;
  if (Array.isArray(moods) && moods.length > 0) {
    return moods[0] ?? 'any';
  }
  return 'any';
}

function candidateMatchesSearch(candidate: PerformanceCandidate, search: string): boolean {
  const query = search.trim().toLowerCase();
  if (query.length === 0) return true;
  const haystack = [
    candidate.id,
    candidate.event,
    candidate.action,
    candidate.emotion,
    candidate.cooldownKey,
    candidate.lineTemplateId ?? '',
    candidateMoodKey(candidate),
    ...(candidate.effects ?? []),
    ...(candidate.tags ?? []),
  ]
    .join('\n')
    .toLowerCase();
  return haystack.includes(query);
}

/**
 * 按 Event → Mood（'any' 表示不限心情，或 moods[0]）→ minLevel 分桶。
 * 每个已出现的心情桶都包含全部 4 个关系阶段数组（可能为空），方便 UI 固定列渲染。
 */
export function groupCandidates(
  candidates: readonly PerformanceCandidate[],
  filters: GroupCandidatesFilters = {},
): CandidateGroupTree {
  const tree: CandidateGroupTree = {};
  for (const candidate of candidates) {
    if (filters.event !== undefined && candidate.event !== filters.event) continue;
    const moodKey = candidateMoodKey(candidate);
    if (filters.mood !== undefined && moodKey !== filters.mood) continue;
    if (filters.level !== undefined && candidate.minLevel !== filters.level) continue;
    if (filters.tag !== undefined && !(candidate.tags ?? []).includes(filters.tag)) continue;
    if (filters.search !== undefined && !candidateMatchesSearch(candidate, filters.search)) continue;

    const eventBucket = tree[candidate.event] ?? {};
    const moodBucket = eventBucket[moodKey] ?? createLevelBuckets<PerformanceCandidate>();
    const levelBucket = moodBucket[candidate.minLevel] ?? (moodBucket[candidate.minLevel] = []);
    levelBucket.push(candidate);
    eventBucket[moodKey] = moodBucket;
    tree[candidate.event] = eventBucket;
  }
  return tree;
}

export type TemplateGroupTree = Partial<
  Record<PerformanceEvent, Partial<Record<MoodLabel, Record<AffinityLevel, LineTemplate[]>>>>
>;

export interface GroupTemplatesFilters {
  event?: PerformanceEvent;
  mood?: MoodLabel;
  minLevel?: AffinityLevel;
  search?: string;
  tag?: string;
}

function templateMatchesSearch(template: LineTemplate, search: string): boolean {
  const query = search.trim().toLowerCase();
  if (query.length === 0) return true;
  return [template.id, template.eventType, template.mood, template.minLevel, template.text, ...(template.tags ?? [])]
    .join('\n')
    .toLowerCase()
    .includes(query);
}

/**
 * 按 Event → Mood → minLevel 分桶台词模板。
 * 每个已出现的事件+心情桶包含全部 4 个关系阶段数组（可能为空）。
 */
export function groupTemplates(
  templates: readonly LineTemplate[],
  filters: GroupTemplatesFilters = {},
): TemplateGroupTree {
  const tree: TemplateGroupTree = {};
  for (const template of templates) {
    if (filters.event !== undefined && template.eventType !== filters.event) continue;
    if (filters.mood !== undefined && template.mood !== filters.mood) continue;
    if (filters.minLevel !== undefined && template.minLevel !== filters.minLevel) continue;
    if (filters.tag !== undefined && !(template.tags ?? []).includes(filters.tag)) continue;
    if (filters.search !== undefined && !templateMatchesSearch(template, filters.search)) continue;

    const eventBucket = tree[template.eventType] ?? {};
    const moodBucket = eventBucket[template.mood] ?? createLevelBuckets<LineTemplate>();
    const levelBucket = moodBucket[template.minLevel] ?? (moodBucket[template.minLevel] = []);
    levelBucket.push(template);
    eventBucket[template.mood] = moodBucket;
    tree[template.eventType] = eventBucket;
  }
  return tree;
}

function candidateMoodMatches(candidate: PerformanceCandidate, mood: MoodLabel): boolean {
  const moods = candidate.moods;
  if (!Array.isArray(moods) || moods.length === 0) return true;
  return moods.includes(mood);
}

/** 当前关系阶段可用的候选（minLevel 达标；可选按事件/心情过滤） */
export function candidatesAvailableAtLevel(
  candidates: readonly PerformanceCandidate[],
  level: AffinityLevel,
  event?: PerformanceEvent,
  mood?: MoodLabel,
): PerformanceCandidate[] {
  const levelIndex = affinityLevelIndex(level);
  return candidates.filter((candidate) => {
    if (affinityLevelIndex(candidate.minLevel) > levelIndex) return false;
    if (event !== undefined && candidate.event !== event) return false;
    if (mood !== undefined && !candidateMoodMatches(candidate, mood)) return false;
    return true;
  });
}

/** 当前关系阶段可用的台词模板（minLevel 达标；可选按事件/心情过滤） */
export function templatesAvailableAtLevel(
  templates: readonly LineTemplate[],
  level: AffinityLevel,
  event?: PerformanceEvent,
  mood?: MoodLabel,
): LineTemplate[] {
  const levelIndex = affinityLevelIndex(level);
  return templates.filter((template) => {
    if (affinityLevelIndex(template.minLevel) > levelIndex) return false;
    if (event !== undefined && template.eventType !== event) return false;
    if (mood !== undefined && template.mood !== mood) return false;
    return true;
  });
}
