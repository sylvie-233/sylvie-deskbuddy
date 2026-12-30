import { describe, expect, it } from 'vitest';
import type { AtlasAnimationTags } from '@deskbuddy/types';
import type { AnimationAsset, EditorProject } from '../src/lib';
import {
  addAnimation,
  addFrame,
  addFrameToAnimation,
  addSource,
  createEmptyProject,
  updateAnimation,
} from '../src/lib';
import {
  addManualFrame,
  applyAnimationTagPatch,
  clampFrameIndex,
  defaultFrameDurationMs,
  frameDurationAt,
  generateFrameNames,
  moveAnimation,
  moveItem,
  rectFromPoints,
  reorderFrameGroup,
  resolveAnimationFrames,
  sanitizeBaseName,
  setFrameDurationOverride,
  sliceSourceByGrid,
  totalAnimationDurationMs,
} from '../src/modules/sprite/spriteLogic';
import { createValidProject, makeFrame, TEST_SOURCE } from './helpers';

function projectWithSource(width = 64, height = 32, name = 'sylvie'): EditorProject {
  return addSource(createEmptyProject('切帧测试', 0), { ...TEST_SOURCE, name, width, height });
}

function frameOrder(project: EditorProject): string[] {
  return project.frames.map((frame) => frame.id);
}

function projectWithFrames(ids: string[]): EditorProject {
  let project = projectWithSource();
  for (const id of ids) {
    project = addFrame(project, makeFrame(id, id, { x: 0, y: 0, w: 32, h: 32 }));
  }
  return project;
}

function projectWithAnimations(names: string[]): EditorProject {
  let project = createEmptyProject('动画顺序测试', 0);
  for (const name of names) project = addAnimation(project, name);
  return project;
}

function makeAnimation(overrides: Partial<AnimationAsset> = {}): AnimationAsset {
  return {
    id: 'anim_test',
    name: 'anim',
    frameIds: ['f1', 'f2', 'f3'],
    fps: 10,
    loop: true,
    tags: { event: 'idle', mood: 'calm', minLevel: 'stranger' },
    ...overrides,
  };
}

function projectWithAnimationFps(fps: number): { project: EditorProject; animationId: string } {
  let project = projectWithFrames(['f1', 'f2']);
  project = addAnimation(project, '测试动画');
  const animationId = project.animations[0]?.id ?? '';
  project = addFrameToAnimation(project, animationId, 'f1');
  project = addFrameToAnimation(project, animationId, 'f2');
  project = updateAnimation(project, animationId, { fps });
  return { project, animationId };
}

describe('sanitizeBaseName', () => {
  it('移除图片扩展名并保留字母、数字、下划线、连字符与中文', () => {
    expect(sanitizeBaseName('sylvie idle.png')).toBe('sylvie_idle');
    expect(sanitizeBaseName('角色-01.webp')).toBe('角色-01');
    expect(sanitizeBaseName('hero_sheet_2.JPEG')).toBe('hero_sheet_2');
    expect(sanitizeBaseName('中文 名.jpeg')).toBe('中文_名');
  });

  it('折叠连续非法字符并去除首尾下划线', () => {
    expect(sanitizeBaseName('  a  b!!  ')).toBe('a_b');
    expect(sanitizeBaseName('!!!a???b...')).toBe('a_b');
    expect(sanitizeBaseName('__a__b__')).toBe('a_b');
  });

  it('仅处理末尾图片扩展名，不误删名称中的点', () => {
    expect(sanitizeBaseName('v1.2.sheet.png')).toBe('v1_2_sheet');
    expect(sanitizeBaseName('sprite')).toBe('sprite');
  });

  it('清理后为空时回退为 frame', () => {
    expect(sanitizeBaseName('')).toBe('frame');
    expect(sanitizeBaseName('!!!')).toBe('frame');
    expect(sanitizeBaseName('.png')).toBe('frame');
    expect(sanitizeBaseName('   ')).toBe('frame');
  });
});

