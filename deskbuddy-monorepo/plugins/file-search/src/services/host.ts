import type { PluginContext, PluginLogger } from '@deskbuddy/types';

/** 安全调用 logger.info（测试或宿主可能提供不完整的 logger） */
export function logInfo(logger: PluginLogger | undefined, message: string, meta?: Record<string, unknown>): void {
  try {
    if (typeof logger?.info === 'function') logger.info(message, meta);
  } catch {
    // 日志失败不影响插件主流程
  }
}

/** 安全调用 logger.warn */
export function logWarn(logger: PluginLogger | undefined, message: string, meta?: Record<string, unknown>): void {
  try {
    if (typeof logger?.warn === 'function') logger.warn(message, meta);
  } catch {
    // 日志失败不影响插件主流程
  }
}

/** 安全调用 logger.error */
export function logError(logger: PluginLogger | undefined, message: string, meta?: Record<string, unknown>): void {
  try {
    if (typeof logger?.error === 'function') logger.error(message, meta);
  } catch {
    // 日志失败不影响插件主流程
  }
}

function cleanDirList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    if (item.trim().length === 0) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    dirs.push(item);
  }
  return dirs;
}

/**
 * 读取本次调用的授权目录：
 * - 优先使用 context.authorizedDirs（显式数组，包括空数组）；
 * - context 未提供数组时回退到宿主服务 services.getAuthorizedDirs()。
 * 这样既兼容宿主以任一方式注入，也避免显式空授权时越权回退。
 */
export function resolveAuthorizedDirs(context: PluginContext): string[] {
  if (Array.isArray(context.authorizedDirs)) {
    return cleanDirList(context.authorizedDirs);
  }
  try {
    const provided = context.services?.getAuthorizedDirs?.();
    return cleanDirList(provided);
  } catch (error) {
    logWarn(context.logger, '读取授权目录失败', {
      message: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}
