import { describe, expect, it } from 'vitest';
import { ATLAS_IMAGE_NAME, EDITOR_FORMAT_VERSION } from '../src/lib/constants';
import { rectsOverlap } from '../src/lib/imageOps';
import { buildAtlasDocument, packFrames, type PackFrameItem, type PackedAtlas } from '../src/lib/atlas';
import {
  addFrame,
  addSource,
  createEmptyProject,
  updateAnimation,
  updateFrame,
  type AnimationAsset,
  type EditorProject,
} from '../src/lib/project';
import { validateAtlasDocument } from '../src/lib/validation';
import { createValidProject, makeFrame, TEST_SOURCE } from './helpers';

function expectInside(packed: PackedAtlas): void {
  for (const placement of packed.placements) {
    expect(placement.x).toBeGreaterThanOrEqual(0);
    expect(placement.y).toBeGreaterThanOrEqual(0);
    expect(placement.x + placement.w).toBeLessThanOrEqual(packed.width);
    expect(placement.y + placement.h).toBeLessThanOrEqual(packed.height);
  }
}

function expectNoOverlap(packed: PackedAtlas): void {
  for (let i = 0; i < packed.placements.length; i += 1) {
    for (let j = i + 1; j < packed.placements.length; j += 1) {
      const a = packed.placements[i];
      const b = packed.placements[j];
      if (!a || !b) continue;
      expect(rectsOverlap(a, b)).toBe(false);
    }
  }
}

