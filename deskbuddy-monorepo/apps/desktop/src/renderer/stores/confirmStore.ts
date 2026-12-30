import { create } from 'zustand';
import type { ConfirmDecision, ConfirmRequest } from '@deskbuddy/types';
import { messageFromError } from '../lib/errors';

export interface ConfirmState {
  /** 全部待处理确认请求，按 id 索引 */
  pending: Record<string, ConfirmRequest>;
  /** 待处理请求的展示顺序队列 */
  queue: string[];
  /** 当前确认请求是否正在提交 */
  busy: boolean;
  /** 最近一次确认失败的友好提示（不抛异常） */
  error: string | null;
  /** 入队一个确认请求（同一 id 去重） */
  show: (request: ConfirmRequest) => void;
  /** 移除一个确认请求（本地确认成功或收到其他窗口的处理广播） */
  resolve: (requestId: string) => void;
  /** 当前应展示的确认请求 */
  activeConfirm: () => ConfirmRequest | null;
  /** 同意当前请求；IPC 返回 false 或抛错时给出错误提示且不抛异常 */
  approve: (remember: boolean) => Promise<void>;
  /** 拒绝当前请求 */
  reject: () => Promise<void>;
  dismissError: () => void;
  reset: () => void;
}

/** 从队列中取当前生效的确认请求（导出供 selector 使用） */
export function selectActiveConfirm(state: ConfirmState): ConfirmRequest | null {
  for (const id of state.queue) {
    const request = state.pending[id];
    if (request) return request;
  }
  return null;
}

/** 正在提交的请求 id（模块级，避免重渲染与竞态） */
let submittingId: string | null = null;

const CONFIRM_FAILED_MESSAGE = '确认未能送达（可能已超时或已被处理），请重新发起操作。';

export const useConfirmStore = create<ConfirmState>((set, get) => ({
  pending: {},
  queue: [],
  busy: false,
  error: null,

  show(request) {
    if (!request || typeof request !== 'object') return;
    const id = typeof request.id === 'string' ? request.id : '';
    if (id.length === 0) return;
    if (get().pending[id]) return;
    set((state) => ({
      pending: { ...state.pending, [id]: request },
      queue: state.queue.includes(id) ? state.queue : [...state.queue, id],
      error: null,
    }));
  },

  resolve(requestId) {
    if (typeof requestId !== 'string' || requestId.length === 0) return;
    const wasSubmitting = submittingId === requestId;
    if (wasSubmitting) submittingId = null;
    set((state) => {
      const hasPending = Object.prototype.hasOwnProperty.call(state.pending, requestId);
      const inQueue = state.queue.includes(requestId);
      if (!hasPending && !inQueue) {
        return wasSubmitting ? { busy: false } : state;
      }
      const pending = { ...state.pending };
      delete pending[requestId];
      const queue = state.queue.filter((id) => id !== requestId);
      return {
        pending,
        queue,
        ...(wasSubmitting ? { busy: false } : {}),
      };
    });
  },

  activeConfirm() {
    return selectActiveConfirm(get());
  },

  async approve(remember) {
    const request = get().activeConfirm();
    if (!request || submittingId !== null) return;
    submittingId = request.id;
    set({ busy: true, error: null });
    try {
      const decision: ConfirmDecision = remember
        ? { approved: true, remember: true }
        : { approved: true };
      const ok = await window.deskBuddy.agent.confirm(request.id, decision);
      if (ok) {
        get().resolve(request.id);
        return;
      }
      // 返回 false：请求可能已超时/被其他窗口处理；若本地仍在队列中则移除并提示，避免弹窗卡死
      if (get().pending[request.id]) {
        get().resolve(request.id);
        set({ error: CONFIRM_FAILED_MESSAGE });
      }
    } catch (error) {
      if (get().pending[request.id]) {
        set({ error: `确认操作失败：${messageFromError(error, '请稍后重试')}` });
      }
    } finally {
      if (submittingId === request.id) {
        submittingId = null;
        set({ busy: false });
      }
    }
  },

  async reject() {
    const request = get().activeConfirm();
    if (!request || submittingId !== null) return;
    submittingId = request.id;
    set({ busy: true, error: null });
    try {
      const decision: ConfirmDecision = { approved: false };
      const ok = await window.deskBuddy.agent.confirm(request.id, decision);
      if (ok) {
        get().resolve(request.id);
        return;
      }
      if (get().pending[request.id]) {
        get().resolve(request.id);
        set({ error: CONFIRM_FAILED_MESSAGE });
      }
    } catch (error) {
      if (get().pending[request.id]) {
        set({ error: `拒绝操作失败：${messageFromError(error, '请稍后重试')}` });
      }
    } finally {
      if (submittingId === request.id) {
        submittingId = null;
        set({ busy: false });
      }
    }
  },

  dismissError() {
    if (get().error !== null) set({ error: null });
  },

  reset() {
    submittingId = null;
    set({ pending: {}, queue: [], busy: false, error: null });
  },
}));

/**
 * 订阅主进程广播的确认请求与处理结果；返回取消订阅函数。
 * 宠物窗与对话窗都应挂载一次（通过 GlobalConfirmDialog）。
 */
export function attachConfirmBridge(): () => void {
  if (typeof window === 'undefined' || !window.deskBuddy?.agent) {
    return () => undefined;
  }
  const agent = window.deskBuddy.agent;
  const offRequest = agent.onConfirmRequest((request) => {
    useConfirmStore.getState().show(request);
  });
  const offResolved = agent.onConfirmResolved((requestId) => {
    useConfirmStore.getState().resolve(requestId);
  });
  return () => {
    try {
      offRequest();
    } catch {
      // 忽略取消订阅异常
    }
    try {
      offResolved();
    } catch {
      // 忽略取消订阅异常
    }
  };
}

/** 供非组件模块访问的别名 */
export const confirmStore = useConfirmStore;
