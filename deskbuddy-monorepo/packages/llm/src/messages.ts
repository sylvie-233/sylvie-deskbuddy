import type { JsonSchema } from '@deskbuddy/types';
import type { ChatCompletionMessage, LlmTool } from './types';

/** 发往 OpenAI 兼容接口的消息对象 */
export type OpenAiChatMessage = Record<string, unknown>;

/** 发往 OpenAI 兼容接口的工具定义 */
export interface OpenAiFunctionTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: JsonSchema;
  };
}

/**
 * 将内部消息模型转换为 OpenAI Chat Completions 消息格式。
 * - assistant 带 toolCalls 时输出 tool_calls 且保留 content（可为 null）；
 * - tool 消息输出 tool_call_id 与字符串 content；
 * - 其他消息 content 为空时归一化为空字符串。
 */
export function toOpenAiMessages(messages: ChatCompletionMessage[]): OpenAiChatMessage[] {
  return messages.map((message) => {
    if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: message.content ?? null,
        tool_calls: message.toolCalls.map((toolCall) => ({
          id: toolCall.id,
          type: toolCall.type,
          function: {
            name: toolCall.function.name,
            arguments: toolCall.function.arguments,
          },
        })),
      };
    }

    if (message.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: message.toolCallId ?? '',
        content: message.content ?? '',
      };
    }

    return {
      role: message.role,
      content: message.content ?? '',
    };
  });
}

/** 将工具定义映射为 OpenAI function 工具 schema */
export function toOpenAiTools(tools: LlmTool[]): OpenAiFunctionTool[] {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}
