import { describe, expect, it, vi } from 'vitest';
import type { AtlasAnimation, AtlasDocument } from '@deskbuddy/types';
import { PET_ACTIONS } from '@deskbuddy/core';

// PetScene 依赖 Phaser 运行时；Node 测试环境没有 window/canvas，
// 因此用最小 fake 覆盖场景使用的 Phaser 4 API（Scene/纹理/动画/补间/定时器/精灵）。
vi.mock('phaser', () => {
  class FakeSprite {
    readonly key: string;
    visible = true;
    alpha = 1;
    angle = 0;
    scaleX = 1;
    scaleY = 1;
    frame: string | undefined;
    readonly playCalls: unknown[] = [];
    stopCount = 0;
    failPlay = false;

    constructor(_x: number, _y: number, key: string) {
      this.key = key;
    }

    play(config: unknown): this {
      if (this.failPlay) throw new Error('play failed');
      this.playCalls.push(config);
      return this;
    }

    stop(): this {
      this.stopCount += 1;
      return this;
    }

    setVisible(visible: boolean): this {
      this.visible = visible;
      return this;
    }

    setAlpha(alpha: number): this {
      this.alpha = alpha;
      return this;
    }

    setAngle(angle: number): this {
      this.angle = angle;
      return this;
    }

    setScale(scaleX: number, scaleY?: number): this {
      this.scaleX = scaleX;
      this.scaleY = scaleY ?? scaleX;
      return this;
    }

    setOrigin(): this {
      return this;
    }

    setDepth(): this {
      return this;
    }

    setFrame(frame: string): this {
      this.frame = frame;
      return this;
    }

    destroy(): void {
      this.visible = false;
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

  interface CreatedAnimation {
    key: string;
    frames: unknown[];
    frameRate: number;
    repeat: number;
  }

  class FakeAnimationManager {
    readonly created = new Map<string, CreatedAnimation>();

    exists(key: string): boolean {
      return this.created.has(key);
    }

    create(config: CreatedAnimation): CreatedAnimation {
      this.created.set(config.key, config);
      return config;
    }
  }

  class FakeTexture {
    constructor(readonly frameNames: Set<string>) {}

    getFrameNames(): string[] {
      return [...this.frameNames];
    }

    has(name: string): boolean {
      return this.frameNames.has(name);
    }
  }

  class FakeTextureManager {
    private readonly textures = new Map<string, Set<string>>();

    addFrames(key: string, frameNames: string[]): void {
      this.textures.set(key, new Set(frameNames));
    }

    exists(key: string): boolean {
      return this.textures.has(key);
    }

    get(key: string): FakeTexture {
      return new FakeTexture(this.textures.get(key) ?? new Set<string>());
    }
  }

  class FakeText {
    alpha = 1;
    angle = 0;
    scaleX = 1;
    scaleY = 1;
    depth = 0;
    x: number;
    y: number;

    constructor(x: number, y: number) {
      this.x = x;
      this.y = y;
    }

    setOrigin(): this {
      return this;
    }

    setDepth(depth: number): this {
      this.depth = depth;
      return this;
    }

    setAlpha(alpha: number): this {
      this.alpha = alpha;
      return this;
    }

    setAngle(angle: number): this {
      this.angle = angle;
      return this;
    }

    setScale(scaleX: number, scaleY?: number): this {
      this.scaleX = scaleX;
      this.scaleY = scaleY ?? scaleX;
      return this;
    }

    setPosition(x: number, y: number): this {
      this.x = x;
      this.y = y;
      return this;
    }

    destroy(): void {
      this.alpha = 0;
    }
  }

  class FakeGraphics {
    depth = 0;
    x = 0;
    y = 0;
    drawCalls = 0;
    destroyed = false;

    setDepth(depth: number): this {
      this.depth = depth;
      return this;
    }

    setPosition(x: number, y: number): this {
      this.x = x;
      this.y = y;
      return this;
    }

    lineStyle(): this {
      this.drawCalls += 1;
      return this;
    }

    fillStyle(): this {
      this.drawCalls += 1;
      return this;
    }

    lineBetween(): this {
      this.drawCalls += 1;
      return this;
    }

    strokeCircle(): this {
      this.drawCalls += 1;
      return this;
    }

    beginPath(): this {
      return this;
    }

    arc(): this {
      this.drawCalls += 1;
      return this;
    }

    strokePath(): this {
      this.drawCalls += 1;
      return this;
    }

    fillCircle(): this {
      this.drawCalls += 1;
      return this;
    }

    fillTriangle(): this {
      this.drawCalls += 1;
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
      this.destroyed = true;
    }
  }

  class FakeTime {
    readonly timers: FakeTimer[] = [];

    delayedCall(delay: number, callback: () => void): FakeTimer {
      const timer = new FakeTimer(delay, callback);
      this.timers.push(timer);
      return timer;
    }

    removeAllEvents(): void {
      for (const timer of this.timers) timer.remove();
    }
  }

  class FakeTweenManager {
    readonly tweens: FakeTween[] = [];

    add(config: Record<string, unknown>): FakeTween {
      const tween = new FakeTween(config);
      this.tweens.push(tween);
      return tween;
    }

    killAll(): void {
      for (const tween of this.tweens) tween.stop();
    }
  }

  class FakeScene {
    readonly events = {
      once: (): void => undefined,
      off: (): void => undefined,
    };
    readonly load = {
      once: (): void => undefined,
      atlas: (): void => undefined,
    };
    readonly textures = new FakeTextureManager();
    readonly anims = new FakeAnimationManager();
    readonly time = new FakeTime();
    readonly tweens = new FakeTweenManager();
    readonly input = { removeAllListeners: (): void => undefined };
    readonly game = { canvas: null as HTMLCanvasElement | null };
    readonly sprites: FakeSprite[] = [];
    readonly add = {
      sprite: (x: number, y: number, key: string): FakeSprite => {
        const sprite = new FakeSprite(x, y, key);
        this.sprites.push(sprite);
        return sprite;
      },
      zone: (): FakeZone => new FakeZone(),
      text: (x: number, y: number): FakeText => new FakeText(x, y),
      graphics: (): FakeGraphics => new FakeGraphics(),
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
    readonly headBaseY = -45;
    readonly root = {};
    readonly head = {};
    readonly tail = {};
    readonly pawLeft = {};
    readonly pawRight = {};
    visible = true;
    emotion = 'neutral';
    blink = false;
    speaking = false;
    mouthOpenness = 0;
    mouthOpennessCalls: number[] = [];
    listening = false;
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

    setBlink(blink: boolean): void {
      this.blink = blink;
    }

    setMouthOpen(open: boolean): void {
      this.setMouthOpenness(open ? 1 : 0);
    }

    setMouthOpenness(openness: number): void {
      this.mouthOpenness = openness;
      this.mouthOpennessCalls.push(openness);
    }

    resetPose(): void {
      this.resetPoseCount += 1;
      this.blink = false;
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
import type { PetSceneOptions } from '../src/petScene';

interface FakeSpriteView {
  visible: boolean;
  playCalls: unknown[];
  stopCount: number;
  failPlay: boolean;
}

interface FakeCharacterView {
  visible: boolean;
  resetPoseCount: number;
  speaking: boolean;
  mouthOpenness: number;
  mouthOpennessCalls: number[];
}

interface FakeTimerView {
  delay: number;
  removed: boolean;
  fired: boolean;
  callback: () => void;
  fire(): void;
}

interface FakeTweenView {
  stopped: boolean;
  config: { onComplete?: () => void };
}

interface PetSceneInternals {
  readonly atlasKey: string;
  readonly atlasReady: boolean;
  readonly atlasAnimationMap: Map<string, string>;
  readonly atlasSprite: FakeSpriteView | null;
  readonly character: FakeCharacterView | null;
  readonly speakingTimer: FakeTimerView | null;
  readonly idleActive: boolean;
  readonly lowFrequency: boolean;
  readonly textures: { addFrames(key: string, frameNames: string[]): void };
  readonly anims: { created: Map<string, { key: string; repeat: number }> };
  readonly time: { timers: FakeTimerView[] };
  readonly tweens: { tweens: FakeTweenView[] };
}

function makeAnimation(overrides: Partial<AtlasAnimation> & { name: string }): AtlasAnimation {
  return {
    frames: [`${overrides.name}_0`],
    fps: 8,
    loop: true,
    tags: { event: 'idle', mood: 'calm', minLevel: 'stranger', action: 'idle' },
    ...overrides,
  };
}

function makeAtlasDocument(
  animations: AtlasAnimation[],
  frameNames: string[],
): AtlasDocument {
  return {
    meta: { image: 'pet.png', width: 256, height: 256, version: '1' },
    frames: frameNames.map((name, index) => ({
      name,
      x: index * 32,
      y: 0,
      w: 32,
      h: 32,
    })),
    animations,
  };
}

function createScene(
  document: AtlasDocument,
  options: {
    frameNames?: string[];
    sceneOptions?: Partial<PetSceneOptions>;
  } = {},
): { scene: PetScene; internal: PetSceneInternals } {
  const scene = new PetScene({
    bus: null,
    idleLowFrequencyMs: 60000,
    atlas: { imageUrl: 'pet.png', document },
    ...options.sceneOptions,
  });
  const internal = scene as unknown as PetSceneInternals;
  internal.textures.addFrames(
    internal.atlasKey,
    options.frameNames ?? document.frames.map((frame) => frame.name),
  );
  scene.preload();
  scene.create();
  return { scene, internal };
}

function lastPlayConfig(sprite: FakeSpriteView | null): unknown {
  return sprite?.playCalls.at(-1);
}

function activeTimers(internal: PetSceneInternals): FakeTimerView[] {
  return internal.time.timers.filter((timer) => !timer.removed && !timer.fired);
}

describe('PetScene: 图集 idle 待机与程序化回退', () => {
  it('图集仅含 idle 动画时，待机显示图集 idle 循环并隐藏程序化占位角色', () => {
    const document = makeAtlasDocument(
      [makeAnimation({ name: 'idle', frames: ['idle_0', 'idle_1'], loop: false })],
      ['idle_0', 'idle_1'],
    );
    const { scene, internal } = createScene(document);

    expect(internal.atlasReady).toBe(true);
    expect(internal.atlasAnimationMap.get('idle')).toBe('atlas:idle');
    // 待机动画即使元数据 loop=false 也按无限循环注册/播放
    expect(internal.anims.created.get('atlas:idle')?.repeat).toBe(-1);
    expect(internal.atlasSprite?.visible).toBe(true);
    expect(internal.character?.visible).toBe(false);
    expect(lastPlayConfig(internal.atlasSprite)).toEqual({
      key: 'atlas:idle',
      repeat: -1,
      timeScale: 1,
    });
    expect(internal.idleActive).toBe(true);

    // playAtlasAnimation('idle') 在图集存在 idle 动画时应成功，并保持图集待机
    expect(scene.playAtlasAnimation('idle')).toBe(true);
    expect(internal.atlasSprite?.visible).toBe(true);
    expect(internal.character?.visible).toBe(false);
    expect(lastPlayConfig(internal.atlasSprite)).toEqual({
      key: 'atlas:idle',
      repeat: -1,
      timeScale: 1,
    });

    scene.destroyScene();
  });

  it('animation.name 大小写不敏感且 tags.action 含 idle 时也识别为待机动画', () => {
    const document = makeAtlasDocument(
      [makeAnimation({ name: 'stand', frames: ['stand_0'], tags: {
        event: 'idle',
        mood: 'calm',
        minLevel: 'stranger',
        action: 'idle',
      } })],
      ['stand_0'],
    );
    const { scene, internal } = createScene(document);

    expect(internal.atlasAnimationMap.get('idle')).toBe('atlas:stand');
    expect(internal.atlasSprite?.visible).toBe(true);
    expect(internal.character?.visible).toBe(false);
    expect(lastPlayConfig(internal.atlasSprite)).toEqual({
      key: 'atlas:stand',
      repeat: -1,
      timeScale: 1,
    });

    scene.destroyScene();
  });

  it('图集只有非 idle 动画时，待机回退程序化占位且 playAtlasAnimation("idle") 返回 false', () => {
    const wave = makeAnimation({
      name: 'wave',
      frames: ['wave_0'],
      loop: false,
      tags: { event: 'receive', mood: 'happy', minLevel: 'stranger', action: 'wave' },
    });
    const document = makeAtlasDocument([wave], ['wave_0']);
    const { scene, internal } = createScene(document);

    expect(internal.atlasReady).toBe(true);
    expect(internal.atlasAnimationMap.has('idle')).toBe(false);
    expect(internal.character?.visible).toBe(true);
    expect(internal.atlasSprite?.visible).toBe(false);

    expect(scene.playAtlasAnimation('idle')).toBe(false);
    expect(internal.character?.visible).toBe(true);
    expect(internal.atlasSprite?.visible).toBe(false);

    // 图集动作仍优先；动作结束回到待机时因缺少 idle 动画回退程序化待机
    scene.playAction('wave', { durationMs: 800 });
    expect(internal.atlasSprite?.visible).toBe(true);
    expect(internal.character?.visible).toBe(false);
    expect(lastPlayConfig(internal.atlasSprite)).toEqual({ key: 'atlas:wave', timeScale: 1 });

    const actionTimer = activeTimers(internal).find((timer) => timer.delay === 800);
    expect(actionTimer).toBeDefined();
    actionTimer?.fire();

    expect(scene.isActionActive).toBe(false);
    expect(internal.atlasSprite?.visible).toBe(false);
    expect(internal.character?.visible).toBe(true);

    scene.destroyScene();
  });

  it('图集 idle 帧不完整时跳过注册并回退程序化待机，角色不空白', () => {
    const idle = makeAnimation({ name: 'idle', frames: ['idle_0', 'missing_1'] });
    const document = makeAtlasDocument([idle], ['idle_0', 'missing_1']);
    const { scene, internal } = createScene(document, { frameNames: ['idle_0'] });

    expect(internal.atlasReady).toBe(false);
    expect(internal.atlasAnimationMap.has('idle')).toBe(false);
    expect(internal.character?.visible).toBe(true);
    expect(internal.atlasSprite).toBeNull();
    expect(scene.playAtlasAnimation('idle')).toBe(false);
    expect(internal.idleActive).toBe(true);

    scene.destroyScene();
  });

  it('图集 idle 播放异常时回退程序化待机，角色不空白且 playAtlasAnimation("idle") 返回 false', () => {
    const document = makeAtlasDocument(
      [makeAnimation({ name: 'idle', frames: ['idle_0'] })],
      ['idle_0'],
    );
    const { scene, internal } = createScene(document);
    expect(internal.atlasSprite?.visible).toBe(true);

    if (internal.atlasSprite) internal.atlasSprite.failPlay = true;
    expect(scene.playAtlasAnimation('idle')).toBe(false);

    expect(internal.character?.visible).toBe(true);
    expect(internal.atlasSprite?.visible).toBe(false);
    expect(internal.idleActive).toBe(true);

    scene.destroyScene();
  });

  it('未提供图集时保持原有程序化待机行为', () => {
    const scene = new PetScene({ bus: null, idleLowFrequencyMs: 60000 });
    scene.create();
    const internal = scene as unknown as PetSceneInternals;

    expect(internal.atlasReady).toBe(false);
    expect(internal.character?.visible).toBe(true);
    expect(internal.atlasSprite).toBeNull();
    expect(internal.idleActive).toBe(true);
    expect(internal.tweens.tweens.length).toBeGreaterThanOrEqual(2);
    expect(scene.playAtlasAnimation('idle')).toBe(false);

    scene.destroyScene();
  });

  it('非 idle 动作优先播放图集动作，动作结束回到图集 idle', () => {
    const idle = makeAnimation({ name: 'idle', frames: ['idle_0'] });
    const wave = makeAnimation({
      name: 'wave',
      frames: ['wave_0'],
      loop: false,
      tags: { event: 'receive', mood: 'happy', minLevel: 'stranger', action: 'wave' },
    });
    const document = makeAtlasDocument([idle, wave], ['idle_0', 'wave_0']);
    const { scene, internal } = createScene(document);

    scene.playAction('wave', { durationMs: 800 });
    expect(scene.currentAction).toBe('wave');
    expect(scene.isActionActive).toBe(true);
    expect(internal.atlasSprite?.visible).toBe(true);
    expect(internal.character?.visible).toBe(false);
    expect(lastPlayConfig(internal.atlasSprite)).toEqual({ key: 'atlas:wave', timeScale: 1 });

    // 触发动作计时器，动作结束应回到图集 idle（而非程序化）
    const actionTimer = activeTimers(internal).find((timer) => timer.delay === 800);
    expect(actionTimer).toBeDefined();
    actionTimer?.fire();

    expect(scene.isActionActive).toBe(false);
    expect(scene.currentAction).toBeNull();
    expect(internal.atlasSprite?.visible).toBe(true);
    expect(internal.character?.visible).toBe(false);
    expect(lastPlayConfig(internal.atlasSprite)).toEqual({
      key: 'atlas:idle',
      repeat: -1,
      timeScale: 1,
    });

    scene.destroyScene();
  });

  it('图集 idle 低频逻辑保持：降频放慢循环并拉长提示间隔，恢复后还原', () => {
    const document = makeAtlasDocument(
      [makeAnimation({ name: 'idle', frames: ['idle_0', 'idle_1'] })],
      ['idle_0', 'idle_1'],
    );
    const { scene, internal } = createScene(document, {
      sceneOptions: { idleLowFrequencyMs: 1000 },
    });

    // 初始为正常频率
    expect(lastPlayConfig(internal.atlasSprite)).toEqual({
      key: 'atlas:idle',
      repeat: -1,
      timeScale: 1,
    });

    // 场景自身的待机阈值计时器到点后进入低频，并重播更慢的图集 idle
    const thresholdTimer = activeTimers(internal).find((timer) => timer.delay === 1000);
    expect(thresholdTimer).toBeDefined();
    thresholdTimer?.fire();

    expect(internal.lowFrequency).toBe(true);
    expect(lastPlayConfig(internal.atlasSprite)).toEqual({
      key: 'atlas:idle',
      repeat: -1,
      timeScale: 0.55,
    });
    // 低频提示间隔拉长到 5200~7600ms
    const lowFrequencyHint = activeTimers(internal).find((timer) => timer.delay >= 5200);
    expect(lowFrequencyHint).toBeDefined();
    expect(lowFrequencyHint?.delay).toBeLessThanOrEqual(7600);

    // 显式关闭低频：恢复正常播放倍率与提示间隔
    scene.setIdleLowFrequency(false);
    expect(internal.lowFrequency).toBe(false);
    expect(lastPlayConfig(internal.atlasSprite)).toEqual({
      key: 'atlas:idle',
      repeat: -1,
      timeScale: 1,
    });
    const normalHint = activeTimers(internal).find(
      (timer) => timer.delay >= 2600 && timer.delay <= 4200,
    );
    expect(normalHint).toBeDefined();

    scene.destroyScene();
  });
});

describe('PetScene: 说话口型动画', () => {
  function createPlaceholderScene(): { scene: PetScene; internal: PetSceneInternals } {
    const scene = new PetScene({ bus: null, placeholderOnly: true, idleLowFrequencyMs: 60000 });
    const internal = scene as unknown as PetSceneInternals;
    scene.preload();
    scene.create();
    return { scene, internal };
  }

  it('开始说话立即张嘴，并按节奏在张开与闭合档位间循环变化', () => {
    const { scene, internal } = createPlaceholderScene();
    const character = internal.character;
    expect(character).not.toBeNull();

    scene.setSpeaking(true);
    expect(character?.speaking).toBe(true);
    expect(character?.mouthOpenness).toBe(1);
    expect(internal.speakingTimer).not.toBeNull();
    expect(internal.speakingTimer?.delay).toBe(120);

    // 依次触发连续的口型节拍：每次开合度都应发生变化，且出现明显闭合的小档位
    const seen = [character?.mouthOpenness ?? -1];
    for (let i = 0; i < 6; i += 1) {
      const current = internal.speakingTimer;
      expect(current).not.toBeNull();
      current?.fire();
      expect(current?.removed).toBe(false);
      expect(internal.speakingTimer).not.toBe(current);
      seen.push(character?.mouthOpenness ?? -1);
    }
    expect(new Set(seen).size).toBeGreaterThanOrEqual(5);
    expect(Math.min(...seen)).toBeLessThanOrEqual(0.2);
    expect(Math.max(...seen)).toBeGreaterThanOrEqual(0.9);
    for (let i = 1; i < seen.length; i += 1) {
      expect(seen[i]).not.toBe(seen[i - 1]);
    }

    const pending = internal.speakingTimer;
    expect(pending).not.toBeNull();
    scene.setSpeaking(false);
    expect(character?.speaking).toBe(false);
    expect(character?.mouthOpenness).toBe(0);
    expect(internal.speakingTimer).toBeNull();
    expect(pending?.removed).toBe(true);
    // 停止后残留的计时器即使被触发也不会再改变口型
    pending?.fire();
    expect(character?.mouthOpenness).toBe(0);

    scene.destroyScene();
  });

  it('重复调用 setSpeaking(true) 不叠加计时器，停止后继续说话可重新开始口型循环', () => {
    const { scene, internal } = createPlaceholderScene();
    const character = internal.character;

    scene.setSpeaking(true);
    const first = internal.speakingTimer;
    expect(first).not.toBeNull();
    scene.setSpeaking(true);
    expect(internal.speakingTimer).toBe(first);
    expect(first?.removed).toBe(false);

    scene.setSpeaking(false);
    expect(internal.speakingTimer).toBeNull();

    scene.setSpeaking(true);
    expect(character?.speaking).toBe(true);
    expect(character?.mouthOpenness).toBe(1);
    expect(internal.speakingTimer).not.toBeNull();

    scene.destroyScene();
  });
});

describe('PetScene: 程序化动作库', () => {
  it('全部动作均可无异常播放并回到待机', () => {
    const scene = new PetScene({ bus: null, idleLowFrequencyMs: 60000 });
    scene.create();

    for (const action of PET_ACTIONS) {
      scene.playAction(action, { durationMs: 900 });
      if (action === 'idle') {
        expect(scene.currentAction).toBeNull();
        expect(scene.isActionActive).toBe(false);
        continue;
      }
      expect(scene.currentAction).toBe(action);
      expect(scene.isActionActive).toBe(true);
      scene.resetToIdle();
      expect(scene.isActionActive).toBe(false);
    }

    scene.destroyScene();
  });
});
