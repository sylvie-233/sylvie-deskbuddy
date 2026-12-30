import { createDefaultAppSettings, isNonEmptyString, isRecord, toPublicSettings } from '@deskbuddy/core';
import type {
  AppSettings,
  DeskBuddyPlugin,
  MemoryPort,
  PluginContext,
  PluginLogger,
  PluginManifest,
  PluginPaths,
  PluginPermission,
  PluginSummary,
  ToolDefinition,
} from '@deskbuddy/types';

/** 合法插件权限码集合（与 PluginPermission 联合类型保持一致） */
export const VALID_PLUGIN_PERMISSIONS: readonly PluginPermission[] = [
  'fs:read',
  'fs:write',
  'fs:open-external',
  'llm:summarize',
  'speech:access',
  'pet:expression',
  'network:custom',
];

const PLUGIN_ID_PATTERN = /^[a-z0-9-]+$/;
const SETTING_TYPES: readonly string[] = ['string', 'number', 'boolean', 'select'];

export interface PluginRegistryOptions {
  plugins?: DeskBuddyPlugin[];
  /** 注册时缺省启用状态的查询函数（设置中持久化的插件开关） */
  isEnabled?: (pluginId: string) => boolean;
}

export interface RegisterPluginOptions {
  enabled?: boolean;
}

/** 工具绑定：模型可见工具与所属插件的对应关系 */
export interface ToolBinding {
  plugin: DeskBuddyPlugin;
  tool: ToolDefinition;
  pluginId: string;
  pluginName: string;
}

interface RegistryEntry {
  plugin: DeskBuddyPlugin;
  enabled: boolean;
  order: number;
}

function validateToolDefinition(rawTool: unknown, index: number, seenNames: Set<string>, errors: string[]): void {
  const prefix = `tools[${index}]`;
  if (!isRecord(rawTool)) {
    errors.push(`${prefix} 必须是对象`);
    return;
  }
  const name = rawTool.name;
  if (!isNonEmptyString(name)) {
    errors.push(`${prefix}.name 必须是非空字符串`);
  } else if (seenNames.has(name)) {
    errors.push(`工具名称重复：${name}`);
  } else {
    seenNames.add(name);
  }
  if (typeof rawTool.description !== 'string') {
    errors.push(`${prefix}.description 必须是字符串`);
  }
  const parameters = rawTool.parameters;
  if (!isRecord(parameters) || parameters.type !== 'object') {
    errors.push(`${prefix}.parameters 必须是 type 为 object 的对象`);
  }
  if (rawTool.resultSchema !== undefined && !isRecord(rawTool.resultSchema)) {
    errors.push(`${prefix}.resultSchema 必须是对象`);
  }
  if (rawTool.requiresConfirmation !== undefined && typeof rawTool.requiresConfirmation !== 'boolean') {
    errors.push(`${prefix}.requiresConfirmation 必须是布尔值`);
  }
  if (rawTool.confirmationTitle !== undefined && typeof rawTool.confirmationTitle !== 'string') {
    errors.push(`${prefix}.confirmationTitle 必须是字符串`);
  }
  if (rawTool.confirmationMessage !== undefined && typeof rawTool.confirmationMessage !== 'string') {
    errors.push(`${prefix}.confirmationMessage 必须是字符串`);
  }
}

