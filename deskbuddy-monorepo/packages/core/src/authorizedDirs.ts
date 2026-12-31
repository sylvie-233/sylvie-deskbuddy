/**
 * 授权目录列表的纯规则工具：
 * - 去空白、按路径键去重（Windows/UNC 大小写不敏感）；
 * - 裁剪被更广授权根覆盖的普通子目录，避免重复扫描与根列表冗余；
 * - 隐藏/系统路径下的显式特例根（如 AppData 下的应用目录）必须保留，
 *   否则并入外层大根（如 C:\）后会被 pathGuard 的隐藏检查拦截。
 */
import { isCaseInsensitivePath, isHiddenOrSystemPath, isPathInside, normalizePath } from './pathGuard';

/** 生成授权目录去重/包含关系比较键（Windows/UNC 大小写不敏感） */
export function authorizedDirKey(dir: string): string {
  const normalized = normalizePath(dir.trim());
  return isCaseInsensitivePath(normalized) ? normalized.toLowerCase() : normalized;
}

/** 计算 dir 相对已确认包含它的 root 的后缀（盘符/UNC 大小写按需折叠，正斜杠） */
export function relativeAuthorizedSuffix(root: string, dir: string): string {
  const normalizedRoot = normalizePath(root);
  const normalizedDir = normalizePath(dir);
  const caseInsensitive =
    isCaseInsensitivePath(normalizedRoot) || isCaseInsensitivePath(normalizedDir);
  const fold = (value: string): string => (caseInsensitive ? value.toLowerCase() : value);
  const rootFolded = fold(normalizedRoot);
  const dirFolded = fold(normalizedDir);
  if (rootFolded === dirFolded) return '';
  if (rootFolded === '/') return dirFolded.slice(1);
  const prefixLength = rootFolded.endsWith('/') ? rootFolded.length : rootFolded.length + 1;
  return dirFolded.slice(prefixLength);
}

/** dir 位于 root 内且相对后缀落在隐藏/系统路径（需要作为更深特例根保留） */
function hasHiddenRelativeSuffix(root: string, dir: string): boolean {
  const suffix = relativeAuthorizedSuffix(root, dir);
  return suffix.length > 0 && isHiddenOrSystemPath(suffix);
}

/**
 * 裁剪冗余授权目录：
 * - 去空、去重；
 * - 被已有根包含且相对后缀不是隐藏/系统路径的条目跳过；
 * - 覆盖已有普通子目录的新根保留并移除冗余子目录；
 * - 隐藏/系统路径下的显式特例根始终保留；非绝对/畸形条目原样保留。
 */
export function pruneAuthorizedDirs(dirs: readonly string[]): string[] {
  const result: string[] = [];
  const source = Array.isArray(dirs) ? dirs : [];
  for (const raw of source) {
    if (typeof raw !== 'string') continue;
    const candidate = raw.trim();
    if (candidate.length === 0) continue;
    const covered = result.some(
      (existing) =>
        isPathInside(existing, candidate) && !hasHiddenRelativeSuffix(existing, candidate),
    );
    if (covered) continue;
    for (let i = result.length - 1; i >= 0; i -= 1) {
      const existing = result[i];
      if (existing === undefined || !isPathInside(candidate, existing)) continue;
      if (hasHiddenRelativeSuffix(candidate, existing)) continue;
      result.splice(i, 1);
    }
    result.push(candidate);
  }
  return result;
}

/**
 * 合并授权目录：先清理当前列表的冗余项；新增项已被现有授权（非隐藏后缀）覆盖则跳过，
 * 否则移除被新根覆盖的普通子目录（保留隐藏/系统路径特例根）并追加。
 */
export function mergeAuthorizedDirs(
  current: readonly string[],
  additions: readonly string[],
): { dirs: string[]; added: string[] } {
  const result = pruneAuthorizedDirs(current);
  const added: string[] = [];
  const sourceAdditions = Array.isArray(additions) ? additions : [];
  for (const raw of sourceAdditions) {
    if (typeof raw !== 'string') continue;
    const candidate = raw.trim();
    if (candidate.length === 0) continue;
    // 已由现有授权覆盖（含完全相等）；位于隐藏/系统路径下的特例根不视为已覆盖
    const covered = result.some(
      (existing) =>
        isPathInside(existing, candidate) && !hasHiddenRelativeSuffix(existing, candidate),
    );
    if (covered) continue;
    for (let i = result.length - 1; i >= 0; i -= 1) {
      const existing = result[i];
      if (existing === undefined || !isPathInside(candidate, existing)) continue;
      if (hasHiddenRelativeSuffix(candidate, existing)) continue;
      result.splice(i, 1);
    }
    result.push(candidate);
    added.push(candidate);
  }
  return { dirs: pruneAuthorizedDirs(result), added };
}
