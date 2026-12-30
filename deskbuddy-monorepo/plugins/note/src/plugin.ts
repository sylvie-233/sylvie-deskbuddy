import type { Dirent } from 'node:fs';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import {
  clampInt,
  createAppError,
  isPathInside,
  isRecord,
  sanitizeFileName,
  toAppError,
} from '@deskbuddy/core';
import type {
  DeskBuddyPlugin,
  ErrorCode,
  NoteData,
  NoteListData,
  PluginContext,
  PluginManifest,
  PluginResult,
  ToolDefinition,
} from '@deskbuddy/types';

const MAX_NOTE_ATTEMPTS = 999;
const MAX_LIST_DEPTH = 3;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;

const FORBIDDEN_FOLDER_CHARS = /[<>:"|?*]/;
const RESERVED_WINDOWS_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

/** 是否包含控制字符（0x00-0x1F、0x7F，含 NUL） */
function hasControlChars(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const CREATE_NOTE_TOOL: ToolDefinition = {
  name: 'create_note',
  description: '把指定内容保存为本地 Markdown 笔记；标题缺省时取正文首个非空行前 30 个字符',
  parameters: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: '笔记标题（可选）',
      },
      content: {
        type: 'string',
        description: '笔记正文（Markdown 文本）',
      },
      folder: {
        type: 'string',
        description: '可选子文件夹名称（仅单个路径段，位于笔记目录下）',
      },
    },
    required: ['content'],
    additionalProperties: false,
  },
};

const LIST_NOTES_TOOL: ToolDefinition = {
  name: 'list_notes',
  description: '列出本地笔记（按修改时间倒序，默认最多 50 篇）',
  parameters: {
    type: 'object',
    properties: {
      limit: {
        type: 'number',
        description: '最多返回条数（1-200，默认 50）',
      },
    },
    additionalProperties: false,
  },
};

export const noteManifest: PluginManifest = {
  id: 'note',
  name: '笔记',
  version: '0.1.0',
  description: '保存与查看本地 Markdown 笔记',
  permissions: ['fs:write'],
  tools: [CREATE_NOTE_TOOL, LIST_NOTES_TOOL],
  settings: [],
  cards: ['note', 'note-list'],
  hooks: {},
  entry: './src/index.ts',
};

function errorResult(tool: string, code: ErrorCode, message: string, data: unknown = null): PluginResult {
  const error = createAppError(code, message);
  return { ok: false, tool, data, message: error.message, error };
}

function errnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function fsErrorResult(
  tool: string,
  error: unknown,
  permissionMessage: string,
  fallbackMessage: string,
): PluginResult {
  const code = errnoCode(error);
  if (code === 'EACCES' || code === 'EPERM') {
    return errorResult(tool, 'PERMISSION_DENIED', permissionMessage);
  }
  const appError = toAppError(error, 'PLUGIN_FAILED');
  return {
    ok: false,
    tool,
    data: null,
    message: appError.message || fallbackMessage,
    error: appError,
  };
}

function normalizeArgs(args: unknown): Record<string, unknown> | null {
  if (args === undefined || args === null) return {};
  return isRecord(args) ? args : null;
}

function resolveNotesRoot(context: PluginContext): string | null {
  const notesDir = context.services?.paths?.notesDir;
  if (typeof notesDir !== 'string' || notesDir.trim().length === 0) return null;
  return resolve(notesDir);
}

type FolderResult = { ok: true; folder: string | null } | { ok: false };

/** 校验可选子文件夹：仅允许单个安全路径段，拒绝分隔符、控制字符、"."/".." 与保留名 */
function validateFolder(raw: unknown): FolderResult {
  if (raw === undefined || raw === null) return { ok: true, folder: null };
  if (typeof raw !== 'string') return { ok: false };
  const folder = raw.trim();
  if (folder.length === 0) return { ok: true, folder: null };
  if (folder === '.' || folder === '..' || folder.includes('..')) return { ok: false };
  if (folder.includes('/') || folder.includes('\\')) return { ok: false };
  if (hasControlChars(folder)) return { ok: false };
  if (FORBIDDEN_FOLDER_CHARS.test(folder)) return { ok: false };
  if (/^[.\s]/.test(folder) || /[.\s]$/.test(folder)) return { ok: false };
  if (folder.length > 80) return { ok: false };
  if (RESERVED_WINDOWS_NAME.test(folder)) return { ok: false };
  return { ok: true, folder };
}

