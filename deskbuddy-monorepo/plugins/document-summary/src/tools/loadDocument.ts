import type { Stats } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { isCaseInsensitivePath, isHiddenOrSystemPath, isPathInside, toAppError, validatePathAccess } from '@deskbuddy/core';
import { DocumentParseError, parseDocument } from '@deskbuddy/parser';
import type { ConfirmDecision, DocumentParseResult, PluginContext, PluginResult } from '@deskbuddy/types';
import {
  DEFAULT_MAX_CHARS_SETTING_KEY,
  DEFAULT_MAX_CHARS_SETTING_VALUE,
  DOCUMENT_SUMMARY_PLUGIN_ID,
  MAX_MAX_CHARS,
  MIN_MAX_CHARS,
} from '../manifest';
import { abortedResult, errorResult, pluginError } from '../result';
import { clampInteger, isAborted } from './args';

export interface LoadDocumentOptions {
  /** 当前工具名，用于错误结果回填 */
  tool: string;
  /** 调用方传入的原始路径 */
  path: string;
  /** 已钳制的文本字符上限 */
  maxChars: number;
  context: PluginContext;
}

export type LoadDocumentOutcome =
  | {
      ok: true;
      document: DocumentParseResult;
      realPath: string;
      fileName: string;
      sizeBytes: number;
    }
  | { ok: false; result: PluginResult };

export type RealRelativePathCheck =
  | { ok: true }
  | { ok: false; error: 'outside' | 'hidden'; message: string };

/**
 * realpath 解析后的二次校验：真实路径相对真实授权根的后缀
 * - 以 '..' 开头（含 '..'、'../x'、'..\\x'）或为绝对路径（如跨盘符）：越界拒绝；
 * - 含隐藏或系统目录片段（如 .git、AppData）：拒绝；
 * - 空字符串（等于授权根）或普通相对路径：通过。
 */
export function checkRealRelativePath(relativeReal: string): RealRelativePathCheck {
  if (relativeReal.startsWith('..') || path.isAbsolute(relativeReal)) {
    return { ok: false, error: 'outside', message: '路径越界或指向未授权位置' };
  }
  if (relativeReal.length > 0 && isHiddenOrSystemPath(relativeReal)) {
    return { ok: false, error: 'hidden', message: '不允许访问隐藏或系统目录' };
  }
  return { ok: true };
}

interface RegularFileInfo {
  ok: true;
  size: number;
}

function getFsErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** 读取插件设置 defaultMaxChars；缺失或非法时回退默认 12000 */
function readConfiguredDefaultMaxChars(context: PluginContext): number {
  const fromPlugin = context.pluginSettings?.[DEFAULT_MAX_CHARS_SETTING_KEY];
  if (isFiniteNumber(fromPlugin)) return fromPlugin;

  const pluginId = typeof context.pluginId === 'string' && context.pluginId.length > 0
    ? context.pluginId
    : DOCUMENT_SUMMARY_PLUGIN_ID;
  const fromApp = context.appSettings?.pluginSettings?.[pluginId]?.[DEFAULT_MAX_CHARS_SETTING_KEY];
  if (isFiniteNumber(fromApp)) return fromApp;
  const fromCanonical = context.appSettings?.pluginSettings?.[DOCUMENT_SUMMARY_PLUGIN_ID]?.[DEFAULT_MAX_CHARS_SETTING_KEY];
  if (isFiniteNumber(fromCanonical)) return fromCanonical;

  return DEFAULT_MAX_CHARS_SETTING_VALUE;
}

/** 计算本次读取/发送给模型的文本上限：入参优先，其次插件设置，最后默认 12000；统一钳制到 500~20000 */
export function resolveMaxCharsLimit(maxCharsArg: number | undefined, context: PluginContext): number {
  const raw = maxCharsArg ?? readConfiguredDefaultMaxChars(context);
  return clampInteger(raw, MIN_MAX_CHARS, MAX_MAX_CHARS);
}

async function statRegularFile(tool: string, realPath: string): Promise<RegularFileInfo | { ok: false; result: PluginResult }> {
  let stats: Stats;
  try {
    stats = await stat(realPath);
  } catch (error) {
    const code = getFsErrorCode(error);
    if (code === 'EACCES' || code === 'EPERM') {
      return {
        ok: false,
        result: errorResult(tool, pluginError('PERMISSION_DENIED', '没有权限访问该文件')),
      };
    }
    return {
      ok: false,
      result: errorResult(tool, pluginError('DOC_PARSE_FAILED', '文件不存在或无法访问')),
    };
  }
  if (!stats.isFile()) {
    return {
      ok: false,
      result: errorResult(tool, pluginError('DOC_PARSE_FAILED', '目标路径不是普通文件，无法读取')),
    };
  }
  return { ok: true, size: stats.size };
}

function mapParseError(tool: string, error: unknown): PluginResult {
  if (error instanceof DocumentParseError) {
    // 解析失败统一不重试；CHAT_CANCELLED 保留错误码
    return errorResult(tool, pluginError(error.code, error.message, false));
  }
  const appError = toAppError(error, 'DOC_PARSE_FAILED');
  return errorResult(tool, pluginError(appError.code, appError.message, false));
}

/**
 * 读取文档并准备发送给模型的公共流程：
 * 1. 词法路径校验（授权目录内）；
 * 2. realpath 解析并确保真实路径仍在授权根内（防符号链接越界）；
 * 3. 校验普通文件；
 * 4. 隐私模式拦截 / 上传前确认；
 * 5. 调用 parser 解析并按 maxChars 截断；空正文与不支持类型返回明确错误。
 *
 * 任一步失败均返回 PluginResult 错误，不向调用方泄漏异常或文档正文。
 */
