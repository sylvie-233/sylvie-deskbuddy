import path from 'node:path';
import type { OpenPathData, PluginContext, PluginResult } from '@deskbuddy/types';
import {
  CANCELED_MESSAGE,
  NO_AUTHORIZED_DIRS_MESSAGE,
  OPEN_FILE_FAILED_MESSAGE,
  TOOL_NAMES,
} from '../constants';
import { logError } from '../services/host';
import { resolveAuthorizedTarget } from '../services/pathAccess';
import type { OpenPathArgs } from '../types';
import { errorResult } from './resultHelpers';

/** 执行 open_file 工具：校验文件位于授权目录内后调用系统默认程序打开真实路径 */
export async function executeOpenFile(
  args: OpenPathArgs,
  context: PluginContext,
  authorizedDirs: string[],
): Promise<PluginResult<OpenPathData | null>> {
  const tool = TOOL_NAMES.openFile;

  if (authorizedDirs.length === 0) {
    return errorResult(tool, 'PERMISSION_DENIED', NO_AUTHORIZED_DIRS_MESSAGE);
  }

  const outcome = await resolveAuthorizedTarget(args.path, authorizedDirs);
  if (!outcome.ok) return errorResult(tool, outcome.code, outcome.message);
  if (outcome.target.kind !== 'file') {
    return errorResult(tool, 'PLUGIN_FAILED', '该路径不是文件，无法打开');
  }

  if (context.signal?.aborted) {
    return errorResult(tool, 'CHAT_CANCELLED', CANCELED_MESSAGE);
  }

  let opened = false;
  try {
    opened = await context.services.openFile(outcome.target.realPath);
  } catch (error) {
    logError(context.logger, '调用宿主打开文件失败', {
      path: outcome.target.realPath,
      reason: error instanceof Error ? error.message : String(error),
    });
    return errorResult(tool, 'PLUGIN_FAILED', OPEN_FILE_FAILED_MESSAGE);
  }
  if (!opened) {
    return errorResult(tool, 'PLUGIN_FAILED', OPEN_FILE_FAILED_MESSAGE);
  }

  const fileName = path.basename(outcome.target.realPath) || outcome.target.realPath;
  return {
    ok: true,
    tool,
    data: { opened: true },
    message: `已为你打开文件「${fileName}」`,
    cardType: 'file-open',
    state: { state: 'success', emotion: 'happy' },
  };
}
