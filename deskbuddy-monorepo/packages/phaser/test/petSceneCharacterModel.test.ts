import { describe, expect, it, vi } from 'vitest';
import type {
  CharacterModelDocument,
  CharacterMotionEvent,
  CharacterParameterDef,
} from '@deskbuddy/types';

vi.mock('phaser', () => {
  class FakeMesh2D {
    renderAsTriangles = false;
    depth = 0;
    alpha = 1;
    blendMode = 1;
    destroyed = false;
    readonly flipV: boolean;

    constructor(
      readonly key: string,
      readonly vertices: number[],
      readonly indices: number[],
      flipV: boolean,
    ) {
      this.flipV = flipV;
    }

    setDepth(depth: number): this {
      this.depth = depth;
      return this;
    }

    setAlpha(alpha: number): this {
      this.alpha = alpha;
      return this;
    }

    setBlendMode(mode: number): this {
      this.blendMode = mode;
      return this;
    }

    destroy(): void {
      this.destroyed = true;
    }
  }

  class FakeZone {
    interactive = true;

    setOrigin(): this {
      return this;
    }

    setDepth(): this {
      return this;
    }

    setInteractive(): this {
      this.interactive = true;
      return this;
    }

    disableInteractive(): this {
      this.interactive = false;
      return this;
    }

    on(): this {
      return this;
    }

    destroy(): void {
      this.interactive = false;
    }
  }

  class FakeTimer {
    removed = false;
    fired = false;

    constructor(
      readonly delay: number,
      readonly callback: () => void,
    ) {}

    remove(): void {
      this.removed = true;
    }

    fire(): void {
      if (this.removed || this.fired) return;
      this.fired = true;
      this.callback();
    }
  }

  class FakeTween {
    stopped = false;

    constructor(readonly config: Record<string, unknown>) {}

    stop(): void {
      this.stopped = true;
    }
  }

  class FakeText {
    setOrigin(): this {
      return this;
    }
    setDepth(): this {
      return this;
    }
    setAlpha(): this {
      return this;
    }
    setAngle(): this {
      return this;
    }
    setScale(): this {
      return this;
    }
    setPosition(): this {
      return this;
    }
    destroy(): void {
      // no-op
    }
  }

  class FakeGraphics {
    setDepth(): this {
      return this;
    }
    setPosition(): this {
      return this;
    }
    lineStyle(): this {
      return this;
    }
    fillStyle(): this {
      return this;
    }
    lineBetween(): this {
      return this;
    }
    strokeCircle(): this {
      return this;
    }
    beginPath(): this {
      return this;
    }
    arc(): this {
      return this;
    }
    strokePath(): this {
      return this;
    }
    fillCircle(): this {
      return this;
    }
    fillTriangle(): this {
      return this;
    }
    setAlpha(): this {
      return this;
    }
    setAngle(): this {
      return this;
    }
    setScale(): this {
      return this;
    }
    destroy(): void {
      // no-op
    }
  }

  class FakeScene {
    readonly events = { once: (): void => undefined, off: (): void => undefined };
    readonly load = { once: (): void => undefined, atlas: (): void => undefined };
    readonly textures = {
      keys: new Map<string, unknown>(),
      exists(key: string): boolean {
        return this.keys.has(key);
      },
      remove(key: string): void {
        this.keys.delete(key);
      },
      addImage(key: string): { key: string } {
        this.keys.set(key, { key });
        return { key };
      },
    };
    readonly anims = {
      exists: (): boolean => false,
      create: (): void => undefined,
    };
    readonly time = {
      timers: [] as FakeTimer[],
      delayedCall(delay: number, callback: () => void): FakeTimer {
        const timer = new FakeTimer(delay, callback);
        this.timers.push(timer);
        return timer;
      },
      removeAllEvents(): void {
        for (const timer of this.timers) timer.remove();
      },
    };
    readonly tweens = {
      tweens: [] as FakeTween[],
      add(config: Record<string, unknown>): FakeTween {
        const tween = new FakeTween(config);
        this.tweens.push(tween);
        return tween;
      },
      killAll(): void {
        for (const tween of this.tweens) tween.stop();
      },
    };
    readonly input = { removeAllListeners: (): void => undefined };
    readonly game = { canvas: null as HTMLCanvasElement | null };
    readonly meshes: FakeMesh2D[] = [];
    readonly add = {
      zone: (): FakeZone => new FakeZone(),
      text: (): FakeText => new FakeText(),
      graphics: (): FakeGraphics => new FakeGraphics(),
      mesh2d: (
        _x: number,
        _y: number,
        key: string,
        vertices: number[],
        indices: number[],
        flipV = false,
      ): FakeMesh2D => {
        const mesh = new FakeMesh2D(key, vertices, indices, flipV);
        this.meshes.push(mesh);
        return mesh;
      },
    };

    constructor(_config?: { key?: string }) {}
  }

  return {
    default: {
      Scene: FakeScene,
      Scenes: { Events: { SHUTDOWN: 'shutdown' } },
      AUTO: 0,
      Scale: { NONE: 0, CENTER_BOTH: 1 },
    },
  };
});

