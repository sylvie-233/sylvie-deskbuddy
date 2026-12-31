import { create } from 'zustand';
import type { EditorProject, SimulationResult, ValidationIssue } from '../lib';
import { createEmptyProject, validateProject } from '../lib';

export type SelectionKind =
  | 'source'
  | 'frame'
  | 'animation'
  | 'candidate'
  | 'template'
  | 'mesh'
  | 'deformer'
  | 'parameter'
  | 'motion'
  | 'expression'
  | 'physics';

/** 角色模型相关选择（不重置精灵表预览状态） */
export const CHARACTER_SELECTION_KINDS: readonly SelectionKind[] = [
  'mesh',
  'deformer',
  'parameter',
  'motion',
  'expression',
  'physics',
];

export function isCharacterSelectionKind(kind: SelectionKind | null): boolean {
  return kind !== null && CHARACTER_SELECTION_KINDS.includes(kind);
}

export interface Selection {
  kind: SelectionKind | null;
  id: string | null;
}

export type ActiveTab = 'sprite' | 'character' | 'performance' | 'mapping' | 'export';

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

export const HISTORY_LIMIT = 60;

export interface EditorHistory {
  past: EditorProject[];
  future: EditorProject[];
  /** 事务开始时的工程快照；非空表示进行中的拖拽事务 */
  transaction: EditorProject | null;
  /** 当前事务是否已写入 past */
  transactionPushed: boolean;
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
  history: EditorHistory;
}

export interface UpdateProjectOptions {
  /** 是否把本次修改前的工程压入撤销栈（离散编辑传 true；拖拽用 begin/endHistoryTransaction） */
  history?: boolean;
}

export interface EditorState extends EditorData {
  setProject: (project: EditorProject) => void;
  updateProject: (
    updater: (project: EditorProject) => EditorProject,
    options?: UpdateProjectOptions,
  ) => void;
  beginHistoryTransaction: () => void;
  endHistoryTransaction: () => void;
  undo: () => void;
  redo: () => void;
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
export function createEmptyHistory(): EditorHistory {
  return { past: [], future: [], transaction: null, transactionPushed: false };
}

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
    history: createEmptyHistory(),
  };
}

function pushPast(past: EditorProject[], snapshot: EditorProject): EditorProject[] {
  const next = past.length >= HISTORY_LIMIT ? past.slice(past.length - HISTORY_LIMIT + 1) : past.slice();
  next.push(snapshot);
  return next;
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
      history: createEmptyHistory(),
    });
  },

  updateProject: (updater, options) => {
    set((state) => {
      const next = updater(state.project);
      if (next === state.project) return state;
      const project: EditorProject = { ...next, updatedAt: Date.now() };
      let history = state.history;
      if (state.history.transaction) {
        if (!state.history.transactionPushed) {
          history = {
            past: pushPast(state.history.past, state.history.transaction),
            future: [],
            transaction: state.history.transaction,
            transactionPushed: true,
          };
        }
      } else if (options?.history === true) {
        history = {
          past: pushPast(state.history.past, state.project),
          future: [],
          transaction: null,
          transactionPushed: false,
        };
      }
      return { project, validationIssues: validateProject(project), history };
    });
  },

  beginHistoryTransaction: () => {
    set((state) => {
      if (state.history.transaction) return state;
      return {
        history: {
          ...state.history,
          transaction: state.project,
          transactionPushed: false,
        },
      };
    });
  },

  endHistoryTransaction: () => {
    set((state) => {
      if (!state.history.transaction) return state;
      return {
        history: {
          past: state.history.past,
          future: state.history.future,
          transaction: null,
          transactionPushed: false,
        },
      };
    });
  },

  undo: () => {
    set((state) => {
      const previous = state.history.past[state.history.past.length - 1];
      if (!previous) return state;
      const past = state.history.past.slice(0, -1);
      const future = [state.project, ...state.history.future].slice(0, HISTORY_LIMIT);
      return {
        project: previous,
        validationIssues: validateProject(previous),
        simulation: null,
        history: { past, future, transaction: null, transactionPushed: false },
      };
    });
  },

  redo: () => {
    set((state) => {
      const next = state.history.future[0];
      if (!next) return state;
      const future = state.history.future.slice(1);
      const past = pushPast(state.history.past, state.project);
      return {
        project: next,
        validationIssues: validateProject(next),
        simulation: null,
        history: { past, future, transaction: null, transactionPushed: false },
      };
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
      history: createEmptyHistory(),
    });
  },

  select: (selection) => {
    set((state) => {
      if (isCharacterSelectionKind(selection.kind)) {
        return { selection: { kind: selection.kind, id: selection.id } };
      }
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
