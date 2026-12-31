import { describe, expect, it } from 'vitest';
import type {
  CharacterArtMesh,
  CharacterModelDocument,
  CharacterMotion,
} from '@deskbuddy/types';
import {
  buildPointPositions,
  buildRectSegments,
  buildTexturedVertices,
  buildWireframeSegments,
  cloneCharacterModelProject,
  computeCharacterViewTransform,
  createEmptyCharacterModelProject,
  createEmptyProject,
  createPreviewPlayer,
  evaluateDocumentPose,
  modelToClip,
  modelToScreen,
  normalizeCharacterModelProject,
  parseCharacterModelProject,
  parseProject,
  resolvePreviewParameters,
  sampleMotionParametersAt,
  screenToModel,
  serializeProject,
  summarizeCharacterModel,
  validateCharacterModelProject,
  type CharacterModelProject,
} from '../src/lib';

const TEST_PARAMETER = { id: 'jaw', label: '下颌', min: 0, max: 1, default: 0 };

function makeMesh(): CharacterArtMesh {
  return {
    id: 'face_mesh',
    name: '面部',
    image: 'face',
    zIndex: 0,
    opacity: 1,
    blendMode: 'normal',
    parent: null,
    vertices: [0, 0, 100, 0, 100, 100, 0, 100],
    uv: [0, 0, 1, 0, 1, 1, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
    bindings: [{ parameter: 'jaw', keys: [0, 1] }],
    keyforms: [
      { values: { jaw: 0 }, vertices: [0, 0, 100, 0, 100, 100, 0, 100] },
      { values: { jaw: 1 }, vertices: [0, 10, 100, 10, 100, 110, 0, 110] },
    ],
  };
}

function makeMotion(): CharacterMotion {
  return {
    id: 'open_jaw',
    name: '张嘴',
    action: 'wave',
    durationMs: 1000,
    tracks: [
      {
        parameter: 'jaw',
        mode: 'override',
        keys: [
          { t: 0, value: 0 },
          { t: 1000, value: 1 },
        ],
      },
    ],
  };
}

function makeModelDocument(): CharacterModelDocument {
  return {
    formatVersion: '1.0',
    modelId: 'test_char',
    name: '测试角色',
    canvas: { width: 200, height: 200, originX: 100, originY: 100 },
    images: [{ name: 'face', file: 'textures/face.png', width: 100, height: 100 }],
    parameters: [TEST_PARAMETER],
    deformers: [],
    artMeshes: [makeMesh()],
    expressions: [],
    motions: [makeMotion()],
    physics: [],
    defaults: { idleMotionId: null, autoBlink: true },
  };
}

function makeProject(): CharacterModelProject {
  return {
    document: makeModelDocument(),
    images: [
      {
        name: 'face',
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
        width: 100,
        height: 100,
      },
    ],
    meta: { layers: {} },
  };
}

describe('character project model (E-01)', () => {
  it('创建空模型工程并带有默认画布与导出格式版本', () => {
    const project = createEmptyCharacterModelProject();
    expect(project.document.formatVersion).toBe('1.1.0');
    expect(project.document.canvas).toEqual({ width: 300, height: 340, originX: 150, originY: 177 });
    expect(project.document.artMeshes).toEqual([]);
    expect(project.meta.layers).toEqual({});
  });

  it('宽容迁移缺失 characterModel 的旧工程与最小角色字段', () => {
    const empty = createEmptyProject('旧工程', 0);
    const raw = JSON.parse(JSON.stringify(empty)) as Record<string, unknown>;
    delete raw.characterModel;
    const parsed = parseProject(JSON.stringify(raw));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.project.characterModel.document.modelId).toBe('character');
      expect(parsed.project.characterModel.images).toEqual([]);
    }

    const normalized = normalizeCharacterModelProject({
      document: { modelId: 'mini', name: '最小模型' },
    });
    expect(normalized.document.modelId).toBe('mini');
    expect(normalized.document.formatVersion).toBe('1.1.0');
    expect(normalized.document.canvas).toEqual({ width: 300, height: 340, originX: 150, originY: 177 });
    expect(normalized.document.defaults?.autoBlink).toBe(true);
    expect(normalized.images).toEqual([]);
  });

  it('严格解析对象并拒绝缺少 document 的输入', () => {
    const ok = parseCharacterModelProject(makeProject());
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value.document.modelId).toBe('test_char');

    expect(parseCharacterModelProject({ images: [] }).ok).toBe(false);
    expect(parseCharacterModelProject('{"document":{}}').ok).toBe(false);
  });

  it('深拷贝不共享文档与图层元数据引用', () => {
    const project = makeProject();
    project.meta.layers.face = { hidden: true };
    const cloned = cloneCharacterModelProject(project);
    cloned.document.artMeshes[0]!.zIndex = 9;
    cloned.meta.layers.face!.hidden = false;
    expect(project.document.artMeshes[0]!.zIndex).toBe(0);
    expect(project.meta.layers.face?.hidden).toBe(true);
  });

  it('校验通过合法模型并报告缺失内嵌图片', () => {
    const project = makeProject();
    expect(validateCharacterModelProject(project).filter((issue) => issue.severity === 'error')).toEqual([]);

    const missing = makeProject();
    missing.images = [];
    const issues = validateCharacterModelProject(missing);
    expect(issues.some((issue) => issue.code === 'IMAGE_DATA_MISSING')).toBe(true);
  });

  it('统计图层、网格、顶点、三角形与关键形数量', () => {
    const stats = summarizeCharacterModel(makeProject());
    expect(stats.images).toBe(1);
    expect(stats.referencedImages).toBe(1);
    expect(stats.embeddedImages).toBe(1);
    expect(stats.artMeshes).toBe(1);
    expect(stats.vertices).toBe(4);
    expect(stats.triangles).toBe(2);
    expect(stats.keyforms).toBe(2);
    expect(stats.tracks).toBe(1);
  });

  it('工程保存/解析往返保留角色模型数据', () => {
    const project = createEmptyProject('往返工程', 1);
    project.characterModel = makeProject();
    const parsed = parseProject(serializeProject(project));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.project.characterModel.document.motions[0]?.id).toBe('open_jaw');
      expect(parsed.project.characterModel.images[0]?.name).toBe('face');
    }
  });
});

