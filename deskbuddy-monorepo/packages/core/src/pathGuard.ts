/**
 * 纯字符串路径安全工具（不触碰文件系统）。
 * 覆盖：规范化、绝对路径判定、前缀越权判定、隐藏/系统目录判定、白名单校验与文件名清洗。
 */

export type PathAccessReason = 'empty' | 'not_absolute' | 'null_byte' | 'hidden_or_system' | 'not_authorized';

export interface PathAccessResult {
  allowed: boolean;
  normalizedPath: string;
  matchedRoot?: string;
  reason?: PathAccessReason;
}

export interface PathAccessOptions {
  caseInsensitive?: boolean;
  allowHidden?: boolean;
}

/** 默认排除的隐藏/系统目录名（小写） */
const HIDDEN_SYSTEM_NAMES: ReadonlySet<string> = new Set([
  'windows',
  'system32',
  'syswow64',
  'program files',
  'program files (x86)',
  'programdata',
  '$recycle.bin',
  'system volume information',
  'recovery',
  'boot',
  'appdata',
  'documents and settings',
  '$winreagent',
  'config.msi',
  'perflogs',
  'msocache',
  'onedrivetemp',
  'application data',
  'local settings',
  'pagefile.sys',
  'hiberfil.sys',
  'swapfile.sys',
  'ntuser.dat',
  'ntuser.ini',
]);

const RESERVED_WINDOWS_NAMES: ReadonlySet<string> = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

/**
 * 词法级路径规范化：
 * - 反斜杠转正斜杠，折叠重复斜杠；
 * - 解析 "." 与 ".."（绝对路径不会越过根，相对路径保留前导 ".."）；
 * - 盘符统一大写并补全为 "C:/"；去除尾部斜杠（根路径除外）。
 */
export function normalizePath(input: string): string {
  if (typeof input !== 'string' || input.length === 0) return '';
  const replaced = input.replace(/\\/g, '/');

  // UNC 路径：//server/share/...
  if (replaced.startsWith('//')) {
    const segments = resolveSegments(replaced.slice(2).split('/'), 2);
    return segments.length > 0 ? `//${segments.join('/')}` : '//';
  }

  // Windows 盘符路径
  const driveMatch = /^([a-zA-Z]):(?:\/|$)/.exec(replaced);
  if (driveMatch) {
    const drive = (driveMatch[1] ?? '').toUpperCase();
    const rest = replaced.slice(2);
    const segments = resolveSegments(rest.split('/'), 0);
    return `${drive}:/${segments.join('/')}`;
  }

  // POSIX 绝对路径
  if (replaced.startsWith('/')) {
    const segments = resolveSegments(replaced.split('/'), 0);
    return `/${segments.join('/')}`;
  }

  // 相对路径
  const segments = resolveSegments(replaced.split('/'), -1);
  if (segments.length === 0) {
    return input === '' ? '' : '.';
  }
  return segments.join('/');
}

/**
 * 解析路径片段并消解 "." / ".."。
 * @param floor 绝对路径为 0（不允许越过根）；UNC 为 2（保留 server/share）；相对路径为 -1（保留前导 ".."）
 */
function resolveSegments(rawSegments: string[], floor: number): string[] {
  const stack: string[] = [];
  for (const segment of rawSegments) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (floor < 0) {
        // 相对路径：若栈顶是普通目录则回退，否则保留 ".."
        if (stack.length > 0 && stack[stack.length - 1] !== '..') {
          stack.pop();
        } else {
          stack.push('..');
        }
      } else if (stack.length > floor) {
        stack.pop();
      }
      continue;
    }
    stack.push(segment);
  }
  return stack;
}

/** 是否为绝对路径（POSIX "/"、"\" 开头，或带盘符） */
export function isAbsolutePath(input: string): boolean {
  if (typeof input !== 'string' || input.length === 0) return false;
  if (/^[a-zA-Z]:/.test(input)) return true;
  return input.startsWith('/') || input.startsWith('\\');
}

