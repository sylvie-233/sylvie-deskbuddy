/** 文件元数据 */
export interface FileMeta {
  name: string;
  path: string;
  extension: string;
  size: number;
  modifiedAt: number;
  isDirectory: boolean;
}

export interface FileTimeRange {
  from?: number;
  to?: number;
}

export interface FileSizeRange {
  min?: number;
  max?: number;
}

export interface FileSearchFilter {
  query?: string;
  extensions?: string[];
  timeRange?: FileTimeRange;
  sizeRange?: FileSizeRange;
  limit?: number;
}

export interface FileSearchData {
  files: FileMeta[];
  total: number;
  truncated: boolean;
}

export interface DirectoryListingData {
  entries: FileMeta[];
  path: string;
  total: number;
  truncated: boolean;
}

export interface OpenPathData {
  opened: boolean;
}

/** 文档解析结果 */
export interface DocumentParseResult {
  fileName: string;
  path: string;
  extension: string;
  text: string;
  metadata: Record<string, unknown>;
  truncated: boolean;
  unsupported: boolean;
}

export interface DocumentSummaryData {
  summary: string;
  sourcePath: string;
  fileName?: string;
  truncated?: boolean;
}

export interface NoteData {
  notePath: string;
  title?: string;
}

export interface TodoItem {
  id: string;
  text: string;
  dueAt?: number;
  done: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface TodoData {
  todoId: string;
  item?: TodoItem;
}

export interface NoteListData {
  notes: { name: string; path: string; size: number; modifiedAt: number }[];
}

export interface TodoListData {
  items: TodoItem[];
}

/** 联网搜索结果条目 */
export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  /** 可选来源/引擎标识 */
  source?: string;
}

/** 联网搜索结果卡片数据 */
export interface WebSearchData {
  query: string;
  provider: string;
  results: WebSearchResultItem[];
}

/** 网页读取卡片数据 */
export interface WebPageData {
  url: string;
  finalUrl: string;
  title: string;
  contentType: string;
  text: string;
  truncated: boolean;
  fetchedAt: number;
}