type TitleResult = { ok: true; title: string } | { ok: false };

/** 推导标题：显式标题优先，否则取正文首个非空行前 30 个字符，再退化为“笔记” */
function deriveTitle(rawTitle: unknown, content: string): TitleResult {
  if (rawTitle !== undefined && rawTitle !== null) {
    if (typeof rawTitle !== 'string') return { ok: false };
    const explicit = rawTitle.trim();
    if (explicit.length > 0) return { ok: true, title: explicit };
  }
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      const shortened = trimmed.slice(0, 30).trim();
      return { ok: true, title: shortened.length > 0 ? shortened : '笔记' };
    }
  }
  return { ok: true, title: '笔记' };
}

/** 清洗标题为安全文件名主干：去除首部点号/空白，避免生成隐藏文件与形似 ../ 的名称 */
function sanitizeTitle(rawTitle: string): string {
  const first = sanitizeFileName(rawTitle, 'note');
  const withoutLeadingDots = first.replace(/^[. ]+/, '');
  if (withoutLeadingDots.length === 0) return 'note';
  return sanitizeFileName(withoutLeadingDots, 'note');
}

/** 渲染 Markdown：正文已以 "# " 开头时保留原标题，否则补上标题头 */
function renderNoteContent(title: string, trimmedContent: string): string {
  const body = trimmedContent.startsWith('# ') ? trimmedContent : `# ${title}\n\n${trimmedContent}`;
  return body.endsWith('\n') ? body : `${body}\n`;
}

async function handleCreateNote(
  args: Record<string, unknown>,
  context: PluginContext,
): Promise<PluginResult> {
  const tool = 'create_note';

  if (typeof args.content !== 'string') {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', '笔记内容不能为空');
  }
  const content = args.content.trim();
  if (content.length === 0) {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', '笔记内容不能为空');
  }

  const titleResult = deriveTitle(args.title, content);
  if (!titleResult.ok) {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', '笔记标题必须为字符串');
  }
  const safeTitle = sanitizeTitle(titleResult.title);

  const folderResult = validateFolder(args.folder);
  if (!folderResult.ok) {
    return errorResult(tool, 'PLUGIN_PARAM_INVALID', '文件夹名称不合法');
  }

  const root = resolveNotesRoot(context);
  if (root === null) {
    return errorResult(tool, 'PLUGIN_FAILED', '笔记目录未配置');
  }
  const dir = folderResult.folder === null ? root : resolve(root, folderResult.folder);
  if (!isPathInside(root, dir)) {
    return errorResult(tool, 'PERMISSION_DENIED', '文件夹路径超出笔记目录');
  }

  const rendered = renderNoteContent(safeTitle, content);

  try {
    await mkdir(dir, { recursive: true });
  } catch (error) {
    return fsErrorResult(tool, error, '没有权限写入本地笔记目录', '创建笔记目录失败');
  }

  for (let attempt = 1; attempt <= MAX_NOTE_ATTEMPTS; attempt += 1) {
    const fileName = attempt === 1 ? `${safeTitle}.md` : `${safeTitle}-${attempt}.md`;
    const candidate = resolve(dir, fileName);
    if (!isPathInside(root, candidate) || !isPathInside(dir, candidate)) {
      return errorResult(tool, 'PERMISSION_DENIED', '笔记路径超出笔记目录');
    }
    try {
      // wx：文件已存在时失败，避免覆盖已有笔记
      await writeFile(candidate, rendered, { encoding: 'utf8', flag: 'wx' });
      const data: NoteData = { notePath: candidate, title: safeTitle };
      return {
        ok: true,
        tool,
        data,
        message: `已把《${safeTitle}》保存为本地笔记`,
        cardType: 'note',
        state: { state: 'success', emotion: 'happy' },
      };
    } catch (error) {
      const code = errnoCode(error);
      if (code === 'EEXIST' || code === 'EISDIR') continue;
      return fsErrorResult(tool, error, '没有权限写入本地笔记目录', '保存笔记失败');
    }
  }

  return errorResult(tool, 'PLUGIN_FAILED', '同名笔记过多，无法保存');
}