function validateSettingDef(rawSetting: unknown, index: number, seenKeys: Set<string>, errors: string[]): void {
  const prefix = `settings[${index}]`;
  if (!isRecord(rawSetting)) {
    errors.push(`${prefix} 必须是对象`);
    return;
  }
  const key = rawSetting.key;
  if (!isNonEmptyString(key)) {
    errors.push(`${prefix}.key 必须是非空字符串`);
  } else if (seenKeys.has(key)) {
    errors.push(`设置项 key 重复：${key}`);
  } else {
    seenKeys.add(key);
  }
  if (!isNonEmptyString(rawSetting.label)) {
    errors.push(`${prefix}.label 必须是非空字符串`);
  }
  const type = rawSetting.type;
  if (typeof type !== 'string' || !SETTING_TYPES.includes(type)) {
    errors.push(`${prefix}.type 必须是 string/number/boolean/select 之一`);
  }
  if (rawSetting.placeholder !== undefined && typeof rawSetting.placeholder !== 'string') {
    errors.push(`${prefix}.placeholder 必须是字符串`);
  }
  if (rawSetting.options !== undefined) {
    if (!Array.isArray(rawSetting.options)) {
      errors.push(`${prefix}.options 必须是数组`);
    } else {
      rawSetting.options.forEach((option, optionIndex) => {
        if (
          !isRecord(option) ||
          typeof option.label !== 'string' ||
          !Object.prototype.hasOwnProperty.call(option, 'value')
        ) {
          errors.push(`${prefix}.options[${optionIndex}] 必须包含 label 字符串与 value`);
        }
      });
    }
  } else if (type === 'select') {
    errors.push(`${prefix}.options 在 select 类型下必填`);
  }
}

/**
 * 校验插件清单，返回错误信息数组（空数组表示合法）。
 * 校验项：id 格式、必填文本字段、权限枚举、工具定义与重名、cards 字符串数组、设置项定义。
 */
export function validatePluginManifest(manifest: unknown): string[] {
  if (!isRecord(manifest)) return ['插件清单必须是对象'];

  const errors: string[] = [];
  if (!isNonEmptyString(manifest.id) || !PLUGIN_ID_PATTERN.test(manifest.id)) {
    errors.push('id 必须是非空的小写字母、数字或短横线字符串');
  }
  if (!isNonEmptyString(manifest.name)) errors.push('name 必须是非空字符串');
  if (!isNonEmptyString(manifest.version)) errors.push('version 必须是非空字符串');
  if (!isNonEmptyString(manifest.description)) errors.push('description 必须是非空字符串');
  if (!isNonEmptyString(manifest.entry)) errors.push('entry 必须是非空字符串');

  if (!Array.isArray(manifest.permissions)) {
    errors.push('permissions 必须是数组');
  } else {
    manifest.permissions.forEach((permission, index) => {
      if (
        typeof permission !== 'string' ||
        !(VALID_PLUGIN_PERMISSIONS as readonly string[]).includes(permission)
      ) {
        errors.push(`permissions[${index}] 不是合法的插件权限：${String(permission)}`);
      }
    });
  }

  if (!Array.isArray(manifest.tools)) {
    errors.push('tools 必须是数组');
  } else {
    const seenNames = new Set<string>();
    manifest.tools.forEach((tool, index) => validateToolDefinition(tool, index, seenNames, errors));
  }

  if (!Array.isArray(manifest.cards)) {
    errors.push('cards 必须是字符串数组');
  } else {
    manifest.cards.forEach((card, index) => {
      if (typeof card !== 'string') errors.push(`cards[${index}] 必须是字符串`);
    });
  }

  if (manifest.settings !== undefined) {
    if (!Array.isArray(manifest.settings)) {
      errors.push('settings 必须是数组');
    } else {
      const seenKeys = new Set<string>();
      manifest.settings.forEach((setting, index) => validateSettingDef(setting, index, seenKeys, errors));
    }
  }

  return errors;
}

const NOOP_LOGGER: PluginLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** 卸载钩子需要的最小 PluginContext（注册表不持有应用服务，仅提供安全占位） */
function createHookContext(plugin: DeskBuddyPlugin): PluginContext {
  // 生命周期钩子上下文同样不暴露 apiKey
  const settings = toPublicSettings(createDefaultAppSettings()) as AppSettings;
  const memory: MemoryPort = {
    remember: async () => {
      throw new Error('生命周期钩子中不可用');
    },
    recall: async () => [],
    forget: async () => false,
    list: async () => [],
    clear: async () => 0,
  };
  const paths: PluginPaths = {
    userDataDir: '',
    notesDir: '',
    todoDir: '',
    memoryDir: '',
    logsDir: '',
  };
  return {
    pluginId: plugin.manifest.id,
    pluginSettings: {},
    appSettings: settings,
    authorizedDirs: [],
    services: {
      getAppSettings: () => settings,
      getAuthorizedDirs: () => [],
      openFile: async () => false,
      openFolder: async () => false,
      summarize: async () => {
        throw new Error('生命周期钩子中不可用');
      },
      suggestPetState: () => undefined,
      confirm: async () => ({ approved: false }),
      memory,
      paths,
      now: () => Date.now(),
    },
    logger: NOOP_LOGGER,
  };
}

