import { useState } from 'react';
import type { ReactNode } from 'react';
import { isRecord } from '@deskbuddy/core';
import type {
  DirectoryListingData,
  DocumentSummaryData,
  FileMeta,
  FileSearchData,
  MemoryCategory,
  MemoryEntry,
  NoteData,
  NoteListData,
  PluginError,
  PluginResult,
  TodoData,
  TodoItem,
  TodoListData,
  WebPageData,
  WebSearchData,
  WebSearchResultItem,
} from '@deskbuddy/types';
import { errorMessageForCode } from './ChatPanel';
import {
  CheckIcon,
  CloseIcon,
  FileIcon,
  FolderIcon,
  SparkleIcon,
  TrashIcon,
} from './icons';

/** 结果卡片类型判别结果 */
export type CardKind =
  | 'file-list'
  | 'directory-list'
  | 'document-summary'
  | 'note'
  | 'note-list'
  | 'todo'
  | 'todo-list'
  | 'memory'
  | 'memory-list'
  | 'web-search'
  | 'web-page'
  | 'mcp-result'
  | 'error'
  | 'generic';

/** 记忆分类的中文标签 */
export const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  personality: '人格设定',
  preference: '用户偏好',
  fact: '事实约定',
};

const FILE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const;

function cx(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(' ');
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/** 字节数格式化为易读大小（1024 进制；非法或负数回退 0 B） */
export function formatFileSize(bytes: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < FILE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const unit = FILE_UNITS[unitIndex] ?? 'B';
  if (unitIndex === 0) return `${Math.round(value)} B`;
  return `${value.toFixed(1)} ${unit}`;
}

/** 时间戳格式化为 YYYY-MM-DD HH:mm（本地时区；非法值回退 —） */
export function formatDateTime(ts: number): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return '—';
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** 扩展名归一化为徽标文本（去点、大写；空值回退“文件”） */
export function fileExtensionLabel(ext: string): string {
  const cleaned =
    typeof ext === 'string'
      ? ext
          .trim()
          .replace(/^\.+/, '')
          .toUpperCase()
      : '';
  return cleaned.length > 0 ? cleaned : '文件';
}

/** 毫秒时长格式化为中文可读文本 */
export function formatDuration(ms: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '0 毫秒';
  if (ms < 1000) return `${Math.round(ms)} 毫秒`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} 秒`;
  if (ms < 3_600_000) {
    const minutes = Math.floor(ms / 60_000);
    const seconds = Math.round((ms % 60_000) / 1000);
    if (seconds === 60) return `${minutes + 1} 分 0 秒`;
    return `${minutes} 分 ${seconds} 秒`;
  }
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.round((ms % 3_600_000) / 60_000);
  if (minutes === 60) return `${hours + 1} 小时 0 分`;
  return `${hours} 小时 ${minutes} 分`;
}

function baseName(path: string): string {
  const cleaned = path.trim().replace(/[\\/]+$/, '');
  if (cleaned.length === 0) return '';
  const parts = cleaned.split(/[\\/]/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? cleaned;
}

function safeStringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    const json = JSON.stringify(value, null, 2);
    return typeof json === 'string' ? json : String(value);
  } catch {
    return String(value);
  }
}

function truncateText(text: string, max = 8000): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…（内容过长，已截断）`;
}

function normalizeFileMeta(raw: unknown): FileMeta | null {
  if (!isRecord(raw)) return null;
  const name = typeof raw.name === 'string' ? raw.name : '';
  const path = typeof raw.path === 'string' ? raw.path : '';
  if (name.length === 0 && path.length === 0) return null;
  return {
    name: name.length > 0 ? name : path,
    path: path.length > 0 ? path : name,
    extension: typeof raw.extension === 'string' ? raw.extension : '',
    size: typeof raw.size === 'number' && Number.isFinite(raw.size) ? raw.size : 0,
    modifiedAt:
      typeof raw.modifiedAt === 'number' && Number.isFinite(raw.modifiedAt) ? raw.modifiedAt : NaN,
    isDirectory: raw.isDirectory === true,
  };
}

function isFileLikeEntry(raw: unknown): boolean {
  if (!isRecord(raw)) return false;
  if (typeof raw.category === 'string' && typeof raw.content === 'string') return false;
  return (
    typeof raw.path === 'string' ||
    typeof raw.name === 'string' ||
    typeof raw.extension === 'string' ||
    typeof raw.isDirectory === 'boolean'
  );
}

const CARD_TYPE_MAP: Record<string, CardKind> = {
  'file-list': 'file-list',
  'file-search': 'file-list',
  'file-results': 'file-list',
  files: 'file-list',
  'directory-list': 'directory-list',
  directory: 'directory-list',
  'directory-listing': 'directory-list',
  'dir-list': 'directory-list',
  'document-summary': 'document-summary',
  'doc-summary': 'document-summary',
  summary: 'document-summary',
  note: 'note',
  'note-saved': 'note',
  'note-list': 'note-list',
  notes: 'note-list',
  todo: 'todo',
  'todo-list': 'todo-list',
  todos: 'todo-list',
  memory: 'memory',
  'memory-list': 'memory-list',
  memories: 'memory-list',
  'web-search': 'web-search',
  'web-results': 'web-search',
  'search-results': 'web-search',
  'web-page': 'web-page',
  'web-page-content': 'web-page',
  'mcp-result': 'mcp-result',
  'mcp-tool-result': 'mcp-result',
};

function normalizeCardType(cardType: unknown): string {
  if (typeof cardType !== 'string') return '';
  return cardType.trim().toLowerCase().replace(/[_\s]+/g, '-');
}