describe('generateFrameNames', () => {
  it('生成两位数补零的递增编号', () => {
    expect(generateFrameNames([], 'sylvie', 3)).toEqual(['sylvie_01', 'sylvie_02', 'sylvie_03']);
  });

  it('跳过已存在的名称（含已存在的后续编号）', () => {
    expect(generateFrameNames(['sylvie_01', 'sylvie_03'], 'sylvie', 4)).toEqual([
      'sylvie_02',
      'sylvie_04',
      'sylvie_05',
      'sylvie_06',
    ]);
  });

  it('对已有名称做 trim 后比较', () => {
    expect(generateFrameNames(['  sylvie_01  '], 'sylvie', 2)).toEqual(['sylvie_02', 'sylvie_03']);
  });

  it('以清理后的名称作为前缀', () => {
    expect(generateFrameNames([], 'my sprite!1.png', 2)).toEqual([
      'my_sprite_1_01',
      'my_sprite_1_02',
    ]);
    expect(generateFrameNames([], '!!!', 1)).toEqual(['frame_01']);
  });

  it('生成数量为 0 / 负数 / 非数字时返回空数组', () => {
    expect(generateFrameNames(['x'], 'sylvie', 0)).toEqual([]);
    expect(generateFrameNames(['x'], 'sylvie', -3)).toEqual([]);
    expect(generateFrameNames(['x'], 'sylvie', Number.NaN)).toEqual([]);
  });

  it('小数数量向下取整', () => {
    expect(generateFrameNames([], 'sylvie', 2.9)).toEqual(['sylvie_01', 'sylvie_02']);
    expect(generateFrameNames([], 'sylvie', 0.5)).toEqual([]);
  });
});

describe('sliceSourceByGrid', () => {
  it('按网格追加帧，命名 <source>_01 递增，默认锚点 (0.5, 1)', () => {
    const base = projectWithSource(64, 32);
    const result = sliceSourceByGrid(base, TEST_SOURCE.id, {
      columns: 2,
      rows: 1,
      margin: 0,
      spacing: 0,
    });

    expect(result.error).toBeUndefined();
    expect(result.added).toHaveLength(2);
    expect(result.added.map((frame) => frame.name)).toEqual(['sylvie_01', 'sylvie_02']);
    expect(result.added.map((frame) => ({ x: frame.x, y: frame.y, w: frame.w, h: frame.h }))).toEqual([
      { x: 0, y: 0, w: 32, h: 32 },
      { x: 32, y: 0, w: 32, h: 32 },
    ]);
    for (const frame of result.added) {
      expect(frame.sourceId).toBe(TEST_SOURCE.id);
      expect(frame.anchor).toEqual({ x: 0.5, y: 1 });
      expect(frame.id.length).toBeGreaterThan(0);
    }
    expect(result.added[0]?.id).not.toBe(result.added[1]?.id);
    expect(result.project.frames).toHaveLength(2);
    expect(result.project.frames).toEqual(result.added);
    // 原工程不可变
    expect(base.frames).toHaveLength(0);
    expect(result.project).not.toBe(base);
  });

  it('支持边距与间距，按行优先顺序输出矩形', () => {
    const base = projectWithSource(100, 100);
    const result = sliceSourceByGrid(base, TEST_SOURCE.id, {
      columns: 2,
      rows: 2,
      margin: 10,
      spacing: 4,
    });

    expect(result.error).toBeUndefined();
    expect(result.added).toHaveLength(4);
    expect(result.added.map((frame) => ({ x: frame.x, y: frame.y, w: frame.w, h: frame.h }))).toEqual([
      { x: 10, y: 10, w: 38, h: 38 },
      { x: 52, y: 10, w: 38, h: 38 },
      { x: 10, y: 52, w: 38, h: 38 },
      { x: 52, y: 52, w: 38, h: 38 },
    ]);
    expect(result.added.map((frame) => frame.name)).toEqual([
      'sylvie_01',
      'sylvie_02',
      'sylvie_03',
      'sylvie_04',
    ]);
  });

  it('与工程中已有帧名冲突时自动跳过', () => {
    const base = addFrame(projectWithSource(64, 32), makeFrame('pre', 'sylvie_01', { w: 32, h: 32 }));
    const result = sliceSourceByGrid(base, TEST_SOURCE.id, {
      columns: 2,
      rows: 1,
      margin: 0,
      spacing: 0,
    });

    expect(result.error).toBeUndefined();
    expect(result.added.map((frame) => frame.name)).toEqual(['sylvie_02', 'sylvie_03']);
    expect(result.project.frames).toHaveLength(3);
    expect(result.project.frames[0]?.id).toBe('pre');
  });

  it('原画名称含特殊字符时生成安全帧名', () => {
    const base = projectWithSource(64, 32, 'hero sheet!.png');
    const result = sliceSourceByGrid(base, TEST_SOURCE.id, {
      columns: 2,
      rows: 1,
      margin: 0,
      spacing: 0,
    });
    expect(result.added.map((frame) => frame.name)).toEqual(['hero_sheet_01', 'hero_sheet_02']);
  });

  it('保留工程中的其它数据（动画 / 候选等）', () => {
    const valid = createValidProject();
    const result = sliceSourceByGrid(valid, 'src_main', {
      columns: 4,
      rows: 4,
      margin: 0,
      spacing: 0,
    });
    expect(result.error).toBeUndefined();
    expect(result.added).toHaveLength(16);
    expect(result.project.frames).toHaveLength(18);
    expect(result.project.animations).toEqual(valid.animations);
    expect(result.project.candidates).toEqual(valid.candidates);
  });

  it('原画不存在时返回错误且工程不变', () => {
    const base = projectWithSource();
    const result = sliceSourceByGrid(base, 'missing_source', {
      columns: 2,
      rows: 1,
      margin: 0,
      spacing: 0,
    });
    expect(result.error).toBeTruthy();
    expect(result.added).toEqual([]);
    expect(result.project).toBe(base);
  });

  it('网格参数非法时返回错误且不添加任何帧', () => {
    const base = projectWithSource(64, 32);
    const cases = [
      { columns: 0, rows: 1, margin: 0, spacing: 0 },
      { columns: 2, rows: 0, margin: 0, spacing: 0 },
      { columns: 2, rows: 1, margin: -1, spacing: 0 },
      { columns: 2, rows: 1, margin: 0, spacing: -2 },
      { columns: 1.5, rows: 1, margin: 0, spacing: 0 },
    ];
    for (const params of cases) {
      const result = sliceSourceByGrid(base, TEST_SOURCE.id, params);
      expect(result.error).toBeTruthy();
      expect(result.added).toEqual([]);
      expect(result.project).toBe(base);
    }
  });

  it('边距过大导致无可用区域时返回错误且工程不变', () => {
    const base = projectWithSource(10, 10);
    const result = sliceSourceByGrid(base, TEST_SOURCE.id, {
      columns: 2,
      rows: 2,
      margin: 8,
      spacing: 0,
    });
    expect(result.error).toBeTruthy();
    expect(result.added).toEqual([]);
    expect(result.project).toBe(base);
  });
});

