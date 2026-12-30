import { MEMORY_TAG_MAX_COUNT, MEMORY_TAG_MAX_LENGTH } from './constants';

/**
 * 规范化记忆标签：
 * - 去除首尾空白，丢弃空串与非字符串项；
 * - 大小写不敏感去重（保留首次出现的写法与顺序）；
 * - 单个标签超过 32 字符截断，最多保留 12 个。
 */
export function normalizeTags(tags: readonly string[] | null | undefined): string[] {
  if (!Array.isArray(tags)) return [];

  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of tags) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (trimmed === '') continue;

    const clipped =
      trimmed.length > MEMORY_TAG_MAX_LENGTH
        ? trimmed.slice(0, MEMORY_TAG_MAX_LENGTH).trim()
        : trimmed;
    if (clipped === '') continue;

    const key = clipped.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clipped);

    if (result.length >= MEMORY_TAG_MAX_COUNT) break;
  }

  return result;
}