function resolveByTool(tool: string, data: unknown, hasSummary: boolean): CardKind | null {
  if (tool.length === 0) return null;
  switch (tool) {
    case 'search_files':
    case 'find_files':
    case 'file_search':
    case 'search_file':
      return 'file-list';
    case 'list_directory':
    case 'list_dir':
    case 'browse_directory':
      return 'directory-list';
    case 'summarize_document':
    case 'summarize':
      return hasSummary ? 'document-summary' : 'generic';
    case 'read_document':
      return hasSummary ? 'document-summary' : 'generic';
    case 'create_note':
    case 'save_note':
      return 'note';
    case 'list_notes':
      return 'note-list';
    case 'create_todo':
      return 'todo';
    case 'list_todos':
      return 'todo-list';
    case 'complete_todo':
    case 'delete_todo':
    case 'update_todo':
      return 'todo';
    case 'recall_memory':
    case 'list_memory':
    case 'list_memories':
      return 'memory-list';
    case 'remember_fact':
    case 'forget_memory':
      return 'memory';
    case 'web_search':
    case 'search_web':
      return 'web-search';
    case 'fetch_url':
    case 'read_url':
    case 'fetch_webpage':
      return 'web-page';
    default:
      break;
  }
  if (tool.includes('directory') || tool.includes('list_dir')) return 'directory-list';
  if (tool.includes('summar')) return hasSummary ? 'document-summary' : 'generic';
  if (tool.includes('note')) {
    return tool.includes('list') ? 'note-list' : 'note';
  }
  if (tool.includes('todo')) {
    if (tool.includes('list') || Array.isArray(asRecord(data).items)) return 'todo-list';
    return 'todo';
  }
  if (tool.includes('memor') || tool.includes('remember') || tool.includes('recall')) {
    if (tool.includes('recall') || tool.includes('list') || Array.isArray(asRecord(data).entries)) {
      return 'memory-list';
    }
    return 'memory';
  }
  if (tool.includes('file') && (tool.includes('search') || tool.includes('find'))) {
    return 'file-list';
  }
  return null;
}

function resolveByPlugin(
  pluginId: string,
  data: unknown,
  hasSummary: boolean,
): CardKind | null {
  if (pluginId.length === 0) return null;
  const record = asRecord(data);
  if (pluginId.includes('file')) {
    if (Array.isArray(record.files)) return 'file-list';
    if (Array.isArray(record.entries)) return 'directory-list';
    return null;
  }
  if (pluginId.includes('document') || pluginId.includes('summary')) {
    return hasSummary ? 'document-summary' : 'generic';
  }
  if (pluginId.includes('note')) {
    if (Array.isArray(record.notes)) return 'note-list';
    if (typeof record.notePath === 'string') return 'note';
    return null;
  }
  if (pluginId.includes('todo')) {
    if (Array.isArray(record.items)) return 'todo-list';
    if ('todoId' in record || 'item' in record) return 'todo';
    return null;
  }
  if (pluginId.includes('memor')) {
    if (Array.isArray(record.entries)) return 'memory-list';
    if (typeof record.content === 'string' && typeof record.category === 'string') {
      return 'memory';
    }
    return null;
  }
  if (pluginId.includes('web') || pluginId.includes('search')) {
    if (Array.isArray(record.results)) return 'web-search';
    if (typeof record.finalUrl === 'string' && typeof record.text === 'string') {
      return 'web-page';
    }
    return null;
  }
  if (pluginId.startsWith('mcp-')) {
    if (typeof record.text === 'string' && typeof record.tool === 'string') return 'mcp-result';
    return null;
  }
  return null;
}

function isMemoryEntryLike(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.content === 'string' &&
    typeof value.category === 'string'
  );
}

function resolveByData(data: unknown, hasSummary: boolean): CardKind {
  if (!isRecord(data)) return 'generic';
  if (Array.isArray(data.files)) return 'file-list';
  if (Array.isArray(data.notes)) return 'note-list';
  if (Array.isArray(data.results) && typeof data.query === 'string') return 'web-search';
  if (typeof data.finalUrl === 'string' && typeof data.text === 'string') return 'web-page';
  if (
    typeof data.text === 'string' &&
    typeof data.serverName === 'string' &&
    typeof data.tool === 'string'
  ) {
    return 'mcp-result';
  }
  if (hasSummary) return 'document-summary';
  if (Array.isArray(data.entries)) {
    if (typeof data.path === 'string') return 'directory-list';
    if (data.entries.some(isMemoryEntryLike)) return 'memory-list';
    if (data.entries.some(isFileLikeEntry)) return 'directory-list';
    return 'memory-list';
  }
  if (typeof data.notePath === 'string') return 'note';
  if (Array.isArray(data.items)) return 'todo-list';
  if (isMemoryEntryLike(data)) return 'memory';
  if ('todoId' in data || ('item' in data && isRecord(data.item))) return 'todo';
  return 'generic';
}

/**
 * 根据 cardType、工具名、插件 ID 与数据形状判别应渲染的结果卡片。
 * 失败结果统一判为 error 卡片，未知情况回退 generic。
 */
export function resolveCardKind(pluginId: string, tool: string, result: PluginResult): CardKind {
  if (!result || result.ok !== true) return 'error';

  const data = result.data;
  const hasSummary = isRecord(data) && typeof data.summary === 'string';

  const cardType = normalizeCardType(result.cardType);
  if (cardType.length > 0) {
    const explicit = CARD_TYPE_MAP[cardType];
    if (explicit) {
      if (explicit === 'document-summary' && !hasSummary) return 'generic';
      return explicit;
    }
  }

  const p = typeof pluginId === 'string' ? pluginId.trim().toLowerCase() : '';
  const t = typeof tool === 'string' ? tool.trim().toLowerCase() : '';

  return resolveByTool(t, data, hasSummary) ?? resolveByPlugin(p, data, hasSummary) ?? resolveByData(data, hasSummary);
}

/* -------------------------------------------------------------------------- */
/*                             FileResultCard                                  */
/* -------------------------------------------------------------------------- */

export interface FileResultCardProps {
  data: FileSearchData;
  onOpenFile?: (path: string) => void;
  onOpenFolder?: (path: string) => void;
  onSummarize?: (path: string) => void;
  title?: string;
  query?: string;
}

function normalizeFileSearchData(data: unknown): FileSearchData {
  const record = asRecord(data);
  const files = (Array.isArray(record.files) ? record.files : [])
    .map(normalizeFileMeta)
    .filter((item): item is FileMeta => item !== null);
  const rawTotal = record.total;
  const total =
    typeof rawTotal === 'number' && Number.isFinite(rawTotal)
      ? Math.max(Math.max(0, Math.floor(rawTotal)), files.length)
      : files.length;
  return {
    files,
    total,
    truncated: record.truncated === true || total > files.length,
  };
}

