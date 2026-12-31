import { describe, expect, it } from 'vitest';
import {
  STANDARD_PARAMETERS,
  createStandardParameter,
  validateCharacterModel,
} from '../src';

function createDemoDocument(): Record<string, unknown> {
  return {
    formatVersion: '1.0.0',
    modelId: 'demo',
    name: '示例角色',
    canvas: { width: 300, height: 340, originX: 150, originY: 177 },
    images: [
      { name: 'body', file: 'textures/body.png', width: 256, height: 256 },
      { name: 'face', file: 'textures/face.png', width: 256, height: 256 },
      { name: 'hair', file: 'textures/hair.png', width: 256, height: 256 },
    ],
    parameters: [
      { id: 'headAngleX', label: '头部左右', min: -30, max: 30, default: 0, standard: true },
      { id: 'eyeOpenLeft', label: '左眼开合', min: 0, max: 1, default: 1, standard: true },
      { id: 'eyeOpenRight', label: '右眼开合', min: 0, max: 1, default: 1, standard: true },
      { id: 'mouthOpen', label: '张嘴', min: 0, max: 1, default: 0, standard: true },
      { id: 'mouthForm', label: '嘴型', min: -1, max: 1, default: 0, standard: true },
      { id: 'breath', label: '呼吸', min: 0, max: 1, default: 0, standard: true },
      { id: 'hairSwayFront', label: '前发摆动', min: -1, max: 1, default: 0, standard: true },
    ],
    deformers: [
      {
        id: 'warp_head',
        name: '头部网格变形',
        type: 'warp',
        parent: null,
        bounds: { x: -50, y: 70, width: 100, height: 80 },
        cols: 2,
        rows: 2,
        bindings: [{ parameter: 'headAngleX', keys: [-30, 0, 30] }],
        keyforms: [
          { values: { headAngleX: -30 }, points: [-60, 70, 42, 72, -58, 150, 44, 148] },
          { values: { headAngleX: 0 }, points: [-50, 70, 50, 70, -50, 150, 50, 150] },
          { values: { headAngleX: 30 }, points: [-42, 72, 60, 70, -44, 148, 58, 150] },
        ],
      },
      {
        id: 'rot_hair',
        name: '后发摆动',
        type: 'rotation',
        parent: null,
        pivot: { x: 0, y: 150 },
        restTransform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 },
        bindings: [{ parameter: 'hairSwayFront', keys: [-1, 0, 1] }],
        keyforms: [
          { values: { hairSwayFront: -1 }, transform: { rotation: -12 } },
          { values: { hairSwayFront: 0 }, transform: { rotation: 0 } },
          { values: { hairSwayFront: 1 }, transform: { rotation: 12 } },
        ],
      },
    ],
    artMeshes: [
      {
        id: 'body_mesh',
        name: '身体',
        image: 'body',
        zIndex: 10,
        opacity: 1,
        blendMode: 'normal',
        parent: null,
        vertices: [-45, 0, 45, 0, 45, 70, -45, 70],
        uv: [0, 0, 0.5, 0, 0.5, 0.5, 0, 0.5],
        indices: [0, 1, 2, 0, 2, 3],
        bindings: [{ parameter: 'breath', keys: [0, 1] }],
        keyforms: [
          { values: { breath: 0 }, vertices: [-45, 0, 45, 0, 45, 70, -45, 70] },
          { values: { breath: 1 }, vertices: [-46, 0, 46, 0, 45, 73, -45, 73] },
        ],
      },
      {
        id: 'face_mesh',
        name: '脸',
        image: 'face',
        zIndex: 12,
        opacity: 1,
        blendMode: 'normal',
        parent: 'warp_head',
        vertices: [-40, 78, 40, 78, 40, 148, -40, 148],
        uv: [0.5, 0, 1, 0, 1, 0.5, 0.5, 0.5],
        indices: [0, 1, 2, 0, 2, 3],
      },
      {
        id: 'mouth_mesh',
        name: '嘴',
        image: 'face',
        zIndex: 15,
        opacity: 1,
        blendMode: 'normal',
        parent: 'warp_head',
        vertices: [-12, 100, 12, 100, 12, 110, -12, 110],
        uv: [0, 0.5, 0.25, 0.5, 0.25, 0.625, 0, 0.625],
        indices: [0, 1, 2, 0, 2, 3],
        bindings: [{ parameter: 'mouthOpen', keys: [0, 1] }],
        keyforms: [
          { values: { mouthOpen: 0 }, vertices: [-12, 100, 12, 100, 12, 110, -12, 110] },
          { values: { mouthOpen: 1 }, vertices: [-12, 96, 12, 96, 12, 116, -12, 116] },
        ],
      },
      {
        id: 'hair_mesh',
        name: '后发',
        image: 'hair',
        zIndex: 5,
        opacity: 1,
        blendMode: 'normal',
        parent: 'rot_hair',
        vertices: [-35, 105, 35, 105, 35, 175, -35, 175],
        uv: [0, 0, 0.5, 0, 0.5, 0.5, 0, 0.5],
        indices: [0, 1, 2, 0, 2, 3],
      },
    ],
    expressions: [
      {
        id: 'happy',
        name: '微笑',
        emotion: 'happy',
        parameters: { mouthForm: 0.8, eyeOpenLeft: 0.35, eyeOpenRight: 0.35 },
        fadeInMs: 150,
        fadeOutMs: 200,
      },
    ],
    motions: [
      {
        id: 'idle',
        name: '待机呼吸',
        action: 'idle',
        durationMs: 3000,
        loop: true,
        loopCount: 0,
        fadeInMs: 200,
        fadeOutMs: 300,
        tracks: [
          {
            parameter: 'breath',
            keys: [
              { t: 0, value: 0, easing: 'easeInOut' },
              { t: 1500, value: 1, easing: 'easeInOut' },
              { t: 3000, value: 0, easing: 'easeInOut' },
            ],
          },
        ],
      },
      {
        id: 'look_around',
        name: '左右张望',
        action: 'look_around',
        durationMs: 1600,
        loop: false,
        fadeInMs: 120,
        fadeOutMs: 220,
        events: [{ timeMs: 400, type: 'effect', effect: 'question' }],
        tracks: [
          {
            parameter: 'headAngleX',
            keys: [
              { t: 0, value: 0, easing: 'easeInOut' },
              { t: 600, value: -25, easing: 'easeInOut' },
              { t: 1100, value: 25, easing: 'easeInOut' },
              { t: 1600, value: 0, easing: 'easeInOut' },
            ],
          },
          {
            parameter: 'mouthOpen',
            mode: 'add',
            keys: [
              { t: 0, value: 0 },
              { t: 300, value: 0.2 },
              { t: 1600, value: 0 },
            ],
          },
        ],
      },
    ],
    physics: [
      {
        id: 'hair_sway',
        name: '头发惯性',
        inputs: [{ parameter: 'headAngleX', weight: 1 }],
        output: 'hairSwayFront',
        stiffness: 6,
        damping: 2.2,
        gravity: 0,
        wind: 0,
        maxSpeed: 4,
      },
    ],
    defaults: {
      idleMotionId: 'idle',
      autoBlink: true,
      blinkMinIntervalMs: 2200,
      blinkMaxIntervalMs: 5000,
      blinkDurationMs: 130,
    },
  };
}

