import type { CharacterModelDocument, PetAction } from '@deskbuddy/types';
import { CHARACTER_ACTION_PATTERN } from './character/limits';
import { PET_ACTIONS } from './constants';

/** 动作目录条目：内置程序化动作或角色模型 Motion 提供的动作 */
export interface ActionCatalogEntry {
  /** 动作标识（候选池 / 指令 / 工具 / pet:perform 引用） */
  action: string;
  /** 展示名称：内置动作使用中文名，模型动作优先使用 Motion.name */
  name: string;
  description?: string;
  source: 'builtin' | 'model';
  /** 模型动作对应的 Motion id 列表（内置动作为空） */
  motionIds?: string[];
}

/**
 * 统一动作目录：
 * - 内置 26 个程序化动作；
 * - 当前角色模型全部 Motion 的 action 集合（可包含自定义动作，如 look_around）；
 * - playableActions 表示演出筛选实际可用的集合：有模型时用模型动作集合，无模型时用内置动作集合。
 */
export interface ActionCatalog {
  readonly hasModel: boolean;
  readonly entries: readonly ActionCatalogEntry[];
  readonly builtinEntries: readonly ActionCatalogEntry[];
  readonly modelEntries: readonly ActionCatalogEntry[];
  /** 内置动作 + 模型动作的并集（用于配置校验的宽松动作集合） */
  readonly actions: readonly string[];
  /** 模型 Motion 实际提供的 action（无模型时为空） */
  readonly modelActions: readonly string[];
  /** 演出筛选与工具校验可用动作：有模型时用模型动作集合，无模型时用内置动作集合 */
  readonly playableActions: readonly string[];
  /** 动作是否在内置 + 模型并集目录中 */
  has(action: string): boolean;
  /** 动作当前是否可播放（有模型时仅模型 Motion 提供的动作） */
  isPlayable(action: string): boolean;
  get(action: string): ActionCatalogEntry | undefined;
}

export const BUILTIN_ACTION_LABELS: Readonly<Record<PetAction, string>> = {
  idle: '待机',
  blink: '眨眼',
  nod: '点头',
  wave: '挥手',
  point: '指向',
  search: '搜索',
  celebrate: '庆祝',
  wait_confirm: '等待确认',
  dance: '跳舞',
  jump: '跳跃',
  spin: '转圈',
  heart: '比心',
  sleep: '睡觉',
  stretch: '伸懒腰',
  bow: '鞠躬',
  sing: '唱歌',
  clap: '拍手',
  think: '思考',
  shy: '害羞',
  angry: '生气',
  cry: '哭',
  eat: '吃东西',
  salute: '敬礼',
  sneeze: '打喷嚏',
  pose: '摆造型',
  backflip: '翻跟头',
};

/** 判断字符串是否是合法的动作标识（与模型 Motion.action 约束一致） */
export function isActionName(value: unknown): value is string {
  return typeof value === 'string' && CHARACTER_ACTION_PATTERN.test(value);
}

function createBuiltinEntries(): ActionCatalogEntry[] {
  return PET_ACTIONS.map((action) => ({
    action,
    name: BUILTIN_ACTION_LABELS[action] ?? action,
    source: 'builtin',
  }));
}

interface ModelMotionGroup {
  action: string;
  name?: string;
  description?: string;
  motionIds: string[];
}

function collectModelMotionGroups(model: CharacterModelDocument | null | undefined): ModelMotionGroup[] {
  const motions = Array.isArray(model?.motions) ? model.motions : [];
  const groups = new Map<string, ModelMotionGroup>();
  for (const motion of motions) {
    if (!motion || typeof motion !== 'object') continue;
    const action = typeof motion.action === 'string' ? motion.action.trim() : '';
    if (!isActionName(action)) continue;
    let group = groups.get(action);
    if (!group) {
      group = { action, motionIds: [] };
      groups.set(action, group);
    }
    if (typeof motion.id === 'string' && motion.id.trim().length > 0) {
      group.motionIds.push(motion.id.trim());
    }
    if (group.name === undefined && typeof motion.name === 'string' && motion.name.trim().length > 0) {
      group.name = motion.name.trim();
    }
  }
  return Array.from(groups.values());
}

function isActionCatalogLike(value: unknown): value is ActionCatalog {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<ActionCatalog>;
  return (
    Array.isArray(candidate.entries) &&
    Array.isArray(candidate.actions) &&
    Array.isArray(candidate.playableActions) &&
    typeof candidate.has === 'function' &&
    typeof candidate.get === 'function'
  );
}

