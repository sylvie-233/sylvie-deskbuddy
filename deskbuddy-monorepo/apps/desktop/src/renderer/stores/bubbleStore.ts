import { create } from 'zustand';
import { createId } from '@deskbuddy/core';
import type { BubbleMessage } from '@deskbuddy/types';

/** 新增气泡的入参：id/at 缺省时自动生成 */
export type BubbleInput = Omit<BubbleMessage, 'id' | 'at'> & {
  id?: string;
  at?: number;
};

const MAX_BUBBLES = 30;

/** 可原地更新的气泡字段（流式回复增量更新文本、结束时关闭 streaming 等） */
export type BubblePatch = Partial<
  Pick<
    BubbleMessage,
    'text' | 'kind' | 'durationMs' | 'streaming' | 'event' | 'pinned' | 'revealing' | 'revealChars'
  >
>;

export interface BubbleState {
  bubbles: BubbleMessage[];
  /** 追加一条气泡，返回最终使用的唯一 id */
  push: (input: BubbleInput) => string;
  /** 更新已存在气泡的部分字段；不存在时忽略 */
  update: (id: string, patch: BubblePatch) => void;
  /** 移除指定气泡（由 BubbleLayer 过期回调或设置变更触发） */
  remove: (id: string) => void;
  /** 清空全部气泡 */
  clear: () => void;
}

function resolveUniqueId(candidate: string | undefined, bubbles: BubbleMessage[]): string {
  if (typeof candidate === 'string' && candidate.trim().length > 0) {
    if (!bubbles.some((bubble) => bubble.id === candidate)) {
      return candidate;
    }
  }
  let next = createId('bubble');
  while (bubbles.some((bubble) => bubble.id === next)) {
    next = createId('bubble');
  }
  return next;
}

export const useBubbleStore = create<BubbleState>((set, get) => ({
  bubbles: [],
  push(input) {
    if (!input || typeof input.text !== 'string' || input.text.trim().length === 0) {
      return '';
    }
    const existing = get().bubbles;
    const id = resolveUniqueId(input.id, existing);
    const at =
      typeof input.at === 'number' && Number.isFinite(input.at) ? input.at : Date.now();
    const bubble: BubbleMessage = {
      ...input,
      id,
      at,
    };
    set((state) => ({
      bubbles: [...state.bubbles, bubble].slice(-MAX_BUBBLES),
    }));
    return id;
  },
  update(id, patch) {
    if (typeof id !== 'string' || id.length === 0 || !patch || typeof patch !== 'object') return;
    set((state) => {
      const index = state.bubbles.findIndex((bubble) => bubble.id === id);
      if (index < 0) return state;
      const current = state.bubbles[index];
      if (!current) return state;
      const next: BubbleMessage = { ...current };
      if (typeof patch.text === 'string') next.text = patch.text;
      if (patch.kind !== undefined) next.kind = patch.kind;
      if (
        typeof patch.durationMs === 'number' &&
        Number.isFinite(patch.durationMs) &&
        patch.durationMs > 0
      ) {
        next.durationMs = patch.durationMs;
      }
      if (typeof patch.streaming === 'boolean') next.streaming = patch.streaming;
      if (typeof patch.pinned === 'boolean') next.pinned = patch.pinned;
      if (typeof patch.revealing === 'boolean') next.revealing = patch.revealing;
      if (
        typeof patch.revealChars === 'number' &&
        Number.isFinite(patch.revealChars) &&
        patch.revealChars >= 0
      ) {
        next.revealChars = Math.floor(patch.revealChars);
      }
      if (patch.event !== undefined) next.event = patch.event;
      const bubbles = state.bubbles.slice();
      bubbles[index] = next;
      return { bubbles };
    });
  },
  remove(id) {
    if (typeof id !== 'string' || id.length === 0) return;
    set((state) => {
      if (!state.bubbles.some((bubble) => bubble.id === id)) return state;
      return { bubbles: state.bubbles.filter((bubble) => bubble.id !== id) };
    });
  },
  clear() {
    set({ bubbles: [] });
  },
}));

/** 供非组件模块直接访问的别名 */
export const bubbleStore = useBubbleStore;