describe('character preview runtime (E-02)', () => {
  it('视图变换居中适配并在模型与屏幕坐标间可逆', () => {
    const canvas = { width: 200, height: 100, originX: 100, originY: 50 };
    const transform = computeCharacterViewTransform(canvas, 400, 400, { zoom: 1, panX: 0, panY: 0 });
    expect(transform.scale).toBe(2);
    expect(transform.offsetX).toBe(0);
    expect(transform.offsetY).toBe(100);
    const screen = modelToScreen(transform, 10, 20);
    expect(screen.x).toBe(220);
    expect(screen.y).toBe(160);
    const back = screenToModel(transform, screen.x, screen.y);
    expect(back.x).toBeCloseTo(10, 6);
    expect(back.y).toBeCloseTo(20, 6);

    const panned = computeCharacterViewTransform(canvas, 400, 400, { zoom: 2, panX: 30, panY: -20 });
    expect(panned.scale).toBe(4);
    expect(panned.offsetX).toBe((400 - 200 * 4) / 2 + 30);
  });

  it('合并参数默认值并夹取到参数范围', () => {
    const doc = makeModelDocument();
    expect(resolvePreviewParameters(doc, {})).toEqual({ jaw: 0 });
    expect(resolvePreviewParameters(doc, { jaw: 5 })).toEqual({ jaw: 1 });
    expect(resolvePreviewParameters(doc, { jaw: -3 })).toEqual({ jaw: 0 });
    expect(resolvePreviewParameters(doc, { unknown: 1 })).toEqual({ jaw: 0 });
  });

  it('参数驱动 ArtMesh 关键形插值（默认/半程/满程）', () => {
    const doc = makeModelDocument();
    const at0 = evaluateDocumentPose(doc, { jaw: 0 });
    expect(Array.from(at0.pose.meshVertices[0] ?? [])).toEqual([0, 0, 100, 0, 100, 100, 0, 100]);
    const atHalf = evaluateDocumentPose(doc, { jaw: 0.5 });
    expect(Array.from(atHalf.pose.meshVertices[0] ?? [])).toEqual([0, 5, 100, 5, 100, 105, 0, 105]);
    const at1 = evaluateDocumentPose(doc, { jaw: 1 });
    expect(Array.from(at1.pose.meshVertices[0] ?? [])).toEqual([0, 10, 100, 10, 100, 110, 0, 110]);
  });

  it('时间轴关键帧采样：override 与 add 两种模式', () => {
    const doc = makeModelDocument();
    expect(sampleMotionParametersAt(doc, 'open_jaw', 500, {})).toEqual({ jaw: 0.5 });
    expect(sampleMotionParametersAt(doc, 'open_jaw', 500, { jaw: 0.9 })).toEqual({ jaw: 0.5 });

    doc.motions[0] = {
      ...doc.motions[0]!,
      tracks: [
        {
          parameter: 'jaw',
          mode: 'add',
          keys: [
            { t: 0, value: 0.2 },
            { t: 1000, value: 0.2 },
          ],
        },
      ],
    };
    expect(sampleMotionParametersAt(doc, 'open_jaw', 500, { jaw: 0.3 })).toEqual({ jaw: 0.5 });
    expect(sampleMotionParametersAt(doc, 'missing', 100)).toBeNull();
  });

  it('CharacterPreviewPlayer 播放/结束动作并返回姿态', () => {
    const doc = makeModelDocument();
    const player = createPreviewPlayer(doc);
    expect(player.playMotion('open_jaw')).toBe(true);
    expect(player.currentMotionId).toBe('open_jaw');
    const mid = player.update(500);
    expect(mid.pose.meshVertices[0]?.length).toBe(8);
    expect(mid.parameters.jaw).toBeGreaterThan(0.1);
    expect(player.activeActionInfo?.elapsedMs).toBe(500);
    player.update(1200);
    expect(player.currentMotionId).toBeNull();
  });
});

