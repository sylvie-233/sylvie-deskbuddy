import { create } from 'zustand';
import { createId } from '@deskbuddy/core';
import type { BubbleMessage } from '@deskbuddy/types';

/** 新增气泡的入参：id/at 缺省时自动生成 */
export type BubbleInput = Omit<BubbleMessage, 'id' | 'at'> & {
  id?: string;
  at?: number;
};

const MAX_BUBBLES = 30;

export interface BubbleState {
  bubbles: BubbleMessage[];
  /** 追加一条气泡，返回最终使用的唯一 id */
  push: (input: BubbleInput) => string;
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
