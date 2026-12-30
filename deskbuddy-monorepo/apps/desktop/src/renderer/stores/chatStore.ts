import { create } from 'zustand';
import { createAppError, createId } from '@deskbuddy/core';
import type { ToastItem, ToastKind } from '@deskbuddy/react';
import type {
  AgentStreamEvent,
  AppError,
  ChatMessage,
  PetState,
  PluginResult,
  SessionMeta,
} from '@deskbuddy/types';
import { createUiError, messageFromError } from '../lib/errors';

/** 发送消息时可挂载的回调（用于对话窗在 done/error/cancelled 时联动 TTS 等） */
export interface SendHooks {
  onDone?: (message: ChatMessage) => void;
  onError?: (error: AppError) => void;
  onCancelled?: () => void;
}

/** 工具调用卡片：由 tool_call 占位，tool_result 填充结果 */
export interface ToolCardEntry {
  callId: string;
  pluginId: string;
  pluginName: string;
  tool: string;
  args: unknown;
  status: 'pending' | 'done';
  result?: PluginResult;
  createdAt: number;
  sessionId: string | null;
}

export type ToolCardPatch = Partial<
  Pick<ToolCardEntry, 'result' | 'status' | 'pluginId' | 'pluginName' | 'tool' | 'args'>
>;

export interface ToolCardUpdate {
  pluginId?: string;
  pluginName?: string;
  tool?: string;
  result: PluginResult;
  args?: unknown;
}

export interface ToolCardInput {
  callId?: string;
  pluginId: string;
  pluginName?: string;
  tool: string;
  args?: unknown;
  status?: 'pending' | 'done';
  result?: PluginResult;
  sessionId?: string | null;
  createdAt?: number;
}

export interface HandleEventOptions {
  /** 由 sendMessage 传入的乐观用户消息 id：start 到达时用服务端消息替换 */
  optimisticUserId?: string;
}

export interface ChatDataState {
  sessions: SessionMeta[];
  activeSessionId: string | null;
  messages: ChatMessage[];
  sessionsLoading: boolean;
  messagesLoading: boolean;
  streaming: boolean;
  streamingText: string;
  streamId: string | null;
  /** 最近一次 agent phase 状态（轻量记录，不驱动宠物演出） */
  petPhase: PetState | null;
  toolCards: Record<string, ToolCardEntry>;
  toolCardOrder: string[];
  error: AppError | null;
  toasts: ToastItem[];
}

export interface ChatState extends ChatDataState {
  bootstrap: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  sendMessage: (text: string, hooks?: SendHooks) => Promise<void>;
  stopStreaming: () => void;
  handleEvent: (event: AgentStreamEvent, options?: HandleEventOptions) => void;
  switchSession: (sessionId: string) => Promise<void>;
  newSession: () => Promise<SessionMeta | null>;
  deleteActiveSession: () => Promise<void>;
  retryLast: (hooks?: SendHooks) => Promise<boolean>;
  dismissError: () => void;
  pushToast: (text: string, kind?: ToastKind, durationMs?: number) => string;
  dismissToast: (id: string) => void;
  updateToolCard: (callId: string, patch: ToolCardPatch) => void;
  replaceToolCard: (callId: string, update: ToolCardUpdate) => void;
  addToolCard: (input: ToolCardInput) => string;
  clearToasts: () => void;
  reset: () => void;
}

function createInitialData(): ChatDataState {
  return {
    sessions: [],
    activeSessionId: null,
    messages: [],
    sessionsLoading: false,
    messagesLoading: false,
    streaming: false,
    streamingText: '',
    streamId: null,
    petPhase: null,
    toolCards: {},
    toolCardOrder: [],
    error: null,
    toasts: [],
  };
}

