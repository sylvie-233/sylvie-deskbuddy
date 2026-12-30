/**
 * 精灵表 / 序列帧模块的纯逻辑辅助（不触碰 DOM / Canvas，可在 Node 中单测）。
 * 所有对工程数据的修改仍通过 lib/project 的纯函数完成，本文件只做参数整理与组合。
 */
import type {
  AffinityLevel,
  AtlasAnimationTags,
  MoodLabel,
  PerformanceEvent,
  PetAction,
  PetEmotion,
} from '@deskbuddy/types';
import type { AnimationAsset, EditorProject, FrameAsset, Rect, SpriteSource } from '../../lib';
import {
  addFrame,
  clampRect,
  createId,
  reorderFrames,
  sliceGridRects,
  updateAnimation,
} from '../../lib';

export interface GridSliceParams {
  columns: number;
  rows: number;
  margin: number;
  spacing: number;
}

export interface SliceSourceResult {
  project: EditorProject;
  added: FrameAsset[];
  error?: string;
}

export interface AddFrameResult {
  project: EditorProject;
  frame?: FrameAsset;
  error?: string;
}

export interface AnimationTagPatch {
  event?: PerformanceEvent;
  mood?: MoodLabel;
  minLevel?: AffinityLevel;
  /** 传 '' 表示清除动作标签 */
  action?: PetAction | '';
  /** 传 '' 表示清除情绪标签 */
  emotion?: PetEmotion | '';
}

const IMAGE_EXTENSION_PATTERN = /\.(png|webp|jpe?g|gif|bmp|avif)$/i;
const UNSAFE_FRAME_NAME_PATTERN = /[^A-Za-z0-9_\-\u4e00-\u9fa5]+/g;

/** 将原画/文件名清理为可用的帧名前缀（仅保留字母、数字、下划线、连字符与中文） */
export function sanitizeBaseName(raw: string): string {
  const withoutExtension = raw.replace(IMAGE_EXTENSION_PATTERN, '');
  const cleaned = withoutExtension
    .replace(UNSAFE_FRAME_NAME_PATTERN, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned.length > 0 ? cleaned : 'frame';
}

/**
 * 生成 count 个不与 existingNames 冲突的帧名：<base>_01、<base>_02……
 * 已有名称（含同名后续编号）会被跳过，保证工程内帧名唯一。
 */
export function generateFrameNames(
  existingNames: readonly string[],
  baseName: string,
  count: number,
): string[] {
  const total = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (total === 0) return [];
  const used = new Set(existingNames.map((name) => name.trim()));
  const base = sanitizeBaseName(baseName);
  const names: string[] = [];
  let index = 1;
  while (names.length < total) {
    const candidate = `${base}_${String(index).padStart(2, '0')}`;
    index += 1;
    if (used.has(candidate)) continue;
    used.add(candidate);
    names.push(candidate);
    if (index > 100000) break;
  }
  return names;
}

function buildFrameFromRect(source: SpriteSource, rect: Rect, name: string): FrameAsset {
  return {
    id: createId('frame'),
    name,
    sourceId: source.id,
    x: rect.x,
    y: rect.y,
    w: rect.w,
    h: rect.h,
    anchor: { x: 0.5, y: 1 },
  };
}

/** 按网格参数对指定原画切分并追加帧；失败时返回 error 且工程不变 */
export function sliceSourceByGrid(
  project: EditorProject,
  sourceId: string,
  params: GridSliceParams,
): SliceSourceResult {
  const source = project.sources.find((item) => item.id === sourceId);
  if (!source) return { project, added: [], error: '未找到指定原画，可能已被删除' };

  let rects: Rect[];
  try {
    rects = sliceGridRects(source.width, source.height, {
      columns: params.columns,
      rows: params.rows,
      margin: params.margin,
      spacing: params.spacing,
    });
  } catch (error) {
    return { project, added: [], error: error instanceof Error ? error.message : String(error) };
  }
  if (rects.length === 0) {
    return { project, added: [], error: '按当前网格参数没有可切分的区域，请检查列数、行数、边距与间距' };
  }

  const names = generateFrameNames(
    project.frames.map((frame) => frame.name),
    source.name,
    rects.length,
  );
  let next = project;
  const added: FrameAsset[] = [];
  rects.forEach((rect, index) => {
    const name = names[index] ?? `${sanitizeBaseName(source.name)}_${String(index + 1).padStart(2, '0')}`;
    const frame = buildFrameFromRect(source, rect, name);
    next = addFrame(next, frame);
    added.push(frame);
  });
  return { project: next, added };
}

/** 将手动框选区域（已裁剪到原画范围内）添加为一帧 */
export function addManualFrame(project: EditorProject, sourceId: string, rect: Rect): AddFrameResult {
  const source = project.sources.find((item) => item.id === sourceId);
  if (!source) return { project, error: '未找到指定原画，可能已被删除' };

  const clamped = clampRect(rect, source.width, source.height);
  if (clamped.w < 1 || clamped.h < 1) {
    return { project, error: '框选区域无效：宽高至少需要 1 像素' };
  }
  const [name] = generateFrameNames(
    project.frames.map((frame) => frame.name),
    source.name,
    1,
  );
  if (!name) return { project, error: '无法生成帧名' };
  const frame = buildFrameFromRect(source, clamped, name);
  return { project: addFrame(project, frame), frame };
}

/** 由两个任意角点构造规范矩形（x/y 取最小，w/h 取绝对差） */
export function rectFromPoints(
  a: { x: number; y: number },
  b: { x: number; y: number },
): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

/** 数组内移动元素；越界或非法下标返回 null，同位置返回浅拷贝 */
export function moveItem<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] | null {
  if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return null;
  if (fromIndex < 0 || fromIndex >= items.length) return null;
  if (toIndex < 0 || toIndex >= items.length) return null;
  const next = [...items];
  if (fromIndex === toIndex) return next;
  const [moved] = next.splice(fromIndex, 1);
  if (moved === undefined) return null;
  next.splice(toIndex, 0, moved);
  return next;
}

