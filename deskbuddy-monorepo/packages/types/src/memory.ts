/** 记忆条目分类：personality 只读、统一在设置「人格」页签维护；preference/fact 可对话沉淀与遗忘 */
export type MemoryCategory = 'personality' | 'preference' | 'fact';

export interface MemoryEntry {
  id: string;
  category: MemoryCategory;
  content: string;
  tags: string[];
  sourceSessionId?: string;
  createdAt: number;
  updatedAt: number;
  /** personality 为 false；preference/fact 为 true */
  writable: boolean;
}

export interface MemorySaveInput {
  id?: string;
  category: MemoryCategory;
  content: string;
  tags?: string[];
  sourceSessionId?: string;
  /** 兼容字段：供记忆服务直接调用；桌面端 memory:save 已禁止写入人格设定 */
  allowPersonalityWrite?: boolean;
}

export interface MemoryRecallOptions {
  categories?: MemoryCategory[];
  limit?: number;
  maxChars?: number;
}

export interface MemoryRecallResult {
  entries: MemoryEntry[];
  truncated: boolean;
  totalChars: number;
}

/** 供插件/宿主使用的记忆服务端口 */
export interface MemoryPort {
  remember(input: MemorySaveInput): Promise<MemoryEntry>;
  recall(query: string, options?: MemoryRecallOptions): Promise<MemoryEntry[]>;
  forget(memoryId: string): Promise<boolean>;
  list(category?: MemoryCategory): Promise<MemoryEntry[]>;
  clear(): Promise<number>;
}
