import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import type { Dirent, Stats } from 'node:fs';
import path from 'node:path';
import { isAbsolutePath, isHiddenOrSystemPath, matchesFileFilter, pruneAuthorizedDirs, sortFileMeta } from '@deskbuddy/core';
import type { DirectoryListingData, FileMeta, FileSearchFilter } from '@deskbuddy/types';
import { MAX_DIRECTORY_ENTRIES, MAX_SCANNED_ENTRIES, MAX_SEARCH_DEPTH } from '../constants';
import { createAbortError, toFileSearchError } from '../errors';
import type { ListDirectoryOptions, SearchFilesOptions, SearchFilesServiceResult } from '../types';
import { logWarn } from './host';
import { pathComparisonKey } from './pathAccess';
import { clampSearchLimit } from './searchLimit';

function ensureNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw createAbortError();
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return '未知错误';
}

function compareNames(a: string, b: string): number {
  const an = a.toLowerCase();
  const bn = b.toLowerCase();
  if (an < bn) return -1;
  if (an > bn) return 1;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function resolveNonNegativeInt(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const int = Math.trunc(value);
  return int < 0 ? 0 : int;
}

/** 由文件名与 stat 信息构造 FileMeta（目录扩展名为空字符串） */
export function buildFileMeta(
  name: string,
  fullPath: string,
  stats: Pick<Stats, 'size' | 'mtimeMs'>,
  isDirectory: boolean,
): FileMeta {
  return {
    name,
    path: fullPath,
    extension: isDirectory ? '' : path.extname(name).slice(1).toLowerCase(),
    size: Number.isFinite(stats.size) ? stats.size : 0,
    modifiedAt: Number.isFinite(stats.mtimeMs) ? stats.mtimeMs : 0,
    isDirectory,
  };
}

/** 目录浏览排序：目录在前，同类按名称升序（忽略大小写，原文兜底） */
export function compareDirectoryEntries(a: FileMeta, b: FileMeta): number {
  if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
  const byName = compareNames(a.name, b.name);
  if (byName !== 0) return byName;
  if (a.path < b.path) return -1;
  if (a.path > b.path) return 1;
  return 0;
}

/** 校验并解析授权根为真实扫描目录（缺失/非目录/非绝对路径跳过并告警，去重） */
async function prepareSearchRoots(roots: string[], options: SearchFilesOptions): Promise<string[]> {
  const logger = options.logger;
  const prepared: string[] = [];
  const seen = new Set<string>();
  const list = Array.isArray(roots) ? roots : [];

  for (const raw of list) {
    ensureNotAborted(options.signal);
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      logWarn(logger, '跳过空的授权目录', { root: raw });
      continue;
    }
    if (!isAbsolutePath(raw)) {
      logWarn(logger, '跳过非绝对路径的授权目录', { root: raw });
      continue;
    }

    let stats: Stats;
    try {
      stats = await stat(raw);
    } catch (error) {
      logWarn(logger, '跳过不可用的授权目录', { root: raw, reason: describeError(error) });
      continue;
    }
    if (!stats.isDirectory()) {
      logWarn(logger, '跳过非目录的授权路径', { root: raw });
      continue;
    }

    let realRoot: string;
    try {
      realRoot = await realpath(raw);
    } catch (error) {
      logWarn(logger, '解析授权目录真实路径失败', { root: raw, reason: describeError(error) });
      continue;
    }

    const key = pathComparisonKey(realRoot);
    if (seen.has(key)) continue;
    seen.add(key);
    // 授权根由用户显式授权，可信；以 realpath 作为扫描根，避免符号链接歧义
    prepared.push(realRoot);
  }
  // 裁剪被更广授权根覆盖的普通子目录，避免重叠根重复扫描；隐藏/系统路径特例根保留
  return pruneAuthorizedDirs(prepared);
}

/**
 * 在给定目录集合内递归搜索文件：
 * - 跳过符号链接（不跟随）、隐藏/系统目录与文件；
 * - 最大深度 12、最多扫描 20000 个条目（可通过 options 覆盖）；
 * - 按 filter 过滤，排序后截断到 limit（1~100）。
 * 取消时抛出 CHAT_CANCELLED 的 FileSearchError。
 */