describe('atlas packFrames 货架打包', () => {
  it('按高度降序装填、padding 计入四周与间距，placements 保持输入顺序', () => {
    const items: PackFrameItem[] = [
      { id: 'a', name: 'alpha', w: 10, h: 10 },
      { id: 'b', name: 'beta', w: 20, h: 5 },
      { id: 'c', name: 'gamma', w: 8, h: 16 },
    ];
    const packed = packFrames(items);
    expect(packed.width).toBe(46);
    expect(packed.height).toBe(20);
    // 排序后 c(16) → a(10) → b(5)
    expect(packed.placements).toEqual([
      { id: 'a', name: 'alpha', x: 12, y: 2, w: 10, h: 10 },
      { id: 'b', name: 'beta', x: 24, y: 2, w: 20, h: 5 },
      { id: 'c', name: 'gamma', x: 2, y: 2, w: 8, h: 16 },
    ]);
    expectInside(packed);
    expectNoOverlap(packed);
    // 输入顺序不同时排序仍一致，但 placements 按各自输入顺序
    const reversed = packFrames([...items].reverse());
    expect(reversed.width).toBe(packed.width);
    expect(reversed.height).toBe(packed.height);
    expect(reversed.placements.map((placement) => placement.id)).toEqual(['c', 'b', 'a']);
  });

  it('相同高度按名称升序排列（重名由校验拒绝）', () => {
    const packed = packFrames([
      { id: 'c', name: 'c', w: 5, h: 5 },
      { id: 'a', name: 'a', w: 5, h: 5 },
      { id: 'b', name: 'b', w: 5, h: 5 },
    ]);
    // 排序：a, b, c
    const byId = new Map(packed.placements.map((placement) => [placement.id, placement]));
    expect(byId.get('a')?.x).toBe(2);
    expect(byId.get('b')?.x).toBe(9);
    expect(byId.get('c')?.x).toBe(16);
    expect(packed.width).toBe(23);
    expect(packed.height).toBe(9);
  });

  it('padding 为 0 时帧紧贴排布', () => {
    const packed = packFrames(
      [
        { id: 'a', name: 'a', w: 10, h: 10 },
        { id: 'b', name: 'b', w: 5, h: 5 },
      ],
      { padding: 0 },
    );
    expect(packed.width).toBe(15);
    expect(packed.height).toBe(10);
    expect(packed.placements).toEqual([
      { id: 'a', name: 'a', x: 0, y: 0, w: 10, h: 10 },
      { id: 'b', name: 'b', x: 10, y: 0, w: 5, h: 5 },
    ]);
  });

  it('超过 maxWidth 时换行且不重叠，不超出最大宽度', () => {
    const items: PackFrameItem[] = [
      { id: 'a', name: 'a', w: 10, h: 10 },
      { id: 'b', name: 'b', w: 10, h: 10 },
      { id: 'c', name: 'c', w: 10, h: 10 },
      { id: 'd', name: 'd', w: 6, h: 6 },
    ];
    const packed = packFrames(items, { padding: 2, maxWidth: 30 });
    // 每行最多两个 10 宽帧（2 + 10 + 2 + 10 + 2 = 26 <= 30）
    expect(packed.placements).toEqual([
      { id: 'a', name: 'a', x: 2, y: 2, w: 10, h: 10 },
      { id: 'b', name: 'b', x: 14, y: 2, w: 10, h: 10 },
      { id: 'c', name: 'c', x: 2, y: 14, w: 10, h: 10 },
      { id: 'd', name: 'd', x: 14, y: 14, w: 6, h: 6 },
    ]);
    expect(packed.width).toBe(26);
    expect(packed.height).toBe(26);
    expect(packed.width).toBeLessThanOrEqual(30);
    expectInside(packed);
    expectNoOverlap(packed);
  });

  it('powerOfTwo 将尺寸向上取整到 2 的幂', () => {
    const packed = packFrames([{ id: 'a', name: 'a', w: 10, h: 10 }], { powerOfTwo: true });
    expect(packed.width).toBe(16);
    expect(packed.height).toBe(16);
    expect(packed.placements[0]).toMatchObject({ x: 2, y: 2, w: 10, h: 10 });
    const exact = packFrames([{ id: 'a', name: 'a', w: 14, h: 14 }], { padding: 1, powerOfTwo: false });
    expect(exact.width).toBe(16);
    expect(exact.height).toBe(16);
  });

  it('空列表返回空图集', () => {
    expect(packFrames([])).toEqual({ width: 0, height: 0, placements: [] });
    expect(packFrames([], { powerOfTwo: true, padding: 8 })).toEqual({ width: 0, height: 0, placements: [] });
  });

  it('非法输入抛错：重复名称、非法尺寸、超宽、非法 padding/maxWidth、超过 2 的幂上限', () => {
    expect(() =>
      packFrames([
        { id: 'a', name: 'dup', w: 4, h: 4 },
        { id: 'b', name: 'dup', w: 4, h: 4 },
      ]),
    ).toThrow(/帧名重复/);
    expect(() => packFrames([{ id: 'a', name: 'a', w: 0, h: 4 }])).toThrow(/尺寸必须为正数/);
    expect(() => packFrames([{ id: 'a', name: 'a', w: -1, h: 4 }])).toThrow(/尺寸必须为正数/);
    expect(() => packFrames([{ id: 'a', name: 'a', w: Number.NaN, h: 4 }])).toThrow(/尺寸必须为正数/);
    expect(() => packFrames([{ id: 'a', name: 'a', w: 10, h: 4 }], { padding: 2, maxWidth: 10 })).toThrow(
      /超过图集最大宽度/,
    );
    expect(() => packFrames([{ id: 'a', name: 'a', w: 4, h: 4 }], { padding: -1 })).toThrow(/padding/);
    expect(() => packFrames([{ id: 'a', name: 'a', w: 4, h: 4 }], { maxWidth: 0 })).toThrow(/maxWidth/);
    expect(() => packFrames([{ id: 'a', name: 'a', w: 4095, h: 10 }], { maxWidth: 5000, powerOfTwo: true })).toThrow(
      /2 的幂上限/,
    );
  });
});

