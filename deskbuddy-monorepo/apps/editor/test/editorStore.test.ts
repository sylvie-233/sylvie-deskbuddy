import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditorProject, ValidationIssue } from '../src/lib';
import {
  addSource,
  createEmptyProject,
  simulatePerformance,
  validateProject,
} from '../src/lib';
import {
  DEFAULT_PROJECT_NAME,
  NEW_PROJECT_NAME,
  NO_SELECTION,
  ZOOM_MAX,
  ZOOM_MIN,
  createInitialEditorData,
  createInitialPreview,
  editorSelectors,
  useEditorStore,
} from '../src/store/editorStore';
import { createValidProject, TEST_SOURCE } from './helpers';

const getState = () => useEditorStore.getState();

beforeEach(() => {
  useEditorStore.setState(createInitialEditorData());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('初始状态（确定性 / hydration 安全）', () => {
  it('初始工程名固定且 updatedAt 为 0', () => {
    const state = getState();
    expect(state.project.name).toBe(DEFAULT_PROJECT_NAME);
    expect(state.project.updatedAt).toBe(0);
    expect(state.project).toEqual(createEmptyProject(DEFAULT_PROJECT_NAME, 0));
  });

  it('初始 selection / activeTab / simulation / preview / validation 符合约定', () => {
    const state = getState();
    expect(state.selection).toEqual({ kind: null, id: null });
    expect(state.activeTab).toBe('sprite');
    expect(state.simulation).toBeNull();
    expect(state.validationOpen).toBe(false);
    expect(state.preview).toEqual({
      zoom: 100,
      playing: false,
      frameIndex: 0,
      onionSkin: false,
      transparentBg: true,
      baselineFrameId: null,
      sourceId: null,
    });
    expect(state.validationIssues).toEqual(validateProject(state.project));
  });

  it('两次构造的初始数据完全相等，且 preview 每次返回新对象', () => {
    expect(createInitialEditorData()).toEqual(createInitialEditorData());
    const a = createInitialPreview();
    const b = createInitialPreview();
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
  });
});

describe('updateProject', () => {
  it('不可变更新并写入真实 updatedAt 与即时校验结果', () => {
    const base = createValidProject();
    getState().setProject(base);
    const originalFrames = base.frames;
    const originalAnchor = base.frames[0]?.anchor;

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(123456789);
    getState().updateProject((current) => ({
      ...current,
      frames: current.frames.map((frame, index) =>
        index === 0 ? { ...frame, anchor: { x: 0.25, y: 0.75 } } : frame,
      ),
    }));
    nowSpy.mockRestore();

    const next = getState().project;
    expect(next).not.toBe(base);
    expect(next.updatedAt).toBe(123456789);
    expect(next.frames).not.toBe(originalFrames);
    expect(next.frames[0]?.anchor).toEqual({ x: 0.25, y: 0.75 });
    // 原工程数据未被修改
    expect(base.updatedAt).toBe(1720000000000);
    expect(base.frames).toBe(originalFrames);
    expect(base.frames[0]?.anchor).toEqual(originalAnchor);
    // 未修改的帧保持引用共享
    expect(next.frames[1]).toBe(base.frames[1]);
    expect(getState().validationIssues).toEqual(validateProject(next));
  });

  it('修改为非法 fps 后 validationIssues 即时出现对应错误，修复后消失', () => {
    getState().setProject(createValidProject());
    getState().updateProject((current) => ({
      ...current,
      animations: current.animations.map((animation) => ({ ...animation, fps: 0 })),
    }));
    let issues = getState().validationIssues;
    expect(issues.some((issue) => issue.code === 'ANIMATION_FPS_INVALID')).toBe(true);
    expect(issues.some((issue) => issue.path === 'animations[0].fps')).toBe(true);
    expect(issues).toEqual(validateProject(getState().project));

    getState().updateProject((current) => ({
      ...current,
      animations: current.animations.map((animation) => ({ ...animation, fps: 12 })),
    }));
    issues = getState().validationIssues;
    expect(issues.some((issue) => issue.code === 'ANIMATION_FPS_INVALID')).toBe(false);
    expect(issues).toEqual(validateProject(getState().project));
  });

  it('updater 返回同一引用时不触发更新、不改 updatedAt', () => {
    const base = createValidProject();
    getState().setProject(base);
    const beforeIssues = getState().validationIssues;
    const nowSpy = vi.spyOn(Date, 'now');
    getState().updateProject((current) => current);
    expect(nowSpy).not.toHaveBeenCalled();
    expect(getState().project).toBe(base);
    expect(getState().project.updatedAt).toBe(base.updatedAt);
    expect(getState().validationIssues).toBe(beforeIssues);
  });
});

describe('setProject', () => {
  it('导入工程后重置选择、校验抽屉、模拟与预览，并保留当前页签', () => {
    const valid = createValidProject();
    getState().setActiveTab('export');
    getState().select({ kind: 'source', id: 'src_main' });
    getState().setPreview({ zoom: 240, onionSkin: true, playing: true, frameIndex: 2 });
    getState().setValidationOpen(true);
    getState().setSimulation(
      simulatePerformance(valid, { event: 'success', mood: 'neutral', level: 'stranger', seed: 7 }),
    );

    getState().setProject(valid);

    const state = getState();
    expect(state.project).toBe(valid);
    expect(state.selection).toEqual({ kind: null, id: null });
    expect(state.validationIssues).toEqual(validateProject(valid));
    expect(state.validationOpen).toBe(false);
    expect(state.simulation).toBeNull();
    expect(state.preview).toEqual(createInitialPreview());
    expect(state.activeTab).toBe('export');
  });
});

describe('newProject', () => {
  it('无名称时使用「未命名工程」并重置页签 / 选择 / 预览，写入真实时间戳', () => {
    getState().setActiveTab('mapping');
    getState().select({ kind: 'source', id: 'src_main' });
    getState().setPreview({ zoom: 150, onionSkin: true });
    getState().setValidationOpen(true);

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(987654321);
    getState().newProject();
    nowSpy.mockRestore();

    const state = getState();
    expect(state.project.name).toBe(NEW_PROJECT_NAME);
    expect(state.project.updatedAt).toBe(987654321);
    expect(state.project).toEqual(createEmptyProject(NEW_PROJECT_NAME, 987654321));
    expect(state.activeTab).toBe('sprite');
    expect(state.selection).toEqual({ kind: null, id: null });
    expect(state.preview).toEqual(createInitialPreview());
    expect(state.validationOpen).toBe(false);
    expect(state.simulation).toBeNull();
    expect(state.validationIssues).toEqual(validateProject(state.project));
  });

  it('使用去除首尾空白后的名称，空白名称回退默认值', () => {
    getState().newProject('  新工程  ');
    expect(getState().project.name).toBe('新工程');
    expect(getState().project.updatedAt).toBeGreaterThan(0);

    getState().newProject('   ');
    expect(getState().project.name).toBe(NEW_PROJECT_NAME);
  });
});

describe('select', () => {
  it('选择原画：设置 selection 与 preview.sourceId，重置播放进度与基准帧', () => {
    getState().setProject(createValidProject());
    getState().setPreview({ zoom: 175, onionSkin: true, frameIndex: 3, baselineFrameId: 'frame_idle_2', playing: true });

    getState().select({ kind: 'source', id: 'src_main' });

    const state = getState();
    expect(state.selection).toEqual({ kind: 'source', id: 'src_main' });
    expect(state.preview.sourceId).toBe('src_main');
    expect(state.preview.frameIndex).toBe(0);
    expect(state.preview.baselineFrameId).toBeNull();
    expect(state.preview.playing).toBe(false);
    expect(state.preview.zoom).toBe(175);
    expect(state.preview.onionSkin).toBe(true);
  });

  it('选择帧：preview.sourceId 跟随帧所在原画', () => {
    getState().setProject(createValidProject());
    getState().select({ kind: 'frame', id: 'frame_idle_2' });
    expect(getState().selection).toEqual({ kind: 'frame', id: 'frame_idle_2' });
    expect(getState().preview).toMatchObject({
      sourceId: 'src_main',
      frameIndex: 0,
      baselineFrameId: null,
      playing: false,
    });
  });

  it('选择不存在的帧时仍记录 selection，不清空 sourceId', () => {
    getState().setProject(createValidProject());
    getState().select({ kind: 'source', id: 'src_main' });
    getState().select({ kind: 'frame', id: 'missing-frame' });
    expect(getState().selection).toEqual({ kind: 'frame', id: 'missing-frame' });
    expect(getState().preview.sourceId).toBe('src_main');
  });

  it('选择动画：自动进入播放状态，重置帧索引与基准帧', () => {
    const project = createValidProject();
    const animationId = project.animations[0]?.id ?? '';
    getState().setProject(project);
    getState().setPreview({ frameIndex: 5, baselineFrameId: 'frame_idle_1', onionSkin: true });

    getState().select({ kind: 'animation', id: animationId });

    expect(getState().selection).toEqual({ kind: 'animation', id: animationId });
    expect(getState().preview).toMatchObject({
      playing: true,
      frameIndex: 0,
      baselineFrameId: null,
      onionSkin: true,
    });
  });

  it('动画 id 为 null 时不播放', () => {
    getState().select({ kind: 'animation', id: null });
    expect(getState().selection).toEqual({ kind: 'animation', id: null });
    expect(getState().preview.playing).toBe(false);
  });

  it('选择候选 / 台词模板：不播放，仍重置进度与基准帧', () => {
    getState().setProject(createValidProject());
    getState().setPreview({ frameIndex: 4, baselineFrameId: 'frame_idle_1', playing: true });

    getState().select({ kind: 'candidate', id: 'cand_success' });
    expect(getState().selection).toEqual({ kind: 'candidate', id: 'cand_success' });
    expect(getState().preview).toMatchObject({ playing: false, frameIndex: 0, baselineFrameId: null });

    getState().setPreview({ frameIndex: 2, baselineFrameId: 'frame_idle_2', playing: true });
    getState().select({ kind: 'template', id: 'line_success' });
    expect(getState().selection).toEqual({ kind: 'template', id: 'line_success' });
    expect(getState().preview).toMatchObject({ playing: false, frameIndex: 0, baselineFrameId: null });
  });

  it('取消选择：保留缩放等显示偏好但重置进度 / 播放 / 基准帧', () => {
    getState().setProject(createValidProject());
    getState().select({ kind: 'animation', id: 'anything' });
    getState().setPreview({ zoom: 220, transparentBg: false, frameIndex: 3, baselineFrameId: 'frame_idle_1', onionSkin: true });

    getState().select(NO_SELECTION);

    expect(getState().selection).toEqual(NO_SELECTION);
    expect(getState().preview).toMatchObject({
      zoom: 220,
      transparentBg: false,
      onionSkin: true,
      playing: false,
      frameIndex: 0,
      baselineFrameId: null,
    });
  });
});

describe('setPreview', () => {
  it('合并补丁并保留未提及字段', () => {
    getState().setPreview({ onionSkin: true });
    getState().setPreview({ baselineFrameId: 'frame_idle_1' });
    expect(getState().preview).toEqual({
      ...createInitialPreview(),
      onionSkin: true,
      baselineFrameId: 'frame_idle_1',
    });
  });

  it('zoom 限制在 25~400；非法值保留原值', () => {
    getState().setPreview({ zoom: 10 });
    expect(getState().preview.zoom).toBe(ZOOM_MIN);
    getState().setPreview({ zoom: 999 });
    expect(getState().preview.zoom).toBe(ZOOM_MAX);
    getState().setPreview({ zoom: 133 });
    expect(getState().preview.zoom).toBe(133);
    getState().setPreview({ zoom: Number.NaN });
    expect(getState().preview.zoom).toBe(133);
    getState().setPreview({ zoom: Number.POSITIVE_INFINITY });
    expect(getState().preview.zoom).toBe(133);
    getState().setPreview({ zoom: 400 });
    expect(getState().preview.zoom).toBe(400);
    getState().setPreview({ zoom: 25 });
    expect(getState().preview.zoom).toBe(25);
  });

  it('frameIndex 取整并不小于 0；非法值归零', () => {
    getState().setPreview({ frameIndex: 3.9 });
    expect(getState().preview.frameIndex).toBe(3);
    getState().setPreview({ frameIndex: -2 });
    expect(getState().preview.frameIndex).toBe(0);
    getState().setPreview({ frameIndex: 2.2 });
    expect(getState().preview.frameIndex).toBe(2);
    getState().setPreview({ frameIndex: Number.NaN });
    expect(getState().preview.frameIndex).toBe(0);
    getState().setPreview({ frameIndex: 4 });
    getState().setPreview({ frameIndex: Number.POSITIVE_INFINITY });
    expect(getState().preview.frameIndex).toBe(0);
  });

  it('可切换透明棋盘格、洋葱皮、基准帧与播放状态', () => {
    getState().setPreview({
      transparentBg: false,
      onionSkin: true,
      playing: true,
      baselineFrameId: 'frame_idle_1',
      sourceId: 'src_main',
    });
    expect(getState().preview).toMatchObject({
      transparentBg: false,
      onionSkin: true,
      playing: true,
      baselineFrameId: 'frame_idle_1',
      sourceId: 'src_main',
      zoom: 100,
    });
  });
});

describe('校验 / 模拟 / 页签 / 选择器', () => {
  it('runValidation 按当前工程重新计算校验结果，不改变抽屉开关', () => {
    getState().setProject(createValidProject());
    getState().updateProject((current) => ({ ...current, name: '   ' }));
    getState().setIssues([]);
    getState().setValidationOpen(true);

    getState().runValidation();

    const state = getState();
    expect(state.validationIssues).toEqual(validateProject(state.project));
    expect(state.validationIssues.some((issue) => issue.code === 'PROJECT_NAME_EMPTY')).toBe(true);
    expect(state.validationOpen).toBe(true);
  });

  it('setIssues 直接替换问题列表', () => {
    const issues: ValidationIssue[] = [{ severity: 'warn', code: 'X', message: '提醒', path: 'name' }];
    getState().setIssues(issues);
    expect(getState().validationIssues).toBe(issues);
  });

  it('setSimulation 设置与清空模拟结果', () => {
    const valid = createValidProject();
    const result = simulatePerformance(valid, { event: 'success', mood: 'neutral', level: 'stranger', seed: 1 });
    getState().setSimulation(result);
    expect(getState().simulation).toBe(result);
    getState().setSimulation(null);
    expect(getState().simulation).toBeNull();
  });

  it('setActiveTab 与 setValidationOpen 更新对应字段', () => {
    getState().setActiveTab('performance');
    expect(getState().activeTab).toBe('performance');
    getState().setActiveTab('mapping');
    expect(getState().activeTab).toBe('mapping');
    getState().setActiveTab('export');
    expect(getState().activeTab).toBe('export');
    getState().setActiveTab('sprite');
    expect(getState().activeTab).toBe('sprite');

    getState().setValidationOpen(true);
    expect(getState().validationOpen).toBe(true);
    getState().setValidationOpen(false);
    expect(getState().validationOpen).toBe(false);
  });

  it('editorSelectors 与状态同步', () => {
    const project: EditorProject = createValidProject();
    getState().setProject(project);
    getState().select({ kind: 'source', id: TEST_SOURCE.id });
    getState().setActiveTab('sprite');
    const state = getState();
    expect(editorSelectors.project(state)).toBe(project);
    expect(editorSelectors.selection(state)).toEqual({ kind: 'source', id: TEST_SOURCE.id });
    expect(editorSelectors.activeTab(state)).toBe('sprite');
    expect(editorSelectors.validationIssues(state)).toEqual(state.validationIssues);
    expect(editorSelectors.validationOpen(state)).toBe(false);
    expect(editorSelectors.simulation(state)).toBeNull();
    expect(editorSelectors.preview(state)).toEqual(state.preview);
  });

  it('addSource 后的工程与校验立即反映在 store 中', () => {
    const withSource = addSource(getState().project, { ...TEST_SOURCE });
    getState().updateProject(() => withSource);
    expect(getState().project.sources).toHaveLength(1);
    expect(getState().project.sources[0]?.id).toBe(TEST_SOURCE.id);
    expect(getState().validationIssues).toEqual(validateProject(getState().project));
    expect(addSource(createEmptyProject('x', 0), { ...TEST_SOURCE }).sources).toHaveLength(1);
  });
});