export async function searchFilesInDirs(
  roots: string[],
  filter: FileSearchFilter,
  limit: number,
  options: SearchFilesOptions = {},
): Promise<SearchFilesServiceResult> {
  ensureNotAborted(options.signal);
  const logger = options.logger;
  const preparedRoots = await prepareSearchRoots(roots, options);
  ensureNotAborted(options.signal);

  const maxDepth = resolveNonNegativeInt(options.maxDepth, MAX_SEARCH_DEPTH);
  const maxScannedEntries = resolveNonNegativeInt(options.maxScannedEntries, MAX_SCANNED_ENTRIES);
  const safeFilter: FileSearchFilter = filter ?? {};

  const matched: FileMeta[] = [];
  const seenFiles = new Set<string>();
  let scanned = 0;
  let capReached = false;

  const rootCount = preparedRoots.length;
  for (let rootIndex = 0; rootIndex < rootCount; rootIndex += 1) {
    const root = preparedRoots[rootIndex];
    if (!root) continue;
    if (scanned >= maxScannedEntries) {
      capReached = true;
      break;
    }
    ensureNotAborted(options.signal);

    // 按剩余根数公平分配扫描预算，避免首个大根（如 C:\）耗尽全局上限导致后续根完全不被扫描
    const remainingRoots = Math.max(1, rootCount - rootIndex);
    const rootBudget = Math.max(1, Math.ceil((maxScannedEntries - scanned) / remainingRoots));
    const rootLimit = Math.min(maxScannedEntries, scanned + rootBudget);
    let rootTruncated = false;

    const queue: { dir: string; relative: string; depth: number }[] = [{ dir: root, relative: '', depth: 0 }];
    let head = 0;

    while (head < queue.length) {
      ensureNotAborted(options.signal);
      if (scanned >= rootLimit) {
        rootTruncated = true;
        break;
      }
      const current = queue[head];
      head += 1;
      if (!current) break;

      let dirents: Dirent[];
      try {
        dirents = await readdir(current.dir, { withFileTypes: true });
      } catch (error) {
        logWarn(logger, '跳过无法读取的目录', { dir: current.dir, reason: describeError(error) });
        continue;
      }
      // 排序保证扫描顺序、截断结果与平台目录枚举顺序无关
      dirents.sort((a, b) => compareNames(a.name, b.name));

      for (const dirent of dirents) {
        ensureNotAborted(options.signal);
        if (scanned >= rootLimit) {
          rootTruncated = true;
          break;
        }
        scanned += 1;

        // 符号链接一律跳过，避免越权与循环
        if (dirent.isSymbolicLink()) continue;

        const relative = current.relative.length > 0 ? `${current.relative}/${dirent.name}` : dirent.name;
        if (isHiddenOrSystemPath(relative)) continue;

        const fullPath = path.join(current.dir, dirent.name);
        if (dirent.isDirectory()) {
          if (current.depth < maxDepth) {
            queue.push({ dir: fullPath, relative, depth: current.depth + 1 });
          }
          continue;
        }
        if (!dirent.isFile()) continue;

        let stats: Stats;
        try {
          stats = await lstat(fullPath);
        } catch {
          // 单个条目读取失败（权限/竞态）直接跳过
          continue;
        }
        if (!stats.isFile()) continue;

        const meta = buildFileMeta(dirent.name, fullPath, stats, false);
        if (!matchesFileFilter(meta, safeFilter)) continue;

        const key = pathComparisonKey(fullPath);
        if (seenFiles.has(key)) continue;
        seenFiles.add(key);
        matched.push(meta);
      }
    }

    if (rootTruncated) {
      if (scanned >= maxScannedEntries) capReached = true;
      logWarn(logger, '授权目录达到扫描配额上限，结果可能不完整', { root, rootBudget });
    }
  }

  if (capReached) {
    logWarn(logger, '已达到最大扫描条目上限，结果可能不完整', { maxScannedEntries });
  }
  ensureNotAborted(options.signal);

  const sorted = sortFileMeta(matched, options.sort ?? 'modified_desc');
  const total = sorted.length;
  const safeLimit = clampSearchLimit(limit);
  const files = sorted.slice(0, safeLimit);
  return { files, total, truncated: total > files.length };
}