/** 是否应按大小写不敏感比较（盘符路径或 UNC 视为 Windows 风格） */
export function isCaseInsensitivePath(path: string): boolean {
  if (typeof path !== 'string' || path.length === 0) return false;
  if (/^[a-zA-Z]:/.test(path)) return true;
  return path.startsWith('//') || path.startsWith('\\\\');
}

function stripTrailingSlashExceptRoot(normalized: string): string {
  if (normalized === '/' || /^[a-zA-Z]:\/$/.test(normalized)) return normalized;
  if (normalized.endsWith('/')) {
    return normalized.replace(/\/+$/, '');
  }
  return normalized;
}

function pathSegments(normalized: string): string[] {
  const withoutDrive = /^[a-zA-Z]:/.test(normalized) ? normalized.slice(2) : normalized;
  const withoutLeading = withoutDrive.replace(/^\/+/, '');
  return withoutLeading.split('/').filter((segment) => segment.length > 0 && segment !== '.');
}

/**
 * 判断 candidate 是否位于 root 之内（词法规范化后按路径段前缀比较）。
 * candidate === root 返回 true；"C:/data2" 不属于 "C:/data"。
 */
export function isPathInside(root: string, candidate: string, opts?: { caseInsensitive?: boolean }): boolean {
  if (typeof root !== 'string' || typeof candidate !== 'string') return false;
  const normalizedRoot = normalizePath(root);
  const normalizedCandidate = normalizePath(candidate);
  if (normalizedRoot.length === 0 || normalizedCandidate.length === 0) return false;

  const caseInsensitive =
    opts?.caseInsensitive ?? (isCaseInsensitivePath(normalizedRoot) || isCaseInsensitivePath(normalizedCandidate));
  const fold = (value: string): string => (caseInsensitive ? value.toLowerCase() : value);
  const rootFolded = fold(normalizedRoot);
  const candidateFolded = fold(normalizedCandidate);

  if (rootFolded === candidateFolded) return true;

  // 根为 "/"：所有 POSIX 绝对路径都在其内
  if (rootFolded === '/') {
    return candidateFolded.startsWith('/');
  }

  const rootPrefix = stripTrailingSlashExceptRoot(rootFolded);
  // 盘符根 "C:/" 已自带斜杠，避免拼出 "C://" 导致根下路径全部判定越权
  const prefix = rootPrefix.endsWith('/') ? rootPrefix : `${rootPrefix}/`;
  return candidateFolded.startsWith(prefix);
}

function isHiddenSystemSegment(segment: string): boolean {
  if (segment.length === 0 || segment === '.' || segment === '..') return false;
  if (segment.startsWith('.')) return true;
  const lower = segment.toLowerCase().replace(/[. ]+$/, '');
  return HIDDEN_SYSTEM_NAMES.has(lower);
}

/** 判断路径是否包含隐藏目录或系统目录片段（盘符片段如 "C:" 不参与判定） */
export function isHiddenOrSystemPath(input: string): boolean {
  if (typeof input !== 'string' || input.length === 0) return false;
  const normalized = normalizePath(input);
  const segments = pathSegments(normalized);
  return segments.some(isHiddenSystemSegment);
}

/**
 * 校验候选路径是否允许访问：
 * 1. 先检查空字节；
 * 2. 空路径 / 非绝对路径拒绝；
 * 3. 必须位于某个授权目录内；
 * 4. 相对授权根之后的路径片段不得包含隐藏/系统目录（allowHidden 可放行）。
 * 授权根自身允许访问（即候选等于授权根）。
 */
