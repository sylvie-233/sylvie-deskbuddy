import type { AtlasAnimation, AtlasDocument, AtlasFrame } from '@deskbuddy/types';
import { ATLAS_IMAGE_NAME, EDITOR_FORMAT_VERSION } from './constants';
import type { EditorProject } from './project';

export interface PackFrameItem {
  id: string;
  name: string;
  w: number;
  h: number;
}

export interface PackOptions {
  /** 四周与帧间距，默认 2px */
  padding?: number;
  /** 每行最大宽度，超出换行，默认 2048px */
  maxWidth?: number;
  /** 是否把最终宽高向上取整为 2 的幂（上限 4096） */
  powerOfTwo?: boolean;
}

export interface PackPlacement {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PackedAtlas {
  width: number;
  height: number;
  placements: PackPlacement[];
}

export interface BuildAtlasResult {
  document: AtlasDocument;
  packed: PackedAtlas;
  warnings: string[];
}

const MAX_POWER_OF_TWO_SIZE = 4096;

function nextPowerOfTwo(value: number): number {
  if (value <= 1) return 1;
  let result = 1;
  while (result < value) result *= 2;
  return result;
}

function compareNames(a: PackFrameItem, b: PackFrameItem): number {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

/**
 * 确定性的货架（shelf）打包器：
 * - 按高度降序、同高按名称升序排序后逐行摆放；
 * - padding 同时作为四周留白与帧间距；
 * - 单帧宽度超过 maxWidth - 2*padding 时抛错；
 * - 返回的 placements 按输入 original 顺序排列，便于稳定展示与测试。
 */
export function packFrames(items: readonly PackFrameItem[], options: PackOptions = {}): PackedAtlas {
  const padding = options.padding ?? 2;
  const maxWidth = options.maxWidth ?? 2048;
  const powerOfTwo = options.powerOfTwo ?? false;

  if (!Number.isFinite(padding) || padding < 0) {
    throw new Error('padding 必须是非负有限数字');
  }
  if (!Number.isFinite(maxWidth) || maxWidth <= 0) {
    throw new Error('maxWidth 必须是正有限数字');
  }
  if (items.length === 0) {
    return { width: 0, height: 0, placements: [] };
  }

  const seenNames = new Set<string>();
  for (const item of items) {
    if (seenNames.has(item.name)) {
      throw new Error(`帧名重复：${item.name}`);
    }
    seenNames.add(item.name);
    if (!Number.isFinite(item.w) || !Number.isFinite(item.h) || item.w <= 0 || item.h <= 0) {
      throw new Error(`帧「${item.name}」的尺寸必须为正数`);
    }
    if (item.w + padding * 2 > maxWidth) {
      throw new Error(`帧「${item.name}」宽度超过图集最大宽度 ${maxWidth}`);
    }
  }

  const sorted = [...items].sort((a, b) => {
    if (b.h !== a.h) return b.h - a.h;
    return compareNames(a, b);
  });

  const placementById = new Map<string, PackPlacement>();
  let cursorX = padding;
  let cursorY = padding;
  let shelfHeight = 0;
  let maxRight = 0;
  let maxBottom = 0;

  for (const item of sorted) {
    // 当前行放不下时换行（首帧已在上面校验过宽度，必能放下）
    if (cursorX > padding && cursorX + item.w + padding > maxWidth) {
      cursorX = padding;
      cursorY += shelfHeight + padding;
      shelfHeight = 0;
    }
    const placement: PackPlacement = {
      id: item.id,
      name: item.name,
      x: cursorX,
      y: cursorY,
      w: item.w,
      h: item.h,
    };
    placementById.set(item.id, placement);
    cursorX += item.w + padding;
    shelfHeight = Math.max(shelfHeight, item.h);
    maxRight = Math.max(maxRight, placement.x + placement.w);
    maxBottom = Math.max(maxBottom, placement.y + placement.h);
  }

  let width = maxRight + padding;
  let height = maxBottom + padding;

  if (powerOfTwo) {
    width = nextPowerOfTwo(width);
    height = nextPowerOfTwo(height);
    if (width > MAX_POWER_OF_TWO_SIZE || height > MAX_POWER_OF_TWO_SIZE) {
      throw new Error(`图集尺寸超过 2 的幂上限 ${MAX_POWER_OF_TWO_SIZE}`);
    }
  }

  const placements: PackPlacement[] = [];
  for (const item of items) {
    const placement = placementById.get(item.id);
    if (placement) placements.push(placement);
  }
  return { width, height, placements };
}

/**
 * 由工程生成 AtlasDocument（atlas.json）：
 * - 打包工程中的全部帧；被动画引用的帧为已使用帧，其余给出 warning；
 * - 动画按原顺序包含，帧 id 映射为帧名；缺失帧用占位名保留位置，交由校验器报告；
 * - 空工程（没有帧）抛 Error('没有可打包的帧')。
 */
export function buildAtlasDocument(project: EditorProject, providedPacked?: PackedAtlas): BuildAtlasResult {
  if (project.frames.length === 0) {
    throw new Error('没有可打包的帧');
  }

  const packed =
    providedPacked ??
    packFrames(
      project.frames.map((frame) => ({
        id: frame.id,
        name: frame.name,
        w: frame.w,
        h: frame.h,
      })),
    );

  const placementById = new Map(packed.placements.map((placement) => [placement.id, placement]));
  const sourceNameById = new Map(project.sources.map((source) => [source.id, source.name.trim()]));
  const warnings: string[] = [];

  const referencedFrameIds = new Set<string>();
  for (const animation of project.animations) {
    for (const frameId of animation.frameIds) {
      referencedFrameIds.add(frameId);
    }
  }

  const frames: AtlasFrame[] = [];
  for (const frame of project.frames) {
    const placement = placementById.get(frame.id);
    if (!placement) {
      throw new Error(`打包结果缺少帧「${frame.name}」`);
    }
    const atlasFrame: AtlasFrame = {
      name: frame.name,
      x: placement.x,
      y: placement.y,
      w: placement.w,
      h: placement.h,
      anchor: { x: frame.anchor.x, y: frame.anchor.y },
    };
    const sourceName = sourceNameById.get(frame.sourceId);
    if (sourceName !== undefined && sourceName.length > 0) {
      atlasFrame.source = sourceName;
    } else {
      warnings.push(`帧「${frame.name}」引用的原画不存在，atlas.json 中将省略 source`);
    }
    frames.push(atlasFrame);

    if (!referencedFrameIds.has(frame.id)) {
      warnings.push(`帧「${frame.name}」未被任何动画引用（FRAME_UNUSED）`);
    }
  }

  const frameNameById = new Map(project.frames.map((frame) => [frame.id, frame.name]));
  const animations: AtlasAnimation[] = project.animations.map((animation) => {
    const mappedFrames = animation.frameIds.map((frameId) => {
      const frameName = frameNameById.get(frameId);
      if (frameName !== undefined) return frameName;
      warnings.push(`动画「${animation.name}」引用了不存在的帧：${frameId}`);
      return `__missing_frame__:${frameId}`;
    });
    const atlasAnimation: AtlasAnimation = {
      name: animation.name,
      frames: mappedFrames,
      fps: animation.fps,
      loop: animation.loop,
      tags: { ...animation.tags },
    };
    if (Array.isArray(animation.frameDurations)) {
      atlasAnimation.frameDurations = [...animation.frameDurations];
    }
    if (animation.loopCount !== undefined) {
      atlasAnimation.loopCount = animation.loopCount;
    }
    return atlasAnimation;
  });

  const document: AtlasDocument = {
    meta: {
      image: ATLAS_IMAGE_NAME,
      width: packed.width,
      height: packed.height,
      version: EDITOR_FORMAT_VERSION,
    },
    frames,
    animations,
  };

  return { document, packed, warnings };
}
