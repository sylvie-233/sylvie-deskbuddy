export type {
  ChatCompletionMessage,
  ChatCompletionRequest,
  ChatCompletionRole,
  LlmClient,
  LlmStreamEvent,
  LlmTool,
  LlmToolCall,
  LlmUsage,
} from './types';

export { OpenAICompatibleClient, type OpenAICompatibleClientOptions } from './client';

export { buildChatCompletionsUrl } from './url';

export {
  toOpenAiMessages,
  toOpenAiTools,
  type OpenAiChatMessage,
  type OpenAiFunctionTool,
} from './messages';

export {
  createSseParser,
  parseSseLines,
  ToolCallAccumulator,
  type AccumulatedToolCall,
  type SseParser,
  type ToolCallAccumulatorDelta,
  type ToolCallFragment,
  type ToolCallFragmentInput,
} from './sse';

export { classifyHttpError, mapLlmError } from './errors';
