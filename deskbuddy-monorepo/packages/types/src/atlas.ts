import type { AffinityLevel, MoodLabel, PerformanceEvent } from './mood';
import type { PetAction, PetEmotion } from './pet';

/** 图集文档（编辑器导出与主项目 Phaser 加载共用契约） */
export interface AtlasMeta {
  /** 图集位图文件名 */
  image: string;
  /** 图集宽 */
  width: number;
  /** 图集高 */
  height: number;
  /** 图集格式版本 */
  version: string;
}

export interface AtlasFrame {
  /** 帧唯一标识 */
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** 锚点/原点，归一化 0~1 */
  anchor?: { x: number; y: number };
  /** 来源原画标识（可选） */
  source?: string;
}

export interface AtlasAnimationTags {
  event: PerformanceEvent;
  mood: MoodLabel;
  minLevel: AffinityLevel;
  action?: PetAction;
  emotion?: PetEmotion;
}

export interface AtlasAnimation {
  /** 动作/表情名（对应 PetAction 动作资源名） */
  name: string;
  /** 帧名序列 */
  frames: string[];
  fps: number;
  /** 单帧时长覆盖（毫秒），缺省按 fps */
  frameDurations?: number[];
  loop: boolean;
  /** 缺省无限循环 */
  loopCount?: number;
  tags: AtlasAnimationTags;
}

export interface AtlasDocument {
  meta: AtlasMeta;
  frames: AtlasFrame[];
  animations: AtlasAnimation[];
}

/** 编辑器动作/心情/特效资源映射配置 */
export interface AssetMappingConfig {
  actions: Record<string, string>;
  emotions: Record<string, string>;
  effects: Record<string, string>;
  fallbackChain: string[];
}

/** 编辑器导出预览成片的格式 */
export type PreviewClipFormat = 'gif' | 'webm';
