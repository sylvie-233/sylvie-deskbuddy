import { access, link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/** 判断是否为普通对象（排除 null 与数组） */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 提取 Node 文件系统错误的 errno 码 */
export function errnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

export function isErrno(error: unknown, code: string): boolean {
  return errnoCode(error) === code;
}

/** 读取文本文件；缺失、无权限或读取失败均返回 null。自动剥离 UTF-8 BOM。 */
export async function readTextFile(filePath: string): Promise<string | null> {
  try {
    const text = await readFile(filePath, 'utf8');
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch {
    return null;
  }
}

/**
 * 读取并解析 JSON 文件。
 * 返回 undefined 表示文件缺失、读取失败或 JSON 损坏；合法的 JSON `null` 返回 null。
 */
export async function readJsonValue(filePath: string): Promise<unknown> {
  const text = await readTextFile(filePath);
  if (text === null) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** 确定性格式化 JSON 文本，便于人工排查与 diff */
export function stringifyJson(value: unknown): string {
  const text = JSON.stringify(value, null, 2);
  return `${text === undefined ? 'null' : text}\n`;
}

/** 尽力删除文件，忽略所有错误（用于清理临时文件） */
export async function safeRm(filePath: string): Promise<void> {
  try {
    await rm(filePath, { force: true });
  } catch {
    // 清理失败不影响主流程
  }
}

let tempSequence = 0;

function makeTempPath(target: string): string {
  tempSequence += 1;
  return join(dirname(target), `.${basename(target)}.${process.pid}.${tempSequence}.tmp`);
}

export interface AtomicWriteOptions {
  /** 文件权限（POSIX），如 API Key 文件使用 0o600 */
  mode?: number;
}

/**
 * 原子覆盖写入：先写同目录临时文件，再重命名到目标路径。
 * Windows 上重命名覆盖已存在文件可能因占用/权限失败，此时回退为删除旧文件后重试。
 */
export async function writeFileAtomic(
  target: string,
  data: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const tmp = makeTempPath(target);
  try {
    await writeFile(tmp, data, {
      encoding: 'utf8',
      ...(options.mode === undefined ? {} : { mode: options.mode }),
    });
    try {
      await rename(tmp, target);
    } catch (error) {
      const code = errnoCode(error);
      if (code === 'EEXIST' || code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
        let targetExists = false;
        try {
          await access(target);
          targetExists = true;
        } catch {
          targetExists = false;
        }
        // 仅在目标确实存在时才删除旧文件，避免权限异常时误删
        if (!targetExists && code !== 'EEXIST') throw error;
        await rm(target, { force: true });
        await rename(tmp, target);
      } else {
        throw error;
      }
    }
  } catch (error) {
    await safeRm(tmp);
    throw error;
  }
}

const LINK_UNSUPPORTED_CODES = new Set(['EPERM', 'ENOSYS', 'EXDEV', 'EOPNOTSUPP', 'ENOTSUP']);

/**
 * 原子创建新文件：内容完整写入临时文件后，通过硬链接以“不覆盖”语义原子落位。
 * 目标已存在时返回 false；文件系统不支持硬链接时回退到 `wx` 独占写入。
 */
export async function writeNewFileAtomic(target: string, data: string): Promise<boolean> {
  await mkdir(dirname(target), { recursive: true });
  const tmp = makeTempPath(target);
  try {
    await writeFile(tmp, data, 'utf8');
    try {
      await link(tmp, target);
      return true;
    } catch (error) {
      const code = errnoCode(error);
      if (code === 'EEXIST') return false;
      if (code !== undefined && LINK_UNSUPPORTED_CODES.has(code)) {
        try {
          await writeFile(target, data, { encoding: 'utf8', flag: 'wx' });
          return true;
        } catch (fallbackError) {
          if (isErrno(fallbackError, 'EEXIST')) return false;
          throw fallbackError;
        }
      }
      throw error;
    }
  } finally {
    await safeRm(tmp);
  }
}