describe('validateCharacterModel: 角色模型文档校验', () => {
  it('完整示例模型通过校验且无 error', () => {
    const result = validateCharacterModel(createDemoDocument());
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.value?.modelId).toBe('demo');
  });

  it('标准参数表与 createStandardParameter 一致', () => {
    expect(STANDARD_PARAMETERS.length).toBe(18);
    for (const spec of STANDARD_PARAMETERS) {
      expect(createStandardParameter(spec.id)).toEqual({
        id: spec.id,
        label: spec.label,
        min: spec.min,
        max: spec.max,
        default: spec.default,
        standard: true,
      });
    }
    expect(createStandardParameter('unknown')).toBeNull();
  });

  it('支持多轴关键形（笛卡尔积）并由默认组合一致校验', () => {
    const doc = createDemoDocument();
    doc.parameters = [
      ...(doc.parameters as unknown[]),
      { id: 'headAngleY', label: '头部上下', min: -30, max: 30, default: 0, standard: true },
    ];
    doc.deformers = [
      {
        id: 'warp_multi',
        type: 'warp',
        parent: null,
        bounds: { x: 0, y: 0, width: 10, height: 10 },
        cols: 2,
        rows: 2,
        bindings: [
          { parameter: 'headAngleX', keys: [-30, 0, 30] },
          { parameter: 'headAngleY', keys: [-20, 0, 20] },
        ],
        keyforms: [-20, 0, 20].flatMap((y) =>
          [-30, 0, 30].map((x) => ({
            values: { headAngleX: x, headAngleY: y },
            points: [0, 0, 10, 0, 0, 10, 10, 10].map((value, index) => {
              if (x === 0 && y === 0) return value;
              return value + (index % 2 === 0 ? x * 0.01 : y * 0.01);
            }),
          })),
        ),
      },
    ];
    doc.artMeshes = [];
    doc.physics = [];
    doc.motions = [];
    doc.expressions = [];
    doc.defaults = {};
    const result = validateCharacterModel(doc);
    expect(result.errors).toEqual([]);
    // 只给 3 个组合应报数量不符
    const broken = structuredClone(doc) as Record<string, unknown>;
    (broken.deformers as Array<{ keyforms: unknown[] }>)[0]!.keyforms = (broken.deformers as Array<{ keyforms: unknown[] }>)[0]!.keyforms.slice(0, 3);
    expect(validateCharacterModel(broken).errors.some((e) => e.message.includes('参数组合数 9'))).toBe(true);
  });

  it('校验格式版本、未知字段与模型标识', () => {
    const doc = createDemoDocument();
    doc.formatVersion = '2.0.0';
    doc.modelId = 'bad id';
    doc.extra = true;
    const result = validateCharacterModel(doc);
    const paths = result.errors.map((e) => e.path);
    expect(paths).toContain('formatVersion');
    expect(paths).toContain('modelId');
    expect(paths).toContain('extra');
    expect(result.ok).toBe(false);
    expect(result.value).toBeUndefined();
  });

  it('标准参数范围/默认值不可篡改，自定义参数不能标记 standard', () => {
    const doc = createDemoDocument();
    const params = doc.parameters as Array<Record<string, unknown>>;
    params[0] = { ...params[0], min: -60, max: 60 };
    params.push({ id: 'custom', label: '自定义', min: 0, max: 1, default: 0, standard: true });
    const result = validateCharacterModel(doc);
    expect(result.errors.some((e) => e.path === 'parameters[0].min')).toBe(true);
    expect(result.errors.some((e) => e.path.endsWith('.standard'))).toBe(true);
  });

  it('校验图片路径与引用', () => {
    const doc = createDemoDocument();
    const images = doc.images as Array<Record<string, unknown>>;
    images[0] = { ...images[0], file: '../secret.png' };
    (doc.artMeshes as Array<Record<string, unknown>>)[0]!.image = 'missing';
    const result = validateCharacterModel(doc);
    expect(result.errors.some((e) => e.path === 'images[0].file')).toBe(true);
    expect(result.errors.some((e) => e.path === 'artMeshes[0].image')).toBe(true);
  });

  it('关键形必须覆盖完整组合且与静态数据一致', () => {
    const doc = createDemoDocument();
    const meshes = doc.artMeshes as Array<Record<string, unknown>>;
    const mouth = meshes[2]!;
    const keyforms = mouth.keyforms as Array<{ values: Record<string, number>; vertices: number[] }>;
    keyforms[0]!.values = { mouthOpen: 1 };
    keyforms[1]!.values = { mouthOpen: 1 };
    let result = validateCharacterModel(doc);
    expect(result.errors.some((e) => e.message.includes('重复的关键形参数组合'))).toBe(true);

    const doc2 = createDemoDocument();
    const doc2Mouth = (doc2.artMeshes as Array<Record<string, unknown>>)[2]!;
    (doc2Mouth.keyforms as Array<{ vertices: number[] }>)[0]!.vertices = [-13, 100, 12, 100, 12, 110, -12, 110];
    result = validateCharacterModel(doc2);
    expect(result.errors.some((e) => e.message.includes('必须与静止 vertices 一致'))).toBe(true);
  });

  it('Warp 默认关键形必须为规则网格，Rotation 默认变换必须等于 restTransform', () => {
    const doc = createDemoDocument();
    const deformers = doc.deformers as Array<Record<string, unknown>>;
    const warpKeyforms = deformers[0]!.keyforms as Array<{ values: Record<string, number>; points: number[] }>;
    warpKeyforms[1]!.points[0] = -49;
    const rotKeyforms = deformers[1]!.keyforms as Array<{ values: Record<string, number>; transform: Record<string, number> }>;
    rotKeyforms[1]!.transform = { rotation: 5 };
    const result = validateCharacterModel(doc);
    expect(result.errors.some((e) => e.message.includes('规则网格'))).toBe(true);
    expect(result.errors.some((e) => e.message.includes('restTransform'))).toBe(true);
  });

  it('绑定参数不能缺少默认值 key、key 不能重复或越界', () => {
    const doc = createDemoDocument();
    const mouth = (doc.artMeshes as Array<Record<string, unknown>>)[2]!;
    mouth.bindings = [{ parameter: 'mouthOpen', keys: [0.2, 1] }];
    const result = validateCharacterModel(doc);
    expect(result.errors.some((e) => e.message.includes('默认值'))).toBe(true);
  });

  it('变形器父子引用、成环与深度校验', () => {
    const doc = createDemoDocument();
    const deformers = doc.deformers as Array<Record<string, unknown>>;
    deformers[0]!.parent = 'rot_hair';
    deformers[1]!.parent = 'warp_head';
    let result = validateCharacterModel(doc);
    expect(result.errors.some((e) => e.message.includes('成环'))).toBe(true);

    const doc2 = createDemoDocument();
    (doc2.deformers as Array<Record<string, unknown>>)[0]!.parent = 'missing';
    result = validateCharacterModel(doc2);
    expect(result.errors.some((e) => e.path === 'deformers[0].parent')).toBe(true);
  });

  it('ArtMesh 顶点/UV/索引与退化三角形校验', () => {
    const doc = createDemoDocument();
    const body = (doc.artMeshes as Array<Record<string, unknown>>)[0]!;
    body.indices = [0, 1, 1, 0, 2];
    body.uv = [0, 0, 0.5];
    const result = validateCharacterModel(doc);
    expect(result.errors.some((e) => e.path === 'artMeshes[0].indices')).toBe(true);
    expect(result.errors.some((e) => e.path === 'artMeshes[0].uv')).toBe(true);
  });

  it('动作轨道、事件、标签与表达式引用校验', () => {
    const doc = createDemoDocument();
    const motions = doc.motions as Array<Record<string, unknown>>;
    const look = motions[1]!;
    look.events = [{ timeMs: 500, type: 'expression', expressionId: 'missing' }];
    const tracks = look.tracks as Array<Record<string, unknown>>;
    tracks[0]!.keys = [
      { t: 100, value: 0 },
      { t: 50, value: 35 },
    ];
    tracks.push({ parameter: 'headAngleX', keys: [{ t: 0, value: 0 }] });
    const result = validateCharacterModel(doc);
    expect(result.errors.some((e) => e.path === 'motions[1].events[0].expressionId')).toBe(true);
    expect(result.errors.some((e) => e.path === 'motions[1].tracks[0].keys[1].t')).toBe(true);
    expect(result.errors.some((e) => e.path === 'motions[1].tracks[0].keys[1].value')).toBe(true);
    expect(result.errors.some((e) => e.message.includes('重复绑定轨道'))).toBe(true);
  });

  it('非循环动作 loopCount 必须为 1 或省略，循环动作允许 0/1~99', () => {
    const doc = createDemoDocument();
    (doc.motions as Array<Record<string, unknown>>)[1]!.loopCount = 3;
    expect(validateCharacterModel(doc).errors.some((e) => e.path === 'motions[1].loopCount')).toBe(true);
    const doc2 = createDemoDocument();
    (doc2.motions as Array<Record<string, unknown>>)[0]!.loopCount = 5;
    expect(validateCharacterModel(doc2).errors).toEqual([]);
  });

  it('物理项校验：输出唯一、不可作为输入、范围与运动轨冲突 warning', () => {
    const doc = createDemoDocument();
    const physics = doc.physics as Array<Record<string, unknown>>;
    physics.push({
      id: 'second',
      inputs: [{ parameter: 'hairSwayFront', weight: 1 }],
      output: 'hairSwayFront',
      stiffness: 6,
      damping: 2,
    });
    let result = validateCharacterModel(doc);
    expect(result.errors.some((e) => e.message.includes('多个物理项使用'))).toBe(true);
    expect(result.errors.some((e) => e.message.includes('物理输出参数'))).toBe(true);

    const doc2 = createDemoDocument();
    (doc2.motions as Array<Record<string, unknown>>)[1]!.tracks = [
      { parameter: 'hairSwayFront', keys: [{ t: 0, value: 0 }] },
    ];
    result = validateCharacterModel(doc2);
    expect(result.errors).toEqual([]);
    expect(result.warnings.some((w) => w.message.includes('物理输出参数'))).toBe(true);
  });

  it('上限校验：参数数量与图片数量', () => {
    const doc = createDemoDocument();
    (doc.images as unknown[]).push(
      ...Array.from({ length: 33 }, (_, i) => ({
        name: `img${i}`,
        file: `textures/img${i}.png`,
        width: 16,
        height: 16,
      })),
    );
    const result = validateCharacterModel(doc);
    expect(result.errors.some((e) => e.message.includes('超过上限'))).toBe(true);
  });

  it('defaults 约束与待机动作 warning', () => {
    const doc = createDemoDocument();
    doc.defaults = { blinkMinIntervalMs: 5000, blinkMaxIntervalMs: 2000 };
    let result = validateCharacterModel(doc);
    expect(result.errors.some((e) => e.path === 'defaults.blinkMinIntervalMs')).toBe(true);

    const doc2 = createDemoDocument();
    doc2.defaults = { idleMotionId: 'look_around' };
    result = validateCharacterModel(doc2);
    expect(result.warnings.some((w) => w.path === 'defaults.idleMotionId')).toBe(true);

    const doc3 = createDemoDocument();
    doc3.motions = [];
    doc3.defaults = {};
    result = validateCharacterModel(doc3);
    expect(result.errors).toEqual([]);
  });
});

