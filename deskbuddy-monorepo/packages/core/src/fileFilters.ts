import type { FileMeta, FileSearchFilter } from '@deskbuddy/types';

export type FileSortMode = 'modified_desc' | 'modified_asc' | 'name_asc' | 'size_desc';

/** 扩展名规范化：去空白、小写、去前导点、去重、丢弃空项 */
export function normalizeExtensions(list?: string[]): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const cleaned = raw.trim().toLowerCase().replace(/^\.+/, '');
    if (cleaned.length === 0 || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

function normalizeExtension(ext: string | undefined): string {
  if (typeof ext !== 'string') return '';
  return ext.trim().toLowerCase().replace(/^\.+/, '');
}

/**
 * 判断文件元数据是否匹配筛选条件：
 * - 目录永远不匹配；
 * - query 按空白拆词，每个词都必须包含在文件名（小写）中；
 * - extensions 为空表示不限扩展名；时间/大小区间均为闭区间。
 */
export function matchesFileFilter(meta: FileMeta, filter: FileSearchFilter): boolean {
  if (!meta || meta.isDirectory) return false;
  const safeFilter = filter ?? {};

  const query = typeof safeFilter.query === 'string' ? safeFilter.query.trim().toLowerCase() : '';
  if (query.length > 0) {
    const tokens = query.split(/\s+/).filter((token) => token.length > 0);
    const name = (meta.name ?? '').toLowerCase();
    for (const token of tokens) {
      if (!name.includes(token)) return false;
    }
  }

  const extensions = normalizeExtensions(safeFilter.extensions);
  if (extensions.length > 0) {
    const ext = normalizeExtension(meta.extension);
    if (!extensions.includes(ext)) return false;
  }

  const timeRange = safeFilter.timeRange;
  if (timeRange) {
    const from = timeRange.from;
    const to = timeRange.to;
    if (typeof from === 'number' && Number.isFinite(from) && meta.modifiedAt < from) return false;
    if (typeof to === 'number' && Number.isFinite(to) && meta.modifiedAt > to) return false;
  }

  const sizeRange = safeFilter.sizeRange;
  if (sizeRange) {
    const min = sizeRange.min;
    const max = sizeRange.max;
    if (typeof min === 'number' && Number.isFinite(min) && meta.size < min) return false;
    if (typeof max === 'number' && Number.isFinite(max) && meta.size > max) return false;
  }

  return true;
}

function compareName(a: FileMeta, b: FileMeta): number {
  const an = (a.name ?? '').toLowerCase();
  const bn = (b.name ?? '').toLowerCase();
  if (an < bn) return -1;
  if (an > bn) return 1;
  const ar = a.name ?? '';
  const br = b.name ?? '';
  if (ar < br) return -1;
  if (ar > br) return 1;
  const ap = a.path ?? '';
  const bp = b.path ?? '';
  if (ap < bp) return -1;
  if (ap > bp) return 1;
  return 0;
}

function compareNumber(a: number, b: number): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** 排序文件结果（返回新数组，不修改入参；同值时以文件名升序稳定兜底） */
export function sortFileMeta(files: FileMeta[], sort: FileSortMode = 'modified_desc'): FileMeta[] {
  if (!Array.isArray(files) || files.length === 0) return [];
  const copy = [...files];
  const comparator = (a: FileMeta, b: FileMeta): number => {
    switch (sort) {
      case 'modified_asc': {
        const diff = compareNumber(a.modifiedAt, b.modifiedAt);
        return diff !== 0 ? diff : compareName(a, b);
      }
      case 'name_asc':
        return compareName(a, b);
      case 'size_desc': {
        const diff = compareNumber(b.size, a.size);
        return diff !== 0 ? diff : compareName(a, b);
      }
      case 'modified_desc':
      default: {
        const diff = compareNumber(b.modifiedAt, a.modifiedAt);
        return diff !== 0 ? diff : compareName(a, b);
      }
    }
  };
  return copy.sort(comparator);
}

/** sortFileMeta 的别名（保持与调用方命名兼容） */
export function sortFileResults(files: FileMeta[], sort: FileSortMode = 'modified_desc'): FileMeta[] {
  return sortFileMeta(files, sort);
}