vi.mock('../src/placeholderScene', () => {
  class FakeCharacter {
    readonly baseX: number;
    readonly baseY: number;
    readonly root = {};
    readonly tail = {};
    visible = true;
    emotion = 'neutral';
    speaking = false;
    listening = false;
    mouthOpenness = 0;
    resetPoseCount = 0;

    constructor(_scene: unknown, options: { width: number; height: number }) {
      this.baseX = options.width / 2;
      this.baseY = Math.round(options.height * 0.52);
    }

    setEmotion(emotion: string): void {
      this.emotion = emotion;
    }
    setSpeaking(speaking: boolean): void {
      this.speaking = speaking;
    }
    setListening(listening: boolean): void {
      this.listening = listening;
    }
    setVisible(visible: boolean): void {
      this.visible = visible;
    }
    setBlink(): void {
      // no-op
    }
    setMouthOpenness(openness: number): void {
      this.mouthOpenness = openness;
    }
    resetPose(): void {
      this.resetPoseCount += 1;
    }
    destroy(): void {
      this.visible = false;
    }
  }

  class FakeEffectLayer {
    readonly playCalls: Array<{ name: string; opts: unknown }> = [];

    constructor(_scene: unknown, _x: number, _y: number) {}

    play(name: string, opts: unknown): void {
      this.playCalls.push({ name, opts });
    }

    destroy(): void {
      // no-op
    }
  }

  return {
    PLACEHOLDER_PALETTE: new Proxy({}, { get: () => 0 }),
    PlaceholderCharacter: FakeCharacter,
    PlaceholderEffectLayer: FakeEffectLayer,
  };
});

import { PetScene } from '../src/petScene';
import type { PetCharacterModelOptions } from '../src/petScene';

interface FakeCharacterView {
  visible: boolean;
  emotion: string;
  speaking: boolean;
  mouthOpenness: number;
}

interface FakeEffectLayerView {
  playCalls: Array<{ name: string; opts: unknown }>;
}

interface RuntimeView {
  parameters: Readonly<Record<string, number>>;
  currentAction: string | null;
  isActionActive: boolean;
}

interface PetSceneInternals {
  readonly character: FakeCharacterView | null;
  readonly effects: FakeEffectLayerView | null;
  readonly modelRuntime: RuntimeView | null;
  readonly modelFailed: boolean;
  readonly idleActive: boolean;
  readonly textures: { keys: Map<string, unknown> };
}

function param(
  id: string,
  min: number,
  max: number,
  def: number,
  standard = false,
): CharacterParameterDef {
  return { id, label: id, min, max, default: def, standard };
}