/**
 * 在某一分组（如同一原画下的帧）内移动帧：
 * 分组帧按新顺序回填到它们在 project.frames 中原本占据的位置，组外帧位置不变。
 */
export function reorderFrameGroup(
  project: EditorProject,
  groupFrameIds: readonly string[],
  fromIndex: number,
  toIndex: number,
): EditorProject {
  const currentIds = new Set(project.frames.map((frame) => frame.id));
  const validGroup = groupFrameIds.filter((id, index) => currentIds.has(id) && groupFrameIds.indexOf(id) === index);
  const moved = moveItem(validGroup, fromIndex, toIndex);
  if (!moved) return project;
  if (moved.every((id, index) => id === validGroup[index])) return project;

  const byId = new Map(project.frames.map((frame) => [frame.id, frame]));
  const groupSet = new Set(validGroup);
  let cursor = 0;
  const reordered: FrameAsset[] = [];
  for (const frame of project.frames) {
    if (!groupSet.has(frame.id)) {
      reordered.push(frame);
      continue;
    }
    const nextId = moved[cursor];
    cursor += 1;
    const replacement = nextId !== undefined ? byId.get(nextId) : undefined;
    reordered.push(replacement ?? frame);
  }
  return reorderFrames(project, reordered.map((frame) => frame.id));
}

/** 移动动画在工程中的排列顺序 */
export function moveAnimation(project: EditorProject, fromIndex: number, toIndex: number): EditorProject {
  const moved = moveItem(project.animations, fromIndex, toIndex);
  if (!moved) return project;
  if (moved.every((animation, index) => animation.id === project.animations[index]?.id)) return project;
  return { ...project, animations: moved };
}

