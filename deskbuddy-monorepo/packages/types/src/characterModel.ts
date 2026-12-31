import type { AffinityLevel, MoodLabel, PerformanceEvent } from './mood';
import type { PetAction, PetEmotion } from './pet';

/** 角色模型设计画布：原点为脚底中心，模型坐标 x 向右、y 向上（单位为设计像素） */
export interface CharacterCanvas {
  width: number;
  height: number;
  /** 模型原点在宠物窗设计画布中的屏幕 x（像素） */
  originX: number;
  /** 模型原点在宠物窗设计画布中的屏幕 y（像素，向下为正） */
  originY: number;
}

/** 模型包引用的位图（相对模型目录 textures/） */
export interface CharacterImageAsset {
  name: string;
  /** 相对路径，仅允许 textures/<name>.(png|webp|jpg|jpeg) */
  file: string;
  width: number;
  height: number;
}

/** 参数定义；standard 参数的范围与默认值固定见 core 标准参数表 */
export interface CharacterParameterDef {
  id: string;
  label: string;
  min: number;
  max: number;
  default: number;
  standard?: boolean;
}

/** 参数绑定：在一个目标上为指定参数声明关键形取值点 */
export interface CharacterBinding {
  parameter: string;
  keys: number[];
}

export interface CharacterArtMeshKeyform {
  /** 所有绑定参数的具体取值（必须与 bindings 的笛卡尔积一一对应） */
  values: Record<string, number>;
  /** 与静止 vertices 等长的网格顶点（模型设计坐标，x/y 交替） */
  vertices: number[];
}

export type CharacterBlendMode = 'normal' | 'add' | 'multiply' | 'screen';

/**
 * 图层组（formatVersion 1.2+）：父子渲染层级节点。
 * 同一容器内的子图层组与 ArtMesh 按 zIndex 升序渲染（同 zIndex 时图层组在前、保持声明顺序），
 * 组的 opacity 与子节点透明度逐级相乘；ArtMesh 通过 group 字段归属图层组。
 */
export interface CharacterLayerGroup {
  id: string;
  name?: string;
  /** 父图层组 id；null 表示顶层 */
  parent: string | null;
  /** 组内同级排序（与 ArtMesh zIndex 同一语义，范围 [-1000, 1000]） */
  zIndex: number;
  /** 组透明度 0..1，与子网格/子组透明度相乘 */
  opacity: number;
}

/** 裁剪遮罩引用：使用 isMask 网格的几何区域裁剪当前 ArtMesh */
export interface CharacterArtMeshMask {
  /** 遮罩 ArtMesh 的 id（目标网格必须声明 isMask: true） */
  meshId: string;
}

/** ArtMesh：带 UV 与三角拓扑的分层网格 */
export interface CharacterArtMesh {
  id: string;
  name?: string;
  image: string;
  zIndex: number;
  opacity: number;
  blendMode: CharacterBlendMode;
  /** 父变形器 id；null 表示直接使用模型设计坐标 */
  parent: string | null;
  vertices: number[];
  uv: number[];
  /** 三角形索引列表（每 3 个为顶点下标） */
  indices: number[];
  bindings?: CharacterBinding[];
  keyforms?: CharacterArtMeshKeyform[];
  /** 遮罩网格：仅用于裁剪其他网格，不直接绘制（formatVersion 1.1+） */
  isMask?: boolean;
  /** 遮罩引用：使用 isMask 网格裁剪本网格；null/缺省表示不裁剪（formatVersion 1.1+） */
  mask?: CharacterArtMeshMask | null;
  /** 所属图层组 id；null/缺省表示直接位于根层级（formatVersion 1.2+） */
  group?: string | null;
}

export interface CharacterDeformerBase {
  id: string;
  name?: string;
  parent: string | null;
  bindings?: CharacterBinding[];
}

export interface CharacterWarpBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CharacterWarpKeyform {
  values: Record<string, number>;
  /** 控制点（x/y 交替），顺序为 row-major：row 0 为 y 最小行，行内从左到右 */
  points: number[];
}