export function validatePathAccess(
  candidate: string,
  authorizedDirs: string[],
  opts: PathAccessOptions = {},
): PathAccessResult {
  if (typeof candidate === 'string' && candidate.includes('\0')) {
    return { allowed: false, normalizedPath: normalizePath(candidate), reason: 'null_byte' };
  }
  if (typeof candidate !== 'string' || candidate.trim().length === 0) {
    return { allowed: false, normalizedPath: '', reason: 'empty' };
  }
  const normalizedCandidate = normalizePath(candidate);
  if (!isAbsolutePath(candidate)) {
    return { allowed: false, normalizedPath: normalizedCandidate, reason: 'not_absolute' };
  }

  const candidates: string[] = [];
  if (Array.isArray(authorizedDirs)) {
    for (const dir of authorizedDirs) {
      if (typeof dir !== 'string' || dir.trim().length === 0 || !isAbsolutePath(dir)) continue;
      candidates.push(normalizePath(dir));
    }
  }

  // 选择最深的匹配授权根
  let matchedRoot: string | undefined;
  for (const root of candidates) {
    if (isPathInside(root, normalizedCandidate, opts)) {
      if (!matchedRoot || root.length > matchedRoot.length) {
        matchedRoot = root;
      }
    }
  }
  if (!matchedRoot) {
    return { allowed: false, normalizedPath: normalizedCandidate, reason: 'not_authorized' };
  }

  // 计算授权根内的相对后缀，仅对后缀做隐藏/系统目录判定
  const caseInsensitive =
    opts.caseInsensitive ?? (isCaseInsensitivePath(matchedRoot) || isCaseInsensitivePath(normalizedCandidate));
  const fold = (value: string): string => (caseInsensitive ? value.toLowerCase() : value);
  const rootBase = stripTrailingSlashExceptRoot(fold(matchedRoot));
  const candidateFolded = fold(normalizedCandidate);
  let suffix = '';
  if (candidateFolded !== rootBase) {
    if (rootBase === '/') {
      suffix = candidateFolded.slice(1);
    } else if (rootBase.endsWith('/')) {
      // 盘符根 "C:/" 本身以斜杠结尾，后缀直接从根长度处截取
      suffix = candidateFolded.slice(rootBase.length);
    } else {
      suffix = candidateFolded.slice(rootBase.length + 1);
    }
  }

  if (!opts.allowHidden && suffix.length > 0) {
    const suffixSegments = suffix.split('/').filter((segment) => segment.length > 0);
    if (suffixSegments.some(isHiddenSystemSegment)) {
      return {
        allowed: false,
        normalizedPath: normalizedCandidate,
        matchedRoot,
        reason: 'hidden_or_system',
      };
    }
  }

  return { allowed: true, normalizedPath: normalizedCandidate, matchedRoot };
}

/**
 * 清洗文件名（不改变目录）：
 * - 去除控制字符与 <>:"/\|?*；
 * - 去除首尾空白与末尾的点；
 * - Windows 保留设备名加 "_" 前缀；
 * - 限制 80 字符；清洗后为空则使用 fallback（默认 "untitled"）。
 */
export function sanitizeFileName(name: string, fallback = 'untitled'): string {
  const safeFallback = sanitizeFileNameCore(fallback) || 'untitled';
  if (typeof name !== 'string') return safeFallback;
  const cleaned = sanitizeFileNameCore(name);
  return cleaned.length > 0 ? cleaned : safeFallback;
}

function sanitizeFileNameCore(raw: string): string {
  if (typeof raw !== 'string') return '';
  // 控制字符（0x00-0x1F、0x7F）按码点过滤，避免使用含控制字符的正则
  let value = '';
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) continue;
    value += ch;
  }
  value = value.replace(/[<>:"/\\|?*]/g, '').trim();
  // 去掉末尾的点和空格（Windows 不允许）
  value = value.replace(/[. ]+$/g, '').trim();
  if (value.length === 0) return '';

  // 保留设备名判定基于首个点之前的部分
  const base = (value.split('.')[0] ?? '').trim().toUpperCase();
  if (RESERVED_WINDOWS_NAMES.has(base)) {
    value = `_${value}`;
  }

  if (value.length > 80) {
    value = value.slice(0, 80).replace(/[. ]+$/g, '').trim();
  }
  return value;
}
