import type { DirectoryListingData, PluginContext, PluginResult } from '@deskbuddy/types';
import { MAX_DIRECTORY_ENTRIES, NO_AUTHORIZED_DIRS_MESSAGE, TOOL_NAMES } from '../constants';
import { listAuthorizedRoots, listDirectoryEntries } from '../services/fileSearchService';
import { resolveAuthorizedTarget } from '../services/pathAccess';
import type { ListDirectoryArgs } from '../types';
import { errorResult } from './resultHelpers';

/** 执行 list_directory 工具 */
export async function executeListDirectory(
  args: ListDirectoryArgs,
  context: PluginContext,
  authorizedDirs: string[],
): Promise<PluginResult<DirectoryListingData | null>> {
  const tool = TOOL_NAMES.listDirectory;
  const rawPath = typeof args.path === 'string' ? args.path : undefined;

  // 省略 path（或空白）时列出已授权根目录本身
  if (rawPath === undefined || rawPath.trim().length === 0) {
    const listing = await listAuthorizedRoots(authorizedDirs, {
      signal: context.signal,
      logger: context.logger,
    });
    return {
      ok: true,
      tool,
      data: listing,
      message: `目录下共有 ${listing.total} 项`,
      cardType: 'directory-list',
      state: { state: 'success', emotion: 'neutral' },
    };
  }

  if (authorizedDirs.length === 0) {
    return errorResult(tool, 'PERMISSION_DENIED', NO_AUTHORIZED_DIRS_MESSAGE);
  }

  const outcome = await resolveAuthorizedTarget(rawPath, authorizedDirs);
  if (!outcome.ok) return errorResult(tool, outcome.code, outcome.message);
  if (outcome.target.kind !== 'directory') {
    return errorResult(tool, 'PLUGIN_FAILED', '该路径不是目录，无法浏览');
  }

  const listing = await listDirectoryEntries(outcome.target.realPath, {
    signal: context.signal,
    logger: context.logger,
    maxEntries: MAX_DIRECTORY_ENTRIES,
  });

  const data: DirectoryListingData = {
    entries: listing.entries,
    path: outcome.target.displayPath,
    total: listing.total,
    truncated: listing.truncated,
  };

  return {
    ok: true,
    tool,
    data,
    message: `目录下共有 ${listing.total} 项`,
    cardType: 'directory-list',
    state: { state: 'success', emotion: 'neutral' },
  };
}