/** 递归收集 Markdown 文件（跳过隐藏项与符号链接，最多 3 层子目录） */
async function collectMarkdownFiles(
  root: string,
  dir: string,
  depth: number,
  out: string[],
): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (dir === root) throw error;
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isSymbolicLink()) continue;
    const fullPath = join(dir, entry.name);
    if (!isPathInside(root, fullPath)) continue;
    if (entry.isDirectory()) {
      if (depth < MAX_LIST_DEPTH) {
        await collectMarkdownFiles(root, fullPath, depth + 1, out);
      }
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      out.push(fullPath);
    }
  }
}

/** 取正文首个 ATX 标题作为展示名；没有标题时回退为去掉 .md 的文件名 */
function extractHeading(content: string, fallback: string): string {
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('#')) continue;
    const match = /^#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (match) {
      const heading = (match[1] ?? '').trim();
      if (heading.length > 0) return heading;
    }
  }
  return fallback;
}

async function resolveNoteName(filePath: string): Promise<string> {
  const fallback = basename(filePath).replace(/\.md$/i, '') || basename(filePath);
  try {
    let text = await readFile(filePath, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return extractHeading(text, fallback);
  } catch {
    return fallback;
  }
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

async function listNoteEntries(root: string, limit: number): Promise<NoteListData['notes']> {
  const files: string[] = [];
  await collectMarkdownFiles(root, root, 0, files);

  const stats = await Promise.all(
    files.map(async (filePath) => {
      try {
        const info = await stat(filePath);
        if (!info.isFile()) return null;
        return { filePath, size: info.size, modifiedAt: info.mtimeMs };
      } catch {
        return null;
      }
    }),
  );

  const valid = stats.filter(
    (item): item is { filePath: string; size: number; modifiedAt: number } => item !== null,
  );
  valid.sort((a, b) => b.modifiedAt - a.modifiedAt || compareText(a.filePath, b.filePath));

  const selected = valid.slice(0, limit);
  return Promise.all(
    selected.map(async (item) => ({
      name: await resolveNoteName(item.filePath),
      path: item.filePath,
      size: item.size,
      modifiedAt: item.modifiedAt,
    })),
  );
}

async function handleListNotes(
  args: Record<string, unknown>,
  context: PluginContext,
): Promise<PluginResult> {
  const tool = 'list_notes';

  let limit = DEFAULT_LIST_LIMIT;
  if (args.limit !== undefined) {
    if (typeof args.limit !== 'number' || !Number.isFinite(args.limit)) {
      return errorResult(tool, 'PLUGIN_PARAM_INVALID', 'limit 参数必须为数字');
    }
    limit = clampInt(args.limit, 1, MAX_LIST_LIMIT);
  }

  const root = resolveNotesRoot(context);
  if (root === null) {
    return errorResult(tool, 'PLUGIN_FAILED', '笔记目录未配置');
  }

  let notes: NoteListData['notes'];
  try {
    notes = await listNoteEntries(root, limit);
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') {
      notes = [];
    } else {
      return fsErrorResult(tool, error, '没有权限读取本地笔记目录', '读取本地笔记失败');
    }
  }

  const data: NoteListData = { notes };
  return {
    ok: true,
    tool,
    data,
    message: `共有 ${notes.length} 篇本地笔记`,
    cardType: 'note-list',
    state: { state: 'success', emotion: 'neutral' },
  };
}

export const notePlugin: DeskBuddyPlugin = {
  manifest: noteManifest,
  async execute(toolName, args, context): Promise<PluginResult> {
    try {
      if (context.signal?.aborted) {
        return errorResult(toolName, 'CHAT_CANCELLED', '本轮对话已取消');
      }
      const normalized = normalizeArgs(args);
      if (normalized === null) {
        return errorResult(toolName, 'PLUGIN_PARAM_INVALID', '工具参数必须是对象');
      }
      switch (toolName) {
        case 'create_note':
          return await handleCreateNote(normalized, context);
        case 'list_notes':
          return await handleListNotes(normalized, context);
        default:
          return errorResult(toolName, 'PLUGIN_PARAM_INVALID', `未知工具：${toolName}`);
      }
    } catch (error) {
      return fsErrorResult(toolName, error, '没有权限访问本地笔记目录', '笔记插件执行失败');
    }
  },
};

export default notePlugin;
