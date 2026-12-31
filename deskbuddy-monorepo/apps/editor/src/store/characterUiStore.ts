import { create } from 'zustand';
import { DEFAULT_CHARACTER_VIEW, type CharacterViewState, type KeyformShape } from '../lib';

export type CharacterTool = 'select' | 'addVertex' | 'createWarp' | 'createRotation';

export type CharacterPreviewMode = 'manual' | 'idle' | 'motion';

export type CharacterSection =
  | 'model'
  | 'deformer'
  | 'parameter'
  | 'motion'
  | 'expression'
  | 'physics'
  | 'export';

export const CHARACTER_SECTIONS: readonly {
  id: CharacterSection;
  label: string;
  hint: string;
}[] = [
  { id: 'model', label: '模型', hint: '图层、ArtMesh 网格与模型属性' },
  { id: 'deformer', label: '变形器', hint: 'Warp / Rotation 变形器与父子层级' },
  { id: 'parameter', label: '参数', hint: '参数、绑定与关键形编辑' },
  { id: 'motion', label: '动作', hint: '动作元数据、轨道关键帧与时间轴预览' },
  { id: 'expression', label: '表情', hint: '表情预设与情绪映射' },
  { id: 'physics', label: '物理', hint: '弹簧-阻尼物理配置' },
  { id: 'export', label: '导出', hint: '模型校验、统计与 ZIP 导出/导入' },
];

/** 当前正在编辑的关键形目标（选中 ArtMesh/变形器 + 关键形下标） */
export interface ActiveKeyform {
  targetKind: 'mesh' | 'deformer';
  targetId: string;
  index: number;
}

/** 关键形形状剪贴板（复制/粘贴关键形形状） */
export interface KeyformClipboard {
  shape: KeyformShape;
  sourceLabel: string;
}

export interface CharacterUiState {
  section: CharacterSection;
  view: CharacterViewState;
  showWireframe: boolean;
  showDeformerGrid: boolean;
  tool: CharacterTool;
  selectedVertices: number[];
  activeKeyform: ActiveKeyform | null;
  /** 参数滑杆覆盖值（未出现的参数使用默认值） */
  parameterValues: Record<string, number>;
  /** 锁定的参数（锁定后滑杆与数值输入不可改动，防止误改） */
  lockedParameters: string[];
  /** 关键形形状剪贴板 */
  keyformClipboard: KeyformClipboard | null;
  previewMode: CharacterPreviewMode;
  activeMotionId: string | null;
  /** 播放/拖动时间轴当前时间 */
  motionTimeMs: number;
  /** 时间轴/动作是否正在播放 */
  motionPlaying: boolean;
  /** 动作是否循环播放（覆盖 motion.loop 便于预览） */
  loopPreview: boolean;
  simulateSpeaking: boolean;
  previewExpressionId: string | null;
  /** 新建 Warp 时的列/行数 */
  warpCols: number;
  warpRows: number;
  statusMessage: string | null;

  setSection: (section: CharacterSection) => void;
  setView: (patch: Partial<CharacterViewState>) => void;
  resetView: () => void;
  setShowWireframe: (value: boolean) => void;
  setShowDeformerGrid: (value: boolean) => void;
  setTool: (tool: CharacterTool) => void;
  setSelectedVertices: (indices: number[]) => void;
  toggleSelectedVertex: (index: number, additive: boolean) => void;
  setActiveKeyform: (keyform: ActiveKeyform | null) => void;
  /** 进入关键形编辑：选中关键形并把当前参数同步为该组合值，同时停止动作/表情预览 */
  activateKeyform: (keyform: ActiveKeyform, values: Record<string, number>) => void;
  setParameterValue: (id: string, value: number) => void;
  setParameterValues: (values: Record<string, number>) => void;
  resetParameterValue: (id: string) => void;
  resetAllParameters: () => void;
  /** 重置指定参数之外的覆盖值（保留锁定参数当前值） */
  resetParametersExcept: (keepIds: readonly string[]) => void;
  toggleParameterLock: (id: string) => void;
  removeParameterLock: (id: string) => void;
  setKeyformClipboard: (clipboard: KeyformClipboard | null) => void;
  setPreviewMode: (mode: CharacterPreviewMode) => void;
  setActiveMotionId: (id: string | null) => void;
  setMotionTimeMs: (timeMs: number) => void;
  setMotionPlaying: (playing: boolean) => void;
  setLoopPreview: (loop: boolean) => void;
  setSimulateSpeaking: (speaking: boolean) => void;
  setPreviewExpressionId: (id: string | null) => void;
  setWarpGridSize: (cols: number, rows: number) => void;
  setStatusMessage: (message: string | null) => void;
  resetForNewModel: () => void;
}

