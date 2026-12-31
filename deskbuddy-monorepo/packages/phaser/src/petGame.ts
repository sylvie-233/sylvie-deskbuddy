import Phaser from 'phaser';
import type { CharacterMotionEvent, PetReadyPayload } from '@deskbuddy/types';
import type { PetBus } from './performanceRuntime';
import { PetController } from './petController';
import type { PetAtlasOptions, PetCharacterModelOptions, PetSceneOptions } from './petScene';
import { DEFAULT_PET_HEIGHT, DEFAULT_PET_WIDTH, PetScene } from './petScene';

const NON_TRANSPARENT_BACKGROUND = 0xfff7f2;

/** createPetGame 配置 */
export interface PetGameOptions {
  /** Phaser 挂载容器 */
  parent: HTMLElement;
  /** 画布宽，默认 300 */
  width?: number;
  /** 画布高，默认 340 */
  height?: number;
  /** 透明背景，默认 true */
  transparent?: boolean;
  /** 仅使用程序化占位资源（忽略 atlas） */
  placeholderOnly?: boolean;
  /** 可选图集资源；缺省或加载失败时自动回退程序化占位角色 */
  atlas?: PetAtlasOptions;
  /** 可选角色模型包；优先于图集与占位角色，加载失败时回退 */
  characterModel?: PetCharacterModelOptions;
  /** 模型动作事件回调（可选，供宿主叠加额外效果） */
  onCharacterModelEvent?: (event: CharacterMotionEvent) => void;
  /** 无交互多久后待机降频，默认取核心默认 30000ms */
  idleLowFrequencyMs?: number;
  /** 拖拽移动回调（屏幕坐标增量），主项目接到 window.deskBuddy.pet.moveBy */
  onDragMove?: (dx: number, dy: number) => void;
  /** 拖拽结束回调 */
  onDragEnd?: () => void;
  /** 就绪回调；同时会通过 petBus 广播 pet:ready */
  onReady?: (bounds: PetReadyPayload) => void;
  /** 事件总线；缺省使用全局 petBus，传 null 可关闭（测试/独立预览） */
  bus?: PetBus | null;
  /** 时间源，默认 Date.now */
  now?: () => number;
  /** 自定义计时器（供宿主或测试注入） */
  setTimer?: (callback: () => void, delayMs: number) => unknown;
  /** 清除 setTimer 返回的计时器 */
  clearTimer?: (handle: unknown) => void;
  /** 控制器状态切换去抖，默认 250ms */
  debounceMs?: number;
  /** 场景键，默认 'PetScene' */
  sceneKey?: string;
}

/** createPetGame 返回句柄 */
export interface PetGameHandle {
  game: Phaser.Game;
  controller: PetController;
  scene: PetScene;
  /** 清理事件监听、场景补间/计时器、控制器与 Phaser 实例；可重复调用 */
  destroy(): void;
  /** 开关交互（拖拽/点击） */
  setInteractionEnabled(enabled: boolean): void;
  /** 手动重新广播 pet:ready 并触发 onReady */
  emitReady(): void;
}

function normalizeDimension(value: number | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.max(32, Math.min(4096, Math.round(value)));
  }
  return fallback;
}

function applyCanvasStyle(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  canvas.style.display = 'block';
  canvas.style.background = 'transparent';
  canvas.style.backgroundColor = 'transparent';
  canvas.style.userSelect = 'none';
  canvas.style.touchAction = 'none';
  canvas.style.outline = 'none';
}

/**
 * 创建并挂载宠物 Phaser 游戏：
 * - Phaser.AUTO + 透明画布 + 无音频 + 禁用右键菜单；
 * - PetController 先于 Game 构造，以便在场景 create() 广播 pet:ready 时完成初始化；
 * - 所有 DOM 监听、补间、计时器随 destroy() 一并释放。
 */
export function createPetGame(options: PetGameOptions): PetGameHandle {
  if (!options || !options.parent) {
    throw new Error('createPetGame requires a parent HTMLElement');
  }

  const width = normalizeDimension(options.width, DEFAULT_PET_WIDTH);
  const height = normalizeDimension(options.height, DEFAULT_PET_HEIGHT);
  const transparent = options.transparent !== false;
  const atlas = options.placeholderOnly ? undefined : options.atlas;
  const characterModel = options.placeholderOnly ? undefined : options.characterModel;

  const sceneOptions: PetSceneOptions = {
    width,
    height,
    bus: options.bus,
    atlas,
    ...(characterModel ? { characterModel } : {}),
    ...(options.onCharacterModelEvent ? { onCharacterModelEvent: options.onCharacterModelEvent } : {}),
    placeholderOnly: options.placeholderOnly,
    idleLowFrequencyMs: options.idleLowFrequencyMs,
    onDragMove: options.onDragMove,
    onDragEnd: options.onDragEnd,
    onReady: options.onReady,
    now: options.now,
    sceneKey: options.sceneKey,
  };
  const scene = new PetScene(sceneOptions);

  const controller = new PetController({
    adapter: scene,
    bus: options.bus,
    now: options.now,
    setTimer: options.setTimer,
    clearTimer: options.clearTimer,
    idleLowFrequencyMs: options.idleLowFrequencyMs,
    debounceMs: options.debounceMs,
  });

  const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    parent: options.parent,
    width,
    height,
    transparent,
    backgroundColor: transparent ? 'rgba(0,0,0,0)' : NON_TRANSPARENT_BACKGROUND,
    scale: {
      mode: Phaser.Scale.NONE,
      autoCenter: Phaser.Scale.CENTER_BOTH,
      width,
      height,
      expandParent: false,
    },
    audio: { noAudio: true },
    disableContextMenu: true,
    antialias: true,
    banner: false,
    scene: [scene],
  };

  let game: Phaser.Game;
  try {
    game = new Phaser.Game(config);
  } catch (error) {
    try {
      controller.dispose();
    } catch {
      // 忽略创建失败时的清理异常
    }
    try {
      scene.destroyScene();
    } catch {
      // 忽略创建失败时的清理异常
    }
    throw error;
  }

  applyCanvasStyle(game.canvas);

  let destroyed = false;

  const handle: PetGameHandle = {
    game,
    controller,
    scene,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      try {
        controller.dispose();
      } catch {
        // 忽略控制器释放异常
      }
      try {
        scene.destroyScene();
      } catch {
        // 忽略场景清理异常
      }
      try {
        game.destroy(true);
      } catch {
        // 忽略 Phaser 销毁异常
      }
    },
    setInteractionEnabled(enabled: boolean): void {
      if (destroyed) return;
      controller.setInteractionEnabled(enabled);
    },
    emitReady(): void {
      if (destroyed) return;
      scene.emitReady();
    },
  };

  return handle;
}