function createModelDocument(): CharacterModelDocument {
  return {
    formatVersion: '1.0.0',
    modelId: 'scene_demo',
    name: '场景模型',
    canvas: { width: 300, height: 340, originX: 150, originY: 177 },
    images: [{ name: 'face', file: 'textures/face.png', width: 16, height: 16 }],
    parameters: [
      param('mouthOpen', 0, 1, 0, true),
      param('mouthForm', -1, 1, 0, true),
      param('arm', -1, 1, 0),
    ],
    deformers: [],
    artMeshes: [
      {
        id: 'body_mesh',
        image: 'face',
        zIndex: 0,
        opacity: 1,
        blendMode: 'normal',
        parent: null,
        vertices: [-10, 0, 10, 0, 10, 20, -10, 20],
        uv: [0, 0, 1, 0, 1, 1, 0, 1],
        indices: [0, 1, 2, 0, 2, 3],
        bindings: [{ parameter: 'arm', keys: [0, 1] }],
        keyforms: [
          { values: { arm: 0 }, vertices: [-10, 0, 10, 0, 10, 20, -10, 20] },
          { values: { arm: 1 }, vertices: [0, 0, 20, 0, 20, 20, 0, 20] },
        ],
      },
    ],
    motions: [
      {
        id: 'idle',
        action: 'idle',
        durationMs: 1000,
        loop: true,
        tracks: [],
      },
      {
        id: 'wave_1',
        action: 'wave',
        durationMs: 1000,
        tracks: [
          {
            parameter: 'arm',
            keys: [
              { t: 0, value: 0 },
              { t: 1000, value: 1 },
            ],
          },
        ],
        events: [{ timeMs: 0, type: 'effect', effect: 'sparkle' }],
      },
      {
        id: 'look_1',
        name: '东张西望',
        action: 'look_around',
        durationMs: 600,
        tracks: [
          {
            parameter: 'arm',
            keys: [
              { t: 0, value: 0 },
              { t: 600, value: 1 },
            ],
          },
        ],
      },
    ],
    expressions: [
      {
        id: 'happy',
        emotion: 'happy',
        parameters: { mouthForm: 1 },
        fadeInMs: 100,
        fadeOutMs: 50,
      },
    ],
    physics: [],
    defaults: { idleMotionId: 'idle', autoBlink: false },
  };
}

const modelOptions: PetCharacterModelOptions = {
  document: createModelDocument(),
  images: { face: 'data:image/png;base64,AAAA' },
};

const fakeImageLoader = async (): Promise<HTMLCanvasElement> =>
  ({ width: 16, height: 16 }) as unknown as HTMLCanvasElement;

