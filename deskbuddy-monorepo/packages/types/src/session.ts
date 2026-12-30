import type { PetStateHint } from './pet';
import type { PluginResult } from './plugin';

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  /** 工具结果消息对应的调用 ID */
  toolCallId?: string;
  toolName?: string;
  createdAt: number;
  meta?: Record<string, unknown>;
}

export interface SessionMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
}

export interface ChatSession extends SessionMeta {
  messages: ChatMessage[];
}

/** 会话轨迹事件（只追加事件流） */
export type SessionEvent =
  | { type: 'system_prompt'; payload: string; at: number }
  | { type: 'user_message'; payload: ChatMessage; at: number }
  | { type: 'model_reasoning'; payload: string; at: number }
  | { type: 'tool_call'; payload: { tool: string; args: unknown; pluginId?: string }; at: number }
  | { type: 'tool_result'; payload: PluginResult; at: number }
  | { type: 'pet_state'; payload: PetStateHint; at: number }
  | { type: 'error'; payload: { code: string; message: string }; at: number };
