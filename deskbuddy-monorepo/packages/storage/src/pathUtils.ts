import { isAbsolute, relative, resolve, sep } from 'node:path';

/**
 * 判断 target 是否位于 baseDir 之内（含 baseDir 本身）。
 * 所有入库路径在解析后都必须通过该检查，防止路径穿越与跨盘符逃逸。
 */
export function isPathInside(baseDir: string, target: string): boolean {
  const rel = relative(resolve(baseDir), resolve(target));
  if (rel === '') return true;
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  return true;
}

/**
 * 在 baseDir 之下解析若干路径片段；任何向目录外逃逸的路径都会抛出异常。
 */
export function resolveInside(baseDir: string, ...segments: string[]): string {
  if (typeof baseDir !== 'string' || baseDir.includes('\0')) {
    throw new Error('非法路径');
  }
  for (const segment of segments) {
    if (typeof segment !== 'string' || segment.includes('\0')) {
      throw new Error('非法路径');
    }
  }
  const base = resolve(baseDir);
  const target = resolve(base, ...segments);
  if (!isPathInside(base, target)) {
    throw new Error('路径越界：禁止访问用户数据目录之外的路径');
  }
  return target;
}

/** 字面量比较，避免依赖运行环境的 locale */
export function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** 文件名中禁止出现的字符：Windows 保留字符与路径分隔符（控制字符单独过滤） */
const FORBIDDEN_FILENAME_CHARS = '<>:"/\\|?*';
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const NOTE_NAME_MAX_LENGTH = 80;

function hasControlChars(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** 控制字符直接移除，Windows 保留字符/分隔符替换为短横线 */
function cleanNoteTitleChars(value: string): string {
  let output = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) continue;
    output += FORBIDDEN_FILENAME_CHARS.includes(ch) ? '-' : ch;
  }
  return output;
}

function trimNameEdges(name: string): string {
  return name.replace(/^[.\s-]+/, '').replace(/[.\s-]+$/, '');
}

function truncateCodePoints(value: string, maxLength: number): string {
  const chars = Array.from(value);
  if (chars.length <= maxLength) return value;
  return chars.slice(0, maxLength).join('');
}

/**
 * 将笔记标题清洗为安全的文件名主干（不含扩展名）。
 * 无有效字符时返回空字符串，由调用方按 `note-<now>` 兜底。
 */
export function sanitizeNoteTitle(rawTitle: unknown): string {
  if (typeof rawTitle !== 'string') return '';
  let name = cleanNoteTitleChars(rawTitle).replace(/\s+/g, ' ').trim();
  name = trimNameEdges(name);
  // 若标题自带 .md 扩展名，先剥离，避免保存为 xxx.md.md
  name = name.replace(/\.md$/i, '');
  name = trimNameEdges(name);
  name = name.replace(/-{2,}/g, '-');
  name = trimNameEdges(name);
  name = truncateCodePoints(name, NOTE_NAME_MAX_LENGTH);
  name = trimNameEdges(name);
  if (name === '' || name === '.' || name === '..') return '';
  if (WINDOWS_RESERVED_NAME.test(name)) {
    name = truncateCodePoints(`_${name}`, NOTE_NAME_MAX_LENGTH);
    name = trimNameEdges(name);
  }
  return name;
}

/**
 * 校验笔记子目录：仅允许单个安全的相对路径段。
 * 含路径分隔符、`..`、非法字符或 Windows 保留名时视为无效，返回 null（调用方按无子目录处理）。
 */
export function sanitizeNoteFolder(folder: unknown): string | null {
  if (typeof folder !== 'string') return null;
  const trimmed = folder.trim();
  if (trimmed === '' || trimmed.length > NOTE_NAME_MAX_LENGTH) return null;
  if (trimmed === '.' || trimmed === '..' || trimmed.includes('..')) return null;
  if (hasControlChars(trimmed)) return null;
  if (Array.from(FORBIDDEN_FILENAME_CHARS).some((ch) => trimmed.includes(ch))) return null;
  if (/^[.\s]/.test(trimmed) || /[.\s]$/.test(trimmed)) return null;
  if (WINDOWS_RESERVED_NAME.test(trimmed)) return null;
  return trimmed;
}

/**
 * 从 Markdown 正文中提取第一个 ATX 标题（忽略围栏代码块内的内容）；
 * 找不到时回退为调用方提供的文件名标题。
 */
export function extractNoteTitle(content: string, fallbackTitle: string): string {
  const lines = content.split(/\r?\n/);
  let inFence = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (match) {
      const heading = (match[1] ?? '').trim();
      if (heading !== '') return heading;
    }
  }
  return fallbackTitle;
}
