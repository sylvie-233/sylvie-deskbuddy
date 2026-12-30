import { create } from 'zustand';
import type { EditorProject, SimulationResult, ValidationIssue } from '../lib';
import { createEmptyProject, validateProject } from '../lib';

export type SelectionKind = 'source' | 'frame' | 'animation' | 'candidate' | 'template';

export interface Selection {
  kind: SelectionKind | null;
  id: string | null;
}

export type ActiveTab = 'sprite' | 'performance' | 'mapping' | 'export';

export interface PreviewState {
  /** 缩放百分比 25~400 */
  zoom: number;
  playing: boolean;
  frameIndex: number;
  onionSkin: boolean;
  transparentBg: boolean;
  baselineFrameId: string | null;
  sourceId: string | null;
}

/** 编辑器状态中可序列化/可重置的数据部分（不含 actions） */
export interface EditorData {
  project: EditorProject;
  selection: Selection;
  activeTab: ActiveTab;
  validationIssues: ValidationIssue[];
  validationOpen: boolean;
  simulation: SimulationResult | null;
  preview: PreviewState;
}

export interface EditorState extends EditorData {
  setProject: (project: EditorProject) => void;
  updateProject: (updater: (project: EditorProject) => EditorProject) => void;
  newProject: (name?: string) => void;
  select: (selection: Selection) => void;
  setActiveTab: (tab: ActiveTab) => void;
  setIssues: (issues: ValidationIssue[]) => void;
  runValidation: () => void;
  setSimulation: (simulation: SimulationResult | null) => void;
  setPreview: (patch: Partial<PreviewState>) => void;
  setValidationOpen: (open: boolean) => void;
}

export const DEFAULT_PROJECT_NAME = 'Sylvie 演出工程';
export const NEW_PROJECT_NAME = '未命名工程';
export const ZOOM_MIN = 25;
export const ZOOM_MAX = 400;

export const NO_SELECTION: Selection = { kind: null, id: null };

export function createInitialPreview(): PreviewState {
  return {
    zoom: 100,
    playing: false,
    frameIndex: 0,
    onionSkin: false,
    transparentBg: true,
    baselineFrameId: null,
    sourceId: null,
  };
}

/**
 * 初始工程数据：updatedAt 固定为 0，保证 SSR 与客户端首次渲染完全一致（无 hydration mismatch）。
 * 任何修改动作都会通过 updateProject / newProject 写入真实时间戳。
 */
export function createInitialEditorData(): EditorData {
  const project = createEmptyProject(DEFAULT_PROJECT_NAME, 0);
  return {
    project,
    selection: NO_SELECTION,
    activeTab: 'sprite',
    validationIssues: validateProject(project),
    validationOpen: false,
    simulation: null,
    preview: createInitialPreview(),
  };
}

function clampZoom(zoom: number, fallback: number): number {
  if (!Number.isFinite(zoom)) return fallback;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

export const useEditorStore = create<EditorState>()((set) => ({
  ...createInitialEditorData(),

  setProject: (project) => {
    set({
      project,
      selection: NO_SELECTION,
      validationIssues: validateProject(project),
      validationOpen: false,
      simulation: null,
      preview: createInitialPreview(),
    });
  },

  updateProject: (updater) => {
    set((state) => {
      const next = updater(state.project);
      if (next === state.project) return state;
      const project: EditorProject = { ...next, updatedAt: Date.now() };
      return { project, validationIssues: validateProject(project) };
    });
  },

  newProject: (name) => {
    const project = createEmptyProject(name?.trim() || NEW_PROJECT_NAME, Date.now());
    set({
      project,
      selection: NO_SELECTION,
      activeTab: 'sprite',
      validationIssues: validateProject(project),
      validationOpen: false,
      simulation: null,
      preview: createInitialPreview(),
    });
  },

  select: (selection) => {
    set((state) => {
      const id = selection.id;
      const preview: PreviewState = {
        ...state.preview,
        frameIndex: 0,
        baselineFrameId: null,
        playing: false,
      };
      if (selection.kind === 'source') {
        preview.sourceId = id;
      } else if (selection.kind === 'frame') {
        const frame = state.project.frames.find((item) => item.id === id);
        if (frame) preview.sourceId = frame.sourceId;
      } else if (selection.kind === 'animation') {
        preview.playing = id !== null;
      }
      return { selection: { kind: selection.kind, id }, preview };
    });
  },

  setActiveTab: (activeTab) => {
    set({ activeTab });
  },

  setIssues: (validationIssues) => {
    set({ validationIssues });
  },

  runValidation: () => {
    set((state) => ({ validationIssues: validateProject(state.project) }));
  },

  setSimulation: (simulation) => {
    set({ simulation });
  },

  setPreview: (patch) => {
    set((state) => {
      const preview: PreviewState = { ...state.preview, ...patch };
      if (patch.zoom !== undefined) preview.zoom = clampZoom(patch.zoom, state.preview.zoom);
      if (patch.frameIndex !== undefined) {
        preview.frameIndex = Number.isFinite(patch.frameIndex)
          ? Math.max(0, Math.floor(patch.frameIndex))
          : 0;
      }
      return { preview };
    });
  },

  setValidationOpen: (validationOpen) => {
    set({ validationOpen });
  },
}));

/** 选择器 hook 帮助函数：与 useEditorStore(selector) 等价，统一组件内取数写法 */
export function useEditorSelector<T>(selector: (state: EditorState) => T): T {
  return useEditorStore(selector);
}

export const selectProject = (state: EditorState): EditorProject => state.project;
export const selectSelection = (state: EditorState): Selection => state.selection;
export const selectActiveTab = (state: EditorState): ActiveTab => state.activeTab;
export const selectValidationIssues = (state: EditorState): ValidationIssue[] => state.validationIssues;
export const selectValidationOpen = (state: EditorState): boolean => state.validationOpen;
export const selectSimulation = (state: EditorState): SimulationResult | null => state.simulation;
export const selectPreview = (state: EditorState): PreviewState => state.preview;

export const editorSelectors = {
  project: selectProject,
  selection: selectSelection,
  activeTab: selectActiveTab,
  validationIssues: selectValidationIssues,
  validationOpen: selectValidationOpen,
  simulation: selectSimulation,
  preview: selectPreview,
};
