import { describe, expect, it, vi } from 'vitest';
import type { DeskBuddyPlugin } from '@deskbuddy/types';
import { PluginRegistry, validatePluginManifest } from '../src/registry';
import { makePlugin, makeTool } from './helpers';

describe('validatePluginManifest', () => {
  it('接受合法清单', () => {
    const plugin = makePlugin({
      id: 'alpha',
      settings: [
        { key: 'mode', label: '模式', type: 'select', options: [{ label: '快', value: 'fast' }] },
      ],
    });
    expect(validatePluginManifest(plugin.manifest)).toEqual([]);
  });

  it('拒绝非对象清单', () => {
    expect(validatePluginManifest(null)).toEqual(['插件清单必须是对象']);
    expect(validatePluginManifest('x').length).toBe(1);
  });

  it('校验 id、必填字段、权限、工具、cards 与设置项', () => {
    const manifest = {
      id: 'Bad_ID',
      name: '',
      version: '',
      description: '',
      entry: '',
      permissions: ['fs:read', 'unknown:perm'],
      tools: [
        { name: '', description: 1, parameters: { type: 'string' } },
        { name: 'dup', description: 'a', parameters: { type: 'object' } },
        { name: 'dup', description: 'b', parameters: { type: 'object' } },
      ],
      cards: ['ok', 3],
      settings: [
        { key: 'a', label: '', type: 'select' },
        { key: 'a', label: '重复', type: 'color' },
        { key: 'b', label: '选项', type: 'boolean', options: [{ label: 1 }] },
      ],
    };
    const errors = validatePluginManifest(manifest);
    expect(errors.some((message) => message.includes('id'))).toBe(true);
    expect(errors.some((message) => message.includes('name'))).toBe(true);
    expect(errors.some((message) => message.includes('version'))).toBe(true);
    expect(errors.some((message) => message.includes('description'))).toBe(true);
    expect(errors.some((message) => message.includes('entry'))).toBe(true);
    expect(errors.some((message) => message.includes('unknown:perm'))).toBe(true);
    expect(errors.some((message) => message.includes('工具名称重复'))).toBe(true);
    expect(errors.some((message) => message.includes('parameters'))).toBe(true);
    expect(errors.some((message) => message.includes('cards[1]'))).toBe(true);
    expect(errors.some((message) => message.includes('settings[0].options'))).toBe(true);
    expect(errors.some((message) => message.includes('设置项 key 重复'))).toBe(true);
    expect(errors.some((message) => message.includes('settings[1].type'))).toBe(true);
    expect(errors.some((message) => message.includes('settings[2].options[0]'))).toBe(true);
  });

  it('permissions / tools / cards 缺省类型错误', () => {
    const manifest = {
      id: 'ok-id',
      name: 'n',
      version: '1',
      description: 'd',
      entry: 'e',
      permissions: 'fs:read',
      tools: {},
      cards: 'card',
      settings: {},
    };
    const errors = validatePluginManifest(manifest);
    expect(errors).toContain('permissions 必须是数组');
    expect(errors).toContain('tools 必须是数组');
    expect(errors).toContain('cards 必须是字符串数组');
    expect(errors).toContain('settings 必须是数组');
  });
});