describe('遮挡蒙版（E-25 / formatVersion 1.1）', () => {
  function withMaskMesh(): {
    doc: Record<string, unknown>;
    meshes: Array<Record<string, unknown>>;
    maskMesh: Record<string, unknown>;
    faceMesh: Record<string, unknown>;
  } {
    const doc = createDemoDocument();
    doc.formatVersion = '1.1.0';
    const meshes = doc.artMeshes as Array<Record<string, unknown>>;
    const faceMesh = meshes.find((mesh) => mesh.id === 'face_mesh')!;
    const maskMesh: Record<string, unknown> = {
      id: 'face_mask',
      name: '脸部遮罩',
      image: 'face',
      zIndex: 11,
      opacity: 1,
      blendMode: 'normal',
      parent: null,
      isMask: true,
      vertices: [-40, 78, 40, 78, 40, 148, -40, 148],
      uv: [0.5, 0, 1, 0, 1, 0.5, 0.5, 0.5],
      indices: [0, 1, 2, 0, 2, 3],
    };
    meshes.push(maskMesh);
    return { doc, meshes, maskMesh, faceMesh };
  }

  it('合法遮罩引用通过 1.1.0 校验', () => {
    const { doc, faceMesh } = withMaskMesh();
    faceMesh.mask = { meshId: 'face_mask' };
    const result = validateCharacterModel(doc);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    if (result.value) {
      const exported = result.value.artMeshes.find((mesh) => mesh.id === 'face_mask');
      expect(exported?.isMask).toBe(true);
      const face = result.value.artMeshes.find((mesh) => mesh.id === 'face_mesh');
      expect(face?.mask).toEqual({ meshId: 'face_mask' });
    }
  });

  it('遮罩引用缺失/非遮罩/自引用/遮罩再引用遮罩均报错', () => {
    const missing = withMaskMesh();
    missing.faceMesh.mask = { meshId: 'ghost_mask' };
    const missingResult = validateCharacterModel(missing.doc);
    expect(missingResult.errors.some((e) => e.path === 'artMeshes[1].mask.meshId')).toBe(true);
    expect(missingResult.errors.some((e) => e.message.includes('不存在的遮罩网格'))).toBe(true);

    const notMask = withMaskMesh();
    notMask.faceMesh.mask = { meshId: 'body_mesh' };
    const notMaskResult = validateCharacterModel(notMask.doc);
    expect(notMaskResult.errors.some((e) => e.message.includes('不是遮罩网格'))).toBe(true);

    const self = withMaskMesh();
    self.maskMesh.mask = { meshId: 'face_mask' };
    const selfResult = validateCharacterModel(self.doc);
    expect(selfResult.errors.some((e) => e.message.includes('不能同时引用其他遮罩'))).toBe(true);

    const selfRef = withMaskMesh();
    selfRef.faceMesh.mask = { meshId: 'face_mesh' };
    const selfRefResult = validateCharacterModel(selfRef.doc);
    expect(selfRefResult.errors.some((e) => e.path === 'artMeshes[1].mask.meshId')).toBe(true);
  });

  it('isMask 类型与 mask 结构非法时报错', () => {
    const badFlag = withMaskMesh();
    badFlag.maskMesh.isMask = 'yes';
    let result = validateCharacterModel(badFlag.doc);
    expect(result.errors.some((e) => e.path.endsWith('.isMask'))).toBe(true);

    const badShape = withMaskMesh();
    badShape.faceMesh.mask = 'face_mask';
    result = validateCharacterModel(badShape.doc);
    expect(result.errors.some((e) => e.path.endsWith('.mask'))).toBe(true);

    const extraKey = withMaskMesh();
    extraKey.faceMesh.mask = { meshId: 'face_mask', invert: true };
    result = validateCharacterModel(extraKey.doc);
    expect(result.errors.some((e) => e.path.endsWith('.mask.invert') && e.message.includes('未知字段'))).toBe(true);

    const emptyMeshId = withMaskMesh();
    emptyMeshId.faceMesh.mask = { meshId: '' };
    result = validateCharacterModel(emptyMeshId.doc);
    expect(result.errors.some((e) => e.path.endsWith('.mask.meshId'))).toBe(true);

    const nullMask = withMaskMesh();
    nullMask.faceMesh.mask = null;
    result = validateCharacterModel(nullMask.doc);
    expect(result.errors).toEqual([]);
  });
});


