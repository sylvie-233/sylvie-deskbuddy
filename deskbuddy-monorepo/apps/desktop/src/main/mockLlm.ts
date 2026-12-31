import type {
  ChatCompletionMessage,
  ChatCompletionRequest,
  LlmClient,
  LlmStreamEvent,
  LlmToolCall,
} from '@deskbuddy/llm';

const MOCK_TOOL_CALL_ID = 'mock-call-1';
const MOCK_SEARCH_TOOL = 'search_files';
const SUMMARY_TOOL_NAME = 'summarize_document';
const SUMMARY_SYSTEM_MARKER = '文档摘要助手';
const MOCK_SEARCH_TEXT = '找到啦，文件在这里～';
const MOCK_SUMMARY_TEXT = '这是文档的简短摘要：已按你的要求提炼核心内容。';
const MODEL_ACTION_TOOL = 'set_pet_state';
const MODEL_ACTION_MARKER = '看看四周';
const MODEL_ACTION_NAME = 'look_around';
const MODEL_ACTION_TEXT = '好的，我四处看看～';

function createAbortError(): Error {
  const error = new Error('操作已取消');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw createAbortError();
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function textContent(message: ChatCompletionMessage | undefined): string {
  return typeof message?.content === 'string' ? message.content : '';
}

function isSummaryRequest(messages: ChatCompletionMessage[]): boolean {
  return messages.some(
    (message) => message.role === 'system' && textContent(message).includes(SUMMARY_SYSTEM_MARKER),
  );
}

function isModelActionRequest(messages: ChatCompletionMessage[]): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== 'user') continue;
    const content = textContent(message);
    return content.includes(MODEL_ACTION_MARKER) || content.includes(MODEL_ACTION_NAME);
  }
  return false;
}

function modelActionToolCall(): LlmToolCall {
  return {
    id: 'mock-call-pet-state',
    type: 'function',
    function: {
      name: MODEL_ACTION_TOOL,
      arguments: JSON.stringify({ state: 'idle', action: MODEL_ACTION_NAME }),
    },
  };
}

function searchToolCall(): LlmToolCall {
  const args: Record<string, unknown> = { query: 'readme' };
  const directory = process.env.DESKBUDDY_E2E_SEARCH_ROOT?.trim();
  if (directory && directory.length > 0) {
    args.directory = directory;
  }
  return {
    id: MOCK_TOOL_CALL_ID,
    type: 'function',
    function: {
      name: MOCK_SEARCH_TOOL,
      arguments: JSON.stringify(args),
    },
  };
}

/**
 * E2E 脚本化假 LLM（DESKBUDDY_E2E_MOCK_LLM=1）：
 * - 摘要请求：直接返回一段短摘要文本；
 * - 最后一条是 tool 结果：返回最终回复文本（找到啦…）并结束；
 * - 用户消息包含「看看四周」或 look_around：发出 pet-expression 的 set_pet_state 工具调用，
 *   用于验证模型自定义动作链路；
 * - 其余：第一次调用发出 file-search 的 search_files 工具调用，并遵守 abort signal。
 */
export class MockLlmClient implements LlmClient {
  async *chatStream(request: ChatCompletionRequest): AsyncIterable<LlmStreamEvent> {
    const signal = request.signal;
    throwIfAborted(signal);

    const messages = Array.isArray(request.messages) ? request.messages : [];

    if (isSummaryRequest(messages)) {
      await wait(15, signal);
      throwIfAborted(signal);
      yield { type: 'text_delta', delta: MOCK_SUMMARY_TEXT };
      yield { type: 'done', finishReason: 'stop' };
      return;
    }

    const last = messages[messages.length - 1];
    if (last?.role === 'tool') {
      await wait(15, signal);
      throwIfAborted(signal);
      const reply =
        last.toolName === MODEL_ACTION_TOOL
          ? MODEL_ACTION_TEXT
          : last.toolName === SUMMARY_TOOL_NAME
            ? MOCK_SUMMARY_TEXT
            : MOCK_SEARCH_TEXT;
      yield { type: 'text_delta', delta: reply };
      yield { type: 'done', finishReason: 'stop' };
      return;
    }

    await wait(20, signal);
    throwIfAborted(signal);
    yield {
      type: 'tool_call',
      toolCall: isModelActionRequest(messages) ? modelActionToolCall() : searchToolCall(),
    };
    await wait(10, signal);
    throwIfAborted(signal);
    yield { type: 'done', finishReason: 'tool_calls' };
  }
}
