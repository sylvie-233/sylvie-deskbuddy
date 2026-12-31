import { describe, expect, it, vi } from 'vitest';
import type {
  CharacterModelDocument,
  CharacterMotionEvent,
  CharacterParameterDef,
} from '@deskbuddy/types';
import {
  CharacterModelRuntime,
  buildCharacterMeshIndices,
  buildCharacterMeshVertices,
  computeCharacterModelFit,
  createCharacterTextureKey,
  mapCharacterModelPoint,
  toPhaserBlendMode,
  updateCharacterMeshVertices,
} from '../src/characterModelRuntime';

interface FakeMesh {
  key: string;
  vertices: number[];
  indices: number[];
  flipV: boolean;
  renderAsTriangles: boolean;
  depth: number;
  alpha: number;
  blendMode: number;
  destroyed: boolean;
  visible: boolean;
  setDepth(depth: number): this;
  setAlpha(alpha: number): this;
  setBlendMode(mode: number): this;
  setVisible(visible: boolean): this;
  destroy(): void;
}

function createFakeMesh(key: string, vertices: number[], indices: number[]): FakeMesh {
  const mesh: FakeMesh = {
    key,
    vertices,
    indices,
    flipV: false,
    renderAsTriangles: false,
    depth: 0,
    alpha: 1,
    blendMode: 0,
    destroyed: false,
    visible: true,
    setDepth(depth: number) {
      mesh.depth = depth;
      return mesh;
    },
    setAlpha(alpha: number) {
      mesh.alpha = alpha;
      return mesh;
    },
    setBlendMode(mode: number) {
      mesh.blendMode = mode;
      return mesh;
    },
    setVisible(visible: boolean) {
      mesh.visible = visible;
      return mesh;
    },
    destroy() {
      mesh.destroyed = true;
    },
  };
  return mesh;
}

