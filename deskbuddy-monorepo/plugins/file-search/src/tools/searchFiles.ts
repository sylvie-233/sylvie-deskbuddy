import type { FileSearchData, FileSearchFilter, PluginContext, PluginResult } from '@deskbuddy/types';
import { EMPTY_SEARCH_MESSAGE, NO_AUTHORIZED_DIRS_MESSAGE, TOOL_NAMES } from '../constants';
import { searchFilesInDirs } from '../services/fileSearchService';
import { resolveAuthorizedTarget } from '../services/pathAccess';
import { resolveSearchLimit } from '../services/searchLimit';
import type { SearchFilesArgs } from '../types';
import { errorResult } from './resultHelpers';

/** 执行 search_files 工具 */
export async function executeSearchFiles(
  args: SearchFilesArgs,
  context: PluginContext,
  authorizedDirs: string[],
): Promise<PluginResult<FileSearchData | null>> {
  const tool = TOOL_NAMES.searchFiles;

  if (authorizedDirs.length === 0) {
    return errorResult(tool, 'PERMISSION_DENIED', NO_AUTHORIZED_DIRS_MESSAGE);
  }

  // 指定 directory 时：先词法校验 + realpath 验证仍在授权根内，再作为唯一扫描根
  const rawDirectory =
    typeof args.directory === 'string' && args.directory.trim().length > 0 ? args.directory : undefined;
  let roots: string[];
  if (rawDirectory !== undefined) {
    const outcome = await resolveAuthorizedTarget(rawDirectory, authorizedDirs);
    if (!outcome.ok) return errorResult(tool, outcome.code, outcome.message);
    if (outcome.target.kind !== 'directory') {
      return errorResult(tool, 'PLUGIN_FAILED', '指定路径不是目录，无法搜索');
    }
    roots = [outcome.target.realPath];
  } else {
    roots = authorizedDirs;
  }

  const limit = resolveSearchLimit(args.limit, context.pluginSettings);
  const filter: FileSearchFilter = {};
  if (typeof args.query === 'string') filter.query = args.query;
  if (Array.isArray(args.extensions)) filter.extensions = args.extensions;
  if (args.timeRange !== undefined) filter.timeRange = args.timeRange;
  if (args.sizeRange !== undefined) filter.sizeRange = args.sizeRange;

  const result = await searchFilesInDirs(roots, filter, limit, {
    signal: context.signal,
    logger: context.logger,
    sort: args.sort ?? 'modified_desc',
  });

  if (result.total === 0) {
    return {
      ok: true,
      tool,
      data: { files: [], total: 0, truncated: false },
      message: EMPTY_SEARCH_MESSAGE,
      cardType: 'file-list',
      state: { state: 'success', emotion: 'neutral' },
    };
  }

  const hasQuery = typeof args.query === 'string' && args.query.trim().length > 0;
  const message = `找到 ${result.total} 个匹配文件${
    result.truncated ? `（仅展示前 ${result.files.length} 条）` : ''
  }`;

  return {
    ok: true,
    tool,
    data: result,
    message,
    cardType: 'file-list',
    state: { state: 'success', emotion: hasQuery ? 'happy' : 'neutral' },
  };
}
