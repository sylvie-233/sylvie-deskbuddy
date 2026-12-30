import { DEFAULT_MAX_RESULTS, MAX_SEARCH_LIMIT, MIN_SEARCH_LIMIT, SETTING_MAX_RESULTS } from '../constants';

function toFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/** 将任意数值限制在 1~100（非有限数字回退默认 20） */
export function clampSearchLimit(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_MAX_RESULTS;
  const int = Math.trunc(value);
  return Math.min(MAX_SEARCH_LIMIT, Math.max(MIN_SEARCH_LIMIT, int));
}

/**
 * 解析单次搜索的返回上限：
 * 入参 limit 优先；否则读取插件设置 maxResults；否则回退默认 20；最终限制在 1~100。
 */
export function resolveSearchLimit(
  limit: number | undefined,
  pluginSettings: Record<string, unknown> | undefined,
): number {
  const direct = toFiniteNumber(limit);
  if (direct !== undefined) return clampSearchLimit(direct);

  let settingValue: unknown;
  if (typeof pluginSettings === 'object' && pluginSettings !== null) {
    settingValue = pluginSettings[SETTING_MAX_RESULTS];
  }
  const fromSetting = toFiniteNumber(settingValue);
  if (fromSetting !== undefined) return clampSearchLimit(fromSetting);

  return clampSearchLimit(DEFAULT_MAX_RESULTS);
}