/** WarpDeformer：规则控制网格双线性自由变形 */
export interface CharacterWarpDeformer extends CharacterDeformerBase {
  type: 'warp';
  bounds: CharacterWarpBounds;
  cols: number;
  rows: number;
  keyforms?: CharacterWarpKeyform[];
}

export interface CharacterRotationTransform {
  x?: number;
  y?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
}

export interface CharacterRotationKeyform {
  values: Record<string, number>;
  transform: CharacterRotationTransform;
}

/** RotationDeformer：绕枢轴的旋转/缩放/平移变形 */
export interface CharacterRotationDeformer extends CharacterDeformerBase {
  type: 'rotation';
  pivot: { x: number; y: number };
  restTransform?: CharacterRotationTransform;
  keyforms?: CharacterRotationKeyform[];
}

export type CharacterDeformer = CharacterWarpDeformer | CharacterRotationDeformer;

export type CharacterEasing = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'step';

export interface CharacterTrackKey {
  /** 局部时间（毫秒），严格递增且在 [0, durationMs] 内 */
  t: number;
  value: number;
  easing?: CharacterEasing;
}

export interface CharacterTrack {
  parameter: string;
  mode?: 'override' | 'add';
  keys: CharacterTrackKey[];
}

export type CharacterMotionEvent =
  | { timeMs: number; type: 'effect'; effect: string }
  | { timeMs: number; type: 'expression'; expressionId: string };

export interface CharacterMotionTags {
  moods?: MoodLabel[];
  events?: PerformanceEvent[];
  minLevel?: AffinityLevel;
}

/** 动作 Motion：参数关键帧轨道 + 事件 */
export interface CharacterMotion {
  id: string;
  name?: string;
  /** 表演动作标识（候选池/指令/工具引用），与 PetAction 或自定义动作名对应 */
  action: PetAction | (string & {});
  durationMs: number;
  loop?: boolean;
  loopCount?: number;
  weight?: number;
  fadeInMs?: number;
  fadeOutMs?: number;
  tags?: CharacterMotionTags;
  events?: CharacterMotionEvent[];
  tracks: CharacterTrack[];
}

/** 表情：参数预设 + 可选情绪映射 */
export interface CharacterExpression {
  id: string;
  name?: string;
  emotion?: PetEmotion;
  parameters: Record<string, number>;
  mode?: 'override' | 'add';
  fadeInMs?: number;
  fadeOutMs?: number;
}

export interface CharacterPhysicsInput {
  parameter: string;
  weight: number;
}

/** 物理：输入参数 → 弹簧-阻尼归一化状态 → 输出参数 */
export interface CharacterPhysicsEntry {
  id: string;
  name?: string;
  inputs: CharacterPhysicsInput[];
  output: string;
  stiffness: number;
  damping: number;
  gravity?: number;
  wind?: number;
  maxSpeed?: number;
}

export interface CharacterModelDefaults {
  idleMotionId?: string | null;
  autoBlink?: boolean;
  blinkMinIntervalMs?: number;
  blinkMaxIntervalMs?: number;
  blinkDurationMs?: number;
}

/** 角色模型包 model.json 契约（formatVersion 1.x） */
export interface CharacterModelDocument {
  formatVersion: string;
  modelId: string;
  name: string;
  version?: string;
  author?: string;
  notes?: string;
  canvas: CharacterCanvas;
  images: CharacterImageAsset[];
  parameters: CharacterParameterDef[];
  deformers: CharacterDeformer[];
  artMeshes: CharacterArtMesh[];
  /** 图层组列表（formatVersion 1.2+；旧文档缺省视为无分组） */
  layerGroups?: CharacterLayerGroup[];
  expressions: CharacterExpression[];
  motions: CharacterMotion[];
  physics: CharacterPhysicsEntry[];
  defaults?: CharacterModelDefaults;
}

/** 主进程读取并校验后的模型包负载 */
export interface CharacterModelPayload {
  loadedFrom: string;
  /** ready=校验与图片读取均通过；invalid=找到模型包但校验/读取失败 */
  status: 'ready' | 'invalid';
  document: CharacterModelDocument | null;
  /** image name → data URL（image/png|image/webp|image/jpeg）；invalid 时为空对象 */
  images: Record<string, string>;
  errors: string[];
  warnings: string[];
}