describe('addManualFrame', () => {
  it('有效矩形添加为帧并自动命名', () => {
    const base = projectWithSource(64, 32);
    const result = addManualFrame(base, TEST_SOURCE.id, { x: 4, y: 6, w: 20, h: 16 });

    expect(result.error).toBeUndefined();
    expect(result.frame).toBeDefined();
    expect(result.frame).toMatchObject({
      name: 'sylvie_01',
      sourceId: TEST_SOURCE.id,
      x: 4,
      y: 6,
      w: 20,
      h: 16,
      anchor: { x: 0.5, y: 1 },
    });
    expect(result.project.frames).toHaveLength(1);
    expect(result.project.frames[0]).toEqual(result.frame);
    expect(base.frames).toHaveLength(0);
  });

  it('超出左边 / 上边的矩形被裁剪到画布内', () => {
    const base = projectWithSource(64, 32);
    const result = addManualFrame(base, TEST_SOURCE.id, { x: -10, y: -5, w: 30, h: 20 });
    expect(result.error).toBeUndefined();
    expect(result.frame).toMatchObject({ x: 0, y: 0, w: 20, h: 15 });
  });

  it('超出右边 / 下边的矩形被裁剪到画布内', () => {
    const base = projectWithSource(64, 32);
    const result = addManualFrame(base, TEST_SOURCE.id, { x: 50, y: 20, w: 30, h: 30 });
    expect(result.error).toBeUndefined();
    expect(result.frame).toMatchObject({ x: 50, y: 20, w: 14, h: 12 });
  });

  it('四边均越界时裁剪为整张原画', () => {
    const base = projectWithSource(20, 20);
    const result = addManualFrame(base, TEST_SOURCE.id, { x: -10, y: -10, w: 50, h: 50 });
    expect(result.error).toBeUndefined();
    expect(result.frame).toMatchObject({ x: 0, y: 0, w: 20, h: 20 });
  });

  it('零尺寸矩形返回错误且工程不变', () => {
    const base = projectWithSource(64, 32);
    const zeroW = addManualFrame(base, TEST_SOURCE.id, { x: 0, y: 0, w: 0, h: 10 });
    expect(zeroW.error).toBeTruthy();
    expect(zeroW.frame).toBeUndefined();
    expect(zeroW.project).toBe(base);

    const zeroH = addManualFrame(base, TEST_SOURCE.id, { x: 0, y: 0, w: 10, h: 0 });
    expect(zeroH.error).toBeTruthy();
    expect(zeroH.project).toBe(base);
  });

  it('完全在画布外的矩形返回错误且工程不变', () => {
    const base = projectWithSource(64, 32);
    const result = addManualFrame(base, TEST_SOURCE.id, { x: 100, y: 100, w: 5, h: 5 });
    expect(result.error).toBeTruthy();
    expect(result.frame).toBeUndefined();
    expect(result.project).toBe(base);
  });

  it('原画不存在时返回错误且工程不变', () => {
    const base = projectWithSource();
    const result = addManualFrame(base, 'missing', { x: 0, y: 0, w: 10, h: 10 });
    expect(result.error).toBeTruthy();
    expect(result.project).toBe(base);
  });

  it('与已有帧名冲突时顺延编号', () => {
    const base = addFrame(projectWithSource(64, 32), makeFrame('pre', 'sylvie_01'));
    const result = addManualFrame(base, TEST_SOURCE.id, { x: 0, y: 0, w: 10, h: 10 });
    expect(result.error).toBeUndefined();
    expect(result.frame?.name).toBe('sylvie_02');
  });
});

