import type Phaser from 'phaser';
import { CharacterParameterState, clipMeshByMask } from '@deskbuddy/core';
import type { MotionSelectContext } from '@deskbuddy/core';
import type {
  CharacterArtMesh,
  CharacterCanvas,
  CharacterModelDocument,
  CharacterMotionEvent,
  PetEmotion,
} from '@deskbuddy/types';

/** 模型纹理键前缀（后接自增实例号，重建模型时互不覆盖） */
export const CHARACTER_MODEL_TEXTURE_PREFIX = 'character-model';

/** 不需要 Phaser 运行时即可测试的模型包图片加载函数签名 */
export type CharacterImageLoader = (dataUrl: string) => Promise<HTMLImageElement | HTMLCanvasElement>;

/** 模型画布 → 宠物画布的等比适配参数 */
export interface CharacterModelFit {
  scale: number;
  offsetX: number;
  offsetY: number;
  originX: number;
  originY: number;
}

/**
 * 计算模型画布到宠物舞台的适配参数：
 * 等比缩放并居中；模型内部坐标系为原点在脚底中心的 y 向上坐标，
 * 画布坐标原点（originX/originY）对应模型点 (0,0)。
 */
export function computeCharacterModelFit(
  canvas: CharacterCanvas,
  viewWidth: number,
  viewHeight: number,
): CharacterModelFit {
  const width = viewWidth > 0 && Number.isFinite(viewWidth) ? viewWidth : canvas.width;
  const height = viewHeight > 0 && Number.isFinite(viewHeight) ? viewHeight : canvas.height;
  const rawScale = Math.min(width / canvas.width, height / canvas.height);
  const scale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;
  return {
    scale,
    offsetX: (width - canvas.width * scale) / 2,
    offsetY: (height - canvas.height * scale) / 2,
    originX: canvas.originX,
    originY: canvas.originY,
  };
}

/**
 * 将模型设计坐标（y 向上）映射为画布屏幕坐标（y 向下）：
 * screenX = offsetX + (originX + x) * scale
 * screenY = offsetY + (originY - y) * scale
 */
export function mapCharacterModelPoint(
  fit: CharacterModelFit,
  x: number,
  y: number,
): { x: number; y: number } {
  return {
    x: fit.offsetX + (fit.originX + x) * fit.scale,
    y: fit.offsetY + (fit.originY - y) * fit.scale,
  };
}

/** 构建 Mesh2D 需要的交错顶点数组 [x, y, u, v, ...]（uv 为画布约定：左上 (0,0)，v 向下） */
export function buildCharacterMeshVertices(
  uv: readonly number[],
  poseVertices: ArrayLike<number>,
  fit: CharacterModelFit,
): number[] {
  const vertexCount = Math.floor(Math.min(uv.length, poseVertices.length) / 2);
  const vertices = new Array<number>(vertexCount * 4);
  for (let index = 0; index < vertexCount; index += 1) {
    const x = poseVertices[index * 2] ?? 0;
    const y = poseVertices[index * 2 + 1] ?? 0;
    vertices[index * 4] = fit.offsetX + (fit.originX + x) * fit.scale;
    vertices[index * 4 + 1] = fit.offsetY + (fit.originY - y) * fit.scale;
    vertices[index * 4 + 2] = uv[index * 2] ?? 0;
    vertices[index * 4 + 3] = uv[index * 2 + 1] ?? 0;
  }
  return vertices;
}

/** 原地更新顶点 x/y（保持 u/v 不变，避免每帧分配） */
export function updateCharacterMeshVertices(
  target: number[],
  poseVertices: ArrayLike<number>,
  fit: CharacterModelFit,
): void {
  const vertexCount = Math.floor(Math.min(target.length / 4, poseVertices.length / 2));
  for (let index = 0; index < vertexCount; index += 1) {
    const offset = index * 4;
    const x = poseVertices[index * 2] ?? 0;
    const y = poseVertices[index * 2 + 1] ?? 0;
    target[offset] = fit.offsetX + (fit.originX + x) * fit.scale;
    target[offset + 1] = fit.offsetY + (fit.originY - y) * fit.scale;
  }
}

