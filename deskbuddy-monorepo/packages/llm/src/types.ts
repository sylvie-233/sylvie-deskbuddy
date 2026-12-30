import type { JsonSchema, ModelConfig } from '@deskbuddy/types';

/** 聊天消息角色（与 @deskbuddy/types 的 ChatRole 保持一致） */
export type ChatCompletionRole = 'system' | 'user' | 'assistant' | 'tool';

/** OpenAI 兼容协议下的工具调用 */
export interface LlmToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    /** 原始 JSON 字符串；空调用统一归一化为 '{}' */
    arguments: string;
  };
}

/** 发给模型的一条消息 */
export interface ChatCompletionMessage {
  role: ChatCompletionRole;
  content: string | null;
  /** assistant 消息发起的工具调用 */
  toolCalls?: LlmToolCall[];
  /** tool 消息对应的调用 ID */
  toolCallId?: string;
  /** tool 消息对应的工具名（仅用于本地追踪，不发给模型） */
  toolName?: string;
}

/** 暴露给模型的工具定义 */
export interface LlmTool {
  name: string;
  description: string;
  parameters: JsonSchema;
}

/** 一次 Chat Completions 请求 */
export interface ChatCompletionRequest {
  model: ModelConfig;
  messages: ChatCompletionMessage[];
  tools?: LlmTool[];
  signal?: AbortSignal;
  /** 缺省为 true；false 时发送非流式请求并返回等价事件 */
  stream?: boolean;
  temperature?: number;
  maxOutputTokens?: number;
}

/** Token 用量（仅保留服务商返回的字段） */
export interface LlmUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

/** 模型流式输出事件 */
export type LlmStreamEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'reasoning_delta'; delta: string }
  | {
      type: 'tool_call_delta';
      index: number;
      id?: string;
      name?: string;
      argumentsDelta?: string;
    }
  | { type: 'tool_call'; toolCall: LlmToolCall }
  | { type: 'done'; finishReason?: string; usage?: LlmUsage };

/** 模型客户端契约：业务层只依赖此接口 */
export interface LlmClient {
  chatStream(request: ChatCompletionRequest): AsyncIterable<LlmStreamEvent>;
}
