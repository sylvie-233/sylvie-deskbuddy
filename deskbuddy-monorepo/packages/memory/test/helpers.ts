import type { MemoryCategory, MemoryEntry } from '@deskbuddy/types';

/** 构造纯函数召回测试用的记忆条目 */
export function makeEntry(
  id: string,
  category: MemoryCategory,
  content: string,
  tags: string[] = [],
  updatedAt = 100,
  createdAt = updatedAt,
): MemoryEntry {
  return {
    id,
    category,
    content,
    tags,
    createdAt,
    updatedAt,
    writable: category !== 'personality',
  };
}

/** 按条件查找条目，找不到时抛出便于定位的断言错误 */
export function requireEntry(
  entries: readonly MemoryEntry[],
  predicate: (entry: MemoryEntry) => boolean,
  label: string,
): MemoryEntry {
  const found = entries.find(predicate);
  if (!found) {
    throw new Error(`未找到记忆条目：${label}`);
  }
  return found;
}
