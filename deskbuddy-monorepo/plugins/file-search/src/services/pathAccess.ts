import { lstat, realpath } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import path from 'node:path';
import { isCaseInsensitivePath, isHiddenOrSystemPath, isPathInside, normalizePath, validatePathAccess } from '@deskbuddy/core';
import type { ErrorCode } from '@deskbuddy/types';
import { NO_AUTHORIZED_DIRS_MESSAGE } from '../constants';
import { getNodeErrorCode } from '../errors';

/** 已解析并校验通过的目标路径信息 */
export interface PathTarget {
  /** 词法规范化后的路径（正斜杠、盘符大写） */
  lexicalPath: string;
  /** 命中的授权根（词法规范化） */
  matchedRoot: string;
  /** 真实路径（解析符号链接后，OS 原生格式） */
  realPath: string;
  /** 真实授权根（解析符号链接后，OS 原生格式） */
  realRoot: string;
  /** 用于展示的 OS 原生解析路径 */
  displayPath: string;
  /** 目标 lstat 结果 */
  stats: Stats;
  kind: 'file' | 'directory' | 'other';
}

export type PathAccessOutcome =
  | { ok: true; target: PathTarget }
  | { ok: false; code: ErrorCode; message: string };

function lexicalDenyMessage(reason: string | undefined): string {
  switch (reason) {
    case 'empty':
      return '路径不能为空';
    case 'not_absolute':
      return '路径必须是绝对路径，且位于已授权目录内';
    case 'null_byte':
      return '路径包含非法字符';
    case 'hidden_or_system':
      return '不允许访问隐藏或系统目录';
    case 'not_authorized':
    default:
      return '该路径不在已授权目录内';
  }
}

function realpathFailure(error: unknown, subject: string): { code: ErrorCode; message: string } {
  const code = getNodeErrorCode(error);
  if (code === 'EACCES' || code === 'EPERM') {
    return { code: 'PERMISSION_DENIED', message: `没有权限访问${subject}` };
  }
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return { code: 'PLUGIN_FAILED', message: `${subject}不存在或无法访问` };
  }
  if (code === 'ELOOP') {
    return { code: 'PLUGIN_FAILED', message: '路径中的符号链接层级过多，无法解析' };
  }
  return { code: 'PLUGIN_FAILED', message: `无法访问${subject}` };
}

/**
 * 校验并解析一个位于授权目录内的路径：
 * 1. 词法层：validatePathAccess（绝对路径、白名单前缀、隐藏/系统目录）；
 * 2. 真实路径层：对目标与命中的授权根分别 realpath，确认目标真实路径仍位于真实授权根内；
 * 3. 二次隐藏检查：真实路径相对授权根的后缀同样不得落入隐藏/系统目录；
 * 4. lstat 获取类型（file / directory / other）。
 *
 * 不跟随指向授权目录之外的符号链接；指向授权目录内部的符号链接允许，并返回真实路径。
 */
export async function resolveAuthorizedTarget(
  candidate: string,
  authorizedDirs: string[],
): Promise<PathAccessOutcome> {
  if (!Array.isArray(authorizedDirs) || authorizedDirs.length === 0) {
    return { ok: false, code: 'PERMISSION_DENIED', message: NO_AUTHORIZED_DIRS_MESSAGE };
  }

  const lexical = validatePathAccess(candidate, authorizedDirs);
  if (!lexical.allowed || !lexical.matchedRoot) {
    return { ok: false, code: 'PERMISSION_DENIED', message: lexicalDenyMessage(lexical.reason) };
  }

  let realRoot: string;
  try {
    realRoot = await realpath(lexical.matchedRoot);
  } catch (error) {
    return { ok: false, ...realpathFailure(error, '授权目录') };
  }

  let realPath: string;
  try {
    realPath = await realpath(lexical.normalizedPath);
  } catch (error) {
    const failure = realpathFailure(error, '目标路径');
    return { ok: false, ...failure };
  }

  if (!isPathInside(realRoot, realPath)) {
    return { ok: false, code: 'PERMISSION_DENIED', message: '该路径指向授权目录之外' };
  }

  // 真实路径相对授权根的后缀仍需通过隐藏/系统目录检查（防止普通名称软链接指向隐藏目录）
  const relativeReal = path.relative(realRoot, realPath);
  if (relativeReal === '..' || relativeReal.startsWith(`..${path.sep}`)) {
    return { ok: false, code: 'PERMISSION_DENIED', message: '该路径指向授权目录之外' };
  }
  if (relativeReal.length > 0 && isHiddenOrSystemPath(relativeReal)) {
    return { ok: false, code: 'PERMISSION_DENIED', message: '不允许访问隐藏或系统目录' };
  }

  let stats: Stats;
  try {
    stats = await lstat(realPath);
  } catch (error) {
    const code = getNodeErrorCode(error);
    if (code === 'EACCES' || code === 'EPERM') {
      return { ok: false, code: 'PERMISSION_DENIED', message: '没有权限访问目标路径' };
    }
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { ok: false, code: 'PLUGIN_FAILED', message: '目标路径不存在或无法访问' };
    }
    return { ok: false, code: 'PLUGIN_FAILED', message: '无法访问目标路径' };
  }

  const kind: PathTarget['kind'] = stats.isFile() ? 'file' : stats.isDirectory() ? 'directory' : 'other';
  return {
    ok: true,
    target: {
      lexicalPath: lexical.normalizedPath,
      matchedRoot: lexical.matchedRoot,
      realPath,
      realRoot,
      displayPath: path.resolve(lexical.normalizedPath),
      stats,
      kind,
    },
  };
}

/** 生成用于去重比较的路径键（Windows/UNC 大小写不敏感） */
export function pathComparisonKey(input: string): string {
  const normalized = normalizePath(input);
  return isCaseInsensitivePath(normalized) ? normalized.toLowerCase() : normalized;
}
