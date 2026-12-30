import type { DocumentParseResult, PluginContext, PluginResult } from '@deskbuddy/types';
import { abortedResult } from '../result';
import {
  isAborted,
  parseObjectArgs,
  parseOptionalNumberArg,
  parseRequiredPath,
} from './args';
import { loadDocumentForModel, resolveMaxCharsLimit } from './loadDocument';

export const READ_DOCUMENT_TOOL = 'read_document';

/** read_document 返回数据 */
export interface ReadDocumentData {
  document: DocumentParseResult;
}

/**
 * read_document：读取授权目录内文档并返回统一解析结果。
 * 由于返回的正文会进入模型上下文，同样执行隐私模式与上传前确认。
 */
export async function executeReadDocument(args: unknown, context: PluginContext): Promise<PluginResult> {
  const tool = READ_DOCUMENT_TOOL;
  if (isAborted(context.signal)) {
    return abortedResult(tool);
  }

  const parsedArgs = parseObjectArgs(tool, args);
  if (!parsedArgs.ok) return parsedArgs.result;

  const pathResult = parseRequiredPath(tool, parsedArgs.value);
  if (!pathResult.ok) return pathResult.result;

  const maxCharsArg = parseOptionalNumberArg(tool, parsedArgs.value, 'maxChars');
  if (!maxCharsArg.ok) return maxCharsArg.result;

  const maxChars = resolveMaxCharsLimit(maxCharsArg.value, context);
  const loaded = await loadDocumentForModel({
    tool,
    path: pathResult.value,
    maxChars,
    context,
  });
  if (!loaded.ok) return loaded.result;

  const { document } = loaded;
  const text = typeof document.text === 'string' ? document.text : '';
  const fileName =
    typeof document.fileName === 'string' && document.fileName.length > 0
      ? document.fileName
      : loaded.fileName;
  const truncatedSuffix = document.truncated ? '（已截断）' : '';
  const data: ReadDocumentData = { document };

  return {
    ok: true,
    tool,
    data,
    message: `已读取《${fileName}》，共 ${text.length} 字符${truncatedSuffix}`,
    cardType: 'document-read',
    state: { state: 'success', emotion: 'focused' },
  };
}