function createFakeScene(options: { rendererType?: number } = {}) {
  const textures = new Map<string, unknown>();
  const meshes: FakeMesh[] = [];
  const scene = {
    ...(options.rendererType !== undefined
      ? { sys: { renderer: { type: options.rendererType } } }
      : {}),
    textures: {
      exists(key: string): boolean {
        return textures.has(key);
      },
      remove(key: string): void {
        textures.delete(key);
      },
      addImage(key: string): { key: string } | null {
        if (key.includes('fail-texture')) return null;
        textures.set(key, { key });
        return { key };
      },
    },
    add: {
      mesh2d(
        _x: number,
        _y: number,
        key: string,
        vertices: number[],
        indices: number[],
        flipV = false,
      ): FakeMesh {
        const mesh = createFakeMesh(key, vertices, indices);
        mesh.flipV = flipV;
        meshes.push(mesh);
        return mesh;
      },
    },
  };
  return { scene: scene as never, textures, meshes };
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

function createDocument(overrides: Partial<CharacterModelDocument> = {}): CharacterModelDocument {
  return {
    formatVersion: '1.0.0',
    modelId: 'runtime_demo',
    name: '运行时测试',
    canvas: { width: 300, height: 340, originX: 150, originY: 177 },
    images: [{ name: 'face', file: 'textures/face.png', width: 16, height: 16 }],
    parameters: [
      param('mouthOpen', 0, 1, 0, true),
      param('eyeOpenLeft', 0, 1, 1, true),
      param('eyeOpenRight', 0, 1, 1, true),
      param('mouthForm', -1, 1, 0, true),
      param('arm', -1, 1, 0),
    ],
    deformers: [],
    artMeshes: [
      {
        id: 'body_mesh',
        name: '身体',
        image: 'face',
        zIndex: 5,
        opacity: 0.8,
        blendMode: 'add',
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
      {
        id: 'back_mesh',
        image: 'face',
        zIndex: 1,
        opacity: 1,
        blendMode: 'normal',
        parent: null,
        vertices: [-5, 0, 5, 0, 5, 10, -5, 10],
        uv: [0, 0, 1, 0, 1, 1, 0, 1],
        indices: [0, 1, 2, 0, 2, 3],
      },
    ],
    motions: [
      {
        id: 'idle',
        name: '待机',
        action: 'idle',
        durationMs: 1000,
        loop: true,
        tracks: [
          {
            parameter: 'arm',
            keys: [
              { t: 0, value: 0 },
              { t: 500, value: 1 },
            ],
          },
        ],
      },
      {
        id: 'wave_1',
        name: '挥手',
        action: 'wave',
        durationMs: 1000,
        fadeInMs: 0,
        tracks: [
          {
            parameter: 'arm',
            keys: [
              { t: 0, value: 0 },
              { t: 1000, value: 1 },
            ],
          },
        ],
        events: [
          { timeMs: 0, type: 'effect', effect: 'sparkle' },
          { timeMs: 200, type: 'expression', expressionId: 'happy' },
        ],
      },
    ],
    expressions: [
      {
        id: 'happy',
        name: '开心',
        emotion: 'happy',
        parameters: { mouthForm: 1 },
        fadeInMs: 100,
        fadeOutMs: 50,
      },
    ],
    physics: [],
    defaults: { idleMotionId: 'idle', autoBlink: false },
    ...overrides,
  };
}

function fakeImageLoader() {
  return vi.fn(async () => ({ width: 16, height: 16 }) as unknown as HTMLCanvasElement);
}

describe('CharacterModelRuntime 纯几何工具', () => {
  it('计算画布适配：尺寸一致时 1:1，大画布等比缩放并居中', () => {
    const canvas = { width: 300, height: 340, originX: 150, originY: 177 };
    expect(computeCharacterModelFit(canvas, 300, 340)).toEqual({
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      originX: 150,
      originY: 177,
    });
    const fit = computeCharacterModelFit(canvas, 600, 340);
    expect(fit).toEqual({ scale: 1, offsetX: 150, offsetY: 0, originX: 150, originY: 177 });
    const point = mapCharacterModelPoint(fit, 0, 20);
    expect(point).toEqual({ x: 300, y: 157 });
  });

  it('y 向上模型坐标映射到 y 向下画布坐标', () => {
    const fit = computeCharacterModelFit(
      { width: 300, height: 340, originX: 150, originY: 177 },
      300,
      340,
    );
    expect(mapCharacterModelPoint(fit, 10, 20)).toEqual({ x: 160, y: 157 });
    expect(mapCharacterModelPoint(fit, -10, -30)).toEqual({ x: 140, y: 207 });
  });

  it('构建交错顶点数组并原地更新 x/y 保留 uv', () => {
    const fit = computeCharacterModelFit(
      { width: 300, height: 340, originX: 150, originY: 177 },
      300,
      340,
    );
    const uv = [0, 0, 1, 0, 1, 1, 0, 1];
    const vertices = buildCharacterMeshVertices(uv, [-10, 0, 10, 0, 10, 20, -10, 20], fit);
    expect(vertices).toEqual([
      140, 177, 0, 0,
      160, 177, 1, 0,
      160, 157, 1, 1,
      140, 157, 0, 1,
    ]);
    updateCharacterMeshVertices(vertices, [-5, 5, 10, 0, 10, 20, -10, 20], fit);
    expect(vertices.slice(0, 8)).toEqual([145, 172, 0, 0, 160, 177, 1, 0]);
    expect(vertices.slice(8, 16)).toEqual([160, 157, 1, 1, 140, 157, 0, 1]);
  });

  it('索引展开为 [a,b,c,0] 且混合模式映射到 Phaser BlendModes 数值', () => {
    expect(buildCharacterMeshIndices([0, 1, 2, 0, 2, 3])).toEqual([0, 1, 2, 0, 0, 2, 3, 0]);
    expect(toPhaserBlendMode('normal')).toBe(0);
    expect(toPhaserBlendMode('add')).toBe(1);
    expect(toPhaserBlendMode('multiply')).toBe(2);
    expect(toPhaserBlendMode('screen')).toBe(3);
    expect(createCharacterTextureKey(3, 'my model', 'face-01')).toBe(
      'character-model:3:my_model:face-01',
    );
  });
});

describe('CharacterModelRuntime', () => {
  it('创建纹理与 Mesh2D：按 zIndex 排序、应用深度/透明度/混合模式与模型坐标', async () => {
    const fake = createFakeScene();
    const imageLoader = fakeImageLoader();
    const runtime = await CharacterModelRuntime.create({
      scene: fake.scene,
      document: createDocument(),
      images: { face: 'data:image/png;base64,AAAA' },
      imageLoader,
    });

    expect(imageLoader).toHaveBeenCalledTimes(1);
    expect(fake.textures.size).toBe(1);
    expect(fake.meshes).toHaveLength(2);
    const [back, body] = fake.meshes;
    expect(back?.depth).toBe(1);
    expect(back?.alpha).toBe(1);
    expect(back?.blendMode).toBe(0);
    expect(body?.depth).toBe(5);
    expect(body?.alpha).toBeCloseTo(0.8);
    expect(body?.blendMode).toBe(1);
    expect(body?.renderAsTriangles).toBe(true);
    // 默认启用 flipV 以对齐模型左上角 UV 约定（Phaser 纹理默认 flipY=true）
    expect(back?.flipV).toBe(true);
    expect(body?.flipV).toBe(true);
    // body 顶点 0 模型坐标 (-10, 0) → 画布 (140, 177)
    expect(body?.vertices.slice(0, 4)).toEqual([140, 177, 0, 0]);
    expect(runtime.meshCount).toBe(2);
    expect(runtime.textureKeysCopy).toHaveLength(1);
    runtime.destroy();
  });

  it('Canvas 渲染器下直接拒绝创建（Mesh2D 仅 WebGL 可用），WebGL 渲染器正常创建', async () => {
    const imageLoader = fakeImageLoader();
    const canvasScene = createFakeScene({ rendererType: 1 });
    await expect(
      CharacterModelRuntime.create({
        scene: canvasScene.scene,
        document: createDocument(),
        images: { face: 'data:image/png;base64,AAAA' },
        imageLoader,
      }),
    ).rejects.toThrow('WebGL');
    expect(imageLoader).not.toHaveBeenCalled();
    expect(canvasScene.meshes).toHaveLength(0);

    const webglScene = createFakeScene({ rendererType: 2 });
    const runtime = await CharacterModelRuntime.create({
      scene: webglScene.scene,
      document: createDocument(),
      images: { face: 'data:image/png;base64,AAAA' },
      imageLoader,
    });
    expect(runtime.meshCount).toBe(2);
    runtime.destroy();
  });

  it('显式 flipV=false 时关闭 UV 垂直翻转', async () => {
    const fake = createFakeScene();
    const runtime = await CharacterModelRuntime.create({
      scene: fake.scene,
      document: createDocument(),
      images: { face: 'data:image/png;base64,AAAA' },
      imageLoader: fakeImageLoader(),
      flipV: false,
    });
    expect(fake.meshes.every((mesh) => mesh.flipV === false)).toBe(true);
    runtime.destroy();
  });

  it('动作播放驱动关键形顶点变化，动作结束后回落待机', async () => {
    const fake = createFakeScene();
    const runtime = await CharacterModelRuntime.create({
      scene: fake.scene,
      document: createDocument(),
      images: { face: 'data:image/png;base64,AAAA' },
      imageLoader: fakeImageLoader(),
    });
    const body = fake.meshes[1];
    expect(body).toBeDefined();

    expect(runtime.playAction('unknown_action')).toBe(false);
    expect(runtime.isActionActive).toBe(false);
    expect(runtime.playAction('wave')).toBe(true);
    expect(runtime.isActionActive).toBe(true);

    runtime.update(500);
    // 动作层 arm=0.5 → 顶点 0 的 x 从 -10 变为 -5 → 画布 145
    expect(runtime.parameters.arm).toBeCloseTo(0.5);
    expect(body?.vertices[0]).toBeCloseTo(145);
    runtime.update(250);
    expect(runtime.parameters.arm).toBeCloseTo(0.75);
    expect(body?.vertices[0]).toBeCloseTo(147.5);

    runtime.update(250);
    expect(runtime.isActionActive).toBe(false);
    runtime.destroy();
  });

  it('动作事件转发给回调（effect/expression），表情层改变参数', async () => {
    const fake = createFakeScene();
    const events: CharacterMotionEvent[] = [];
    const runtime = await CharacterModelRuntime.create({
      scene: fake.scene,
      document: createDocument(),
      images: { face: 'data:image/png;base64,AAAA' },
      imageLoader: fakeImageLoader(),
      onEvent: (event) => events.push(event),
    });
    runtime.playAction('wave');
    runtime.update(100);
    runtime.update(150);
    expect(events.map((event) => event.type)).toEqual(['effect', 'expression']);
    expect(events[0]).toMatchObject({ type: 'effect', effect: 'sparkle', timeMs: 0 });
    expect(events[1]).toMatchObject({ type: 'expression', expressionId: 'happy', timeMs: 200 });
    // 表情 happy 淡入 100ms 后 mouthForm 应接近 1（动作同时驱动 arm）
    expect(runtime.parameters.mouthForm).toBeCloseTo(1);
    expect(runtime.activeExpressionId).toBe('happy');
    runtime.destroy();
  });

  it('setEmotion 按模型表情映射，无匹配时清除表情', async () => {
    const fake = createFakeScene();
    const runtime = await CharacterModelRuntime.create({
      scene: fake.scene,
      document: createDocument(),
      images: { face: 'data:image/png;base64,AAAA' },
      imageLoader: fakeImageLoader(),
    });
    expect(runtime.setEmotion('happy')).toBe(true);
    runtime.update(150);
    expect(runtime.parameters.mouthForm).toBeCloseTo(1);
    expect(runtime.targetExpressionId).toBe('happy');
    expect(runtime.setEmotion('sad')).toBe(false);
    runtime.update(250);
    expect(runtime.parameters.mouthForm).toBeCloseTo(0);
    runtime.destroy();
  });

  it('setSpeaking 覆盖 mouthOpen 参数，关闭后交还下层，口型与自动眨眼互不影响', async () => {
    const fake = createFakeScene();
    const document = createDocument({
      defaults: {
        idleMotionId: 'idle',
        autoBlink: true,
        blinkMinIntervalMs: 100,
        blinkMaxIntervalMs: 100,
        blinkDurationMs: 100,
      },
    });
    const runtime = await CharacterModelRuntime.create({
      scene: fake.scene,
      document,
      images: { face: 'data:image/png;base64,AAAA' },
      imageLoader: fakeImageLoader(),
      random: () => 0.5,
    });
    runtime.update(101);
    expect(runtime.parameters.eyeOpenLeft).toBe(1);
    runtime.update(50);
    expect(runtime.parameters.eyeOpenLeft).toBeCloseTo(0);
    runtime.setSpeaking(true);
    runtime.update(0);
    expect(runtime.parameters.mouthOpen).toBeGreaterThan(0);
    expect(runtime.parameters.eyeOpenLeft).toBeCloseTo(0);
    runtime.setSpeaking(false);
    runtime.update(0);
    expect(runtime.parameters.mouthOpen).toBe(0);
    runtime.destroy();
  });

  it('setAlpha 与 mesh.opacity 相乘，reset 回到初始姿态', async () => {
    const fake = createFakeScene();
    const runtime = await CharacterModelRuntime.create({
      scene: fake.scene,
      document: createDocument(),
      images: { face: 'data:image/png;base64,AAAA' },
      imageLoader: fakeImageLoader(),
    });
    runtime.setAlpha(0.5);
    expect(fake.meshes[1]?.alpha).toBeCloseTo(0.4);
    expect(runtime.alpha).toBeCloseTo(0.5);
    runtime.playAction('wave');
    runtime.update(500);
    runtime.reset();
    expect(runtime.isActionActive).toBe(false);
    expect(runtime.parameters.arm).toBeCloseTo(0);
    runtime.destroy();
  });

  it('图片缺失/纹理创建失败时抛出异常并清理已创建资源', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fake = createFakeScene();
    await expect(
      CharacterModelRuntime.create({
        scene: fake.scene,
        document: createDocument(),
        images: {},
        imageLoader: fakeImageLoader(),
      }),
    ).rejects.toThrow('缺少图片资源');
    expect(fake.textures.size).toBe(0);

    const document = createDocument({
      images: [
        { name: 'face', file: 'textures/face.png', width: 16, height: 16 },
        { name: 'body', file: 'textures/body.png', width: 16, height: 16 },
      ],
    });
    await expect(
      CharacterModelRuntime.create({
        scene: fake.scene,
        document,
        images: {
          face: 'data:image/png;base64,AAAA',
          body: 'data:image/png;base64,BBBB',
        },
        imageLoader: fakeImageLoader(),
        texturePrefix: 'fail-texture',
      }),
    ).rejects.toThrow('创建纹理失败');
    expect(fake.textures.size).toBe(0);
    warn.mockRestore();
  });

  it('destroy 销毁 Mesh2D 与纹理且可重复调用', async () => {
    const fake = createFakeScene();
    const runtime = await CharacterModelRuntime.create({
      scene: fake.scene,
      document: createDocument(),
      images: { face: 'data:image/png;base64,AAAA' },
      imageLoader: fakeImageLoader(),
    });
    runtime.destroy();
    runtime.destroy();
    expect(fake.meshes.every((mesh) => mesh.destroyed)).toBe(true);
    expect(fake.textures.size).toBe(0);
    expect(runtime.playAction('wave')).toBe(false);
  });
});


describe('CharacterModelRuntime 遮挡蒙版（E-25）', () => {
  function createMaskDocument(): CharacterModelDocument {
    return createDocument({
      artMeshes: [
        {
          id: 'body_mesh',
          name: '身体',
          image: 'face',
          zIndex: 1,
          opacity: 1,
          blendMode: 'normal',
          parent: null,
          vertices: [-10, 0, 10, 0, 10, 20, -10, 20],
          uv: [0, 0, 1, 0, 1, 1, 0, 1],
          indices: [0, 1, 2, 0, 2, 3],
          mask: { meshId: 'left_mask' },
        },
        {
          id: 'left_mask',
          name: '左半遮罩',
          image: 'face',
          isMask: true,
          zIndex: 2,
          opacity: 1,
          blendMode: 'normal',
          parent: null,
          vertices: [-10, 0, 0, 0, 0, 20, -10, 20],
          uv: [0, 0, 0.5, 0, 0.5, 1, 0, 1],
          indices: [0, 1, 2, 0, 2, 3],
          bindings: [{ parameter: 'arm', keys: [0, 1] }],
          keyforms: [
            {
              values: { arm: 0 },
              vertices: [-10, 0, 0, 0, 0, 20, -10, 20],
            },
            {
              values: { arm: 1 },
              vertices: [100, 0, 110, 0, 110, 20, 100, 20],
            },
          ],
        },
      ],
      motions: [],
      expressions: [],
      defaults: { idleMotionId: null, autoBlink: false },
    });
  }

  it('遮罩网格不创建 Mesh2D，被遮罩网格几何裁剪到遮罩区域内', async () => {
    const fake = createFakeScene();
    const runtime = await CharacterModelRuntime.create({
      scene: fake.scene,
      document: createMaskDocument(),
      images: { face: 'data:image/png;base64,AAAA' },
      imageLoader: fakeImageLoader(),
    });
    // 只有被遮罩网格创建了 Mesh2D，遮罩网格仅用于裁剪
    expect(fake.meshes).toHaveLength(1);
    expect(runtime.meshCount).toBe(1);
    const body = fake.meshes[0];
    expect(body?.visible).toBe(true);
    expect(body?.indices.length).toBeGreaterThanOrEqual(12);
    // 裁剪后所有顶点 x 应位于左半区域画布坐标 140..150（模型 x -10..0）
    for (let index = 0; index < (body?.vertices.length ?? 0); index += 4) {
      const x = body?.vertices[index] ?? 0;
      expect(x).toBeGreaterThanOrEqual(140);
      expect(x).toBeLessThanOrEqual(150.0001);
    }
    runtime.destroy();
  });

  it('遮罩随参数移动离开被遮罩网格时隐藏并清空几何，回到区域后恢复', async () => {
    const fake = createFakeScene();
    const document = createMaskDocument();
    document.motions = [
      {
        id: 'move_mask',
        name: '移开遮罩',
        action: 'wave',
        durationMs: 1000,
        fadeInMs: 0,
        tracks: [
          {
            parameter: 'arm',
            keys: [
              { t: 0, value: 0 },
              { t: 500, value: 1 },
              { t: 1000, value: 0 },
            ],
          },
        ],
      },
    ];
    const runtime = await CharacterModelRuntime.create({
      scene: fake.scene,
      document,
      images: { face: 'data:image/png;base64,AAAA' },
      imageLoader: fakeImageLoader(),
    });
    const body = fake.meshes[0];
    expect(body?.visible).toBe(true);
    runtime.playAction('wave');
    runtime.update(500);
    expect(body?.visible).toBe(false);
    expect(body?.vertices).toEqual([]);
    expect(body?.indices).toEqual([]);
    runtime.update(500);
    expect(body?.visible).toBe(true);
    expect(body?.indices.length).toBeGreaterThanOrEqual(12);
    runtime.destroy();
  });
});


describe('CharacterModelRuntime 图层组（E-26）', () => {
  it('按图层组层级展平绘制深度，组透明度与网格透明度逐级相乘', async () => {
    const base = createDocument();
    const document: CharacterModelDocument = createDocument({
      layerGroups: [
        { id: 'g_root', parent: null, zIndex: 100, opacity: 0.5 },
        { id: 'g_sub', parent: 'g_root', zIndex: 0, opacity: 0.5 },
      ],
      artMeshes: base.artMeshes.map((mesh) =>
        mesh.id === 'back_mesh'
          ? { ...mesh, zIndex: 1, group: 'g_sub' }
          : { ...mesh, zIndex: 5, group: 'g_root' },
      ),
    });
    const fake = createFakeScene();
    const runtime = await CharacterModelRuntime.create({
      scene: fake.scene,
      document,
      images: { face: 'data:image/png;base64,AAAA' },
      imageLoader: fakeImageLoader(),
    });
    // g_root 内部：g_sub(z0) 先于 body(z5)，因此 back_mesh 深度 0、body 深度 1
    expect(fake.meshes).toHaveLength(2);
    expect(fake.meshes[0]?.depth).toBe(0);
    expect(fake.meshes[1]?.depth).toBe(1);
    expect(fake.meshes[0]?.alpha).toBeCloseTo(0.25);
    expect(fake.meshes[1]?.alpha).toBeCloseTo(0.4);

    runtime.setAlpha(0.5);
    expect(fake.meshes[0]?.alpha).toBeCloseTo(0.125);
    expect(fake.meshes[1]?.alpha).toBeCloseTo(0.2);
    runtime.destroy();
  });
});
