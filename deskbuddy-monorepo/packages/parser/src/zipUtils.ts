import { unzipSync } from 'fflate';
import type { UnzipFileFilter } from 'fflate';
import { MAX_UNZIPPED_TOTAL_BYTES, MAX_XML_ENTRY_BYTES } from './constants';
import { DocumentParseError } from './errors';
import { normalizeZipPath } from './utils';

/**
 * 从 ZIP 字节中只解压需要的条目，并限制单条目/总解压大小，防止压缩包炸弹。
 * 返回 Map：key 为规范化（小写、无前导斜杠）后的包内路径。
 *
 * @param data ZIP 字节
 * @param shouldInclude 根据规范化路径（小写）判断是否需要解压
 * @param failureMessage ZIP 损坏或格式不符时的错误提示（DOC_PARSE_FAILED）
 */
export function unzipSelectedEntries(
  data: Uint8Array,
  shouldInclude: (normalizedPath: string) => boolean,
  failureMessage: string,
): Map<string, Uint8Array> {
  let totalOriginalBytes = 0;
  const filter: UnzipFileFilter = (file) => {
    const normalized = normalizeZipPath(file.name);
    if (!shouldInclude(normalized)) return false;
    if (file.originalSize > MAX_XML_ENTRY_BYTES || totalOriginalBytes + file.originalSize > MAX_UNZIPPED_TOTAL_BYTES) {
      throw new DocumentParseError('DOC_PARSE_FAILED', '文档内容过大，无法解析');
    }
    totalOriginalBytes += file.originalSize;
    return true;
  };

  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(data, { filter });
  } catch (error) {
    if (error instanceof DocumentParseError) throw error;
    throw new DocumentParseError('DOC_PARSE_FAILED', failureMessage, { cause: error });
  }

  const entries = new Map<string, Uint8Array>();
  for (const [rawName, bytes] of Object.entries(unzipped)) {
    const normalized = normalizeZipPath(rawName);
    if (normalized.length === 0 || normalized.endsWith('/')) continue;
    entries.set(normalized, bytes);
  }
  return entries;
}