describe('图层组（E-26 / formatVersion 1.2）', () => {
  it('合法图层组与网格归属通过校验', () => {
    const doc = createDemoDocument();
    const meshes = doc.artMeshes as Record<string, unknown>[];
    doc.formatVersion = '1.2.0';
    doc.layerGroups = [
      { id: 'head_group', name: '头部', parent: null, zIndex: 20, opacity: 0.8 },
      { id: 'face_group', name: '脸组', parent: 'head_group', zIndex: 5, opacity: 0.5 },
    ];
    meshes[1]!.group = 'face_group';
    meshes[2]!.group = 'head_group';
    const result = validateCharacterModel(doc);
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('拒绝无效图层组：重复 id、不存在父级、成环、非法透明度与 zIndex、网格引用缺失组', () => {
    const doc = createDemoDocument();
    doc.layerGroups = [
      { id: 'g1', parent: 'g2', zIndex: 0, opacity: 2 },
      { id: 'g1', parent: 'nope', zIndex: 1.5, opacity: 1 },
      { id: 'g2', parent: 'g1', zIndex: 0, opacity: 1 },
      { id: 'g3', parent: 'g3', zIndex: 0, opacity: 1 },
    ];
    (doc.artMeshes as Record<string, unknown>[])[0]!.group = 'missing_group';
    const result = validateCharacterModel(doc);
    expect(result.ok).toBe(false);
    const messages = result.errors.map((issue) => `${issue.path} ${issue.message}`).join('\n');
    expect(messages).toContain('重复的图层组 id「g1」');
    expect(messages).toContain('opacity');
    expect(messages).toContain('引用了不存在的图层组「nope」');
    expect(messages).toContain('图层组父子关系成环');
    expect(messages).toContain('图层组不能以自身为父级');
    expect(messages).toContain('引用了不存在的图层组「missing_group」');
    expect(messages).toContain('zIndex 必须是 [-1000, 1000] 内的整数');
  });
});