function initialUiState(): Pick<
  CharacterUiState,
  | 'view'
  | 'showWireframe'
  | 'showDeformerGrid'
  | 'tool'
  | 'selectedVertices'
  | 'activeKeyform'
  | 'parameterValues'
  | 'lockedParameters'
  | 'keyformClipboard'
  | 'previewMode'
  | 'activeMotionId'
  | 'motionTimeMs'
  | 'motionPlaying'
  | 'loopPreview'
  | 'simulateSpeaking'
  | 'previewExpressionId'
  | 'warpCols'
  | 'warpRows'
  | 'statusMessage'
> {
  return {
    view: { ...DEFAULT_CHARACTER_VIEW },
    showWireframe: true,
    showDeformerGrid: true,
    tool: 'select',
    selectedVertices: [],
    activeKeyform: null,
    parameterValues: {},
    lockedParameters: [],
    keyformClipboard: null,
    previewMode: 'manual',
    activeMotionId: null,
    motionTimeMs: 0,
    motionPlaying: false,
    loopPreview: false,
    simulateSpeaking: false,
    previewExpressionId: null,
    warpCols: 2,
    warpRows: 2,
    statusMessage: null,
  };
}

export const useCharacterUiStore = create<CharacterUiState>()((set) => ({
  section: 'model',
  ...initialUiState(),

  setSection: (section) => {
    set({ section });
  },

  setView: (patch) => {
    set((state) => ({ view: { ...state.view, ...patch } }));
  },

  resetView: () => {
    set({ view: { ...DEFAULT_CHARACTER_VIEW } });
  },

  setShowWireframe: (showWireframe) => {
    set({ showWireframe });
  },

  setShowDeformerGrid: (showDeformerGrid) => {
    set({ showDeformerGrid });
  },

  setTool: (tool) => {
    set({ tool, selectedVertices: [] });
  },

  setSelectedVertices: (selectedVertices) => {
    set({ selectedVertices });
  },

  toggleSelectedVertex: (index, additive) => {
    set((state) => {
      if (!additive) return { selectedVertices: [index] };
      const next = state.selectedVertices.includes(index)
        ? state.selectedVertices.filter((item) => item !== index)
        : [...state.selectedVertices, index];
      return { selectedVertices: next };
    });
  },

  setActiveKeyform: (activeKeyform) => {
    set({ activeKeyform });
  },

  activateKeyform: (activeKeyform, values) => {
    set((state) => ({
      activeKeyform,
      parameterValues: { ...state.parameterValues, ...values },
      previewMode: 'manual',
      motionPlaying: false,
      previewExpressionId: null,
      simulateSpeaking: false,
    }));
  },

  setParameterValue: (id, value) => {
    set((state) => ({ parameterValues: { ...state.parameterValues, [id]: value } }));
  },

  setParameterValues: (values) => {
    set((state) => ({ parameterValues: { ...state.parameterValues, ...values } }));
  },

  resetParameterValue: (id) => {
    set((state) => {
      if (!(id in state.parameterValues)) return state;
      const parameterValues = { ...state.parameterValues };
      delete parameterValues[id];
      return { parameterValues };
    });
  },

  resetAllParameters: () => {
    set({ parameterValues: {} });
  },

  resetParametersExcept: (keepIds) => {
    set((state) => {
      const keep = new Set(keepIds);
      const parameterValues: Record<string, number> = {};
      for (const [id, value] of Object.entries(state.parameterValues)) {
        if (keep.has(id)) parameterValues[id] = value;
      }
      return { parameterValues };
    });
  },

  toggleParameterLock: (id) => {
    set((state) => ({
      lockedParameters: state.lockedParameters.includes(id)
        ? state.lockedParameters.filter((item) => item !== id)
        : [...state.lockedParameters, id],
    }));
  },

  removeParameterLock: (id) => {
    set((state) => ({
      lockedParameters: state.lockedParameters.filter((item) => item !== id),
    }));
  },

  setKeyformClipboard: (keyformClipboard) => {
    set({ keyformClipboard });
  },

  setPreviewMode: (previewMode) => {
    set({ previewMode });
  },

  setActiveMotionId: (activeMotionId) => {
    set({ activeMotionId, motionTimeMs: 0, motionPlaying: false, previewMode: activeMotionId ? 'motion' : 'manual' });
  },

  setMotionTimeMs: (timeMs) => {
    set({ motionTimeMs: Math.max(0, Number.isFinite(timeMs) ? timeMs : 0) });
  },

  setMotionPlaying: (motionPlaying) => {
    set({ motionPlaying });
  },

  setLoopPreview: (loopPreview) => {
    set({ loopPreview });
  },

  setSimulateSpeaking: (simulateSpeaking) => {
    set({ simulateSpeaking });
  },

  setPreviewExpressionId: (previewExpressionId) => {
    set({ previewExpressionId });
  },

  setWarpGridSize: (cols, rows) => {
    set({
      warpCols: Math.min(8, Math.max(2, Math.round(cols))),
      warpRows: Math.min(8, Math.max(2, Math.round(rows))),
    });
  },

  setStatusMessage: (statusMessage) => {
    set({ statusMessage });
  },

  resetForNewModel: () => {
    set({ ...initialUiState() });
  },
}));
