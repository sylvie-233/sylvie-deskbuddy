import type { LlmToolCall } from './types';

/** SSE 解析器：按块喂入文本，返回已完成的 data 负载（多行 data 以换行拼接） */
export interface SseParser {
  /** 喂入一段已解码文本，返回本次可派发的 data 负载列表 */
  push(chunk: string): string[];
  /** 结束输入，派发末尾未以空行结束的事件 */
  flush(): string[];
  /** push 的别名，便于调用方按语义命名 */
  feed(chunk: string): string[];
  /** flush 的别名 */
  end(): string[];
}

/**
 * 创建增量 SSE 解析器。
 * 处理跨块拆分的行、CRLF/LF/CR、注释行（以 ':' 开头）、event/id/retry 等字段，
 * 遵循标准 SSE：同一事件内多行 data 以 '\n' 连接，空行触发派发。
 */
export function createSseParser(): SseParser {
  let buffer = '';
  let pendingData: string[] = [];
  let started = false;

  const dispatch = (out: string[]): void => {
    if (pendingData.length === 0) return;
    out.push(pendingData.join('\n'));
    pendingData = [];
  };

  const processLine = (line: string, out: string[]): void => {
    if (line.length === 0) {
      dispatch(out);
      return;
    }
    // 注释行（心跳等）
    if (line.startsWith(':')) return;

    const colonIndex = line.indexOf(':');
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    let value = colonIndex === -1 ? '' : line.slice(colonIndex + 1);
    // 规范：冒号后仅移除一个可选空格
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'data') {
      pendingData.push(value);
    }
    // event / id / retry 以及其他未知字段按规范忽略
  };

  const parser: SseParser = {
    push(chunk: string): string[] {
      if (!chunk) return [];
      let text = chunk;
      if (!started) {
        started = true;
        if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      }
      buffer += text;
      const out: string[] = [];

      while (buffer.length > 0) {
        const match = /\r\n|\r|\n/.exec(buffer);
        if (!match || match.index === undefined) break;
        // 末尾单独的 '\r' 可能是跨块的 CRLF 前半段，等待下一块
        if (match[0] === '\r' && match.index === buffer.length - 1) break;
        const line = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        processLine(line, out);
      }

      return out;
    },

    flush(): string[] {
      const out: string[] = [];
      if (buffer.length > 0) {
        let line = buffer;
        buffer = '';
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line.length > 0) processLine(line, out);
      }
      dispatch(out);
      return out;
    },

    feed(chunk: string): string[] {
      return parser.push(chunk);
    },

    end(): string[] {
      return parser.flush();
    },
  };

  return parser;
}

/**
 * 语法糖：从完整 SSE 文本或逐行文本（行尾换行符可选）解析出 data 负载列表。
 * 传入字符串时按完整 SSE 文本解析；传入可迭代行集合时逐行解析。
 */
export function parseSseLines(input: Iterable<string> | string): string[] {
  const parser = createSseParser();
  const payloads: string[] = [];

  if (typeof input === 'string') {
    payloads.push(...parser.push(input));
  } else {
    for (const line of input) {
      const chunk = line.endsWith('\n') || line.endsWith('\r') ? line : `${line}\n`;
      payloads.push(...parser.push(chunk));
    }
  }
  payloads.push(...parser.flush());
  return payloads;
}

/** 工具调用片段（对应 OpenAI delta.tool_calls 中的一项） */
export interface ToolCallFragment {
  index: number;
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
}

/** 不带 index 的工具调用片段，配合 `add(index, fragment)` 重载使用 */
export type ToolCallFragmentInput = Omit<ToolCallFragment, 'index'>;

/** 本次片段带来的增量信息（用于生成 tool_call_delta 事件） */
export interface ToolCallAccumulatorDelta {
  index: number;
  /** 本片段中出现的原始 id 片段 */
  id?: string;
  /** 本片段中出现的原始 name 片段 */
  name?: string;
  /** 本片段中出现的 arguments 原始字符串（可能为空字符串） */
  argumentsDelta?: string;
}

/** 累积完成后的工具调用片段内部结构 */
export interface AccumulatedToolCall {
  id: string;
  name: string;
  arguments: string;
}

function normalizeIndex(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return fallback;
}

/**
 * 合并名称/ID 这类通常一次给全、但少数服务商分片给出的字段：
 * - 完全相同或新片段是已有值的后缀：视为重复，保持已有值；
 * - 新片段以已有值开头：视为更完整的值，替换已有值；
 * - 其他情况：追加。
 */
function mergeTextFragment(existing: string, fragment: string): string {
  if (!existing) return fragment;
  if (existing === fragment || existing.endsWith(fragment)) return existing;
  if (fragment.startsWith(existing)) return fragment;
  return existing + fragment;
}

/**
 * 按 index 累积流式工具调用片段，并在结束时组装为完整 LlmToolCall。
 */
export class ToolCallAccumulator {
  private readonly entries = new Map<number, AccumulatedToolCall>();

  /** 当前已登记的调用数量 */
  get size(): number {
    return this.entries.size;
  }

  add(fragment: ToolCallFragment): ToolCallAccumulatorDelta;
  add(index: number, fragment: ToolCallFragmentInput): ToolCallAccumulatorDelta;
  add(arg1: ToolCallFragment | number, arg2?: ToolCallFragmentInput): ToolCallAccumulatorDelta {
    const fragment: ToolCallFragment =
      typeof arg1 === 'number' ? { ...(arg2 ?? {}), index: arg1 } : arg1;

    const index = normalizeIndex(fragment.index);
    let entry = this.entries.get(index);
    if (!entry) {
      entry = { id: '', name: '', arguments: '' };
      this.entries.set(index, entry);
    }

    const delta: ToolCallAccumulatorDelta = { index };

    if (typeof fragment.id === 'string' && fragment.id.length > 0) {
      entry.id = mergeTextFragment(entry.id, fragment.id);
      delta.id = fragment.id;
    }

    const fn = fragment.function;
    if (fn) {
      if (typeof fn.name === 'string' && fn.name.length > 0) {
        entry.name = mergeTextFragment(entry.name, fn.name);
        delta.name = fn.name;
      }
      if (typeof fn.arguments === 'string') {
        // arguments 始终按原始字符串拼接，保留空白与半截 JSON
        entry.arguments += fn.arguments;
        delta.argumentsDelta = fn.arguments;
      }
    }

    return delta;
  }

  /** 读取某个 index 的当前累积结果（返回副本） */
  get(index: number): AccumulatedToolCall | undefined {
    const entry = this.entries.get(index);
    return entry ? { ...entry } : undefined;
  }

  /** 清空全部累积结果 */
  clear(): void {
    this.entries.clear();
  }

  /**
   * 按 index 升序组装完整工具调用：
   * - 缺失 id 时回退为 `call_${index}`；
   * - 缺失或空白 arguments 时回退为 '{}'。
   */
  toToolCalls(): LlmToolCall[] {
    const indexes = [...this.entries.keys()].sort((a, b) => a - b);
    const result: LlmToolCall[] = [];
    for (const index of indexes) {
      const entry = this.entries.get(index);
      if (!entry) continue;
      const rawArguments = entry.arguments;
      const args = rawArguments.trim().length > 0 ? rawArguments : '{}';
      result.push({
        id: entry.id || `call_${index}`,
        type: 'function',
        function: {
          name: entry.name,
          arguments: args,
        },
      });
    }
    return result;
  }

  /** toToolCalls 的别名 */
  finish(): LlmToolCall[] {
    return this.toToolCalls();
  }
}