/**
 * 列出指定目录的直接子项（目录在前、名称升序）：
 * - 跳过符号链接与隐藏/系统名称；
 * - 最多返回 200 条（可通过 options.maxEntries 覆盖），total 为截断前总数。
 */
export async function listDirectoryEntries(
  dirPath: string,
  options: ListDirectoryOptions = {},
): Promise<DirectoryListingData> {
  ensureNotAborted(options.signal);
  const root = path.resolve(dirPath);

  let dirents: Dirent[];
  try {
    dirents = await readdir(root, { withFileTypes: true });
  } catch (error) {
    throw toFileSearchError(error, {
      permission: '没有权限读取该目录',
      notFound: '目录不存在或无法访问',
      failed: '读取目录失败',
    });
  }
  ensureNotAborted(options.signal);
  dirents.sort((a, b) => compareNames(a.name, b.name));

  const entries: FileMeta[] = [];
  for (const dirent of dirents) {
    ensureNotAborted(options.signal);
    if (dirent.isSymbolicLink()) continue;
    if (isHiddenOrSystemPath(dirent.name)) continue;

    const fullPath = path.join(root, dirent.name);
    let stats: Stats;
    try {
      stats = await lstat(fullPath);
    } catch {
      // 单个条目读取失败（权限/竞态）直接跳过
      continue;
    }
    if (stats.isSymbolicLink()) continue;
    const isDirectory = stats.isDirectory();
    if (!isDirectory && !stats.isFile()) continue;
    entries.push(buildFileMeta(dirent.name, fullPath, stats, isDirectory));
  }

  entries.sort(compareDirectoryEntries);
  const maxEntries = resolveNonNegativeInt(options.maxEntries, MAX_DIRECTORY_ENTRIES);
  const total = entries.length;
  const limited = entries.slice(0, maxEntries);
  return { entries: limited, path: root, total, truncated: total > limited.length };
}

/**
 * 将已授权根目录本身作为条目列出（用于 list_directory 省略 path）：
 * 仅保留存在且为目录的授权根，缺失项跳过并告警。
 */
export async function listAuthorizedRoots(
  authorizedDirs: string[],
  options: ListDirectoryOptions = {},
): Promise<DirectoryListingData> {
  ensureNotAborted(options.signal);
  const logger = options.logger;
  const entries: FileMeta[] = [];
  const resolvedDirs: string[] = [];
  const list = Array.isArray(authorizedDirs) ? authorizedDirs : [];

  for (const raw of list) {
    ensureNotAborted(options.signal);
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      logWarn(logger, '跳过空的授权目录', { root: raw });
      continue;
    }
    if (!isAbsolutePath(raw)) {
      logWarn(logger, '跳过非绝对路径的授权目录', { root: raw });
      continue;
    }
    resolvedDirs.push(path.resolve(raw));
  }

  // 根列表仅展示顶层授权根：C:\ 与 C:\Users\x 并存时不再重复列出/扫描子根
  const pruned = pruneAuthorizedDirs(resolvedDirs);
  for (const resolved of pruned) {
    ensureNotAborted(options.signal);
    let stats: Stats;
    try {
      stats = await stat(resolved);
    } catch (error) {
      logWarn(logger, '跳过不可用的授权目录', { root: resolved, reason: describeError(error) });
      continue;
    }
    if (!stats.isDirectory()) {
      logWarn(logger, '跳过非目录的授权路径', { root: resolved });
      continue;
    }
    const name = path.basename(resolved).length > 0 ? path.basename(resolved) : resolved;
    entries.push(buildFileMeta(name, resolved, stats, true));
  }

  entries.sort(compareDirectoryEntries);
  ensureNotAborted(options.signal);
  return { entries, path: '', total: entries.length, truncated: false };
}