describe('atlas buildAtlasDocument 生成图集文档', () => {
  it('由合法工程生成 meta / frames / animations，且通过 validateAtlasDocument', () => {
    const project = createValidProject();
    const result = buildAtlasDocument(project);
    expect(result.warnings).toEqual([]);
    expect(result.document.meta).toEqual({
      image: ATLAS_IMAGE_NAME,
      width: result.packed.width,
      height: result.packed.height,
      version: EDITOR_FORMAT_VERSION,
    });
    expect(result.document.frames).toHaveLength(2);
    const placementById = new Map(result.packed.placements.map((placement) => [placement.id, placement]));
    const idle1 = result.document.frames[0];
    expect(idle1).toMatchObject({
      name: 'idle_1',
      x: placementById.get('frame_idle_1')?.x,
      y: placementById.get('frame_idle_1')?.y,
      w: 64,
      h: 64,
      source: TEST_SOURCE.name,
      anchor: { x: 0.5, y: 1 },
    });
    expect(result.document.animations).toEqual([
      {
        name: 'idle',
        frames: ['idle_1', 'idle_2'],
        fps: 8,
        loop: true,
        tags: { event: 'idle', mood: 'calm', minLevel: 'stranger', action: 'idle', emotion: 'neutral' },
      },
    ]);
    expect('frameDurations' in (result.document.animations[0] ?? {})).toBe(false);
    expect('loopCount' in (result.document.animations[0] ?? {})).toBe(false);
    expect(validateAtlasDocument(result.document)).toEqual([]);
  });

  it('包含动画的 frameDurations 与 loopCount，且使用传入的打包结果', () => {
    let project = createValidProject();
    const animationId = project.animations[0]?.id ?? '';
    project = updateAnimation(project, animationId, {
      fps: 10,
      frameDurations: [100, 120],
      loopCount: 3,
      loop: false,
    });
    const providedPacked: PackedAtlas = {
      width: 256,
      height: 128,
      placements: [
        { id: 'frame_idle_1', name: 'idle_1', x: 4, y: 4, w: 64, h: 64 },
        { id: 'frame_idle_2', name: 'idle_2', x: 80, y: 4, w: 64, h: 64 },
      ],
    };
    const result = buildAtlasDocument(project, providedPacked);
    expect(result.packed).toBe(providedPacked);
    expect(result.document.meta).toMatchObject({ width: 256, height: 128 });
    expect(result.document.frames[0]).toMatchObject({ x: 4, y: 4, w: 64, h: 64 });
    expect(result.document.animations[0]).toMatchObject({
      name: 'idle',
      frames: ['idle_1', 'idle_2'],
      fps: 10,
      loop: false,
      loopCount: 3,
      frameDurations: [100, 120],
    });
    expect(validateAtlasDocument(result.document)).toEqual([]);
  });

  it('未引用帧、缺失原画、缺失帧引用给出 warning 并保持文档仍可校验', () => {
    let project = createValidProject();
    project = addFrame(project, makeFrame('frame_extra', 'extra', { x: 128, y: 0 }));
    project = updateFrame(project, 'frame_extra', { sourceId: 'src_missing' });
    const currentAnimation = project.animations[0];
    if (!currentAnimation) throw new Error('测试数据缺少动画');
    const animationId = currentAnimation.id;
    const ghost: AnimationAsset = {
      ...currentAnimation,
      frameIds: [...currentAnimation.frameIds, 'ghost_frame'],
    };
    project = {
      ...project,
      animations: project.animations.map((animation) => (animation.id === animationId ? ghost : animation)),
    };

    const result = buildAtlasDocument(project);
    expect(result.warnings.some((warning) => warning.includes('extra') && warning.includes('FRAME_UNUSED'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('extra') && warning.includes('原画'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('ghost_frame'))).toBe(true);

    const extra = result.document.frames.find((frame) => frame.name === 'extra');
    expect(extra).toBeDefined();
    expect('source' in (extra ?? {})).toBe(false);
    expect(result.document.animations[0]?.frames).toEqual([
      'idle_1',
      'idle_2',
      '__missing_frame__:ghost_frame',
    ]);

    const issues = validateAtlasDocument(result.document);
    expect(issues.filter((issue) => issue.severity === 'error').map((issue) => issue.code)).toEqual([
      'ANIMATION_FRAME_MISSING',
    ]);
    expect(issues.some((issue) => issue.code === 'FRAME_UNUSED')).toBe(false);
  });

  it('原画名称为空白字符串时省略 source 并 warning', () => {
    let project: EditorProject = createEmptyProject('空白原画名', 1);
    project = addSource(project, { ...TEST_SOURCE, name: '   ' });
    project = addFrame(project, makeFrame('f1', 'f1'));
    project = updateAnimation(project, project.animations[0]?.id ?? '', {});
    const result = buildAtlasDocument(project);
    expect('source' in (result.document.frames[0] ?? {})).toBe(false);
    expect(result.warnings.some((warning) => warning.includes('原画'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('FRAME_UNUSED'))).toBe(true);
  });

  it('无帧工程抛错，打包结果缺少帧时抛错', () => {
    const empty = createEmptyProject();
    expect(() => buildAtlasDocument(empty)).toThrow('没有可打包的帧');

    const project = createValidProject();
    expect(() =>
      buildAtlasDocument(project, {
        width: 100,
        height: 100,
        placements: [{ id: 'frame_idle_1', name: 'idle_1', x: 0, y: 0, w: 64, h: 64 }],
      }),
    ).toThrow(/缺少帧/);
  });
});
