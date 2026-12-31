import type { AppError } from './errors';
import type { PerformanceEvent } from './mood';
import type { PetEmotion, PetState } from './pet';
import type { ConfirmRequest, PluginResult } from './plugin';
import type { ChatMessage } from './session';

export interface ChatRequest {
  sessionId: string;
  message: string;
}

export interface InvokeToolRequest {
  pluginId: string;
  tool: string;
  args: unknown;
  sessionId?: string;
}

/** 一次聊天请求的流式事件（主进程 → 渲染进程） */
export type AgentStreamEvent =
  | { type: 'start'; streamId: string; sessionId: string; userMessage: ChatMessage }
  | { type: 'chunk'; streamId: string; delta: string }
  | {
      type: 'tool_call';
      streamId: string;
      pluginId: string;
      pluginName: string;
      tool: string;
      args: unknown;
      callId: string;
    }
  | {
      type: 'tool_result';
      streamId: string;
      callId: string;
      pluginId: string;
      tool: string;
      result: PluginResult;
    }
  | { type: 'confirm_request'; streamId: string; request: ConfirmRequest }
  | {
      type: 'phase';
      streamId: string;
      state: PetState;
      event?: PerformanceEvent;
      emotion?: PetEmotion;
      /** 角色动作名：内置动作或角色模型 Motion 的自定义 action */
      action?: string;
      intensity?: number;
      vars?: Record<string, string>;
      force?: boolean;
    }
  | {
      type: 'perform';
      streamId: string;
      /** 角色动作名：内置动作或角色模型 Motion 的自定义 action */
      action: string;
      emotion?: PetEmotion;
      effect?: string;
      intensity?: number;
      label?: string;
    }
  | { type: 'done'; streamId: string; sessionId: string; message: ChatMessage }
  | { type: 'cancelled'; streamId: string; sessionId: string }
  | { type: 'error'; streamId: string; sessionId?: string; error: AppError };