/**
 * 插件注册表：维护插件清单、启用状态、工具绑定与生命周期钩子。
 * 不依赖 Electron / React / Phaser，可在主进程与测试中直接使用。
 */
export class PluginRegistry {
  private readonly entries = new Map<string, RegistryEntry>();
  private readonly isEnabledByConfig: ((pluginId: string) => boolean) | undefined;
  private nextOrder = 0;

  constructor(options: PluginRegistryOptions = {}) {
    this.isEnabledByConfig =
      typeof options.isEnabled === 'function' ? options.isEnabled : undefined;
    if (Array.isArray(options.plugins)) {
      for (const plugin of options.plugins) {
        this.register(plugin);
      }
    }
  }

  /**
   * 注册插件：先校验清单，重复 ID 抛出异常。
   * 默认启用状态优先级：opts.enabled → isEnabled(id) → true。
   */
  register(plugin: DeskBuddyPlugin, opts?: RegisterPluginOptions): void {
    if (!plugin || typeof plugin !== 'object') {
      throw new Error('插件对象不合法');
    }
    const manifest: unknown = plugin.manifest;
    const errors = validatePluginManifest(manifest);
    if (errors.length > 0) {
      throw new Error(`插件清单校验失败：${errors.join('；')}`);
    }
    const validManifest = manifest as PluginManifest;
    const id = validManifest.id;
    if (this.entries.has(id)) {
      throw new Error(`插件已注册：${id}`);
    }

    let enabled: boolean;
    if (opts && typeof opts.enabled === 'boolean') {
      enabled = opts.enabled;
    } else if (this.isEnabledByConfig) {
      try {
        const configured: unknown = this.isEnabledByConfig(id);
        enabled = typeof configured === 'boolean' ? configured : true;
      } catch {
        enabled = true;
      }
    } else {
      enabled = true;
    }

    this.entries.set(id, { plugin, enabled, order: this.nextOrder });
    this.nextOrder += 1;
  }

  private async invokeHook(action: () => unknown): Promise<void> {
    try {
      await action();
    } catch {
      // 生命周期钩子异常不影响注册表状态与调用方
    }
  }

  private async invokeEnableHooks(plugin: DeskBuddyPlugin): Promise<void> {
    if (typeof plugin.onEnable === 'function') {
      await this.invokeHook(() => plugin.onEnable?.());
    }
    const hook = plugin.manifest.hooks?.onEnable;
    if (typeof hook === 'function' && hook !== plugin.onEnable) {
      await this.invokeHook(() => hook.call(plugin.manifest.hooks));
    }
  }

  private async invokeDisableHooks(plugin: DeskBuddyPlugin): Promise<void> {
    if (typeof plugin.onDisable === 'function') {
      await this.invokeHook(() => plugin.onDisable?.());
    }
    const hook = plugin.manifest.hooks?.onDisable;
    if (typeof hook === 'function' && hook !== plugin.onDisable) {
      await this.invokeHook(() => hook.call(plugin.manifest.hooks));
    }
  }

  private async invokeUnloadHooks(plugin: DeskBuddyPlugin): Promise<void> {
    if (typeof plugin.onUnload === 'function') {
      const context = createHookContext(plugin);
      await this.invokeHook(() => plugin.onUnload?.(context));
    }
    const hook = plugin.manifest.hooks?.onUnload;
    if (typeof hook === 'function' && hook !== plugin.onUnload) {
      await this.invokeHook(() => hook.call(plugin.manifest.hooks));
    }
  }