describe('PluginRegistry', () => {
  it('注册、查询与摘要', () => {
    const plugin = makePlugin({
      id: 'alpha',
      name: 'Alpha 插件',
      permissions: ['fs:read'],
      tools: [makeTool('alpha_tool', { requiresConfirmation: true })],
      settings: [{ key: 'k', label: 'K', type: 'string' }],
    });
    const registry = new PluginRegistry();
    registry.register(plugin);

    expect(registry.get('alpha')).toBe(plugin);
    expect(registry.isEnabled('alpha')).toBe(true);
    expect(registry.getEnabledPlugins()).toEqual([plugin]);

    const summary = registry.list();
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({
      id: 'alpha',
      name: 'Alpha 插件',
      version: '1.0.0',
      enabled: true,
      permissions: ['fs:read'],
      cards: [],
    });
    expect(summary[0]?.tools).toEqual([
      { name: 'alpha_tool', description: '工具 alpha_tool', requiresConfirmation: true },
    ]);
    expect(summary[0]?.settings).toEqual([{ key: 'k', label: 'K', type: 'string' }]);
    // 摘要不含内部函数字段
    expect(Object.keys(summary[0] ?? {})).not.toContain('execute');
    expect(Object.keys(summary[0] ?? {})).not.toContain('manifest');
  });

  it('拒绝重复 id 与非法清单', () => {
    const registry = new PluginRegistry();
    registry.register(makePlugin({ id: 'alpha' }));
    expect(() => registry.register(makePlugin({ id: 'alpha' }))).toThrow(/已注册/);

    const bad = makePlugin({ id: 'BAD' });
    expect(() => registry.register(bad)).toThrow(/清单校验失败/);
  });

  it('默认启用状态由 opts.enabled 与 isEnabled 决定', () => {
    const a = makePlugin({ id: 'a' });
    const b = makePlugin({ id: 'b' });
    const c = makePlugin({ id: 'c' });
    const registry = new PluginRegistry({
      plugins: [a, b],
      isEnabled: (id) => id !== 'b',
    });
    expect(registry.isEnabled('a')).toBe(true);
    expect(registry.isEnabled('b')).toBe(false);
    registry.register(c, { enabled: false });
    expect(registry.isEnabled('c')).toBe(false);
    expect(registry.getEnabledPlugins()).toEqual([a]);
  });

  it('isEnabled 抛错时默认启用', () => {
    const registry = new PluginRegistry({
      isEnabled: () => {
        throw new Error('boom');
      },
    });
    registry.register(makePlugin({ id: 'safe' }));
    expect(registry.isEnabled('safe')).toBe(true);
  });

  it('setEnabled 切换状态并容错调用钩子', async () => {
    const onEnable = vi.fn(() => {
      throw new Error('enable boom');
    });
    const onDisable = vi.fn(async () => {
      throw new Error('disable boom');
    });
    const plugin = makePlugin({ id: 'toggle', onEnable, onDisable });
    const registry = new PluginRegistry({ plugins: [plugin] });

    expect(await registry.setEnabled('missing', true)).toBe(false);
    expect(await registry.setEnabled('toggle', false)).toBe(true);
    expect(registry.isEnabled('toggle')).toBe(false);
    expect(onDisable).toHaveBeenCalledTimes(1);
    expect(registry.getEnabledPlugins()).toEqual([]);

    expect(await registry.setEnabled('toggle', true)).toBe(true);
    expect(registry.isEnabled('toggle')).toBe(true);
    expect(onEnable).toHaveBeenCalledTimes(1);
    // 状态未变化时不重复调用钩子
    await registry.setEnabled('toggle', true);
    expect(onEnable).toHaveBeenCalledTimes(1);
  });

  it('manifest.hooks 也会被调用且异常被吞掉', async () => {
    const onEnable = vi.fn();
    const onDisable = vi.fn(() => {
      throw new Error('disable');
    });
    const onUnload = vi.fn();
    const plugin = makePlugin({
      id: 'hooks',
      hooks: { onEnable, onDisable, onUnload },
    });
    const registry = new PluginRegistry({ plugins: [plugin] });
    await registry.setEnabled('hooks', false);
    expect(onDisable).toHaveBeenCalledTimes(1);
    expect(await registry.unregister('hooks')).toBe(true);
    expect(onUnload).toHaveBeenCalledTimes(1);
    expect(registry.get('hooks')).toBeUndefined();
    expect(await registry.unregister('hooks')).toBe(false);
  });

  it('unregister 调用插件自身 onDisable/onUnload 并容忍异常', async () => {
    const onDisable = vi.fn(() => {
      throw new Error('dispose');
    });
    const onUnload = vi.fn(async () => {
      throw new Error('unload');
    });
    const registry = new PluginRegistry();
    registry.register(makePlugin({ id: 'p', onDisable, onUnload }));
    expect(await registry.unregister('p')).toBe(true);
    expect(onDisable).toHaveBeenCalledTimes(1);
    expect(onUnload).toHaveBeenCalledTimes(1);
    expect(registry.list()).toEqual([]);
  });

  it('unregister 对已禁用插件不重复调用 onDisable', async () => {
    const onDisable = vi.fn();
    const registry = new PluginRegistry();
    registry.register(makePlugin({ id: 'p', onDisable }), { enabled: false });
    await registry.unregister('p');
    expect(onDisable).not.toHaveBeenCalled();
  });

  it('工具绑定：仅启用插件、同名工具先注册者优先', () => {
    const first = makePlugin({ id: 'first', name: 'First', tools: [makeTool('shared'), makeTool('only_first')] });
    const second = makePlugin({ id: 'second', name: 'Second', tools: [makeTool('shared'), makeTool('only_second')] });
    const disabled = makePlugin({ id: 'disabled', tools: [makeTool('disabled_tool')] });
    const registry = new PluginRegistry({
      plugins: [first, second, disabled],
      isEnabled: (id) => id !== 'disabled',
    });

    const bindings = registry.getToolBindings();
    expect(bindings.map((b) => b.tool.name)).toEqual(['shared', 'only_first', 'only_second']);
    expect(bindings[0]?.pluginId).toBe('first');
    expect(bindings[0]?.pluginName).toBe('First');
    expect(bindings[0]?.plugin).toBe(first);

    expect(registry.findTool('shared')?.pluginId).toBe('first');
    expect(registry.findTool('disabled_tool')).toBeUndefined();
    expect(registry.findToolOwner('disabled_tool')?.pluginId).toBe('disabled');
    expect(registry.findToolOwner('nope')).toBeUndefined();

    expect(registry.resolveTool('second', 'only_second')?.pluginId).toBe('second');
    expect(registry.resolveTool('second', 'shared')?.pluginId).toBe('second');
    expect(registry.resolveTool('disabled', 'disabled_tool')).toBeUndefined();
    expect(registry.resolveTool('first', 'nope')).toBeUndefined();
    expect(registry.resolveTool('nope', 'shared')).toBeUndefined();
  });

  it('禁用插件后工具从列表消失，重新启用后恢复', async () => {
    const plugin = makePlugin({ id: 'p', tools: [makeTool('t')] });
    const registry = new PluginRegistry({ plugins: [plugin] });
    expect(registry.getToolBindings()).toHaveLength(1);
    await registry.setEnabled('p', false);
    expect(registry.getToolBindings()).toEqual([]);
    expect(registry.findTool('t')).toBeUndefined();
    await registry.setEnabled('p', true);
    expect(registry.findTool('t')?.pluginId).toBe('p');
  });

  it('getEnabledPlugins 保持注册顺序', () => {
    const a = makePlugin({ id: 'a' });
    const b = makePlugin({ id: 'b' });
    const c = makePlugin({ id: 'c' });
    const registry = new PluginRegistry({
      plugins: [a, b, c],
      isEnabled: (id) => id !== 'b',
    });
    const list: DeskBuddyPlugin[] = registry.getEnabledPlugins();
    expect(list.map((plugin) => plugin.manifest.id)).toEqual(['a', 'c']);
  });
});