/** 从角色模型文档构建动作目录（无模型时仅包含内置 26 动作） */
export function createActionCatalog(model?: CharacterModelDocument | null): ActionCatalog {
  const hasModel = Boolean(model && typeof model === 'object');
  const builtinEntries = createBuiltinEntries();
  const groups = collectModelMotionGroups(model);
  const entryByAction = new Map<string, ActionCatalogEntry>();
  for (const entry of builtinEntries) entryByAction.set(entry.action, entry);
  const unionEntries: ActionCatalogEntry[] = builtinEntries.map((entry) => ({ ...entry }));
  const modelEntries: ActionCatalogEntry[] = [];
  for (const group of groups) {
    const existing = entryByAction.get(group.action);
    const name = group.name ?? existing?.name ?? group.action;
    const modelEntry: ActionCatalogEntry = {
      action: group.action,
      name,
      source: 'model',
      motionIds: [...group.motionIds],
    };
    if (group.description !== undefined) modelEntry.description = group.description;
    modelEntries.push(modelEntry);
    const merged: ActionCatalogEntry = {
      ...modelEntry,
      ...(existing?.description !== undefined ? { description: existing.description } : {}),
    };
    if (existing) {
      const index = unionEntries.findIndex((entry) => entry.action === group.action);
      if (index >= 0) unionEntries[index] = merged;
      else unionEntries.push(merged);
      entryByAction.set(group.action, merged);
    } else {
      unionEntries.push(merged);
      entryByAction.set(group.action, merged);
    }
  }

  const modelActions = groups.map((group) => group.action);
  const builtinActions = PET_ACTIONS.slice();
  const actions = unionEntries.map((entry) => entry.action);
  const playableActions = hasModel ? modelActions : builtinActions;
  const playableSet = new Set(playableActions);
  const entries = unionEntries;

  return {
    hasModel,
    entries,
    builtinEntries,
    modelEntries,
    actions,
    modelActions,
    playableActions,
    has(action: string): boolean {
      return typeof action === 'string' && entryByAction.has(action);
    },
    isPlayable(action: string): boolean {
      return typeof action === 'string' && playableSet.has(action);
    },
    get(action: string): ActionCatalogEntry | undefined {
      return typeof action === 'string' ? entryByAction.get(action) : undefined;
    },
  };
}

/**
 * 归一化可用动作集合：支持字符串数组/Set 或 ActionCatalog。
 * 传入 ActionCatalog 时使用 playableActions（有模型用模型动作，无模型用内置动作）；缺省为内置动作集合。
 */
export function resolveAvailableActionSet(
  input?: Iterable<string> | ActionCatalog | null,
): Set<string> {
  if (isActionCatalogLike(input)) {
    return new Set(input.playableActions);
  }
  if (input !== undefined && input !== null) {
    const result = new Set<string>();
    for (const item of input) {
      if (isActionName(item)) result.add(item);
    }
    return result;
  }
  return new Set(PET_ACTIONS);
}

/** 列出候选池中不在可用动作集合内的候选（用于模型模式告警与跳过提示） */
export function findUnavailableCandidateActions(
  candidates: ReadonlyArray<{ id: string; action: string }>,
  available: Iterable<string> | ActionCatalog,
): Array<{ candidateId: string; action: string }> {
  const allowed = isActionCatalogLike(available)
    ? new Set(available.playableActions)
    : new Set(available);
  const result: Array<{ candidateId: string; action: string }> = [];
  if (!Array.isArray(candidates)) return result;
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const action = typeof candidate.action === 'string' ? candidate.action : '';
    if (!allowed.has(action)) {
      result.push({ candidateId: String(candidate.id ?? ''), action });
    }
  }
  return result;
}

/** 系统提示词/调试用的动作清单条目：有模型时列出模型动作，无模型时列出内置动作 */
export function getPromptActionEntries(catalog: ActionCatalog): readonly ActionCatalogEntry[] {
  if (catalog.hasModel && catalog.modelEntries.length > 0) return catalog.modelEntries;
  return catalog.builtinEntries;
}

/** 把动作目录格式化为系统提示词片段行（"- action：名称"） */
export function formatActionCatalogLines(catalog: ActionCatalog): string[] {
  return getPromptActionEntries(catalog).map((entry) => {
    const description = entry.description ? `（${entry.description}）` : '';
    return `- ${entry.action}：${entry.name}${description}`;
  });
}
