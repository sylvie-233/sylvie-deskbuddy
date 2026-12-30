import { fileSearchPlugin } from './plugin';

export { fileSearchPlugin, fileSearchManifest, executeFileSearchTool } from './plugin';
export default fileSearchPlugin;

export {
  CANCELED_MESSAGE,
  DEFAULT_MAX_RESULTS,
  EMPTY_SEARCH_MESSAGE,
  MAX_DIRECTORY_ENTRIES,
  MAX_SCANNED_ENTRIES,
  MAX_SEARCH_DEPTH,
  MAX_SEARCH_LIMIT,
  MIN_SEARCH_LIMIT,
  NO_AUTHORIZED_DIRS_MESSAGE,
  OPEN_FILE_FAILED_MESSAGE,
  OPEN_FOLDER_FAILED_MESSAGE,
  OPEN_FOLDER_SUCCESS_MESSAGE,
  PLUGIN_CARDS,
  PLUGIN_DESCRIPTION,
  PLUGIN_ENTRY,
  PLUGIN_ID,
  PLUGIN_NAME,
  PLUGIN_PERMISSIONS,
  PLUGIN_VERSION,
  SETTING_MAX_RESULTS,
  TOOL_NAMES,
} from './constants';
export type { FileSearchToolName } from './constants';

export type {
  ListDirectoryArgs,
  ListDirectoryOptions,
  OpenPathArgs,
  SearchFilesArgs,
  SearchFilesOptions,
  SearchFilesServiceResult,
} from './types';

export { FileSearchError, createAbortError, getNodeErrorCode, isAbortError } from './errors';

export { resolveAuthorizedDirs } from './services/host';
export {
  buildFileMeta,
  compareDirectoryEntries,
  listAuthorizedRoots,
  listDirectoryEntries,
  searchFilesInDirs,
} from './services/fileSearchService';
export type { PathAccessOutcome, PathTarget } from './services/pathAccess';
export { pathComparisonKey, resolveAuthorizedTarget } from './services/pathAccess';
export { clampSearchLimit, resolveSearchLimit } from './services/searchLimit';

export { executeListDirectory } from './tools/listDirectory';
export { executeOpenFile } from './tools/openFile';
export { executeOpenFolder } from './tools/openFolder';
export { executeSearchFiles } from './tools/searchFiles';
export {
  LIST_DIRECTORY_TOOL,
  OPEN_FILE_TOOL,
  OPEN_FOLDER_TOOL,
  SEARCH_FILES_TOOL,
  TOOL_DEFINITION_MAP,
  TOOL_DEFINITIONS,
} from './tools/schemas';