function sortSessions(list: SessionMeta[]): SessionMeta[] {
  return [...list].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

function dropPendingCards(
  cards: Record<string, ToolCardEntry>,
  order: string[],
): Pick<ChatDataState, 'toolCards' | 'toolCardOrder'> {
  const toolCardOrder = order.filter((id) => {
    const card = cards[id];
    return Boolean(card) && card?.status !== 'pending';
  });
  const toolCards: Record<string, ToolCardEntry> = {};
  for (const id of toolCardOrder) {
    const card = cards[id];
    if (card) toolCards[id] = card;
  }
  return { toolCards, toolCardOrder };
}

function safeGetSessions(): Promise<SessionMeta[]> {
  return window.deskBuddy.agent.getSessions().then((list) => {
    if (!Array.isArray(list)) return [];
    return list.filter((item): item is SessionMeta => Boolean(item) && typeof item === 'object');
  });
}

// ── 模块级运行态：不参与渲染，只用于取消旧请求与丢弃迟到事件 ──────────────
let activeCancel: (() => void) | null = null;
let activeRunId = 0;
let streamRunSeq = 0;
let loadSeq = 0;
let bootstrapPromise: Promise<void> | null = null;
const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearToastTimers(): void {
  for (const timer of toastTimers.values()) {
    clearTimeout(timer);
  }
  toastTimers.clear();
}

export const useChatStore = create<ChatState>((set, get) => ({
  ...createInitialData(),

  bootstrap() {
    if (bootstrapPromise) return bootstrapPromise;
    const task = (async () => {
      const seq = ++loadSeq;
      activeRunId = 0;
      activeCancel = null;
      set({
        sessionsLoading: true,
        messagesLoading: false,
        streaming: false,
        streamingText: '',
        streamId: null,
        error: null,
      });
      try {
        const list = sortSessions(await safeGetSessions());
        if (seq !== loadSeq) return;
        if (list.length === 0) {
          const meta = await window.deskBuddy.agent.createSession();
          if (seq !== loadSeq) return;
          set({
            sessions: [meta],
            activeSessionId: meta.id,
            messages: [],
            toolCards: {},
            toolCardOrder: [],
            sessionsLoading: false,
            messagesLoading: false,
            petPhase: null,
            error: null,
          });
          return;
        }
        const first = list[0];
        if (!first) {
          set({ sessionsLoading: false, messagesLoading: false });
          return;
        }
        set({
          sessions: list,
          activeSessionId: first.id,
          messages: [],
          toolCards: {},
          toolCardOrder: [],
          sessionsLoading: true,
          messagesLoading: true,
          petPhase: null,
          error: null,
        });
        const session = await window.deskBuddy.agent.getSession(first.id);
        if (seq !== loadSeq) return;
        set({
          messages: session && Array.isArray(session.messages) ? session.messages : [],
          messagesLoading: false,
          sessionsLoading: false,
        });
      } catch (error) {
        if (seq !== loadSeq) return;
        set({
          sessionsLoading: false,
          messagesLoading: false,
          error: createUiError('INTERNAL_ERROR', error, '加载会话失败', true),
        });
      }
    })();
    const tracked = task.finally(() => {
      if (bootstrapPromise === tracked) bootstrapPromise = null;
    });
    bootstrapPromise = tracked;
    return tracked;
  },

  async refreshSessions() {
    try {
      const list = sortSessions(await safeGetSessions());
      if (list.length === 0 && get().sessions.length === 0) return;
      set({ sessions: list });
    } catch {
      // 刷新会话列表失败不影响当前对话；下一次操作会再次尝试
    }
  },

  async sendMessage(rawText, hooks) {
    const text = typeof rawText === 'string' ? rawText.trim() : '';
    if (text.length === 0) return;
    const current = get();
    if (current.streaming || current.sessionsLoading || current.messagesLoading) return;

    const runId = ++streamRunSeq;
    activeRunId = runId;
    activeCancel = null;
    set({
      streaming: true,
      streamingText: '',
      streamId: null,
      error: null,
      petPhase: null,
    });

    let sessionId = get().activeSessionId;
    if (!sessionId) {
      try {
        const meta = await window.deskBuddy.agent.createSession();
        if (runId !== activeRunId) {
          // 创建期间被停止：如果仍没有活动会话，则把已创建的会话设为当前，避免出现孤儿会话
          if (get().activeSessionId === null) {
            set((state) => ({
              sessions: sortSessions([meta, ...state.sessions.filter((item) => item.id !== meta.id)]),
              activeSessionId: meta.id,
            }));
          }
          void get().refreshSessions();
          return;
        }
        sessionId = meta.id;
        set((state) => ({
          sessions: sortSessions([meta, ...state.sessions.filter((item) => item.id !== meta.id)]),
          activeSessionId: meta.id,
          toolCards: {},
          toolCardOrder: [],
        }));
      } catch (error) {
        if (runId !== activeRunId) return;
        activeRunId = 0;
        const appError = createUiError('INTERNAL_ERROR', error, '创建会话失败', true);
        set({ streaming: false, streamingText: '', error: appError });
        hooks?.onError?.(appError);
        return;
      }
    }

    if (runId !== activeRunId) return;
    if (!sessionId) {
      activeRunId = 0;
      set({ streaming: false, streamingText: '' });
      return;
    }

    const optimisticId = createId('local-user');
    const optimistic: ChatMessage = {
      id: optimisticId,
      role: 'user',
      content: text,
      createdAt: Date.now(),
    };
    set((state) => ({
      messages: [...state.messages, optimistic],
      streaming: true,
      streamingText: '',
      streamId: null,
      error: null,
      petPhase: null,
    }));

    const finishRun = () => {
      if (activeRunId === runId) {
        activeRunId = 0;
        activeCancel = null;
      }
    };

    let cancel: (() => void) | null = null;
    try {
      cancel = window.deskBuddy.agent.chat({ sessionId, message: text }, (event) => {
        if (runId !== activeRunId) return;
        get().handleEvent(event, { optimisticUserId: optimisticId });
        if (event.type === 'done') {
          finishRun();
          hooks?.onDone?.(event.message);
          void get().refreshSessions();
          return;
        }
        if (event.type === 'error') {
          finishRun();
          hooks?.onError?.(event.error);
          void get().refreshSessions();
          return;
        }
        if (event.type === 'cancelled') {
          finishRun();
          hooks?.onCancelled?.();
          void get().refreshSessions();
        }
      });
    } catch (error) {
      if (runId !== activeRunId) return;
      activeRunId = 0;
      const appError = createUiError('INTERNAL_ERROR', error, '发送消息失败', true);
      set({ streaming: false, streamingText: '', error: appError });
      hooks?.onError?.(appError);
      return;
    }

    if (runId === activeRunId) {
      activeCancel = typeof cancel === 'function' ? cancel : null;
    } else if (typeof cancel === 'function') {
      // 请求创建期间已被停止：立即取消刚建立的流
      try {
        cancel();
      } catch {
        // 忽略取消失败
      }
    }
  },

  stopStreaming() {
    const state = get();
    if (!state.streaming && activeCancel === null) return;
    streamRunSeq += 1;
    activeRunId = 0;
    const cancel = activeCancel;
    activeCancel = null;
    if (cancel) {
      try {
        cancel();
      } catch {
        // 忽略取消失败
      }
    }
    set((prev) => ({
      streaming: false,
      streamingText: '',
      streamId: null,
      error: null,
      ...dropPendingCards(prev.toolCards, prev.toolCardOrder),
    }));
    void get().refreshSessions();
  },

  handleEvent(event, options) {
    if (!event || typeof event !== 'object') return;
    const optimisticUserId = options?.optimisticUserId;
    switch (event.type) {
      case 'start': {
        set((state) => {
          const messages = [...state.messages];
          if (optimisticUserId) {
            const index = messages.findIndex((message) => message.id === optimisticUserId);
            if (index >= 0) {
              messages[index] = event.userMessage;
            } else if (!messages.some((message) => message.id === event.userMessage.id)) {
              messages.push(event.userMessage);
            }
          } else if (!messages.some((message) => message.id === event.userMessage.id)) {
            messages.push(event.userMessage);
          }
          return {
            messages,
            streaming: true,
            streamId: event.streamId,
            activeSessionId: state.activeSessionId ?? event.sessionId,
          };
        });
        return;
      }
      case 'chunk': {
        set((state) => ({
          streaming: true,
          streamingText: state.streamingText + event.delta,
          streamId: state.streamId ?? event.streamId,
        }));
        return;
      }
      case 'tool_call': {
        set((state) => {
          const entry: ToolCardEntry = {
            callId: event.callId,
            pluginId: event.pluginId,
            pluginName: event.pluginName,
            tool: event.tool,
            args: event.args,
            status: 'pending',
            createdAt: Date.now(),
            sessionId: state.activeSessionId,
          };
          const existing = state.toolCards[event.callId];
          const toolCardOrder =
            existing && state.toolCardOrder.includes(event.callId)
              ? state.toolCardOrder
              : [...state.toolCardOrder, event.callId];
          return {
            toolCards: { ...state.toolCards, [event.callId]: entry },
            toolCardOrder,
          };
        });
        return;
      }
      case 'tool_result': {
        set((state) => {
          const existing = state.toolCards[event.callId];
          const entry: ToolCardEntry = {
            callId: event.callId,
            pluginId: event.pluginId || existing?.pluginId || '',
            pluginName: existing?.pluginName ?? event.pluginId,
            tool: event.tool || existing?.tool || '',
            args: existing?.args,
            status: 'done',
            result: event.result,
            createdAt: existing?.createdAt ?? Date.now(),
            sessionId: existing?.sessionId ?? state.activeSessionId,
          };
          const toolCardOrder = existing
            ? state.toolCardOrder
            : [...state.toolCardOrder, event.callId];
          return {
            toolCards: { ...state.toolCards, [event.callId]: entry },
            toolCardOrder,
          };
        });
        return;
      }
      case 'confirm_request': {
        // 确认请求由 confirmStore 的全局桥接统一处理
        return;
      }
      case 'phase': {
        set({ petPhase: event.state });
        return;
      }
      case 'done': {
        set((state) => {
          const already = state.messages.some((message) => message.id === event.message.id);
          return {
            messages: already ? state.messages : [...state.messages, event.message],
            streaming: false,
            streamingText: '',
            streamId: null,
            error: null,
            ...dropPendingCards(state.toolCards, state.toolCardOrder),
          };
        });
        return;
      }
      case 'cancelled': {
        set((state) => ({
          streaming: false,
          streamingText: '',
          streamId: null,
          error: null,
          ...dropPendingCards(state.toolCards, state.toolCardOrder),
        }));
        return;
      }
      case 'error': {
        set((state) => ({
          streaming: false,
          streamingText: '',
          streamId: null,
          error: event.error,
          ...dropPendingCards(state.toolCards, state.toolCardOrder),
        }));
        return;
      }
      default:
        return;
    }
  },

  async switchSession(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return;
    const state = get();
    if (sessionId === state.activeSessionId) return;
    if (state.streaming) get().stopStreaming();
    const seq = ++loadSeq;
    activeRunId = 0;
    activeCancel = null;
    set({
      activeSessionId: sessionId,
      messages: [],
      messagesLoading: true,
      sessionsLoading: false,
      streaming: false,
      streamingText: '',
      streamId: null,
      petPhase: null,
      toolCards: {},
      toolCardOrder: [],
      error: null,
    });
    try {
      const session = await window.deskBuddy.agent.getSession(sessionId);
      if (seq !== loadSeq) return;
      if (!session) {
        set({
          messages: [],
          messagesLoading: false,
          error: createAppError('INTERNAL_ERROR', '会话不存在或已被删除，请选择其他会话', true),
        });
        void get().refreshSessions();
        return;
      }
      set({
        messages: Array.isArray(session.messages) ? session.messages : [],
        messagesLoading: false,
      });
    } catch (error) {
      if (seq !== loadSeq) return;
      set({
        messages: [],
        messagesLoading: false,
        error: createUiError('INTERNAL_ERROR', error, '加载会话失败', true),
      });
    }
  },

  async newSession() {
    const state = get();
    if (state.sessionsLoading) return null;
    if (state.streaming) get().stopStreaming();
    const seq = ++loadSeq;
    activeRunId = 0;
    activeCancel = null;
    set({
      sessionsLoading: true,
      messagesLoading: false,
      streaming: false,
      streamingText: '',
      streamId: null,
      petPhase: null,
      toolCards: {},
      toolCardOrder: [],
      error: null,
    });
    try {
      const meta = await window.deskBuddy.agent.createSession();
      if (seq !== loadSeq) return null;
      set((prev) => ({
        sessions: sortSessions([meta, ...prev.sessions.filter((item) => item.id !== meta.id)]),
        activeSessionId: meta.id,
        messages: [],
        sessionsLoading: false,
        messagesLoading: false,
        toolCards: {},
        toolCardOrder: [],
        petPhase: null,
        error: null,
      }));
      return meta;
    } catch (error) {
      if (seq !== loadSeq) return null;
      set({
        sessionsLoading: false,
        messagesLoading: false,
        error: createUiError('INTERNAL_ERROR', error, '创建新会话失败', true),
      });
      return null;
    }
  },

  async deleteActiveSession() {
    const id = get().activeSessionId;
    if (!id || get().sessionsLoading) return;
    if (get().streaming) get().stopStreaming();
    const seq = ++loadSeq;
    activeRunId = 0;
    activeCancel = null;
    set({
      sessionsLoading: true,
      messagesLoading: true,
      streaming: false,
      streamingText: '',
      streamId: null,
      petPhase: null,
      toolCards: {},
      toolCardOrder: [],
      error: null,
    });

    let deleted = false;
    try {
      deleted = await window.deskBuddy.agent.deleteSession(id);
    } catch (error) {
      if (seq !== loadSeq) return;
      set({
        sessionsLoading: false,
        messagesLoading: false,
        error: createUiError('INTERNAL_ERROR', error, '删除会话失败', true),
      });
      get().pushToast(`删除会话失败：${messageFromError(error)}`, 'error');
      return;
    }
    if (seq !== loadSeq) return;
    if (!deleted) {
      get().pushToast('当前会话已不存在或已被删除', 'info');
    }

    let remaining: SessionMeta[] = [];
    try {
      const list = await safeGetSessions();
      remaining = sortSessions(list.filter((item) => item.id !== id));
    } catch {
      remaining = [];
    }
    if (seq !== loadSeq) return;

    try {
      if (remaining.length === 0) {
        const meta = await window.deskBuddy.agent.createSession();
        if (seq !== loadSeq) return;
        set({
          sessions: [meta],
          activeSessionId: meta.id,
          messages: [],
          sessionsLoading: false,
          messagesLoading: false,
          petPhase: null,
          toolCards: {},
          toolCardOrder: [],
        });
        return;
      }
      const next = remaining[0];
      if (!next) {
        set({ sessionsLoading: false, messagesLoading: false });
        return;
      }
      set({
        sessions: remaining,
        activeSessionId: next.id,
        messages: [],
        sessionsLoading: false,
        messagesLoading: true,
        petPhase: null,
        toolCards: {},
        toolCardOrder: [],
      });
      const session = await window.deskBuddy.agent.getSession(next.id).catch(() => null);
      if (seq !== loadSeq) return;
      set({
        messages: session && Array.isArray(session.messages) ? session.messages : [],
        messagesLoading: false,
      });
    } catch (error) {
      if (seq !== loadSeq) return;
      set({
        sessionsLoading: false,
        messagesLoading: false,
        error: createUiError('INTERNAL_ERROR', error, '删除会话后刷新失败', true),
      });
      get().pushToast(`删除会话后刷新失败：${messageFromError(error)}`, 'error');
    }
  },

  async retryLast(hooks) {
    const state = get();
    if (state.streaming || state.sessionsLoading || state.messagesLoading) return false;
    const messages = state.messages;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message && message.role === 'user' && message.content.trim().length > 0) {
        await get().sendMessage(message.content, hooks);
        return true;
      }
    }
    return false;
  },

  dismissError() {
    if (get().error !== null) set({ error: null });
  },

  pushToast(text, kind = 'info', durationMs = 4200) {
    const content = typeof text === 'string' ? text : String(text ?? '');
    if (content.trim().length === 0) return '';
    const id = createId('toast');
    set((state) => ({
      toasts: [...state.toasts.slice(-4), { id, text: content, kind }],
    }));
    if (durationMs > 0) {
      const timer = setTimeout(() => {
        toastTimers.delete(id);
        get().dismissToast(id);
      }, durationMs);
      toastTimers.set(id, timer);
    }
    return id;
  },

  dismissToast(id) {
    const timer = toastTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      toastTimers.delete(id);
    }
    set((state) => {
      if (!state.toasts.some((toast) => toast.id === id)) return state;
      return { toasts: state.toasts.filter((toast) => toast.id !== id) };
    });
  },

  updateToolCard(callId, patch) {
    set((state) => {
      const existing = state.toolCards[callId];
      if (!existing) return state;
      return {
        toolCards: {
          ...state.toolCards,
          [callId]: { ...existing, ...patch },
        },
      };
    });
  },

  replaceToolCard(callId, update) {
    set((state) => {
      const existing = state.toolCards[callId];
      if (!existing) return state;
      const next: ToolCardEntry = {
        ...existing,
        status: 'done',
        result: update.result,
        ...(update.pluginId !== undefined ? { pluginId: update.pluginId } : {}),
        ...(update.pluginName !== undefined ? { pluginName: update.pluginName } : {}),
        ...(update.tool !== undefined ? { tool: update.tool } : {}),
        ...(update.args !== undefined ? { args: update.args } : {}),
      };
      return {
        toolCards: { ...state.toolCards, [callId]: next },
      };
    });
  },

  addToolCard(input) {
    const callId =
      typeof input.callId === 'string' && input.callId.length > 0
        ? input.callId
        : createId('tool-card');
    const card: ToolCardEntry = {
      callId,
      pluginId: input.pluginId,
      pluginName: input.pluginName ?? input.pluginId,
      tool: input.tool,
      args: input.args,
      status: input.status ?? (input.result ? 'done' : 'pending'),
      ...(input.result !== undefined ? { result: input.result } : {}),
      createdAt: input.createdAt ?? Date.now(),
      sessionId: input.sessionId ?? get().activeSessionId,
    };
    set((state) => ({
      toolCards: { ...state.toolCards, [callId]: card },
      toolCardOrder: state.toolCardOrder.includes(callId)
        ? state.toolCardOrder
        : [...state.toolCardOrder, callId],
    }));
    return callId;
  },

  clearToasts() {
    clearToastTimers();
    set({ toasts: [] });
  },

  reset() {
    clearToastTimers();
    bootstrapPromise = null;
    activeCancel = null;
    activeRunId = 0;
    streamRunSeq += 1;
    loadSeq += 1;
    set(createInitialData());
  },
}));

/** 供非组件模块直接访问的别名 */
export const chatStore = useChatStore;