export async function loadDocumentForModel(options: LoadDocumentOptions): Promise<LoadDocumentOutcome> {
  const { tool, path: requestedPath, maxChars, context } = options;
  const signal = context.signal;
  if (isAborted(signal)) {
    return { ok: false, result: abortedResult(tool) };
  }

  // 1. 词法级授权目录校验（同时可拦截相对路径、空字节与隐藏/系统目录）
  const access = validatePathAccess(requestedPath, context.authorizedDirs);
  if (!access.allowed || access.matchedRoot === undefined) {
    return {
      ok: false,
      result: errorResult(tool, pluginError('PERMISSION_DENIED', '只能读取授权目录内的文件')),
    };
  }

  // 2. 解析真实路径与授权根真实路径，防止符号链接越界
  let realPath: string;
  try {
    realPath = await realpath(access.normalizedPath);
  } catch (error) {
    const code = getFsErrorCode(error);
    if (code === 'EACCES' || code === 'EPERM') {
      return {
        ok: false,
        result: errorResult(tool, pluginError('PERMISSION_DENIED', '没有权限访问该文件')),
      };
    }
    return {
      ok: false,
      result: errorResult(tool, pluginError('DOC_PARSE_FAILED', '文件不存在或无法访问')),
    };
  }

  let realRoot: string;
  try {
    realRoot = await realpath(access.matchedRoot);
  } catch {
    return {
      ok: false,
      result: errorResult(tool, pluginError('PERMISSION_DENIED', '路径越界或指向未授权位置')),
    };
  }

  const caseInsensitive = isCaseInsensitivePath(realRoot) || isCaseInsensitivePath(realPath);
  if (!isPathInside(realRoot, realPath, { caseInsensitive })) {
    return {
      ok: false,
      result: errorResult(tool, pluginError('PERMISSION_DENIED', '路径越界或指向未授权位置')),
    };
  }

  // 2.5) 真实路径相对真实授权根的二次校验：防 '..'/跨盘符越界，以及普通名称软链接指向隐藏/系统目录
  const relativeCheck = checkRealRelativePath(path.relative(realRoot, realPath));
  if (!relativeCheck.ok) {
    return {
      ok: false,
      result: errorResult(tool, pluginError('PERMISSION_DENIED', relativeCheck.message)),
    };
  }

  if (isAborted(signal)) {
    return { ok: false, result: abortedResult(tool) };
  }

  // 3. 必须是普通文件
  const fileInfo = await statRegularFile(tool, realPath);
  if (!fileInfo.ok) {
    return { ok: false, result: fileInfo.result };
  }
  const fileName = path.basename(realPath);

  // 4. 隐私模式与上传前确认：任何正文返回/上传前均受约束
  const privacy = context.appSettings?.privacy;
  if (privacy?.privacyMode === true) {
    return {
      ok: false,
      result: errorResult(
        tool,
        pluginError('PERMISSION_DENIED', '隐私模式已开启：文档正文不会上传给模型，已阻止读取与摘要'),
      ),
    };
  }

  if (privacy?.uploadDocumentConfirmed !== true) {
    let decision: ConfirmDecision;
    try {
      decision = await context.services.confirm({
        tool,
        title: '上传文档正文前确认',
        message: `即将读取《${fileName}》的正文并发送给云端模型处理，是否允许？`,
        details: {
          fileName,
          path: realPath,
          sizeBytes: String(fileInfo.size),
        },
        rememberable: true,
      });
    } catch (error) {
      const appError = toAppError(error, 'PLUGIN_FAILED');
      return {
        ok: false,
        result: errorResult(
          tool,
          pluginError(appError.code, `上传前确认失败：${appError.message}`, appError.retriable),
        ),
      };
    }
    if (isAborted(signal)) {
      return { ok: false, result: abortedResult(tool) };
    }
    if (decision?.approved !== true) {
      return {
        ok: false,
        result: errorResult(tool, pluginError('PERMISSION_DENIED', '已取消：文档内容未上传')),
      };
    }
  }

  if (isAborted(signal)) {
    return { ok: false, result: abortedResult(tool) };
  }

  // 5. 解析文档：仅使用 realPath，避免词法路径与真实路径不一致
  let parsed: DocumentParseResult;
  try {
    parsed = await parseDocument(realPath, { maxChars, signal });
  } catch (error) {
    return { ok: false, result: mapParseError(tool, error) };
  }

  if (isAborted(signal)) {
    return { ok: false, result: abortedResult(tool) };
  }

  if (parsed.unsupported === true) {
    return {
      ok: false,
      result: errorResult(
        tool,
        pluginError(
          'DOC_UNSUPPORTED',
          '暂不支持解析该文件类型，请转换为 txt/md/pdf/docx/xlsx/csv 后再试（不会编造文件内容）',
        ),
      ),
    };
  }

  const text = typeof parsed.text === 'string' ? parsed.text : '';
  if (text.trim().length === 0) {
    return {
      ok: false,
      result: errorResult(tool, pluginError('DOC_PARSE_FAILED', '未能从文档中提取到文本内容')),
    };
  }

  return {
    ok: true,
    document: parsed,
    realPath,
    fileName,
    sizeBytes: fileInfo.size,
  };
}