/** 文件检索结果卡片：文件名、扩展名徽标、大小、修改时间、路径与操作按钮 */
export function FileResultCard({
  data,
  onOpenFile,
  onOpenFolder,
  onSummarize,
  title = '文件搜索结果',
  query,
}: FileResultCardProps) {
  const { files, total, truncated } = normalizeFileSearchData(data);
  const hasActions = Boolean(onOpenFile || onOpenFolder || onSummarize);

  return (
    <section className="db-card db-file-card" aria-label={title}>
      <header className="db-card__header">
        <div className="db-card__title-row">
          <FileIcon size={17} className="db-card__icon" />
          <h3 className="db-card__title">{title}</h3>
        </div>
        <div className="db-card__meta">
          <span className="db-card__count">共 {total} 个文件</span>
          {truncated && files.length > 0 ? (
            <span className="db-badge db-badge--warning">仅展示前 {files.length} 条</span>
          ) : null}
          {typeof query === 'string' && query.trim().length > 0 ? (
            <span className="db-card__query">搜索：{query.trim()}</span>
          ) : null}
        </div>
      </header>

      {files.length === 0 ? (
        <div className="db-empty">没有找到匹配的文件</div>
      ) : (
        <ul className="db-file-card__list">
          {files.map((file, index) => (
            <li className="db-file-card__row" key={`${file.path}-${index}`}>
              <div className="db-file-card__main">
                <div className="db-file-card__name-row">
                  <FileIcon size={16} className="db-file-card__icon" />
                  <span className="db-file-card__name" title={file.name}>
                    {file.name}
                  </span>
                  <span className="db-badge db-badge--ext">
                    {fileExtensionLabel(file.extension)}
                  </span>
                </div>
                <div className="db-file-card__meta">
                  <span>{formatFileSize(file.size)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatDateTime(file.modifiedAt)}</span>
                </div>
                <div className="db-file-card__path" title={file.path}>
                  {file.path}
                </div>
              </div>
              {hasActions ? (
                <div className="db-file-card__actions">
                  {onOpenFile ? (
                    <button
                      type="button"
                      className="db-btn db-btn--small"
                      onClick={() => onOpenFile(file.path)}
                    >
                      打开
                    </button>
                  ) : null}
                  {onOpenFolder ? (
                    <button
                      type="button"
                      className="db-btn db-btn--small db-btn--ghost"
                      onClick={() => onOpenFolder(file.path)}
                    >
                      所在目录
                    </button>
                  ) : null}
                  {onSummarize ? (
                    <button
                      type="button"
                      className="db-btn db-btn--small db-btn--accent"
                      onClick={() => onSummarize(file.path)}
                    >
                      摘要
                    </button>
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*                           DirectoryListCard                                 */
/* -------------------------------------------------------------------------- */

export interface DirectoryListCardProps {
  data: DirectoryListingData;
  onOpenDirectory?: (path: string) => void;
  onOpenFile?: (path: string) => void;
  onOpenFolder?: (path: string) => void;
}

function normalizeDirectoryData(data: unknown): DirectoryListingData {
  const record = asRecord(data);
  const entries = (Array.isArray(record.entries) ? record.entries : [])
    .map(normalizeFileMeta)
    .filter((item): item is FileMeta => item !== null);
  const path = typeof record.path === 'string' ? record.path : '';
  const rawTotal = record.total;
  const total =
    typeof rawTotal === 'number' && Number.isFinite(rawTotal)
      ? Math.max(Math.max(0, Math.floor(rawTotal)), entries.length)
      : entries.length;
  return {
    entries,
    path,
    total,
    truncated: record.truncated === true || total > entries.length,
  };
}

/** 目录列表卡片：展示目录下的文件与子目录 */
export function DirectoryListCard({
  data,
  onOpenDirectory,
  onOpenFile,
  onOpenFolder,
}: DirectoryListCardProps) {
  const { entries, path, total, truncated } = normalizeDirectoryData(data);

  return (
    <section className="db-card db-dir-card" aria-label="目录内容">
      <header className="db-card__header">
        <div className="db-card__title-row">
          <FolderIcon size={17} className="db-card__icon" />
          <h3 className="db-card__title">目录内容</h3>
        </div>
        <div className="db-card__meta">
          <span className="db-card__count">共 {total} 项</span>
          {truncated && entries.length > 0 ? (
            <span className="db-badge db-badge--warning">仅展示前 {entries.length} 条</span>
          ) : null}
        </div>
        {path.length > 0 ? (
          <div className="db-card__path db-card__path--full" title={path}>
            {path}
          </div>
        ) : null}
      </header>

      {entries.length === 0 ? (
        <div className="db-empty">该目录为空</div>
      ) : (
        <ul className="db-dir-card__entries">
          {entries.map((entry, index) => {
            const openDir = onOpenDirectory ?? onOpenFolder;
            const handleOpenDir = openDir
              ? () => {
                  openDir(entry.path);
                }
              : undefined;
            return (
              <li className="db-dir-card__row" key={`${entry.path}-${index}`}>
                <div className="db-dir-card__main">
                  <div className="db-dir-card__name-row">
                    {entry.isDirectory ? (
                      <FolderIcon size={16} className="db-dir-card__icon" />
                    ) : (
                      <FileIcon size={16} className="db-dir-card__icon" />
                    )}
                    <span className="db-dir-card__name" title={entry.name}>
                      {entry.name}
                    </span>
                    <span className="db-badge db-badge--ext">
                      {entry.isDirectory ? '目录' : fileExtensionLabel(entry.extension)}
                    </span>
                  </div>
                  <div className="db-dir-card__meta">
                    {!entry.isDirectory ? <span>{formatFileSize(entry.size)}</span> : null}
                    {!entry.isDirectory ? <span aria-hidden="true">·</span> : null}
                    <span>{formatDateTime(entry.modifiedAt)}</span>
                  </div>
                  <div className="db-dir-card__path" title={entry.path}>
                    {entry.path}
                  </div>
                </div>
                <div className="db-dir-card__actions">
                  {entry.isDirectory ? (
                    handleOpenDir ? (
                      <button
                        type="button"
                        className="db-btn db-btn--small"
                        onClick={handleOpenDir}
                      >
                        打开目录
                      </button>
                    ) : null
                  ) : (
                    <>
                      {onOpenFile ? (
                        <button
                          type="button"
                          className="db-btn db-btn--small"
                          onClick={() => onOpenFile(entry.path)}
                        >
                          打开
                        </button>
                      ) : null}
                      {onOpenFolder ? (
                        <button
                          type="button"
                          className="db-btn db-btn--small db-btn--ghost"
                          onClick={() => onOpenFolder(entry.path)}
                        >
                          所在目录
                        </button>
                      ) : null}
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*                              SummaryCard                                   */
/* -------------------------------------------------------------------------- */

export interface SummaryCardProps {
  data: DocumentSummaryData;
  onSaveNote?: (title: string, content: string) => void | Promise<void>;
  savingNote?: boolean;
  noteSaved?: boolean;
}

type SummaryBlock =
  | { type: 'paragraph'; text: string }
  | { type: 'list'; items: string[] };

const BULLET_PATTERN = /^\s*(?:[-*•·]|\d+[.)、])\s+(.*)$/;

function parseSummaryBlocks(summary: string): SummaryBlock[] {
  const blocks: SummaryBlock[] = [];
  let listItems: string[] | null = null;
  const flushList = () => {
    if (listItems && listItems.length > 0) {
      blocks.push({ type: 'list', items: listItems });
    }
    listItems = null;
  };
  for (const rawLine of summary.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) {
      flushList();
      continue;
    }
    const bullet = BULLET_PATTERN.exec(rawLine);
    if (bullet) {
      const text = (bullet[1] ?? '').trim();
      if (text.length === 0) continue;
      if (!listItems) listItems = [];
      listItems.push(text);
    } else {
      flushList();
      blocks.push({ type: 'paragraph', text: line });
    }
  }
  flushList();
  return blocks;
}

function normalizeSummaryData(data: unknown): DocumentSummaryData {
  const record = asRecord(data);
  return {
    summary: typeof record.summary === 'string' ? record.summary : '',
    sourcePath: typeof record.sourcePath === 'string' ? record.sourcePath : '',
    fileName: typeof record.fileName === 'string' ? record.fileName : undefined,
    truncated: record.truncated === true,
  };
}

/** 文档摘要卡片：段落/要点列表、来源文件、截断提示与保存为笔记 */
export function SummaryCard({ data, onSaveNote, savingNote, noteSaved }: SummaryCardProps) {
  const normalized = normalizeSummaryData(data);
  const { summary, sourcePath, truncated } = normalized;
  const displayName =
    (normalized.fileName && normalized.fileName.trim().length > 0
      ? normalized.fileName.trim()
      : baseName(sourcePath)) || '文档摘要';
  const blocks = summary.trim().length > 0 ? parseSummaryBlocks(summary) : [];
  const saveTitle = displayName;
  const saveDisabled = !onSaveNote || savingNote === true || noteSaved === true;

  const handleSave = () => {
    if (saveDisabled || !onSaveNote) return;
    try {
      const maybe = onSaveNote(saveTitle, summary);
      if (maybe && typeof maybe.then === 'function') {
        void maybe.catch(() => undefined);
      }
    } catch {
      // 保存错误由外层（ToolResultCard 或宿主）展示
    }
  };

  return (
    <section className="db-card db-summary-card" aria-label="文档摘要">
      <header className="db-card__header">
        <div className="db-card__title-row">
          <SparkleIcon size={17} className="db-card__icon" />
          <h3 className="db-card__title">{displayName}</h3>
          <span className="db-badge db-badge--info">文档摘要</span>
        </div>
        {sourcePath.length > 0 ? (
          <div className="db-card__path db-card__path--full" title={sourcePath}>
            {sourcePath}
          </div>
        ) : null}
        {truncated ? (
          <div className="db-card__hint">文档内容已截断，摘要仅基于前部分内容生成</div>
        ) : null}
      </header>

      <div className="db-summary-card__body">
        {blocks.length === 0 ? (
          <p className="db-empty db-empty--inline">暂无摘要内容</p>
        ) : (
          blocks.map((block, index) =>
            block.type === 'list' ? (
              <ul className="db-summary-card__list" key={`list-${index}`}>
                {block.items.map((item, itemIndex) => (
                  <li key={`item-${index}-${itemIndex}`}>{item}</li>
                ))}
              </ul>
            ) : (
              <p className="db-summary-card__paragraph" key={`p-${index}`}>
                {block.text}
              </p>
            ),
          )
        )}
      </div>

      <footer className="db-summary-card__actions">
        {noteSaved ? <span className="db-card__saved">已保存为笔记</span> : null}
        <button
          type="button"
          className="db-btn db-btn--primary db-btn--small"
          onClick={handleSave}
          disabled={saveDisabled}
        >
          {savingNote ? '保存中…' : '保存为笔记'}
        </button>
      </footer>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*                            NoteCard / NoteListCard                         */
/* -------------------------------------------------------------------------- */

export interface NoteCardProps {
  data: NoteData;
  onOpenFolder?: (path: string) => void;
}

function normalizeNoteData(data: unknown): NoteData {
  const record = asRecord(data);
  return {
    notePath: typeof record.notePath === 'string' ? record.notePath : '',
    title: typeof record.title === 'string' ? record.title : undefined,
  };
}

/** 笔记已保存卡片 */
export function NoteCard({ data, onOpenFolder }: NoteCardProps) {
  const note = normalizeNoteData(data);
  const displayTitle =
    (note.title && note.title.trim().length > 0 ? note.title.trim() : baseName(note.notePath)) ||
    '笔记';
  return (
    <section className="db-card db-note-card" aria-label="笔记已保存">
      <header className="db-card__header">
        <div className="db-card__title-row">
          <span className="db-badge db-badge--success">
            <CheckIcon size={12} />
            已保存
          </span>
          <h3 className="db-card__title">{displayTitle}</h3>
        </div>
        {note.notePath.length > 0 ? (
          <div className="db-note-card__path" title={note.notePath}>
            {note.notePath}
          </div>
        ) : (
          <div className="db-card__hint">未提供笔记路径</div>
        )}
      </header>
      <footer className="db-card__actions-row">
        {onOpenFolder && note.notePath.length > 0 ? (
          <button
            type="button"
            className="db-btn db-btn--small"
            onClick={() => onOpenFolder(note.notePath)}
          >
            <FolderIcon size={14} />
            <span>打开所在目录</span>
          </button>
        ) : null}
      </footer>
    </section>
  );
}

export interface NoteListCardProps {
  data: NoteListData;
  onOpenNote?: (path: string) => void;
}

interface NormalizedNoteSummary {
  name: string;
  path: string;
  size: number;
  modifiedAt: number;
}

function normalizeNoteListData(data: unknown): NormalizedNoteSummary[] {
  const record = asRecord(data);
  const rawNotes = Array.isArray(record.notes) ? record.notes : [];
  const notes: NormalizedNoteSummary[] = [];
  for (const raw of rawNotes) {
    if (!isRecord(raw)) continue;
    const path = typeof raw.path === 'string' ? raw.path : '';
    const name = typeof raw.name === 'string' && raw.name.length > 0 ? raw.name : baseName(path);
    if (name.length === 0 && path.length === 0) continue;
    notes.push({
      name: name || path,
      path: path || name,
      size: typeof raw.size === 'number' && Number.isFinite(raw.size) ? raw.size : 0,
      modifiedAt:
        typeof raw.modifiedAt === 'number' && Number.isFinite(raw.modifiedAt)
          ? raw.modifiedAt
          : NaN,
    });
  }
  return notes;
}

/** 笔记列表卡片 */
export function NoteListCard({ data, onOpenNote }: NoteListCardProps) {
  const notes = normalizeNoteListData(data);
  return (
    <section className="db-card db-note-list-card" aria-label="笔记列表">
      <header className="db-card__header">
        <div className="db-card__title-row">
          <FolderIcon size={17} className="db-card__icon" />
          <h3 className="db-card__title">笔记列表</h3>
        </div>
        <div className="db-card__meta">
          <span className="db-card__count">共 {notes.length} 篇笔记</span>
        </div>
      </header>
      {notes.length === 0 ? (
        <div className="db-empty">还没有保存的笔记</div>
      ) : (
        <ul className="db-note-list-card__items">
          {notes.map((note, index) => (
            <li className="db-note-list-card__item" key={`${note.path}-${index}`}>
              <div className="db-note-list-card__main">
                <div className="db-note-list-card__name-row">
                  <FileIcon size={15} className="db-note-list-card__icon" />
                  <span className="db-note-list-card__name" title={note.name}>
                    {note.name}
                  </span>
                </div>
                <div className="db-note-list-card__meta">
                  <span>{formatFileSize(note.size)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatDateTime(note.modifiedAt)}</span>
                </div>
                <div className="db-note-list-card__path" title={note.path}>
                  {note.path}
                </div>
              </div>
              {onOpenNote ? (
                <button
                  type="button"
                  className="db-btn db-btn--small"
                  onClick={() => onOpenNote(note.path)}
                >
                  打开
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*                                TodoCard                                    */
/* -------------------------------------------------------------------------- */

export interface TodoCardProps {
  data: TodoData | TodoListData;
  onToggle?: (id: string, done: boolean) => void;
  onDelete?: (id: string) => void;
}

function normalizeTodoItem(raw: unknown): TodoItem | null {
  if (!isRecord(raw)) return null;
  const id =
    typeof raw.id === 'string'
      ? raw.id
      : typeof raw.todoId === 'string'
        ? raw.todoId
        : '';
  const text = typeof raw.text === 'string' ? raw.text : '';
  if (id.length === 0 && text.length === 0) return null;
  return {
    id: id || text,
    text: text || '（无内容）',
    dueAt: typeof raw.dueAt === 'number' && Number.isFinite(raw.dueAt) ? raw.dueAt : undefined,
    done: raw.done === true,
    createdAt:
      typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : NaN,
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : NaN,
  };
}

interface ExtractedTodos {
  items: TodoItem[];
  standaloneId: string | null;
  isList: boolean;
}

function extractTodos(data: TodoData | TodoListData | null | undefined): ExtractedTodos {
  if (!isRecord(data)) return { items: [], standaloneId: null, isList: true };
  if (Array.isArray(data.items)) {
    const items = data.items
      .map(normalizeTodoItem)
      .filter((item): item is TodoItem => item !== null);
    return { items, standaloneId: null, isList: true };
  }
  const items: TodoItem[] = [];
  if (data.item !== undefined) {
    const item = normalizeTodoItem(data.item);
    if (item) items.push(item);
  }
  const standaloneId =
    items.length === 0 && typeof data.todoId === 'string' && data.todoId.length > 0
      ? data.todoId
      : null;
  return { items, standaloneId, isList: false };
}

/** 待办卡片：同时兼容单条 TodoData 与列表 TodoListData */
export function TodoCard({ data, onToggle, onDelete }: TodoCardProps) {
  const { items, standaloneId, isList } = extractTodos(data);
  const pendingCount = items.filter((item) => !item.done).length;

  return (
    <section className="db-card db-todo-card" aria-label="待办事项">
      <header className="db-card__header">
        <div className="db-card__title-row">
          <CheckIcon size={17} className="db-card__icon" />
          <h3 className="db-card__title">{isList ? '待办事项' : '待办'}</h3>
        </div>
        {items.length > 0 ? (
          <div className="db-card__meta">
            <span className="db-card__count">
              共 {items.length} 项 · 待完成 {pendingCount} 项
            </span>
          </div>
        ) : null}
      </header>

      {items.length === 0 ? (
        standaloneId ? (
          <div className="db-todo-card__created">
            <span className="db-badge db-badge--success">已创建待办</span>
            <code>{standaloneId}</code>
          </div>
        ) : (
          <div className="db-empty">暂无待办事项</div>
        )
      ) : (
        <ul className="db-todo-card__list">
          {items.map((item) => (
            <li
              className={cx('db-todo-card__item', item.done && 'db-todo-card__item--done')}
              key={item.id}
            >
              <label className="db-todo-card__check">
                <input
                  type="checkbox"
                  checked={item.done}
                  disabled={!onToggle}
                  onChange={(event) => onToggle?.(item.id, event.target.checked)}
                  aria-label={`${item.done ? '取消完成' : '标记完成'}：${item.text}`}
                />
                <span className="db-todo-card__checkmark" aria-hidden="true">
                  <CheckIcon size={12} />
                </span>
              </label>
              <div className="db-todo-card__main">
                <span className="db-todo-card__text">{item.text}</span>
                <div className="db-todo-card__meta">
                  {item.done ? (
                    <span className="db-badge db-badge--success">已完成</span>
                  ) : (
                    <span className="db-badge db-badge--muted">待办</span>
                  )}
                  {item.dueAt !== undefined ? (
                    <span>截止 {formatDateTime(item.dueAt)}</span>
                  ) : null}
                </div>
              </div>
              {onDelete ? (
                <button
                  type="button"
                  className="db-btn db-btn--small db-btn--ghost db-todo-card__delete"
                  onClick={() => onDelete(item.id)}
                >
                  <TrashIcon size={14} />
                  <span>删除</span>
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*                               MemoryCard                                   */
/* -------------------------------------------------------------------------- */

export interface MemoryCardProps {
  entries?: MemoryEntry[];
  data?: unknown;
}

function normalizeMemoryEntry(raw: unknown, index: number): MemoryEntry | null {
  if (!isRecord(raw)) return null;
  const content = typeof raw.content === 'string' ? raw.content : '';
  if (content.trim().length === 0) return null;
  const category: MemoryCategory =
    raw.category === 'personality'
      ? 'personality'
      : raw.category === 'preference'
        ? 'preference'
        : 'fact';
  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((tag): tag is string => typeof tag === 'string' && tag.length > 0)
    : [];
  return {
    id: typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : `memory-${index}`,
    category,
    content,
    tags,
    sourceSessionId: typeof raw.sourceSessionId === 'string' ? raw.sourceSessionId : undefined,
    createdAt:
      typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : NaN,
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : NaN,
    writable: raw.writable === true,
  };
}

function collectMemoryEntries(entries: unknown, data: unknown): MemoryEntry[] {
  const collect = (list: unknown): MemoryEntry[] => {
    if (!Array.isArray(list)) return [];
    return list
      .map((item, index) => normalizeMemoryEntry(item, index))
      .filter((item): item is MemoryEntry => item !== null);
  };
  const fromEntries = collect(entries);
  if (fromEntries.length > 0) return fromEntries;
  if (Array.isArray(data)) return collect(data);
  if (isRecord(data)) {
    if (Array.isArray(data.entries)) return collect(data.entries);
    if (isMemoryEntryLike(data)) {
      const single = normalizeMemoryEntry(data, 0);
      return single ? [single] : [];
    }
  }
  return [];
}

/** 记忆卡片：展示条目列表，数据不符合结构时回退为通用数据显示 */
export function MemoryCard({ entries, data }: MemoryCardProps) {
  const list = collectMemoryEntries(entries, data);
  const hasRawData = data !== undefined && data !== null;

  return (
    <section className="db-card db-memory-card" aria-label="记忆">
      <header className="db-card__header">
        <div className="db-card__title-row">
          <SparkleIcon size={17} className="db-card__icon" />
          <h3 className="db-card__title">{list.length > 0 ? '相关记忆' : '记忆数据'}</h3>
          {list.length > 0 ? (
            <span className="db-card__count">共 {list.length} 条</span>
          ) : null}
        </div>
      </header>

      {list.length > 0 ? (
        <ul className="db-memory-card__items">
          {list.map((entry, index) => (
            <li className="db-memory-card__item" key={`${entry.id}-${index}`}>
              <div className="db-memory-card__item-head">
                <span className={cx('db-badge', `db-badge--memory-${entry.category}`)}>
                  {MEMORY_CATEGORY_LABELS[entry.category] ?? entry.category}
                </span>
                {Number.isFinite(entry.updatedAt) ? (
                  <span className="db-memory-card__date">{formatDateTime(entry.updatedAt)}</span>
                ) : null}
              </div>
              <p className="db-memory-card__content">{entry.content}</p>
              {entry.tags.length > 0 ? (
                <div className="db-memory-card__tags">
                  {entry.tags.map((tag, tagIndex) => (
                    <span className="db-chip" key={`${tag}-${tagIndex}`}>
                      #{tag}
                    </span>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : hasRawData ? (
        <pre className="db-memory-card__json">{truncateText(safeStringify(data))}</pre>
      ) : (
        <div className="db-empty">暂无记忆条目</div>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*                          WebSearchCard / WebPageCard                       */
/* -------------------------------------------------------------------------- */

export interface WebSearchCardProps {
  data: WebSearchData;
  title?: string;
}

function normalizeWebSearchData(data: unknown): WebSearchData {
  const record = asRecord(data);
  const rawResults = Array.isArray(record.results) ? record.results : [];
  const results: WebSearchResultItem[] = [];
  for (const raw of rawResults) {
    if (!isRecord(raw)) continue;
    const url = typeof raw.url === 'string' ? raw.url.trim() : '';
    if (url.length === 0) continue;
    const title = typeof raw.title === 'string' && raw.title.trim().length > 0 ? raw.title.trim() : url;
    results.push({
      title,
      url,
      snippet: typeof raw.snippet === 'string' ? raw.snippet.trim() : '',
      source: typeof raw.source === 'string' && raw.source.trim().length > 0 ? raw.source.trim() : undefined,
    });
  }
  return {
    query: typeof record.query === 'string' ? record.query : '',
    provider: typeof record.provider === 'string' ? record.provider : '',
    results,
  };
}

function webSearchProviderLabel(provider: string): string {
  if (provider === 'bing') return '必应';
  if (provider === 'searxng') return 'SearXNG';
  return provider || '联网搜索';
}

/** 联网搜索结果卡片：查询词、来源与结果列表 */
export function WebSearchCard({ data, title = '联网搜索结果' }: WebSearchCardProps) {
  const search = normalizeWebSearchData(data);
  const query = search.query.trim();

  return (
    <section className="db-card db-web-card db-web-search-card" aria-label={title}>
      <header className="db-card__header">
        <div className="db-card__title-row">
          <SparkleIcon size={17} className="db-card__icon" />
          <h3 className="db-card__title">{title}</h3>
          <span className="db-badge db-badge--info">{webSearchProviderLabel(search.provider)}</span>
        </div>
        <div className="db-card__meta">
          <span className="db-card__count">共 {search.results.length} 条结果</span>
          {query.length > 0 ? <span className="db-card__query">搜索：{query}</span> : null}
        </div>
      </header>

      {search.results.length === 0 ? (
        <div className="db-empty">没有找到相关结果</div>
      ) : (
        <ol className="db-web-card__list">
          {search.results.map((item, index) => (
            <li className="db-web-card__item" key={`${item.url}-${index}`}>
              <div className="db-web-card__title-row">
                <span className="db-web-card__index">{index + 1}</span>
                <span className="db-web-card__title" title={item.title}>
                  {item.title}
                </span>
                {item.source ? (
                  <span className="db-badge db-badge--muted">{item.source}</span>
                ) : null}
              </div>
              <div className="db-web-card__url" title={item.url}>
                {item.url}
              </div>
              {item.snippet.length > 0 ? (
                <p className="db-web-card__snippet">{item.snippet}</p>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export interface WebPageCardProps {
  data: WebPageData;
  title?: string;
}

function normalizeWebPageData(data: unknown): WebPageData {
  const record = asRecord(data);
  return {
    url: typeof record.url === 'string' ? record.url : '',
    finalUrl:
      typeof record.finalUrl === 'string' && record.finalUrl.length > 0
        ? record.finalUrl
        : typeof record.url === 'string'
          ? record.url
          : '',
    title: typeof record.title === 'string' ? record.title : '',
    contentType: typeof record.contentType === 'string' ? record.contentType : '',
    text: typeof record.text === 'string' ? record.text : '',
    truncated: record.truncated === true,
    fetchedAt:
      typeof record.fetchedAt === 'number' && Number.isFinite(record.fetchedAt)
        ? record.fetchedAt
        : NaN,
  };
}

/** 网页读取卡片：标题、地址、来源类型与正文摘录 */
export function WebPageCard({ data, title = '网页内容' }: WebPageCardProps) {
  const page = normalizeWebPageData(data);
  const heading = page.title.trim().length > 0 ? page.title.trim() : title;

  return (
    <section className="db-card db-web-card db-web-page-card" aria-label="网页内容">
      <header className="db-card__header">
        <div className="db-card__title-row">
          <FileIcon size={17} className="db-card__icon" />
          <h3 className="db-card__title" title={heading}>
            {heading}
          </h3>
          {page.truncated ? (
            <span className="db-badge db-badge--warning">内容已截断</span>
          ) : null}
        </div>
        <div className="db-card__meta">
          {page.contentType.length > 0 ? <span>{page.contentType}</span> : null}
          {page.contentType.length > 0 && Number.isFinite(page.fetchedAt) ? (
            <span aria-hidden="true">·</span>
          ) : null}
          {Number.isFinite(page.fetchedAt) ? (
            <span>读取于 {formatDateTime(page.fetchedAt)}</span>
          ) : null}
        </div>
        {page.finalUrl.length > 0 ? (
          <div className="db-card__path db-card__path--full db-web-card__url" title={page.finalUrl}>
            {page.finalUrl}
          </div>
        ) : null}
      </header>

      {page.text.trim().length === 0 ? (
        <div className="db-empty">该网页没有可读取的正文</div>
      ) : (
        <div className="db-web-card__text">{page.text}</div>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*                            GenericResultCard                               */
/* -------------------------------------------------------------------------- */

export interface GenericResultCardProps {
  title?: string;
  message?: string;
  ok?: boolean;
  data?: unknown;
  error?: PluginError;
  className?: string;
}

/** 通用结果卡片：任意插件结果的兜底展示 */
export function GenericResultCard({
  title = '操作结果',
  message,
  ok,
  data,
  error,
  className,
}: GenericResultCardProps) {
  const hasError = Boolean(error);
  const hasData = data !== undefined && data !== null;
  const dataText = hasData ? truncateText(safeStringify(data)) : '';
  const messageText = typeof message === 'string' ? message.trim() : '';

  return (
    <section
      className={cx('db-card db-generic-card', ok === false && 'db-card--error', className)}
      aria-label={title}
    >
      <header className="db-card__header">
        <div className="db-card__title-row">
          <span
            className={cx(
              'db-badge',
              ok === true ? 'db-badge--success' : ok === false ? 'db-badge--error' : 'db-badge--info',
            )}
          >
            {ok === true ? '成功' : ok === false ? '失败' : '结果'}
          </span>
          <h3 className="db-card__title">{title}</h3>
        </div>
        {messageText.length > 0 ? <p className="db-generic-card__message">{messageText}</p> : null}
      </header>

      {hasError && error ? (
        <div className="db-generic-card__error" role="alert">
          <div className="db-generic-card__error-head">
            <CloseIcon size={14} />
            <code className="db-generic-card__code">{error.code}</code>
            <span className="db-generic-card__hint">{errorMessageForCode(error.code)}</span>
          </div>
          {error.message ? (
            <p className="db-generic-card__error-message">{error.message}</p>
          ) : null}
          {error.details && Object.keys(error.details).length > 0 ? (
            <pre className="db-generic-card__json">{truncateText(safeStringify(error.details))}</pre>
          ) : null}
        </div>
      ) : null}

      {hasData ? <pre className="db-generic-card__json">{dataText}</pre> : null}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*                              ToolResultCard                                */
/* -------------------------------------------------------------------------- */

/** 由外部控制的卡片附加状态（如异步保存笔记的进行中/已保存） */
export interface ToolCardState {
  savingNote?: boolean;
  noteSaved?: boolean;
}

export interface ToolResultCardProps {
  pluginId: string;
  tool: string;
  result: PluginResult;
  onOpenFile?: (path: string) => void;
  onOpenFolder?: (path: string) => void;
  onSummarize?: (path: string) => void;
  onSaveNote?: (title: string, content: string) => void | Promise<void>;
  onInvokeTool?: (
    pluginId: string,
    tool: string,
    args: unknown,
  ) => Promise<PluginResult | void> | void;
  cardStates?: ToolCardState;
  className?: string;
}

function toFileSearchData(data: unknown): FileSearchData {
  return normalizeFileSearchData(data);
}

function toDirectoryListingData(data: unknown): DirectoryListingData {
  return normalizeDirectoryData(data);
}

function toDocumentSummaryData(data: unknown): DocumentSummaryData {
  return normalizeSummaryData(data);
}

function toNoteData(data: unknown): NoteData {
  return normalizeNoteData(data);
}

function toNoteListData(data: unknown): NoteListData {
  return { notes: normalizeNoteListData(data) };
}

function toTodoData(data: unknown): TodoData | TodoListData {
  if (isRecord(data) && Array.isArray(data.items)) {
    return {
      items: data.items
        .map(normalizeTodoItem)
        .filter((item): item is TodoItem => item !== null),
    };
  }
  if (isRecord(data)) {
    const item = normalizeTodoItem(data.item);
    const todoId = typeof data.todoId === 'string' ? data.todoId : '';
    if (item) {
      return { todoId: todoId || item.id, item };
    }
    return { todoId };
  }
  return { items: [] };
}

function toWebSearchData(data: unknown): WebSearchData {
  return normalizeWebSearchData(data);
}

function toWebPageData(data: unknown): WebPageData {
  return normalizeWebPageData(data);
}

function extractMemoryEntriesFromData(data: unknown): MemoryEntry[] {
  if (Array.isArray(data)) {
    return data
      .map((item, index) => normalizeMemoryEntry(item, index))
      .filter((item): item is MemoryEntry => item !== null);
  }
  if (isRecord(data) && Array.isArray(data.entries)) {
    return data.entries
      .map((item, index) => normalizeMemoryEntry(item, index))
      .filter((item): item is MemoryEntry => item !== null);
  }
  return [];
}

export interface McpResultCardProps {
  data: Record<string, unknown>;
  className?: string;
}

/** MCP 工具调用结果卡片：展示服务器、原始工具名与文本输出 */
export function McpResultCard({ data, className }: McpResultCardProps) {
  const serverName = typeof data.serverName === 'string' && data.serverName ? data.serverName : 'MCP';
  const tool = typeof data.tool === 'string' ? data.tool : '';
  const text = typeof data.text === 'string' ? data.text : '';
  const isError = data.isError === true;
  return (
    <section className={cx('db-card db-mcp-card', className)} aria-label="MCP 工具结果">
      <header className="db-mcp-card__head">
        <span className="db-mcp-card__server">{serverName}</span>
        {tool ? <code className="db-mcp-card__tool">{tool}</code> : null}
        {isError ? <span className="db-badge db-badge--error">工具返回错误</span> : null}
      </header>
      <pre className="db-mcp-card__text">{text.length > 0 ? text : '（无输出）'}</pre>
    </section>
  );
}

/**
 * 工具结果卡片分发器：根据插件/工具/结果数据选择具体卡片，
 * 未提供的回调通过 onInvokeTool 回退到对应内置工具。
 */
export function ToolResultCard({
  pluginId,
  tool,
  result,
  onOpenFile,
  onOpenFolder,
  onSummarize,
  onSaveNote,
  onInvokeTool,
  cardStates,
  className,
}: ToolResultCardProps) {
  const [savingNote, setSavingNote] = useState(false);
  const [savedNote, setSavedNote] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);

  const invoke = (targetPlugin: string, targetTool: string, args: unknown): void => {
    if (!onInvokeTool) return;
    try {
      const maybe = onInvokeTool(targetPlugin, targetTool, args);
      if (maybe && typeof maybe.then === 'function') {
        void maybe.catch(() => undefined);
      }
    } catch {
      // 宿主负责反馈调用失败，避免卡片层抛错
    }
  };

  const openFileHandler =
    onOpenFile || onInvokeTool
      ? (path: string) => {
          if (onOpenFile) onOpenFile(path);
          else invoke('file-search', 'open_file', { path });
        }
      : undefined;

  const openFolderHandler =
    onOpenFolder || onInvokeTool
      ? (path: string) => {
          if (onOpenFolder) onOpenFolder(path);
          else invoke('file-search', 'open_folder', { path });
        }
      : undefined;

  const summarizeHandler =
    onSummarize || onInvokeTool
      ? (path: string) => {
          if (onSummarize) onSummarize(path);
          else invoke('document-summary', 'summarize_document', { path });
        }
      : undefined;

  const canSaveNote = Boolean(onSaveNote || onInvokeTool);

  const handleSaveNote = async (title: string, content: string): Promise<void> => {
    if (savingNote) return;
    setSavingNote(true);
    setNoteError(null);
    try {
      if (onSaveNote) {
        await onSaveNote(title, content);
      } else if (onInvokeTool) {
        await onInvokeTool('note', 'create_note', { title, content });
      }
      setSavedNote(true);
    } catch (error) {
      const detail = error instanceof Error && error.message ? `：${error.message}` : '';
      setNoteError(`保存笔记失败${detail}`);
    } finally {
      setSavingNote(false);
    }
  };

  const todoToggleHandler = onInvokeTool
    ? (id: string, done: boolean) => {
        invoke('todo', 'complete_todo', { id, done });
      }
    : undefined;

  const todoDeleteHandler = onInvokeTool
    ? (id: string) => {
        invoke('todo', 'delete_todo', { id });
      }
    : undefined;

  const kind = resolveCardKind(pluginId, tool, result);

  if (!result || result.ok !== true || kind === 'error') {
    const error: PluginError =
      (result && result.error) || {
        code: 'PLUGIN_FAILED',
        message: (result && result.message) || '插件执行失败',
        retriable: false,
      };
    return (
      <div
        className={cx('db-tool-card', className)}
        data-card-kind="error"
        data-plugin-id={pluginId}
        data-tool={tool}
      >
        <GenericResultCard
          className="db-card--error"
          title={`${tool || pluginId || '工具'} 执行失败`}
          ok={false}
          message={result?.message}
          error={error}
        />
      </div>
    );
  }

  let content: ReactNode;
  switch (kind) {
    case 'file-list':
      content = (
        <FileResultCard
          data={toFileSearchData(result.data)}
          onOpenFile={openFileHandler}
          onOpenFolder={openFolderHandler}
          onSummarize={summarizeHandler}
        />
      );
      break;
    case 'directory-list':
      content = (
        <DirectoryListCard
          data={toDirectoryListingData(result.data)}
          onOpenDirectory={openFolderHandler}
          onOpenFile={openFileHandler}
          onOpenFolder={openFolderHandler}
        />
      );
      break;
    case 'document-summary':
      content = (
        <>
          <SummaryCard
            data={toDocumentSummaryData(result.data)}
            onSaveNote={canSaveNote ? handleSaveNote : undefined}
            savingNote={savingNote || cardStates?.savingNote === true}
            noteSaved={savedNote || cardStates?.noteSaved === true}
          />
          {noteError ? (
            <p className="db-tool-card__error" role="alert">
              {noteError}
            </p>
          ) : null}
        </>
      );
      break;
    case 'note':
      content = <NoteCard data={toNoteData(result.data)} onOpenFolder={openFolderHandler} />;
      break;
    case 'note-list':
      content = <NoteListCard data={toNoteListData(result.data)} onOpenNote={openFileHandler} />;
      break;
    case 'todo':
    case 'todo-list':
      content = (
        <TodoCard
          data={toTodoData(result.data)}
          onToggle={todoToggleHandler}
          onDelete={todoDeleteHandler}
        />
      );
      break;
    case 'memory':
    case 'memory-list':
      content = (
        <MemoryCard
          entries={extractMemoryEntriesFromData(result.data)}
          data={result.data}
        />
      );
      break;
    case 'web-search':
      content = <WebSearchCard data={toWebSearchData(result.data)} />;
      break;
    case 'web-page':
      content = <WebPageCard data={toWebPageData(result.data)} />;
      break;
    case 'mcp-result':
      content = <McpResultCard data={isRecord(result.data) ? result.data : {}} />;
      break;
    case 'generic':
    default:
      content = (
        <GenericResultCard
          title={tool ? `工具 · ${tool}` : '操作结果'}
          message={result.message}
          ok={result.ok}
          data={result.data}
          error={result.error}
        />
      );
      break;
  }

  return (
    <div
      className={cx('db-tool-card', className)}
      data-card-kind={kind}
      data-plugin-id={pluginId}
      data-tool={tool}
    >
      {content}
    </div>
  );
}