async function flushAsync(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function createScene(options: {
  imageLoader?: (dataUrl: string) => Promise<HTMLImageElement | HTMLCanvasElement>;
  includeModel?: boolean;
  onEvent?: (event: CharacterMotionEvent) => void;
} = {}): { scene: PetScene; internal: PetSceneInternals } {
  const includeModel = options.includeModel !== false;
  const scene = new PetScene({
    bus: null,
    idleLowFrequencyMs: 60000,
    ...(includeModel
      ? { characterModel: modelOptions, characterImageLoader: options.imageLoader ?? fakeImageLoader }
      : { placeholderOnly: true }),
    ...(options.onEvent ? { onCharacterModelEvent: options.onEvent } : {}),
  });
  scene.create();
  return { scene, internal: scene as unknown as PetSceneInternals };
}

describe('PetScene 角色模型接入', () => {
  it('模型就绪后隐藏占位角色并接管待机，动作/自定义动作/事件走模型', async () => {
    const events: CharacterMotionEvent[] = [];
    const { scene, internal } = createScene({ onEvent: (event) => events.push(event) });
    await flushAsync();

    expect(internal.modelRuntime).not.toBeNull();
    expect(internal.character?.visible).toBe(false);
    expect(internal.idleActive).toBe(true);
    expect(internal.textures.keys.size).toBe(1);

    scene.playAction('wave', { durationMs: 400 });
    expect(scene.currentAction).toBe('wave');
    expect(scene.isActionActive).toBe(true);
    scene.update(0, 500);
    expect(internal.modelRuntime?.parameters.arm).toBeCloseTo(0.5);
    expect(events[0]).toMatchObject({ type: 'effect', effect: 'sparkle' });
    expect(internal.effects?.playCalls[0]?.name).toBe('sparkle');
    expect(scene.getCharacterModelDebugState().lastEffect).toBe('sparkle');

    // 模型动作按自身 durationMs（1000ms）结束，而不是调用方/占位动作时长
    scene.update(0, 500);
    expect(scene.isActionActive).toBe(false);
    expect(scene.currentAction).toBeNull();
    expect(internal.idleActive).toBe(true);

    // 模型自定义动作（不在内置 PetAction 目录中）直接透传
    scene.playAction('look_around');
    expect(scene.currentAction).toBe('look_around');
    expect(scene.isActionActive).toBe(true);
    scene.update(0, 600);
    expect(scene.isActionActive).toBe(false);
    expect(internal.character?.visible).toBe(false);

    scene.destroyScene();
  });

  it('模型未定义的动作不回退到程序化占位动作，仅回到待机', async () => {
    const { scene, internal } = createScene();
    await flushAsync();
    const tweenCountBefore = (internal as unknown as { tweens: { tweens: unknown[] } }).tweens.tweens.length;

    scene.playAction('totally_unknown');
    expect(scene.currentAction).toBeNull();
    expect(scene.isActionActive).toBe(false);
    expect(internal.character?.visible).toBe(false);
    expect(internal.idleActive).toBe(true);
    const tweenCountAfter = (internal as unknown as { tweens: { tweens: unknown[] } }).tweens.tweens.length;
    expect(tweenCountAfter).toBe(tweenCountBefore);

    scene.destroyScene();
  });

  it('说话与表情转发给模型运行时（口型覆盖 mouthOpen、情绪映射表情）', async () => {
    const { scene, internal } = createScene();
    await flushAsync();

    scene.setSpeaking(true);
    scene.update(0, 0);
    expect(internal.modelRuntime?.parameters.mouthOpen).toBeGreaterThan(0);
    scene.setSpeaking(false);
    scene.update(0, 0);
    expect(internal.modelRuntime?.parameters.mouthOpen).toBe(0);

    scene.setEmotion('happy');
    scene.update(0, 150);
    expect(internal.modelRuntime?.parameters.mouthForm).toBeCloseTo(1);
    scene.setEmotion('sad');
    scene.update(0, 150);
    expect(internal.modelRuntime?.parameters.mouthForm).toBeCloseTo(0);

    scene.destroyScene();
  });

  it('模型就绪前的动作与说话状态在首帧后补发', async () => {
    let resolveImage!: (value: HTMLCanvasElement) => void;
    const imagePromise = new Promise<HTMLCanvasElement>((resolve) => {
      resolveImage = resolve;
    });
    const pendingLoader = (): Promise<HTMLCanvasElement> => imagePromise;
    const { scene, internal } = createScene({ imageLoader: pendingLoader });
    scene.playAction('wave');
    scene.setSpeaking(true);
    expect(internal.modelRuntime).toBeNull();

    resolveImage({ width: 16, height: 16 } as unknown as HTMLCanvasElement);
    await flushAsync();
    expect(internal.modelRuntime).not.toBeNull();
    expect(scene.currentAction).toBe('wave');
    expect(scene.isActionActive).toBe(true);
    scene.update(0, 0);
    expect(internal.modelRuntime?.parameters.mouthOpen).toBeGreaterThan(0);
    scene.destroyScene();
  });

  it('模型加载中 resetToIdle 会清除已排队动作，就绪后不补播', async () => {
    let resolveImage!: (value: HTMLCanvasElement) => void;
    const imagePromise = new Promise<HTMLCanvasElement>((resolve) => {
      resolveImage = resolve;
    });
    const { scene, internal } = createScene({ imageLoader: () => imagePromise });
    scene.playAction('wave');
    scene.resetToIdle();
    resolveImage({ width: 16, height: 16 } as unknown as HTMLCanvasElement);
    await flushAsync();

    expect(internal.modelRuntime).not.toBeNull();
    expect(scene.currentAction).toBeNull();
    expect(scene.isActionActive).toBe(false);
    expect(internal.idleActive).toBe(true);
    scene.destroyScene();
  });

  it('模型加载失败回退时仍补播待处理动作并恢复说话口型', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let rejectImage!: (error: Error) => void;
    const imagePromise = new Promise<HTMLCanvasElement>((_resolve, reject) => {
      rejectImage = reject;
    });
    const { scene, internal } = createScene({ imageLoader: () => imagePromise });
    scene.playAction('wave', { durationMs: 500 });
    scene.setSpeaking(true);
    rejectImage(new Error('decode failed'));
    await flushAsync();

    expect(internal.modelFailed).toBe(true);
    expect(internal.modelRuntime).toBeNull();
    expect(internal.character?.visible).toBe(true);
    expect(scene.currentAction).toBe('wave');
    expect(scene.isActionActive).toBe(true);
    expect(internal.character?.speaking).toBe(true);
    scene.destroyScene();
    warn.mockRestore();
  });

  it('模型运行时创建失败时回退程序化占位角色，动作仍可播放', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failingLoader = async (): Promise<HTMLCanvasElement> => {
      throw new Error('decode failed');
    };
    const { scene, internal } = createScene({ imageLoader: failingLoader });
    await flushAsync();

    expect(internal.modelRuntime).toBeNull();
    expect(internal.modelFailed).toBe(true);
    expect(internal.character?.visible).toBe(true);
    expect(internal.idleActive).toBe(true);

    scene.playAction('wave', { durationMs: 500 });
    expect(scene.currentAction).toBe('wave');
    expect(scene.isActionActive).toBe(true);
    expect(internal.character?.visible).toBe(true);
    scene.destroyScene();
    warn.mockRestore();
  });

  it('调试快照反映模型状态、网格数、动作与参数', async () => {
    const { scene } = createScene();
    const loading = scene.getCharacterModelDebugState();
    expect(loading.status).toBe('loading');
    expect(loading.modelId).toBe('scene_demo');
    await flushAsync();

    const ready = scene.getCharacterModelDebugState();
    expect(ready.status).toBe('ready');
    expect(ready.meshCount).toBe(1);
    expect(ready.placeholderVisible).toBe(false);
    expect(ready.parameters?.arm).toBeCloseTo(0, 3);
    expect(ready.error).toBeNull();

    scene.playAction('look_around');
    const playing = scene.getCharacterModelDebugState();
    expect(playing.currentAction).toBe('look_around');
    expect(playing.isActionActive).toBe(true);
    scene.destroyScene();
  });

  it('加载失败时调试快照标记为 fallback 并带错误原因', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failingLoader = async (): Promise<HTMLCanvasElement> => {
      throw new Error('decode failed');
    };
    const { scene } = createScene({ imageLoader: failingLoader });
    await flushAsync();
    const state = scene.getCharacterModelDebugState();
    expect(state.status).toBe('fallback');
    expect(state.meshCount).toBe(0);
    expect(state.placeholderVisible).toBe(true);
    expect(state.parameters).toBeNull();
    expect(state.error).toContain('decode failed');
    scene.destroyScene();
    warn.mockRestore();
  });

  it('销毁场景时释放模型运行时与纹理', async () => {
    const { scene, internal } = createScene();
    await flushAsync();
    expect(internal.textures.keys.size).toBe(1);
    scene.destroyScene();
    expect(internal.modelRuntime).toBeNull();
    expect(internal.textures.keys.size).toBe(0);
  });
});
