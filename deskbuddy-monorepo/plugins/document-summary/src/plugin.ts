import type { DeskBuddyPlugin } from '@deskbuddy/types';
import { documentSummaryManifest } from './manifest';
import { errorResult, pluginError } from './result';
import { READ_DOCUMENT_TOOL, executeReadDocument } from './tools/readDocument';
import { SUMMARIZE_DOCUMENT_TOOL, executeSummarizeDocument } from './tools/summarizeDocument';

/** 文档摘要插件实现：清单 + 统一工具分发入口 */
export const documentSummaryPlugin: DeskBuddyPlugin = {
  manifest: documentSummaryManifest,
  async execute(toolName, args, context) {
    switch (toolName) {
      case READ_DOCUMENT_TOOL:
        return executeReadDocument(args, context);
      case SUMMARIZE_DOCUMENT_TOOL:
        return executeSummarizeDocument(args, context);
      default:
        return errorResult(toolName, pluginError('PLUGIN_PARAM_INVALID', `未知工具：${toolName}`));
    }
  },
};

export default documentSummaryPlugin;
