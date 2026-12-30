import { toAppError, truncateText } from '@deskbuddy/core';
import type { DocumentSummaryData, PluginContext, PluginResult } from '@deskbuddy/types';
import { DEFAULT_MAX_LENGTH, MAX_MAX_LENGTH, MIN_MAX_LENGTH } from '../manifest';
import { abortedResult, errorResult, pluginError } from '../result';
import {
  clampInteger,
  isAborted,
  parseObjectArgs,
  parseOptionalNumberArg,
  parseRequiredPath,
} from './args';
import { loadDocumentForModel, resolveMaxCharsLimit } from './loadDocument';

export const SUMMARIZE_DOCUMENT_TOOL = 'summarize_document';

/** 向表现层建议进入思考态；失败不影响摘要主链路 */
function suggestThinking(context: PluginContext): void {
  try {
    context.services.suggestPetState?.({ state: 'thinking', emotion: 'focused' });
  } catch {
    // 表现层建议属于非关键路径，忽略异常
  }
}

/**
 * summarize_document：解析文档、经宿主调用模型生成要点摘要。
 * 流程：入参校验 -> 路径/隐私/确认/解析（loadDocumentForModel）-> 文本截断 -> 宿主摘要 -> 结果装配。
 */
export async function executeSummarizeDocument(args: unknown, context: PluginContext): Promise<PluginResult> {
  const tool = SUMMARIZE_DOCUMENT_TOOL;
  if (isAborted(context.signal)) {
    return abortedResult(tool);
  }

  const parsedArgs = parseObjectArgs(tool, args);
  if (!parsedArgs.ok) return parsedArgs.result;

  const pathResult = parseRequiredPath(tool, parsedArgs.value);
  if (!pathResult.ok) return pathResult.result;

  const maxCharsArg = parseOptionalNumberArg(tool, parsedArgs.value, 'maxChars');
  if (!maxCharsArg.ok) return maxCharsArg.result;

  const maxLengthArg = parseOptionalNumberArg(tool, parsedArgs.value, 'maxLength');
  if (!maxLengthArg.ok) return maxLengthArg.result;

  const maxChars = resolveMaxCharsLimit(maxCharsArg.value, context);
  const maxLength = clampInteger(maxLengthArg.value ?? DEFAULT_MAX_LENGTH, MIN_MAX_LENGTH, MAX_MAX_LENGTH);

  // 路径校验、隐私模式与上传前确认、文档解析都由公共流程统一处理
  const loaded = await loadDocumentForModel({
    tool,
    path: pathResult.value,
    maxChars,
    context,
  });
  if (!loaded.ok) return loaded.result;

  if (typeof context.services.summarize !== 'function') {
    return errorResult(tool, pluginError('PLUGIN_FAILED', '宿主未提供摘要能力', false));
  }

  // 双重保险：即使解析器未按 maxChars 截断，也不向模型发送超限正文
  const parsedText = typeof loaded.document.text === 'string' ? loaded.document.text : '';
  const cut = truncateText(parsedText, maxChars);
  const finalText = cut.text;
  if (finalText.trim().length === 0) {
    return errorResult(tool, pluginError('DOC_PARSE_FAILED', '未能从文档中提取到文本内容'));
  }
  const truncated = loaded.document.truncated || cut.truncated;
  const fileName =
    typeof loaded.document.fileName === 'string' && loaded.document.fileName.length > 0
      ? loaded.document.fileName
      : loaded.fileName;

  if (isAborted(context.signal)) {
    return abortedResult(tool);
  }

  suggestThinking(context);

  let summaryRaw: string;
  try {
    summaryRaw = await context.services.summarize({
      path: loaded.realPath,
      fileName,
      text: finalText,
      maxLength,
      signal: context.signal,
    });
  } catch (error) {
    const appError = toAppError(error, 'INTERNAL_ERROR');
    const mapped =
      isAborted(context.signal) && appError.code !== 'CHAT_CANCELLED'
        ? { code: 'CHAT_CANCELLED' as const, message: appError.message, retriable: false }
        : appError;
    return errorResult(tool, pluginError(mapped.code, `生成摘要失败：${mapped.message}`, mapped.retriable));
  }

  if (isAborted(context.signal)) {
    return abortedResult(tool);
  }

  const summary = typeof summaryRaw === 'string' ? summaryRaw.trim() : '';
  if (summary.length === 0) {
    return errorResult(tool, pluginError('PLUGIN_FAILED', '模型未返回摘要内容', true));
  }

  const data: DocumentSummaryData = {
    summary,
    sourcePath: loaded.realPath,
    fileName,
    truncated,
  };

  return {
    ok: true,
    tool,
    data,
    message: `已生成《${fileName}》的要点摘要`,
    cardType: 'document-summary',
    state: { state: 'success', emotion: 'happy' },
  };
}
