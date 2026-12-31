import type { CharacterModelDocument } from '@deskbuddy/types';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_ACTION_LABELS,
  PET_ACTIONS,
  createActionCatalog,
  findUnavailableCandidateActions,
  formatActionCatalogLines,
  getPromptActionEntries,
  isActionName,
  resolveAvailableActionSet,
} from '../src';

function modelWithMotions(
  motions: Array<{ id: string; name?: string; action: string }>,
): CharacterModelDocument {
  return { motions } as unknown as CharacterModelDocument;
}

describe('ActionCatalog 基础目录', () => {
  it('无模型时仅包含内置 26 动作，playableActions 即内置动作', () => {
    const catalog = createActionCatalog();
    expect(catalog.hasModel).toBe(false);
    expect(catalog.builtinEntries).toHaveLength(PET_ACTIONS.length);
    expect(catalog.modelEntries).toEqual([]);
    expect(catalog.modelActions).toEqual([]);
    expect(catalog.actions).toEqual([...PET_ACTIONS]);
    expect(catalog.playableActions).toEqual([...PET_ACTIONS]);
    expect(catalog.has('dance')).toBe(true);
    expect(catalog.has('look_around')).toBe(false);
    expect(catalog.isPlayable('dance')).toBe(true);
    expect(catalog.isPlayable('look_around')).toBe(false);
    expect(catalog.get('dance')).toMatchObject({
      action: 'dance',
      name: BUILTIN_ACTION_LABELS.dance,
      source: 'builtin',
    });
    // 防御非法输入
    expect(createActionCatalog(null).hasModel).toBe(false);
    expect(catalog.has('')).toBe(false);
    expect(catalog.get('bad action!')).toBeUndefined();
  });

  it('有模型时目录包含内置并集与模型 Motion 动作，playableActions 仅模型动作', () => {
    const catalog = createActionCatalog(
      modelWithMotions([
        { id: 'm-idle', name: '待机呼吸', action: 'idle' },
        { id: 'm-look-1', name: '四处张望', action: 'look_around' },
        { id: 'm-look-2', action: 'look_around' },
        { id: 'm-dance', action: 'dance' },
        { id: 'm-invalid', name: '非法名字', action: 'bad action!' },
        { id: 'm-single', action: 'x' },
      ]),
    );
    expect(catalog.hasModel).toBe(true);
    expect(catalog.modelActions).toEqual(['idle', 'look_around', 'dance']);
    expect(catalog.playableActions).toEqual(['idle', 'look_around', 'dance']);
    expect(catalog.isPlayable('look_around')).toBe(true);
    expect(catalog.isPlayable('dance')).toBe(true);
    expect(catalog.isPlayable('wave')).toBe(false);
    // 并集包含内置动作，has 仍可查询内置动作（配置校验宽松集合）
    expect(catalog.has('wave')).toBe(true);
    expect(catalog.has('look_around')).toBe(true);
    expect(catalog.has('bad action!')).toBe(false);
    expect(catalog.actions).toEqual(
      expect.arrayContaining([...PET_ACTIONS, 'idle', 'look_around', 'dance']),
    );
    expect(catalog.actions.filter((action) => action === 'dance')).toHaveLength(1);

    const look = catalog.get('look_around');
    expect(look).toMatchObject({
      action: 'look_around',
      name: '四处张望',
      source: 'model',
      motionIds: ['m-look-1', 'm-look-2'],
    });
    // 同 action 分组：优先保留第一个非空 name；未命名的模型动作回退内置中文名
    expect(catalog.modelEntries.find((entry) => entry.action === 'idle')).toMatchObject({
      name: '待机呼吸',
      motionIds: ['m-idle'],
    });
    expect(catalog.get('dance')).toMatchObject({
      action: 'dance',
      name: BUILTIN_ACTION_LABELS.dance,
      source: 'model',
      motionIds: ['m-dance'],
    });
    expect(catalog.builtinEntries).toHaveLength(PET_ACTIONS.length);
  });

  it('模型没有任何合法 Motion 时 playableActions 为空（模型模式不回退内置动作）', () => {
    const catalog = createActionCatalog(modelWithMotions([]));
    expect(catalog.hasModel).toBe(true);
    expect(catalog.modelActions).toEqual([]);
    expect(catalog.playableActions).toEqual([]);
    expect(catalog.has('dance')).toBe(true);
    expect(catalog.isPlayable('dance')).toBe(false);
    expect(getPromptActionEntries(catalog)).toEqual(catalog.builtinEntries);
  });
});

describe('动作名与可用集合辅助函数', () => {
  it('isActionName 校验标识符约束', () => {
    expect(isActionName('look_around')).toBe(true);
    expect(isActionName('a1')).toBe(true);
    expect(isActionName('x')).toBe(false);
    expect(isActionName('bad action')).toBe(false);
    expect(isActionName('1abc')).toBe(false);
    expect(isActionName('')).toBe(false);
    expect(isActionName(42)).toBe(false);
  });

  it('resolveAvailableActionSet 支持缺省、可迭代集合与 ActionCatalog', () => {
    expect([...resolveAvailableActionSet()]).toEqual([...PET_ACTIONS]);
    expect([...resolveAvailableActionSet(['look_around', 'wave', 'bad action'])].sort()).toEqual([
      'look_around',
      'wave',
    ]);
    const catalog = createActionCatalog(modelWithMotions([{ id: 'm1', action: 'look_around' }]));
    expect([...resolveAvailableActionSet(catalog)]).toEqual(['look_around']);
    const noModel = createActionCatalog();
    expect([...resolveAvailableActionSet(noModel)]).toEqual([...PET_ACTIONS]);
  });

  it('findUnavailableCandidateActions 支持集合与 ActionCatalog', () => {
    const candidates = [
      { id: 'c1', action: 'wave' },
      { id: 'c2', action: 'look_around' },
      { id: 'c3', action: 'fly' },
    ];
    expect(findUnavailableCandidateActions(candidates, ['look_around'])).toEqual([
      { candidateId: 'c1', action: 'wave' },
      { candidateId: 'c3', action: 'fly' },
    ]);
    const catalog = createActionCatalog(
      modelWithMotions([
        { id: 'm1', action: 'look_around' },
        { id: 'm2', action: 'wave' },
      ]),
    );
    expect(findUnavailableCandidateActions(candidates, catalog)).toEqual([
      { candidateId: 'c3', action: 'fly' },
    ]);
    // 无模型 catalog 使用内置动作集合
    expect(findUnavailableCandidateActions(candidates, createActionCatalog())).toEqual([
      { candidateId: 'c2', action: 'look_around' },
      { candidateId: 'c3', action: 'fly' },
    ]);
  });

  it('系统提示词条目：有模型列出模型动作，无模型列出内置动作', () => {
    const catalog = createActionCatalog(
      modelWithMotions([
        { id: 'm1', name: '四处张望', action: 'look_around' },
        { id: 'm2', action: 'wave' },
      ]),
    );
    expect(getPromptActionEntries(catalog).map((entry) => entry.action)).toEqual([
      'look_around',
      'wave',
    ]);
    expect(formatActionCatalogLines(catalog)).toEqual([
      '- look_around：四处张望',
      `- wave：${BUILTIN_ACTION_LABELS.wave}`,
    ]);
    const builtinLines = formatActionCatalogLines(createActionCatalog());
    expect(builtinLines).toHaveLength(PET_ACTIONS.length);
    expect(builtinLines[0]).toBe(`- idle：${BUILTIN_ACTION_LABELS.idle}`);
  });
});