describe('mesh geometry helpers (E-02)', () => {
  const transform = {
    scale: 2,
    offsetX: 0,
    offsetY: 100,
    width: 400,
    height: 400,
    originX: 100,
    originY: 50,
  };

  it('模型点转换为裁剪空间坐标', () => {
    const clip = modelToClip(transform, 10, 20);
    expect(clip.x).toBeCloseTo((220 / 400) * 2 - 1, 6);
    expect(clip.y).toBeCloseTo(1 - (160 / 400) * 2, 6);
  });

  it('构建带 UV 的顶点缓冲（clipX, clipY, u, v）', () => {
    const vertices = buildTexturedVertices(
      [0, 0, 1, 1],
      [0, 0, 100, 100],
      transform,
    );
    expect(vertices.length).toBe(8);
    expect(vertices[2]).toBe(0);
    expect(vertices[3]).toBe(0);
    expect(vertices[6]).toBe(1);
    expect(vertices[7]).toBe(1);
  });

  it('线框去重边、点位置与矩形线段', () => {
    const segments = buildWireframeSegments([0, 0, 100, 0, 100, 100, 0, 100], [0, 1, 2, 0, 2, 3], transform);
    // 5 条唯一边（对角线共享）× 2 端点 × 2 分量
    expect(segments.length).toBe(5 * 4);
    const points = buildPointPositions([0, 0, 100, 0, 100, 100, 0, 100], transform, [1, 3]);
    expect(points.length).toBe(4);
    const rect = buildRectSegments({ x: 0, y: 0, width: 100, height: 50 }, transform);
    expect(rect.length).toBe(4 * 4);
  });
});
