import type { PluginResult } from '@deskbuddy/types';
import { errorResult, pluginError } from '../result';

/** 解析结果：成功携带值，失败直接携带可返回的 PluginResult */
export type Parsed<T> = { ok: true; value: T } | { ok: false; result: PluginResult };

/** 校验入参为普通对象 */
export function parseObjectArgs(tool: string, args: unknown): Parsed<Record<string, unknown>> {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return {
      ok: false,
      result: errorResult(tool, pluginError('PLUGIN_PARAM_INVALID', '工具入参必须为对象')),
    };
  }
  return { ok: true, value: args as Record<string, unknown> };
}

/** 校验必填字符串参数 path */
export function parseRequiredPath(tool: string, args: Record<string, unknown>): Parsed<string> {
  const value = args.path;
  if (typeof value !== 'string' || value.trim().length === 0) {
    return {
      ok: false,
      result: errorResult(tool, pluginError('PLUGIN_PARAM_INVALID', '缺少有效参数 path')),
    };
  }
  return { ok: true, value };
}

/** 读取可选数值参数：缺省/null 视为未提供，其余非有限数值判为入参错误 */
export function parseOptionalNumberArg(
  tool: string,
  args: Record<string, unknown>,
  key: string,
): Parsed<number | undefined> {
  const value = args[key];
  if (value === undefined || value === null) {
    return { ok: true, value: undefined };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return {
      ok: false,
      result: errorResult(tool, pluginError('PLUGIN_PARAM_INVALID', `参数 ${key} 必须为有效数字`)),
    };
  }
  return { ok: true, value };
}

/** 取整并钳制到 [min, max] */
export function clampInteger(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/** 取消信号是否已触发 */
export function isAborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}
