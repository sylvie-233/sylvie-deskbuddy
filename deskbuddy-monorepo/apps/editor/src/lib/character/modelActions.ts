/**
 * 角色模型动作目录辅助（E-23 与演出模块打通）：
 * 复用 @deskbuddy/core 的 createActionCatalog，把模型 Motion 的 action 合并进
 * 候选校验、导出校验、候选池下拉与演出模拟器。
 */
import type { CharacterModelDocument } from '@deskbuddy/types';
import { createActionCatalog } from '@deskbuddy/core';
import type { ActionCatalog, ActionCatalogEntry } from '@deskbuddy/core';

export interface ModelActionInfo {
  /** 动作标识（候选 action） */
  action: string;
  /** 展示名称（Motion.name 优先） */
  name: string;
  /** 提供该动作的 Motion id 列表 */
  motionIds: string[];
  description?: string;
}

function toModelActionInfo(entry: ActionCatalogEntry): ModelActionInfo {
  const info: ModelActionInfo = {
    action: entry.action,
    name: entry.name,
    motionIds: [...(entry.motionIds ?? [])],
  };
  if (entry.description !== undefined) info.description = entry.description;
  return info;
}

/** 当前模型 Motion 提供的动作列表（去重、按出现顺序） */
export function getModelActionInfos(
  document: CharacterModelDocument | null | undefined,
): ModelActionInfo[] {
  if (!document) return [];
  return createActionCatalog(document).modelEntries.map(toModelActionInfo);
}

/** action → 模型动作信息（含 Motion id 列表） */
export function getModelActionInfoMap(
  document: CharacterModelDocument | null | undefined,
): Map<string, ModelActionInfo> {
  const map = new Map<string, ModelActionInfo>();
  for (const info of getModelActionInfos(document)) {
    if (!map.has(info.action)) map.set(info.action, info);
  }
  return map;
}

/** 内置动作 + 当前模型动作的合并动作目录 */
export function getEditorActionCatalog(
  document: CharacterModelDocument | null | undefined,
): ActionCatalog {
  return createActionCatalog(document ?? null);
}

/** 内置动作 + 模型动作的并集（与桌面端配置校验口径一致） */
export function getAvailableActionNames(
  document: CharacterModelDocument | null | undefined,
): string[] {
  return [...createActionCatalog(document ?? null).actions];
}

/** 模型 Motion 提供的动作名集合 */
export function getModelActionNameSet(
  document: CharacterModelDocument | null | undefined,
): Set<string> {
  return new Set(createActionCatalog(document ?? null).modelActions);
}

/** 模型 Motion 提供的动作对应的 Motion id 列表；非模型动作返回 undefined */
export function getModelMotionIdsForAction(
  document: CharacterModelDocument | null | undefined,
  action: string,
): string[] | undefined {
  if (!document) return undefined;
  const entry = createActionCatalog(document).modelEntries.find((item) => item.action === action);
  if (!entry) return undefined;
  return [...(entry.motionIds ?? [])];
}