/** 解析动画引用的帧（保持 frameIds 顺序，跳过已不存在的帧） */
export function resolveAnimationFrames(project: EditorProject, animation: AnimationAsset): FrameAsset[] {
  const byId = new Map(project.frames.map((frame) => [frame.id, frame]));
  const result: FrameAsset[] = [];
  for (const frameId of animation.frameIds) {
    const frame = byId.get(frameId);
    if (frame) result.push(frame);
  }
  return result;
}

/** 按 fps 计算的默认单帧时长（毫秒） */
export function defaultFrameDurationMs(fps: number): number {
  if (!Number.isFinite(fps) || fps <= 0) return 1000;
  return Math.max(1, Math.round(1000 / fps));
}

/** 取第 index 帧的实际时长：优先 frameDurations 覆盖，否则按 fps 换算 */
export function frameDurationAt(animation: AnimationAsset, index: number): number {
  const override = animation.frameDurations?.[index];
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) return override;
  return defaultFrameDurationMs(animation.fps);
}

/** 动画总时长（毫秒），按 frameIds 逐帧累计 */
export function totalAnimationDurationMs(animation: AnimationAsset): number {
  let total = 0;
  for (let index = 0; index < animation.frameIds.length; index += 1) {
    total += frameDurationAt(animation, index);
  }
  return total;
}

/**
 * 设置单帧时长覆盖；valueMs 为 null 表示恢复为 fps 默认时长。
 * 若所有帧都等于默认时长，则移除 frameDurations（回到缺省按 fps 计算）。
 */
export function setFrameDurationOverride(
  project: EditorProject,
  animationId: string,
  index: number,
  valueMs: number | null,
): EditorProject {
  const animation = project.animations.find((item) => item.id === animationId);
  if (!animation) return project;
  const length = animation.frameIds.length;
  if (!Number.isInteger(index) || index < 0 || index >= length) return project;

  const defaultMs = defaultFrameDurationMs(animation.fps);
  const target = valueMs === null ? defaultMs : valueMs;
  if (!Number.isFinite(target) || target <= 0) return project;

  const current: number[] = [];
  for (let i = 0; i < length; i += 1) current.push(frameDurationAt(animation, i));
  current[index] = target;

  const allDefault = current.every((value) => value === defaultMs);
  if (animation.frameDurations) {
    if (allDefault) return updateAnimation(project, animationId, { frameDurations: undefined });
    const unchanged =
      animation.frameDurations.length === length &&
      animation.frameDurations.every((value, i) => value === current[i]);
    if (unchanged) return project;
    return updateAnimation(project, animationId, { frameDurations: current });
  }
  if (allDefault) return project;
  return updateAnimation(project, animationId, { frameDurations: current });
}

/**
 * 合并动画标签补丁；action/emotion 传 '' 表示清除。
 * 返回值显式携带 action/emotion 键（清除时为 undefined），
 * 以便 updateAnimation 对 tags 的浅合并能够真正移除旧值。
 */
export function applyAnimationTagPatch(
  current: AtlasAnimationTags,
  patch: AnimationTagPatch,
): AtlasAnimationTags {
  const next: AtlasAnimationTags = {
    event: patch.event ?? current.event,
    mood: patch.mood ?? current.mood,
    minLevel: patch.minLevel ?? current.minLevel,
  };
  const action = patch.action === undefined ? current.action : patch.action;
  if (action) next.action = action;
  const emotion = patch.emotion === undefined ? current.emotion : patch.emotion;
  if (emotion) next.emotion = emotion;
  return { ...next, action: next.action, emotion: next.emotion };
}

/** 计算帧下标：循环模式按长度取模，非循环模式钳制在 [0, length-1] */
export function clampFrameIndex(index: number, length: number, loop = true): number {
  if (!Number.isFinite(length) || length <= 0) return 0;
  const count = Math.floor(length);
  if (!Number.isFinite(index)) return 0;
  const raw = Math.floor(index);
  if (loop) return ((raw % count) + count) % count;
  return Math.min(count - 1, Math.max(0, raw));
}