describe('rectFromPoints', () => {
  it('任意方向拖拽都规范化为正宽高矩形', () => {
    expect(rectFromPoints({ x: 10, y: 20 }, { x: 4, y: 8 })).toEqual({ x: 4, y: 8, w: 6, h: 12 });
    expect(rectFromPoints({ x: 4, y: 8 }, { x: 10, y: 20 })).toEqual({ x: 4, y: 8, w: 6, h: 12 });
    expect(rectFromPoints({ x: 20, y: 5 }, { x: 5, y: 30 })).toEqual({ x: 5, y: 5, w: 15, h: 25 });
    expect(rectFromPoints({ x: 5, y: 30 }, { x: 20, y: 5 })).toEqual({ x: 5, y: 5, w: 15, h: 25 });
  });

  it('同一点得到零尺寸矩形；负坐标保持原值', () => {
    expect(rectFromPoints({ x: 3, y: 3 }, { x: 3, y: 3 })).toEqual({ x: 3, y: 3, w: 0, h: 0 });
    expect(rectFromPoints({ x: -5, y: 4 }, { x: -1, y: -2 })).toEqual({ x: -5, y: -2, w: 4, h: 6 });
  });
});

describe('moveItem', () => {
  it('向后 / 向前移动元素且不修改原数组', () => {
    const base = ['a', 'b', 'c', 'd'];
    expect(moveItem(base, 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveItem(base, 3, 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(moveItem(base, 1, 2)).toEqual(['a', 'c', 'b', 'd']);
    expect(base).toEqual(['a', 'b', 'c', 'd']);
  });

  it('同位置返回浅拷贝（新数组）', () => {
    const base = ['a', 'b'];
    const same = moveItem(base, 1, 1);
    expect(same).toEqual(base);
    expect(same).not.toBe(base);
  });

  it('越界或非整数下标返回 null', () => {
    const base = ['a', 'b', 'c'];
    expect(moveItem(base, -1, 0)).toBeNull();
    expect(moveItem(base, 3, 0)).toBeNull();
    expect(moveItem(base, 0, -1)).toBeNull();
    expect(moveItem(base, 0, 3)).toBeNull();
    expect(moveItem(base, 1.5, 0)).toBeNull();
    expect(moveItem(base, 0, Number.NaN)).toBeNull();
    expect(moveItem([], 0, 0)).toBeNull();
  });
});

describe('reorderFrameGroup', () => {
  it('只改变分组帧在原数组占位上的顺序，组外帧位置不变', () => {
    const base = projectWithFrames(['f1', 'f2', 'f3', 'f4']);
    expect(frameOrder(base)).toEqual(['f1', 'f2', 'f3', 'f4']);

    const movedDown = reorderFrameGroup(base, ['f1', 'f3', 'f4'], 0, 2);
    // 分组顺序 f1,f3,f4 → f3,f4,f1，回填到原位置 0,2,3
    expect(frameOrder(movedDown)).toEqual(['f3', 'f2', 'f4', 'f1']);
    expect(movedDown.frames[0]?.x).toBe(0);
    expect(movedDown.frames[1]?.id).toBe('f2');

    const movedUp = reorderFrameGroup(base, ['f1', 'f3', 'f4'], 2, 0);
    expect(frameOrder(movedUp)).toEqual(['f4', 'f2', 'f1', 'f3']);

    // 原工程不变
    expect(frameOrder(base)).toEqual(['f1', 'f2', 'f3', 'f4']);
  });

  it('两帧分组交换位置', () => {
    const base = projectWithFrames(['f1', 'f2', 'f3', 'f4']);
    const moved = reorderFrameGroup(base, ['f1', 'f3'], 0, 1);
    expect(frameOrder(moved)).toEqual(['f3', 'f2', 'f1', 'f4']);
  });

  it('分组中存在已不存在的帧 id 时自动过滤，重复 id 去重', () => {
    const base = projectWithFrames(['f1', 'f2', 'f3', 'f4']);
    const filtered = reorderFrameGroup(base, ['ghost', 'f1', 'f1', 'f3'], 0, 1);
    expect(frameOrder(filtered)).toEqual(['f3', 'f2', 'f1', 'f4']);

    const onlyGhost = reorderFrameGroup(base, ['ghost'], 0, 0);
    expect(onlyGhost).toBe(base);
  });

  it('无变化或下标非法时返回原工程引用', () => {
    const base = projectWithFrames(['f1', 'f2', 'f3']);
    expect(reorderFrameGroup(base, ['f1', 'f3'], 1, 1)).toBe(base);
    expect(reorderFrameGroup(base, ['f1', 'f3'], 0, 5)).toBe(base);
    expect(reorderFrameGroup(base, ['f1', 'f3'], -1, 0)).toBe(base);
    expect(reorderFrameGroup(base, [], 0, 1)).toBe(base);
  });

  it('与 reorderFrames 组合后动画引用保持不变', () => {
    const valid = createValidProject();
    const withThird = addFrame(valid, makeFrame('frame_idle_3', 'idle_3', { x: 128, y: 0 }));
    const groupIds = withThird.frames.map((frame) => frame.id);
    const moved = reorderFrameGroup(withThird, groupIds, 0, 2);

    expect(frameOrder(moved)).toEqual(['frame_idle_2', 'frame_idle_3', 'frame_idle_1']);
    expect(moved.animations).toBe(withThird.animations);
    expect(moved.animations[0]?.frameIds).toEqual(['frame_idle_1', 'frame_idle_2']);
  });
});

describe('moveAnimation', () => {
  it('调整动画顺序并保留原工程不可变', () => {
    const base = projectWithAnimations(['a', 'b', 'c']);
    const ids = base.animations.map((animation) => animation.id);
    expect(ids).toHaveLength(3);

    const down = moveAnimation(base, 0, 2);
    expect(down.animations.map((animation) => animation.name)).toEqual(['b', 'c', 'a']);
    expect(down.animations[2]).toBe(base.animations[0]);
    expect(base.animations.map((animation) => animation.name)).toEqual(['a', 'b', 'c']);

    const up = moveAnimation(base, 2, 0);
    expect(up.animations.map((animation) => animation.name)).toEqual(['c', 'a', 'b']);
  });

  it('相同位置、越界、非整数下标或空列表时返回原引用', () => {
    const base = projectWithAnimations(['a', 'b', 'c']);
    expect(moveAnimation(base, 1, 1)).toBe(base);
    expect(moveAnimation(base, -1, 0)).toBe(base);
    expect(moveAnimation(base, 0, 3)).toBe(base);
    expect(moveAnimation(base, 0.5, 1)).toBe(base);
    const empty = createEmptyProject('空', 0);
    expect(moveAnimation(empty, 0, 0)).toBe(empty);
  });
});

describe('resolveAnimationFrames', () => {
  it('按 frameIds 顺序返回帧对象引用，跳过缺失帧', () => {
    const base = projectWithFrames(['f1', 'f2', 'f3']);
    const animation = makeAnimation({ frameIds: ['f2', 'ghost', 'f1', 'f2'] });
    const resolved = resolveAnimationFrames(base, animation);

    expect(resolved.map((frame) => frame.id)).toEqual(['f2', 'f1', 'f2']);
    expect(resolved[0]).toBe(base.frames[1]);
    expect(resolved[1]).toBe(base.frames[0]);
    expect(resolved[2]).toBe(base.frames[1]);
  });

  it('空 frameIds 或全部缺失时返回空数组', () => {
    const base = projectWithFrames(['f1']);
    expect(resolveAnimationFrames(base, makeAnimation({ frameIds: [] }))).toEqual([]);
    expect(resolveAnimationFrames(base, makeAnimation({ frameIds: ['x', 'y'] }))).toEqual([]);
  });
});

describe('帧时长计算', () => {
  it('defaultFrameDurationMs 按 fps 换算并向下兜底', () => {
    expect(defaultFrameDurationMs(10)).toBe(100);
    expect(defaultFrameDurationMs(24)).toBe(42);
    expect(defaultFrameDurationMs(60)).toBe(17);
    expect(defaultFrameDurationMs(30)).toBe(33);
    expect(defaultFrameDurationMs(1000)).toBe(1);
    expect(defaultFrameDurationMs(0)).toBe(1000);
    expect(defaultFrameDurationMs(-10)).toBe(1000);
    expect(defaultFrameDurationMs(Number.NaN)).toBe(1000);
  });

  it('frameDurationAt 优先 frameDurations 覆盖，非法覆盖回退默认', () => {
    const base = makeAnimation({ fps: 10 });
    expect(frameDurationAt(base, 0)).toBe(100);
    expect(frameDurationAt(base, 2)).toBe(100);
    expect(frameDurationAt(base, 99)).toBe(100);

    const withOverride = makeAnimation({ fps: 10, frameDurations: [250] });
    expect(frameDurationAt(withOverride, 0)).toBe(250);
    expect(frameDurationAt(withOverride, 1)).toBe(100);

    const invalid = makeAnimation({ fps: 10, frameDurations: [0, -5, Number.NaN] });
    expect(frameDurationAt(invalid, 0)).toBe(100);
    expect(frameDurationAt(invalid, 1)).toBe(100);
    expect(frameDurationAt(invalid, 2)).toBe(100);
  });

  it('totalAnimationDurationMs 累计各帧实际时长', () => {
    const base = makeAnimation({ fps: 10, frameIds: ['f1', 'f2', 'f3'] });
    expect(totalAnimationDurationMs(base)).toBe(300);
    expect(
      totalAnimationDurationMs(makeAnimation({ fps: 10, frameIds: ['f1', 'f2', 'f3'], frameDurations: [250] })),
    ).toBe(450);
    expect(
      totalAnimationDurationMs(
        makeAnimation({ fps: 10, frameIds: ['f1', 'f2', 'f3'], frameDurations: [250, 50, 100] }),
      ),
    ).toBe(400);
    expect(totalAnimationDurationMs(makeAnimation({ frameIds: [] }))).toBe(0);
  });
});

describe('setFrameDurationOverride', () => {
  it('写入单帧覆盖，保留其余帧按 fps 计算，并保持原工程不可变', () => {
    const { project, animationId } = projectWithAnimationFps(10);
    const updated = setFrameDurationOverride(project, animationId, 0, 250);

    expect(updated).not.toBe(project);
    expect(updated.animations[0]?.frameDurations).toEqual([250, 100]);
    expect(totalAnimationDurationMs(updated.animations[0] as AnimationAsset)).toBe(350);
    // 原工程未修改
    expect(project.animations[0]?.frameDurations).toBeUndefined();
    expect(totalAnimationDurationMs(project.animations[0] as AnimationAsset)).toBe(200);
  });

  it('重复设置相同值时不产生新工程', () => {
    const { project, animationId } = projectWithAnimationFps(10);
    const once = setFrameDurationOverride(project, animationId, 0, 250);
    const twice = setFrameDurationOverride(once, animationId, 0, 250);
    expect(twice).toBe(once);
  });

  it('设置默认值时自动收敛并移除 frameDurations', () => {
    const { project, animationId } = projectWithAnimationFps(10);
    const withBoth = setFrameDurationOverride(
      setFrameDurationOverride(project, animationId, 0, 250),
      animationId,
      1,
      50,
    );
    expect(withBoth.animations[0]?.frameDurations).toEqual([250, 50]);

    const resetFirst = setFrameDurationOverride(withBoth, animationId, 0, null);
    expect(resetFirst.animations[0]?.frameDurations).toEqual([100, 50]);
    expect(frameDurationAt(resetFirst.animations[0] as AnimationAsset, 0)).toBe(100);

    const resetAll = setFrameDurationOverride(resetFirst, animationId, 1, null);
    expect(resetAll.animations[0]?.frameDurations).toBeUndefined();
    expect(totalAnimationDurationMs(resetAll.animations[0] as AnimationAsset)).toBe(200);
  });

  it('对没有覆盖的动画传 null 或默认值时不产生新工程', () => {
    const { project, animationId } = projectWithAnimationFps(10);
    expect(setFrameDurationOverride(project, animationId, 0, null)).toBe(project);
    expect(setFrameDurationOverride(project, animationId, 0, 100)).toBe(project);
  });

  it('传入相同覆盖值但已有覆盖数组时按需保留', () => {
    const { project, animationId } = projectWithAnimationFps(10);
    const withOverride = setFrameDurationOverride(project, animationId, 1, 40);
    expect(withOverride.animations[0]?.frameDurations).toEqual([100, 40]);
    const same = setFrameDurationOverride(withOverride, animationId, 0, 100);
    expect(same).toBe(withOverride);
  });

  it('非法参数（动画不存在 / 下标越界 / 非正数 / 非数字）返回原工程引用', () => {
    const { project, animationId } = projectWithAnimationFps(10);
    expect(setFrameDurationOverride(project, 'missing_animation', 0, 100)).toBe(project);
    expect(setFrameDurationOverride(project, animationId, -1, 100)).toBe(project);
    expect(setFrameDurationOverride(project, animationId, 2, 100)).toBe(project);
    expect(setFrameDurationOverride(project, animationId, 0.5, 100)).toBe(project);
    expect(setFrameDurationOverride(project, animationId, 0, 0)).toBe(project);
    expect(setFrameDurationOverride(project, animationId, 0, -20)).toBe(project);
    expect(setFrameDurationOverride(project, animationId, 0, Number.NaN)).toBe(project);
  });

  it('fps 变化后默认时长以新 fps 计算', () => {
    const { project, animationId } = projectWithAnimationFps(20);
    expect(frameDurationAt(project.animations[0] as AnimationAsset, 0)).toBe(50);
    const withOverride = setFrameDurationOverride(project, animationId, 0, 120);
    expect(withOverride.animations[0]?.frameDurations).toEqual([120, 50]);
  });
});

describe('applyAnimationTagPatch', () => {
  const tags: AtlasAnimationTags = {
    event: 'idle',
    mood: 'calm',
    minLevel: 'stranger',
    action: 'idle',
    emotion: 'neutral',
  };

  it('只更新传入字段，其余标签保持不变，且不修改原对象', () => {
    const result = applyAnimationTagPatch(tags, { event: 'success', minLevel: 'familiar' });
    expect(result).toEqual({
      event: 'success',
      mood: 'calm',
      minLevel: 'familiar',
      action: 'idle',
      emotion: 'neutral',
    });
    expect(result).not.toBe(tags);
    expect(tags.event).toBe('idle');
    expect(tags.minLevel).toBe('stranger');
  });

  it('action / emotion 传空字符串表示清除（显式携带 undefined 键）', () => {
    const clearedAction = applyAnimationTagPatch(tags, { action: '' });
    expect(clearedAction.action).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(clearedAction, 'action')).toBe(true);
    expect(clearedAction.emotion).toBe('neutral');

    const clearedEmotion = applyAnimationTagPatch(tags, { emotion: '' });
    expect(clearedEmotion.emotion).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(clearedEmotion, 'emotion')).toBe(true);
    expect(clearedEmotion.action).toBe('idle');

    const clearedBoth = applyAnimationTagPatch(tags, { action: '', emotion: '' });
    expect(clearedBoth).toEqual({
      event: 'idle',
      mood: 'calm',
      minLevel: 'stranger',
      action: undefined,
      emotion: undefined,
    });
  });

  it('action / emotion 传新值或 undefined（未提及）时正确保留 / 更新', () => {
    const updated = applyAnimationTagPatch(tags, { action: 'wave', emotion: 'happy' });
    expect(updated.action).toBe('wave');
    expect(updated.emotion).toBe('happy');

    const untouched = applyAnimationTagPatch(tags, { action: undefined, emotion: undefined });
    expect(untouched.action).toBe('idle');
    expect(untouched.emotion).toBe('neutral');
  });

  it('原标签没有 action / emotion 时补丁可新增或维持缺省', () => {
    const bare: AtlasAnimationTags = { event: 'idle', mood: 'calm', minLevel: 'stranger' };
    const added = applyAnimationTagPatch(bare, { action: 'nod', emotion: 'shy' });
    expect(added.action).toBe('nod');
    expect(added.emotion).toBe('shy');

    const empty = applyAnimationTagPatch(bare, {});
    expect(empty.action).toBeUndefined();
    expect(empty.emotion).toBeUndefined();
    expect(empty.event).toBe('idle');
  });

  it('与 updateAnimation 配合可真正清除旧的可选标签', () => {
    const { project, animationId } = projectWithAnimationFps(10);
    const withTags = updateAnimation(project, animationId, { tags: { ...tags } });
    expect(withTags.animations[0]?.tags.action).toBe('idle');

    const cleared = updateAnimation(withTags, animationId, {
      tags: applyAnimationTagPatch(withTags.animations[0]?.tags as AtlasAnimationTags, { action: '' }),
    });
    expect(cleared.animations[0]?.tags.action).toBeUndefined();
    expect(cleared.animations[0]?.tags.emotion).toBe('neutral');
    expect(cleared.animations[0]?.tags.event).toBe('idle');

    const clearedBoth = updateAnimation(cleared, animationId, {
      tags: applyAnimationTagPatch(cleared.animations[0]?.tags as AtlasAnimationTags, {
        action: '',
        emotion: '',
      }),
    });
    expect(clearedBoth.animations[0]?.tags.action).toBeUndefined();
    expect(clearedBoth.animations[0]?.tags.emotion).toBeUndefined();
  });
});

describe('clampFrameIndex', () => {
  it('循环模式按长度取模', () => {
    expect(clampFrameIndex(0, 3, true)).toBe(0);
    expect(clampFrameIndex(2, 3, true)).toBe(2);
    expect(clampFrameIndex(3, 3, true)).toBe(0);
    expect(clampFrameIndex(4, 3, true)).toBe(1);
    expect(clampFrameIndex(-1, 3, true)).toBe(2);
    expect(clampFrameIndex(-4, 3, true)).toBe(2);
    expect(clampFrameIndex(2.9, 3, true)).toBe(2);
    expect(clampFrameIndex(-0.5, 3, true)).toBe(2);
  });

  it('非循环模式钳制在 [0, length-1]', () => {
    expect(clampFrameIndex(0, 3, false)).toBe(0);
    expect(clampFrameIndex(1, 3, false)).toBe(1);
    expect(clampFrameIndex(5, 3, false)).toBe(2);
    expect(clampFrameIndex(-2, 3, false)).toBe(0);
    expect(clampFrameIndex(2.9, 3, false)).toBe(2);
  });

  it('非法下标或空长度返回 0', () => {
    expect(clampFrameIndex(Number.NaN, 3, true)).toBe(0);
    expect(clampFrameIndex(Number.NaN, 3, false)).toBe(0);
    expect(clampFrameIndex(2, 0, true)).toBe(0);
    expect(clampFrameIndex(2, 0, false)).toBe(0);
    expect(clampFrameIndex(2, -1, true)).toBe(0);
  });

  it('小数长度向下取整', () => {
    expect(clampFrameIndex(1, 2.7, true)).toBe(1);
    expect(clampFrameIndex(2, 2.7, true)).toBe(0);
    expect(clampFrameIndex(3, 2.7, false)).toBe(1);
  });
});
