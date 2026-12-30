import path from 'node:path';
import { isHiddenOrSystemPath, isPathInside } from '@deskbuddy/core';
import type { OpenPathData, PluginContext, PluginResult } from '@deskbuddy/types';
import {
  CANCELED_MESSAGE,
  NO_AUTHORIZED_DIRS_MESSAGE,
  OPEN_FOLDER_FAILED_MESSAGE,
  OPEN_FOLDER_SUCCESS_MESSAGE,
  TOOL_NAMES,
} from '../constants';
import { logError } from '../services/host';
import { resolveAuthorizedTarget } from '../services/pathAccess';
import type { OpenPathArgs } from '../types';
import { errorResult } from './resultHelpers';

/** 执行 open_folder 工具：打开目录本身，或文件所在目录（均在授权目录内） */
export async function executeOpenFolder(
  args: OpenPathArgs,
  context: PluginContext,
  authorizedDirs: string[],
): Promise<PluginResult<OpenPathData | null>> {
  const tool = TOOL_NAMES.openFolder;

  if (authorizedDirs.length === 0) {
    return errorResult(tool, 'PERMISSION_DENIED', NO_AUTHORIZED_DIRS_MESSAGE);
  }

  const outcome = await resolveAuthorizedTarget(args.path, authorizedDirs);
  if (!outcome.ok) return errorResult(tool, outcome.code, outcome.message);

  const { realPath, realRoot, kind } = outcome.target;
  let targetDir: string;
  if (kind === 'directory') {
    targetDir = realPath;
  } else if (kind === 'file') {
    targetDir = path.dirname(realPath);
  } else {
    return errorResult(tool, 'PLUGIN_FAILED', '该路径既不是文件也不是目录，无法打开所在目录');
  }

  // 文件所在目录同样必须仍在真实授权根内，且不得落入隐藏/系统目录
  if (!isPathInside(realRoot, targetDir)) {
    return errorResult(tool, 'PERMISSION_DENIED', '该路径指向授权目录之外');
  }
  const relativeDir = path.relative(realRoot, targetDir);
  if (relativeDir === '..' || relativeDir.startsWith(`..${path.sep}`)) {
    return errorResult(tool, 'PERMISSION_DENIED', '该路径指向授权目录之外');
  }
  if (relativeDir.length > 0 && isHiddenOrSystemPath(relativeDir)) {
    return errorResult(tool, 'PERMISSION_DENIED', '不允许访问隐藏或系统目录');
  }

  if (context.signal?.aborted) {
    return errorResult(tool, 'CHAT_CANCELLED', CANCELED_MESSAGE);
  }

  let opened = false;
  try {
    opened = await context.services.openFolder(targetDir);
  } catch (error) {
    logError(context.logger, '调用宿主打开目录失败', {
      path: targetDir,
      reason: error instanceof Error ? error.message : String(error),
    });
    return errorResult(tool, 'PLUGIN_FAILED', OPEN_FOLDER_FAILED_MESSAGE);
  }
  if (!opened) {
    return errorResult(tool, 'PLUGIN_FAILED', OPEN_FOLDER_FAILED_MESSAGE);
  }

  return {
    ok: true,
    tool,
    data: { opened: true },
    message: OPEN_FOLDER_SUCCESS_MESSAGE,
    state: { state: 'success', emotion: 'neutral' },
  };
}