/** 构建 Mesh2D 索引数组 [a, b, c, 0, ...]（page 固定 0） */
export function buildCharacterMeshIndices(indices: readonly number[]): number[] {
  const triangleIndexCount = Math.floor(indices.length / 3);
  const result = new Array<number>(triangleIndexCount * 4);
  for (let index = 0; index < triangleIndexCount; index += 1) {
    result[index * 4] = indices[index * 3] ?? 0;
    result[index * 4 + 1] = indices[index * 3 + 1] ?? 0;
    result[index * 4 + 2] = indices[index * 3 + 2] ?? 0;
    result[index * 4 + 3] = 0;
  }
  return result;
}

/**
 * 模型混合模式 → Phaser 4 BlendModes 数值：
 * NORMAL=0、ADD=1、MULTIPLY=2、SCREEN=3（与 Phaser.Renderer.BlendModes 对齐）。
 */
export function toPhaserBlendMode(mode: CharacterArtMesh['blendMode']): number {
  switch (mode) {
    case 'add':
      return 1;
    case 'multiply':
      return 2;
    case 'screen':
      return 3;
    case 'normal':
    default:
      return 0;
  }
}

/** 生成带实例号的纹理键：character-model:<instance>:<modelId>:<imageName> */
export function createCharacterTextureKey(
  instanceId: number,
  modelId: string,
  imageName: string,
  prefix = CHARACTER_MODEL_TEXTURE_PREFIX,
): string {
  const safe = (value: string): string => value.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${safe(prefix)}:${instanceId}:${safe(modelId)}:${safe(imageName)}`;
}

/** Phaser 4 渲染器类型常量：WEBGL = 2（Mesh2D 仅 WebGL 渲染器可用，Canvas 下为 NOOP） */
const PHASER_WEBGL_RENDERER_TYPE = 2;

/** Mesh2D 仅 WebGL 可用；Canvas 渲染器下直接抛错以便 PetScene 回退图集/占位角色 */
function assertWebGLScene(scene: Phaser.Scene): void {
  const renderer = (scene as { sys?: { renderer?: { type?: number } } }).sys?.renderer;
  if (renderer && typeof renderer.type === 'number' && renderer.type !== PHASER_WEBGL_RENDERER_TYPE) {
    throw new Error('角色模型 Mesh2D 需要 WebGL 渲染器');
  }
}

/** 默认图片加载器：用 HTMLImageElement 解码 data URL（要求浏览器环境） */
export function loadHtmlImageFromDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (typeof Image === 'undefined') {
      reject(new Error('当前环境不支持图片解码'));
      return;
    }
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片解码失败'));
    image.src = dataUrl;
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sourceDimensions(source: HTMLImageElement | HTMLCanvasElement): {
  width: number;
  height: number;
} {
  if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
    return { width: source.naturalWidth, height: source.naturalHeight };
  }
  const maybeImage = source as Partial<HTMLImageElement>;
  if (typeof maybeImage.naturalWidth === 'number' && typeof maybeImage.naturalHeight === 'number') {
    return { width: maybeImage.naturalWidth, height: maybeImage.naturalHeight };
  }
  const canvasLike = source as HTMLCanvasElement;
  return { width: canvasLike.width, height: canvasLike.height };
}

let nextTextureInstanceId = 1;

export interface CharacterModelRuntimeOptions {
  scene: Phaser.Scene;
  document: CharacterModelDocument;
  /** image name → data URL（由主进程校验并读出） */
  images: Record<string, string>;
  /** 宠物舞台宽高（画布像素），缺省使用模型画布尺寸 */
  width?: number;
  height?: number;
  /** 动作事件回调（effect/expression）；表情事件已由内部状态机应用，宿主可据此叠加特效 */
  onEvent?: (event: CharacterMotionEvent) => void;
  /** 加权随机与眨眼随机源，缺省 Math.random */
  random?: () => number;
  /** 可注入的图片解码器（测试/特殊环境） */
  imageLoader?: CharacterImageLoader;
  /** 纹理键前缀，缺省 'character-model' */
  texturePrefix?: string;
  /**
   * 是否翻转 V 坐标，缺省 true：模型 uv 约定左上 (0,0)、v 向下，
   * 而 Phaser 纹理默认 flipY=true（上传后 v=0 对应图片底部），需由 Mesh2D 写回 1-v。
   */
  flipV?: boolean;
  /** 全局透明度（0..1），与模型 mesh.opacity 相乘；角色整体透明度仍由外壳样式控制 */
  alpha?: number;
}

interface MeshMaskInfo {
  poseIndex: number;
  uv: readonly number[];
  indices: readonly number[];
}

interface MeshEntry {
  gameObject: Phaser.GameObjects.Mesh2D;
  vertices: number[];
  poseIndex: number;
  opacity: number;
  uv: readonly number[];
  indices: readonly number[];
  /** 遮挡蒙版（E-25）：每帧按蒙版网格三角形裁剪当前网格几何 */
  mask: MeshMaskInfo | null;
}

/**
 * Phaser 角色模型运行时：
 * - 所有参数/动作/表情/物理/口型/眨眼决策由 core 的 CharacterParameterState 完成；
 * - 本类只负责图片纹理创建/释放、Mesh2D 创建与每帧顶点写回、事件转发；
 * - 坐标系：模型 y 向上 → 画布 y 向下（见 computeCharacterModelFit）。
 */
export class CharacterModelRuntime {
  readonly document: CharacterModelDocument;
  readonly fit: CharacterModelFit;
  private readonly state: CharacterParameterState;
  private readonly scene: Phaser.Scene;
  private readonly meshes: MeshEntry[] = [];
  private readonly textureKeys: string[] = [];
  private readonly onEvent: ((event: CharacterMotionEvent) => void) | undefined;
  private globalAlpha: number;
  private disposed = false;

  private constructor(
    options: CharacterModelRuntimeOptions,
    state: CharacterParameterState,
    fit: CharacterModelFit,
  ) {
    this.scene = options.scene;
    this.document = options.document;
    this.state = state;
    this.fit = fit;
    this.onEvent = options.onEvent;
    const alpha = typeof options.alpha === 'number' && Number.isFinite(options.alpha) ? options.alpha : 1;
    this.globalAlpha = Math.max(0, Math.min(1, alpha));
  }

  /**
   * 加载图片、创建纹理与 Mesh2D 并返回可用运行时；任何失败会清理已创建资源后抛出异常，
   * 由 PetScene 捕获并回退图集/程序化占位角色。
   */
  static async create(options: CharacterModelRuntimeOptions): Promise<CharacterModelRuntime> {
    const { scene, document } = options;
    assertWebGLScene(scene);
    const state = new CharacterParameterState(document, {
      ...(options.random ? { random: options.random } : {}),
    });
    const viewWidth = options.width ?? document.canvas.width;
    const viewHeight = options.height ?? document.canvas.height;
    const fit = computeCharacterModelFit(document.canvas, viewWidth, viewHeight);
    const runtime = new CharacterModelRuntime(options, state, fit);

    const instanceId = nextTextureInstanceId;
    nextTextureInstanceId += 1;
    const loadImage = options.imageLoader ?? loadHtmlImageFromDataUrl;
    const imageKeys = new Map<string, string>();

    try {
      for (const image of document.images) {
        const dataUrl = options.images[image.name];
        if (typeof dataUrl !== 'string' || dataUrl.trim().length === 0) {
          throw new Error(`缺少图片资源：${image.name}`);
        }
        if (!dataUrl.startsWith('data:image/')) {
          throw new Error(`图片资源不是合法 data URL：${image.name}`);
        }
        const source = await loadImage(dataUrl);
        const dims = sourceDimensions(source);
        if (!(dims.width > 0 && dims.height > 0)) {
          throw new Error(`图片尺寸非法：${image.name}`);
        }
        if (dims.width !== image.width || dims.height !== image.height) {
          console.warn(
            `[deskbuddy] 模型图片尺寸与文档不一致：${image.name} 文档 ${image.width}x${image.height}，实际 ${dims.width}x${dims.height}`,
          );
        }
        const key = createCharacterTextureKey(
          instanceId,
          document.modelId,
          image.name,
          options.texturePrefix,
        );
        if (scene.textures.exists(key)) scene.textures.remove(key);
        const texture = scene.textures.addImage(key, source as HTMLImageElement);
        if (!texture) throw new Error(`创建纹理失败：${image.name}`);
        runtime.textureKeys.push(key);
        imageKeys.set(image.name, key);
      }

      const pose = state.evaluatePose();
      const compiledMeshes = state.compiled.meshes;
      const meshIndexById = new Map<string, number>();
      compiledMeshes.forEach((compiled, meshIndex) => {
        meshIndexById.set(compiled.mesh.id, meshIndex);
      });
      for (let index = 0; index < compiledMeshes.length; index += 1) {
        const compiled = compiledMeshes[index];
        if (!compiled) continue;
        const mesh = compiled.mesh;
        // 遮罩网格仅用于裁剪其他网格，不创建 Mesh2D（E-25）
        if (mesh.isMask === true) continue;
        const textureKey = imageKeys.get(mesh.image);
        if (!textureKey) throw new Error(`网格引用了不存在的图片：${mesh.image}`);
        const poseVertices = pose.meshVertices[index];
        if (!poseVertices) throw new Error(`网格姿态数据缺失：${mesh.id}`);
        let mask: MeshMaskInfo | null = null;
        if (mesh.mask) {
          const maskIndex = meshIndexById.get(mesh.mask.meshId);
          const maskCompiled = maskIndex !== undefined ? compiledMeshes[maskIndex] : undefined;
          if (
            maskIndex !== undefined &&
            maskIndex !== index &&
            maskCompiled &&
            maskCompiled.mesh.isMask === true
          ) {
            mask = {
              poseIndex: maskIndex,
              uv: maskCompiled.mesh.uv,
              indices: maskCompiled.mesh.indices,
            };
          }
        }
        const vertices = buildCharacterMeshVertices(mesh.uv, poseVertices, fit);
        const indices = buildCharacterMeshIndices(mesh.indices);
        const gameObject = scene.add.mesh2d(
          0,
          0,
          textureKey,
          vertices,
          indices,
          options.flipV !== false,
        );
        gameObject.renderAsTriangles = true;
        // 有图层组时按展平后的渲染顺序作为深度，保证组整体参与同级排序（E-26）
        const depth =
          (document.layerGroups?.length ?? 0) > 0 ? compiled.renderOrder : mesh.zIndex;
        gameObject.setDepth(depth);
        const effectiveOpacity = mesh.opacity * compiled.groupOpacity;
        gameObject.setAlpha(effectiveOpacity * runtime.globalAlpha);
        gameObject.setBlendMode(toPhaserBlendMode(mesh.blendMode));
        runtime.meshes.push({
          gameObject,
          vertices,
          poseIndex: index,
          opacity: effectiveOpacity,
          uv: mesh.uv,
          indices: mesh.indices,
          mask,
        });
      }

      // 首帧：初始化参数姿态与待机 t=0 事件
      runtime.update(0);
      return runtime;
    } catch (error) {
      console.warn('[deskbuddy] 角色模型运行时创建失败：', errorMessage(error));
      runtime.destroy();
      throw error;
    }
  }

  get disposedState(): boolean {
    return this.disposed;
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

  get isActionActive(): boolean {
    return this.state.currentAction !== null;
  }

  get activeExpressionId(): string | null {
    return this.state.activeExpressionId;
  }

  get targetExpressionId(): string | null {
    return this.state.targetExpressionId;
  }

  get meshCount(): number {
    return this.meshes.length;
  }

  get textureKeysCopy(): readonly string[] {
    return [...this.textureKeys];
  }

  /** 播放动作（按 action 从模型 motions 加权抽取）；返回 false 保持当前动作/待机不变 */
  playAction(action: string, context: MotionSelectContext = {}): boolean {
    if (this.disposed) return false;
    return this.state.playAction(action, context);
  }

  playMotion(motionId: string): boolean {
    if (this.disposed) return false;
    return this.state.playMotion(motionId);
  }

  stopAction(): void {
    if (this.disposed) return;
    this.state.stopAction();
  }

  resetToIdle(): void {
    if (this.disposed) return;
    this.state.resetToIdle();
  }

  setExpression(expressionId: string | null): boolean {
    if (this.disposed) return false;
    return this.state.setExpression(expressionId);
  }

  setEmotion(emotion: PetEmotion | null): boolean {
    if (this.disposed) return false;
    return this.state.setEmotion(emotion) !== null;
  }

  setSpeaking(speaking: boolean): void {
    if (this.disposed) return;
    this.state.setSpeaking(speaking);
  }

  /** 设置全局透明度（与各 mesh.opacity 相乘） */
  setAlpha(alpha: number): void {
    if (this.disposed) return;
    const next = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
    if (next === this.globalAlpha) return;
    this.globalAlpha = next;
    for (const entry of this.meshes) {
      entry.gameObject.setAlpha(entry.opacity * next);
    }
  }

  get alpha(): number {
    return this.globalAlpha;
  }

  reset(): void {
    if (this.disposed) return;
    this.state.reset();
    this.update(0);
  }

  /** 推进一帧：更新参数状态、写回 Mesh2D 顶点并转发动作事件 */
  update(deltaMs: number): void {
    if (this.disposed) return;
    const dt = typeof deltaMs === 'number' && Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs : 0;
    const result = this.state.update(dt);
    const pose = this.state.evaluatePose();
    for (const entry of this.meshes) {
      const poseVertices = pose.meshVertices[entry.poseIndex];
      if (!poseVertices) continue;
      if (!entry.mask) {
        updateCharacterMeshVertices(entry.vertices, poseVertices, this.fit);
        continue;
      }
      const maskVertices = pose.meshVertices[entry.mask.poseIndex];
      if (!maskVertices) continue;
      const clipped = clipMeshByMask(
        { vertices: poseVertices, uv: entry.uv, indices: entry.indices },
        { vertices: maskVertices, uv: entry.mask.uv, indices: entry.mask.indices },
      );
      if (clipped.indices.length < 3) {
        // 与蒙版无交集：清空顶点/索引并隐藏，避免绘制残留
        entry.vertices = [];
        entry.gameObject.vertices = [];
        entry.gameObject.indices = [];
        entry.gameObject.setVisible(false);
        continue;
      }
      const vertices = buildCharacterMeshVertices(clipped.uv, clipped.vertices, this.fit);
      const indices = buildCharacterMeshIndices(clipped.indices);
      entry.vertices = vertices;
      entry.gameObject.vertices = vertices;
      entry.gameObject.indices = indices;
      entry.gameObject.setVisible(true);
    }
    if (this.onEvent) {
      for (const event of result.events) {
        try {
          this.onEvent(event);
        } catch {
          // 忽略宿主事件回调异常，避免中断渲染
        }
      }
    }
  }

  /** 销毁 Mesh2D 与纹理（可重复调用） */
  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.meshes) {
      try {
        entry.gameObject.destroy();
      } catch {
        // 忽略已销毁网格
      }
    }
    this.meshes.length = 0;
    for (const key of this.textureKeys) {
      try {
        if (this.scene.textures.exists(key)) this.scene.textures.remove(key);
      } catch {
        // 忽略纹理已移除
      }
    }
    this.textureKeys.length = 0;
  }
}