  /** 注销插件：容错调用 onDisable（仅启用时）与 onUnload 钩子；插件不存在返回 false */
  async unregister(id: string): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry) return false;
    this.entries.delete(id);
    if (entry.enabled) {
      await this.invokeDisableHooks(entry.plugin);
    }
    await this.invokeUnloadHooks(entry.plugin);
    return true;
  }

  get(id: string): DeskBuddyPlugin | undefined {
    return this.entries.get(id)?.plugin;
  }

  /** 渲染进程可见摘要（不含内部函数），按注册顺序返回 */
  list(): PluginSummary[] {
    const result: PluginSummary[] = [];
    for (const entry of this.entries.values()) {
      const manifest = entry.plugin.manifest;
      const summary: PluginSummary = {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        permissions: [...manifest.permissions],
        tools: manifest.tools.map((tool) => {
          const item: Pick<ToolDefinition, 'name' | 'description' | 'requiresConfirmation'> = {
            name: tool.name,
            description: tool.description,
          };
          if (tool.requiresConfirmation !== undefined) {
            item.requiresConfirmation = tool.requiresConfirmation;
          }
          return item;
        }),
        cards: [...manifest.cards],
        enabled: entry.enabled,
      };
      if (manifest.settings !== undefined) {
        summary.settings = manifest.settings.map((setting) => ({
          ...setting,
          ...(setting.options !== undefined
            ? { options: setting.options.map((option) => ({ ...option })) }
            : {}),
        }));
      }
      result.push(summary);
    }
    return result;
  }

  /** 切换启用状态并容错调用 onEnable / onDisable 钩子；未知插件返回 false */
  async setEnabled(id: string, enabled: boolean): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry) return false;
    const next = enabled === true;
    if (entry.enabled === next) return true;
    entry.enabled = next;
    if (next) {
      await this.invokeEnableHooks(entry.plugin);
    } else {
      await this.invokeDisableHooks(entry.plugin);
    }
    return true;
  }

  isEnabled(id: string): boolean {
    return this.entries.get(id)?.enabled === true;
  }

  getEnabledPlugins(): DeskBuddyPlugin[] {
    return [...this.entries.values()].filter((entry) => entry.enabled).map((entry) => entry.plugin);
  }

  /**
   * 收集已启用插件的工具绑定；同名工具跨插件冲突时先注册者优先，后续重复项跳过。
   */
  getToolBindings(): ToolBinding[] {
    const bindings: ToolBinding[] = [];
    const seenNames = new Set<string>();
    for (const entry of this.entries.values()) {
      if (!entry.enabled) continue;
      const manifest = entry.plugin.manifest;
      for (const tool of manifest.tools) {
        if (seenNames.has(tool.name)) continue;
        seenNames.add(tool.name);
        bindings.push({
          plugin: entry.plugin,
          tool,
          pluginId: manifest.id,
          pluginName: manifest.name,
        });
      }
    }
    return bindings;
  }

  /** 按工具名查找已启用插件的绑定（同名工具先注册者优先） */
  findTool(toolName: string): ToolBinding | undefined {
    if (typeof toolName !== 'string' || toolName.length === 0) return undefined;
    return this.getToolBindings().find((binding) => binding.tool.name === toolName);
  }

  /** 按插件 ID + 工具名解析绑定；插件未启用或工具不存在返回 undefined */
  resolveTool(pluginId: string, toolName: string): ToolBinding | undefined {
    const entry = this.entries.get(pluginId);
    if (!entry || !entry.enabled) return undefined;
    if (typeof toolName !== 'string' || toolName.length === 0) return undefined;
    const manifest = entry.plugin.manifest;
    const tool = manifest.tools.find((candidate) => candidate.name === toolName);
    if (!tool) return undefined;
    return {
      plugin: entry.plugin,
      tool,
      pluginId: manifest.id,
      pluginName: manifest.name,
    };
  }

  /** 在全部插件中查找工具归属（含已禁用插件），用于区分“工具不存在”与“插件已禁用” */
  findToolOwner(toolName: string): ToolBinding | undefined {
    if (typeof toolName !== 'string' || toolName.length === 0) return undefined;
    for (const entry of this.entries.values()) {
      const manifest = entry.plugin.manifest;
      const tool = manifest.tools.find((candidate) => candidate.name === toolName);
      if (tool) {
        return {
          plugin: entry.plugin,
          tool,
          pluginId: manifest.id,
          pluginName: manifest.name,
        };
      }
    }
    return undefined;
  }
}
