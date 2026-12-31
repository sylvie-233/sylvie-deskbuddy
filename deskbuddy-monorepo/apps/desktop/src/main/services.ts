import path from 'node:path';
import { app, BrowserWindow, dialog, safeStorage, shell } from 'electron';
import type { OpenDialogOptions } from 'electron';
import { AgentHost, PluginRegistry } from '@deskbuddy/agent-host';
import {
  BuddyError,
  cloneAppSettings,
  createActionCatalog,
  createId,
  findUnavailableCandidateActions,
  isHiddenOrSystemPath,
  isPathInside,
  isRecord,
  loadPerformanceConfig,
  loadPerformanceContent,
  mergePerformanceTuning,
  normalizeAppSettings,
  toAppError,
  toPublicSettings,
  validatePathAccess,
} from '@deskbuddy/core';
import type { ActionCatalog, FileSortMode, ValidationIssue } from '@deskbuddy/core';
import { OpenAICompatibleClient } from '@deskbuddy/llm';
import type { ChatCompletionMessage, ChatCompletionRequest, LlmClient } from '@deskbuddy/llm';
import { LocalMemoryService, PERSONALITY_ENTRY_ID } from '@deskbuddy/memory';
import { fileSearchPlugin } from '@deskbuddy/plugin-file-search';
import {
  MAX_DIRECTORY_ENTRIES,
  NO_AUTHORIZED_DIRS_MESSAGE,
  listAuthorizedRoots,
  listDirectoryEntries,
  resolveAuthorizedTarget,
  resolveSearchLimit,
  searchFilesInDirs,
} from '@deskbuddy/plugin-file-search';
import type { PathAccessOutcome } from '@deskbuddy/plugin-file-search';
import {
  DOCUMENT_SUMMARY_PLUGIN_ID,
  documentSummaryPlugin,
} from '@deskbuddy/plugin-document-summary';
import { notePlugin } from '@deskbuddy/plugin-note';
import { todoPlugin } from '@deskbuddy/plugin-todo';
import { petExpressionPlugin } from '@deskbuddy/plugin-pet-expression';
import { memoryPlugin } from '@deskbuddy/plugin-memory';
import { webSearchPlugin } from '@deskbuddy/plugin-web-search';
import { schedulerPlugin } from '@deskbuddy/plugin-scheduler';
import { LocalStorage } from '@deskbuddy/storage';
import type { SecretCipher } from '@deskbuddy/storage';
import {
  normalizeDeepSeekTtsVoice,
  synthesizeDeepSeekSpeech,
  transcribeDeepSeekSpeech,
} from '@deskbuddy/speech';
import type {
  AgentStreamEvent,
  AppSettings,
  AppSettingsWithoutSecrets,
  AtlasAssetsPayload,
  CharacterModelPayload,
  BondState,
  ChatSession,
  ConfirmDecision,
  ConfirmRequest,
  DeskBuddyPlugin,
  FileMeta,
  FileSearchData,
  FileSearchFilter,
  FileSizeRange,
  FileTimeRange,
  MemoryCategory,
  MemoryEntry,
  MemorySaveInput,
  PerformanceConfigPayload,
  PerformanceConfigReloadResult,
  PerformanceTuning,
  PetStateChangePayload,
  PetStateHint,
  PluginPaths,
  PluginSummary,
  SessionEvent,
  SessionMeta,
  SettingsSnapshot,
  SpeechServiceResult,
  SpeechSynthesizeResultData,
  SpeechTranscribeResultData,
} from '@deskbuddy/types';
import { IPC_CHANNELS } from './channels';
import { loadAtlasAssets } from './atlasAssets';
import { loadCharacterModel } from './characterModel';
import { MockLlmClient } from './mockLlm';
import { resolveShortcutAccelerator, resolveVoiceShortcutAccelerator } from './paths';
import { listQuickAuthorizeDirs } from './quickAuthorize';
import { McpService } from './mcp';
import { SchedulerService } from './scheduler';

const BUILT_IN_PLUGINS: DeskBuddyPlugin[] = [
  fileSearchPlugin,
  documentSummaryPlugin,
  notePlugin,
  todoPlugin,
  petExpressionPlugin,
  memoryPlugin,
  webSearchPlugin,
  schedulerPlugin,
];

const SUMMARY_SYSTEM_PROMPT =
  '你是文档摘要助手。请阅读用户提供的文档内容，用简洁清晰的中文提炼要点，输出摘要正文，不要编造文档中没有的信息。';

/** electron safeStorage 实现的 storage.SecretCipher */
export class SafeStorageCipher implements SecretCipher {
  isAvailable(): boolean {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  encrypt(plaintext: string): string {
    if (!this.isAvailable()) throw new Error('系统加密不可用');
    try {
      return safeStorage.encryptString(plaintext).toString('base64');
    } catch {
      throw new Error('系统加密不可用');
    }
  }

  decrypt(ciphertext: string): string {
    if (!this.isAvailable()) throw new Error('系统加密不可用');
    try {
      return safeStorage.decryptString(Buffer.from(ciphertext, 'base64'));
    } catch {
      throw new Error('系统加密不可用');
    }
  }
}

export interface AppSideEffects {
  setPetAlwaysOnTop(value: boolean): void;
  applyShortcut(accelerator: string, voiceAccelerator: string): void;
  refreshTray(): void;
}

export interface AppServicesOptions {
  userDataDir: string;
  configDir: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeWithApiKey(raw: unknown, apiKey: string): AppSettings {
  const normalized = normalizeAppSettings(raw);
  normalized.model = { ...normalized.model, apiKey };
  // 桌面端保存链路保留可选的隐私日志开关（core 归一化当前未显式回填该字段）
  if (isRecord(raw) && isRecord(raw.privacy) && typeof raw.privacy.logSavingEnabled === 'boolean') {
    normalized.privacy = { ...normalized.privacy, logSavingEnabled: raw.privacy.logSavingEnabled };
  }
  // core 会把显式空快捷键替换为 Space；桌面端约定显式清空时回退 CommandOrControl+Shift+D。
  if (
    normalized.pet &&
    isRecord(raw) &&
    isRecord(raw.pet) &&
    typeof raw.pet.shortcut === 'string' &&
    raw.pet.shortcut.trim().length === 0
  ) {
    normalized.pet = { ...normalized.pet, shortcut: '' };
  }
  return normalized;
}

function isPluginEnabledIn(settings: AppSettings, pluginId: string): boolean {
  return settings.plugins?.[pluginId]?.enabled !== false;
}

const DOCUMENT_CONFIRM_TOOLS: ReadonlySet<string> = new Set(['read_document', 'summarize_document']);

/** 用户对文档上传确认勾选「记住选择」且同意时，是否应持久化 uploadDocumentConfirmed */
function shouldRememberDocumentUpload(
  pending: ConfirmRequest | undefined,
  decision: ConfirmDecision,
): boolean {
  if (!pending || decision.approved !== true || decision.remember !== true) return false;
  if (pending.rememberable !== true) return false;
  return (
    pending.pluginId === DOCUMENT_SUMMARY_PLUGIN_ID || DOCUMENT_CONFIRM_TOOLS.has(pending.tool)
  );
}

function lexicalDenyMessage(reason: string | undefined): string {
  switch (reason) {
    case 'empty':
      return '路径不能为空';
    case 'not_absolute':
      return '路径必须是绝对路径，且位于已授权目录内';
    case 'null_byte':
      return '路径包含非法字符';
    case 'hidden_or_system':
      return '不允许访问隐藏或系统目录';
    case 'not_authorized':
    default:
      return '该路径不在已授权目录内';
  }
}

function formatPerformanceIssue(issue: ValidationIssue | string): string {
  if (typeof issue === 'string') return issue;
  if (isRecord(issue)) {
    const issuePath = typeof issue.path === 'string' ? issue.path.trim() : '';
    const message = typeof issue.message === 'string' ? issue.message : '';
    if (issuePath && message) return `${issuePath}: ${message}`;
    if (message) return message;
    if (issuePath) return issuePath;
  }
  return String(issue);
}

function sameJson(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function normalizeSortMode(value: unknown): FileSortMode {
  if (
    value === 'modified_desc' ||
    value === 'modified_asc' ||
    value === 'name_asc' ||
    value === 'size_desc'
  ) {
    return value;
  }
  return 'modified_desc';
}

function sanitizeFileSearchFilter(input: Record<string, unknown>): FileSearchFilter {
  const filter: FileSearchFilter = {};
  if (typeof input.query === 'string') filter.query = input.query;
  if (Array.isArray(input.extensions)) {
    const extensions = input.extensions.filter((item): item is string => typeof item === 'string');
    filter.extensions = extensions;
  }
  if (isRecord(input.timeRange)) {
    const timeRange: FileTimeRange = {};
    if (isFiniteNumber(input.timeRange.from)) timeRange.from = input.timeRange.from;
    if (isFiniteNumber(input.timeRange.to)) timeRange.to = input.timeRange.to;
    if (Object.keys(timeRange).length > 0) filter.timeRange = timeRange;
  }
  if (isRecord(input.sizeRange)) {
    const sizeRange: FileSizeRange = {};
    if (isFiniteNumber(input.sizeRange.min)) sizeRange.min = input.sizeRange.min;
    if (isFiniteNumber(input.sizeRange.max)) sizeRange.max = input.sizeRange.max;
    if (Object.keys(sizeRange).length > 0) filter.sizeRange = sizeRange;
  }
  if (isFiniteNumber(input.limit)) filter.limit = input.limit;
  return filter;
}

// ─────────────────────────────────────────────────────────────
// 设置深合并辅助（保存时允许缺省字段，保留当前值）
// ─────────────────────────────────────────────────────────────

function mergeNestedRecord(
  current: Record<string, unknown> | undefined,
  incoming: unknown,
): Record<string, unknown> {
  const base = isRecord(current) ? { ...current } : {};
  if (isRecord(incoming)) {
    for (const [key, value] of Object.entries(incoming)) {
      if (value !== undefined) base[key] = value;
    }
  }
  return base;
}

function mergeSettingsInput(
  current: AppSettingsWithoutSecrets,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...current, ...incoming };
  if (incoming.model === undefined) {
    result.model = { ...current.model };
  } else if (isRecord(incoming.model)) {
    result.model = mergeNestedRecord(current.model as unknown as Record<string, unknown>, incoming.model);
  }
  if (incoming.speech === undefined) {
    result.speech = { ...current.speech };
  } else if (isRecord(incoming.speech)) {
    result.speech = mergeNestedRecord(current.speech as unknown as Record<string, unknown>, incoming.speech);
  }
  if (incoming.personality === undefined) {
    result.personality = { ...current.personality };
  } else if (isRecord(incoming.personality)) {
    result.personality = mergeNestedRecord(
      current.personality as unknown as Record<string, unknown>,
      incoming.personality,
    );
  }
  if (incoming.privacy === undefined) {
    result.privacy = { ...current.privacy };
  } else if (isRecord(incoming.privacy)) {
    result.privacy = mergeNestedRecord(current.privacy as unknown as Record<string, unknown>, incoming.privacy);
  }
  if (incoming.pet === undefined) {
    result.pet = current.pet ? { ...current.pet } : undefined;
  } else if (isRecord(incoming.pet)) {
    result.pet = mergeNestedRecord(current.pet as unknown as Record<string, unknown>, incoming.pet);
  }
  return result;
}

/**
 * 主进程应用服务集合：存储、设置、LLM、记忆、插件注册表、AgentHost、演出配置与窗口广播。
 */
export class AppServices {
  readonly userDataDir: string;
  readonly configDir: string;
  readonly cipher: SafeStorageCipher;
  readonly storage: LocalStorage;
  readonly memory: LocalMemoryService;
  readonly registry: PluginRegistry;
  readonly llm: LlmClient;
  readonly host: AgentHost;
  readonly scheduler: SchedulerService;
  readonly mcp: McpService;

  private settings: AppSettings;
  private apiKey = '';
  private performancePayload: PerformanceConfigPayload | null = null;
  private atlasLoad: Promise<AtlasAssetsPayload | null> | null = null;
  private characterModelLoad: Promise<CharacterModelPayload | null> | null = null;
  private actionCatalog: ActionCatalog = createActionCatalog();
  private readonly pendingConfirms = new Map<string, ConfirmRequest>();
  private sideEffects: AppSideEffects | null = null;
  private settingsQueue: Promise<void> = Promise.resolve();
  private readonly pluginSettingDefaults = new Map<string, Record<string, unknown>>();

  constructor(options: AppServicesOptions) {
    this.userDataDir = options.userDataDir;
    this.configDir = options.configDir;
    this.cipher = new SafeStorageCipher();
    this.storage = new LocalStorage({ userDataDir: options.userDataDir, cipher: this.cipher });
    this.settings = normalizeWithApiKey({}, '');
    this.memory = new LocalMemoryService(this.storage);
    this.scheduler = new SchedulerService({ store: this.storage });

    for (const plugin of BUILT_IN_PLUGINS) {
      const defaults: Record<string, unknown> = {};
      for (const def of plugin.manifest.settings ?? []) {
        if (def.default !== undefined) defaults[def.key] = def.default;
      }
      this.pluginSettingDefaults.set(plugin.manifest.id, defaults);
    }

    this.registry = new PluginRegistry({
      plugins: BUILT_IN_PLUGINS,
      isEnabled: (pluginId) => isPluginEnabledIn(this.settings, pluginId),
    });

    this.mcp = new McpService({
      store: this.storage,
      registry: this.registry,
      isPluginEnabled: (pluginId) => isPluginEnabledIn(this.settings, pluginId),
    });

    this.llm =
      process.env.DESKBUDDY_E2E_MOCK_LLM === '1'
        ? new MockLlmClient()
        : new OpenAICompatibleClient();

    this.host = new AgentHost({
      llm: this.llm,
      registry: this.registry,
      memory: this.memory,
      storage: this.storage,
      getSettings: () => this.getFullSettings(),
      getPluginSettings: (pluginId) => this.getPluginSettingsMerged(pluginId),
      getActionCatalog: () => this.actionCatalog,
      getPerformanceContent: () => this.getPerformancePayload().content,
      services: {
        openFile: (filePath) => this.openFile(filePath),
        openFolder: (folderPath) => this.openFolder(folderPath),
        summarize: (input) => this.summarizeDocument(input),
        paths: this.getPluginPaths(),
        scheduler: {
          create: (input) => this.scheduler.create(input),
          list: () => this.scheduler.list(),
          remove: (id) => this.scheduler.remove(id),
        },
      },
      onPetHint: (hint) => this.emitPetHint(hint),
      onConfirmRequest: (request) => {
        // 先登记再广播：agent:confirm 返回时可根据 pending 判断 remember 语义
        this.pendingConfirms.set(request.id, request);
        this.broadcast(IPC_CHANNELS.agentConfirmRequest, request);
      },
      // 所有结算路径（用户决定 / 聊天取消 / dispose / 重复 ID / onRequest 抛错）统一在此清理并通知渲染层，
      // 避免确认弹窗滞留与 pendingConfirms 泄漏；services.confirm 不再重复广播。
      onConfirmSettled: (requestId) => {
        this.pendingConfirms.delete(requestId);
        this.broadcast(IPC_CHANNELS.agentConfirmResolved, requestId);
      },
    });
  }

  /** 启动初始化：storage.init → 读设置/API Key → 同步人格/插件 → 载入演出配置 */
  async init(): Promise<void> {
    await this.storage.init();

    const stored = await this.storage.readSettings();
    const storedKey = (await this.storage.readApiKey()) ?? '';
    this.apiKey = storedKey;
    this.settings = normalizeWithApiKey(stored, storedKey);

    await this.syncRegistryWithSettings(this.settings);
    await this.syncMemoryPersonality(this.settings);
    // 先载入角色模型以建立动作目录，演出配置校验才能识别模型自定义动作
    await this.getCharacterModelPayload();
    this.performancePayload = await this.computePerformancePayload(this.settings);
    // app ready 后按当前设置应用一次开机自启
    this.applyAutoLaunch(this.settings);
    // 载入定时任务并启动轮询（处理器由 AppBootstrap 在窗口创建后通过 setHandlers 注入）
    await this.scheduler.init();
    // 载入 MCP 服务器配置并在后台建立连接、注册动态插件
    await this.mcp.init();
  }

  attachSideEffects(sideEffects: AppSideEffects): void {
    this.sideEffects = sideEffects;
  }

  private getPluginPaths(): PluginPaths {
    const paths = this.storage.paths;
    return {
      userDataDir: paths.userDataDir,
      notesDir: paths.notesDir,
      todoDir: paths.todoDir,
      memoryDir: paths.memoryDir,
      logsDir: paths.logsDir,
    };
  }

  // ── 设置读取/快照 ──────────────────────────────────────────

  getFullSettings(): AppSettings {
    const cloned = cloneAppSettings(this.settings);
    cloned.model = { ...cloned.model, apiKey: this.apiKey };
    return cloned;
  }

  private maskApiKey(key: string): string | undefined {
    const trimmed = key.trim();
    if (trimmed.length === 0) return undefined;
    if (trimmed.length <= 4) return '****';
    return `****${trimmed.slice(-4)}`;
  }

  getSnapshot(): SettingsSnapshot {
    const configured = this.apiKey.trim().length > 0;
    const snapshot: SettingsSnapshot = {
      settings: toPublicSettings(this.settings),
      apiKeyConfigured: configured,
    };
    const masked = this.maskApiKey(this.apiKey);
    if (configured && masked) snapshot.apiKeyMasked = masked;
    return snapshot;
  }

  getPluginSettingsMerged(pluginId: string): Record<string, unknown> {
    const defaults = this.pluginSettingDefaults.get(pluginId) ?? {};
    const saved = this.settings.pluginSettings?.[pluginId] ?? {};
    const merged: Record<string, unknown> = { ...defaults, ...saved };
    try {
      return JSON.parse(JSON.stringify(merged)) as Record<string, unknown>;
    } catch {
      return { ...merged };
    }
  }

  // ── 广播 ──────────────────────────────────────────────────

  broadcast(channel: string, payload: unknown): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
      try {
        win.webContents.send(channel, payload);
      } catch (error) {
        console.warn(`[deskbuddy] 广播 ${channel} 失败：`, errorMessage(error));
      }
    }
  }

  /** 广播 pet:agent-event，并在 phase 时同步广播 pet:state-change */
  broadcastAgentEvent(event: AgentStreamEvent): void {
    this.broadcast(IPC_CHANNELS.petAgentEvent, event);
    if (event.type === 'phase') {
      const payload: PetStateChangePayload = { state: event.state, source: 'agent' };
      if (event.emotion !== undefined) payload.emotion = event.emotion;
      if (event.action !== undefined) payload.action = event.action;
      if (event.intensity !== undefined) payload.intensity = event.intensity;
      this.broadcast(IPC_CHANNELS.petStateChange, payload);
    }
  }

  private emitPetHint(hint: PetStateHint): void {
    const payload: PetStateChangePayload = { state: hint.state, source: 'agent' };
    if (hint.emotion !== undefined) payload.emotion = hint.emotion;
    if (hint.action !== undefined) payload.action = hint.action;
    if (hint.intensity !== undefined) payload.intensity = hint.intensity;
    this.broadcast(IPC_CHANNELS.petStateChange, payload);
  }

  // ── 演出配置 ──────────────────────────────────────────────

  private buildPerformancePayload(
    config: { pool?: unknown; templates?: unknown; tuning?: unknown; content?: unknown },
    settings: AppSettings,
  ): PerformanceConfigPayload {
    const loaded = loadPerformanceConfig(
      {
        pool: config.pool,
        templates: config.templates,
        tuning: config.tuning,
      },
      { availableActions: this.actionCatalog.actions },
    );
    const loadedContent = loadPerformanceContent(config.content);
    const tuning: PerformanceTuning = mergePerformanceTuning(loaded.tuning, settings.performance);
    const warnings = [
      ...loaded.warnings.map(formatPerformanceIssue),
      ...loadedContent.warnings.map((item) =>
        formatPerformanceIssue({ ...item, path: item.path ? `content.${item.path}` : 'content' }),
      ),
    ];
    if (this.actionCatalog.hasModel) {
      for (const unavailable of findUnavailableCandidateActions(
        loaded.pool.candidates,
        this.actionCatalog.playableActions,
      )) {
        warnings.push(
          `pool.candidates: 候选「${unavailable.candidateId}」的动作「${unavailable.action}」未在当前角色模型中定义，演出时将被跳过`,
        );
      }
    }
    return {
      pool: loaded.pool,
      templates: loaded.templates,
      tuning,
      content: loadedContent.content,
      loadedFrom: this.configDir,
      errors: [
        ...loaded.errors.map(formatPerformanceIssue),
        ...loadedContent.errors.map((item) =>
          formatPerformanceIssue({ ...item, path: item.path ? `content.${item.path}` : 'content' }),
        ),
      ],
      warnings,
    };
  }

  private async computePerformancePayload(settings: AppSettings = this.settings): Promise<PerformanceConfigPayload> {
    try {
      const files = await this.storage.readPerformanceConfigFiles(this.configDir);
      return this.buildPerformancePayload(
        { pool: files.pool, templates: files.templates, tuning: files.tuning, content: files.content },
        settings,
      );
    } catch (error) {
      console.warn('[deskbuddy] 读取演出配置文件失败，使用默认配置：', errorMessage(error));
      return this.buildPerformancePayload({}, settings);
    }
  }

  getPerformancePayload(): PerformanceConfigPayload {
    if (!this.performancePayload) {
      this.performancePayload = this.buildPerformancePayload({}, this.settings);
    }
    return this.performancePayload;
  }

  reloadPerformanceConfig(): Promise<PerformanceConfigReloadResult> {
    return this.enqueueSettings(async () => {
      const payload = await this.computePerformancePayload();
      this.performancePayload = payload;
      // 图集需与最新演出配置做一致性校验，重载时清缓存
      this.atlasLoad = null;
      this.broadcast(IPC_CHANNELS.performanceConfig, payload);
      return {
        ok: payload.errors.length === 0,
        candidates: payload.pool.candidates.length,
        templates: payload.templates.length,
        errors: [...payload.errors],
        warnings: [...payload.warnings],
        loadedFrom: payload.loadedFrom,
      };
    });
  }

  // ── 图集资源（编辑器导出，缺失/校验失败返回 null） ──────────

  getAtlasPayload(): Promise<AtlasAssetsPayload | null> {
    if (!this.atlasLoad) {
      const performance = this.getPerformancePayload();
      const task = loadAtlasAssets({
        userDataDir: this.userDataDir,
        pool: performance.pool,
        templates: performance.templates,
      }).catch((error: unknown) => {
        console.warn('[deskbuddy] 加载图集资源异常，回退程序化占位角色：', errorMessage(error));
        return null;
      });
      this.atlasLoad = task;
    }
    return this.atlasLoad;
  }

  // ── 角色模型包（Live2D 式数据驱动模型，缺失返回 null，校验失败返回 invalid） ──

  private refreshActionCatalog(payload: CharacterModelPayload | null): void {
    const document = payload?.status === 'ready' && payload.document ? payload.document : null;
    this.actionCatalog = createActionCatalog(document);
  }

  getCharacterModelPayload(): Promise<CharacterModelPayload | null> {
    if (!this.characterModelLoad) {
      const task = loadCharacterModel({ userDataDir: this.userDataDir })
        .catch((error: unknown) => {
          console.warn('[deskbuddy] 加载角色模型包异常，回退图集/程序化占位角色：', errorMessage(error));
          return null;
        })
        .then((payload) => {
          this.refreshActionCatalog(payload);
          return payload;
        });
      this.characterModelLoad = task;
    }
    return this.characterModelLoad;
  }

  async reloadCharacterModel(): Promise<CharacterModelPayload | null> {
    // 仅 reload 时清空缓存（按方案 5.2）；文件监听 v1 不做
    this.characterModelLoad = null;
    const payload = await this.getCharacterModelPayload();
    const previousPayload = this.performancePayload;
    const nextPayload = await this.computePerformancePayload(this.settings);
    this.performancePayload = nextPayload;
    if (!previousPayload || !sameJson(previousPayload, nextPayload)) {
      this.atlasLoad = null;
      this.broadcast(IPC_CHANNELS.performanceConfig, nextPayload);
    }
    this.broadcast(IPC_CHANNELS.characterModelUpdated, null);
    return payload;
  }

  // ── 设置保存与其他持久化写入（串行队列） ──────────────────

  private enqueueSettings<T>(task: () => Promise<T>): Promise<T> {
    const run = this.settingsQueue.then(task, task);
    this.settingsQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async syncRegistryWithSettings(settings: AppSettings): Promise<void> {
    for (const summary of this.registry.list()) {
      await this.safeSetRegistryEnabled(summary.id, isPluginEnabledIn(settings, summary.id));
    }
  }

  private async safeSetRegistryEnabled(pluginId: string, enabled: boolean): Promise<void> {
    try {
      await this.registry.setEnabled(pluginId, enabled);
    } catch (error) {
      console.warn(`[deskbuddy] 同步插件 ${pluginId} 启用状态失败：`, errorMessage(error));
    }
  }

  private async syncMemoryPersonality(settings: AppSettings): Promise<void> {
    try {
      await this.memory.syncPersonality(settings.personality);
    } catch (error) {
      console.warn('[deskbuddy] 同步人格记忆失败：', errorMessage(error));
    }
  }

  private applySideEffects(action: () => void): void {
    try {
      action();
    } catch (error) {
      console.warn('[deskbuddy] 应用设置副作用失败：', errorMessage(error));
    }
  }

  /** 开机自启：以 settings.pet.autoLaunch 同步系统登录项；开发态/不支持环境失败仅记录日志 */
  private applyAutoLaunch(settings: AppSettings): void {
    try {
      const openAtLogin = settings.pet?.autoLaunch === true;
      app.setLoginItemSettings({ openAtLogin, path: process.execPath });
    } catch (error) {
      console.warn('[deskbuddy] 应用开机自启设置失败：', errorMessage(error));
    }
  }

  saveSettings(rawRequest: unknown): Promise<SettingsSnapshot> {
    return this.enqueueSettings(async () => {
      if (!isRecord(rawRequest) || !isRecord(rawRequest.settings)) {
        throw new Error('设置参数无效');
      }
      const request = rawRequest;
      const incoming = request.settings;
      if (!isRecord(incoming)) {
        throw new Error('设置参数无效');
      }
      const clearRequested = request.clearApiKey === true || request.apiKey === null;
      const rawNewKey = typeof request.apiKey === 'string' ? request.apiKey.trim() : '';

      if (clearRequested) {
        try {
          await this.storage.clearApiKey();
        } catch (error) {
          throw new Error(`清除 API Key 失败：${errorMessage(error)}`);
        }
      } else if (rawNewKey.length > 0) {
        try {
          await this.storage.saveApiKey(rawNewKey);
        } catch (error) {
          throw new Error(`保存 API Key 失败：${errorMessage(error)}`);
        }
      }

      const nextKey = clearRequested ? '' : rawNewKey.length > 0 ? rawNewKey : this.apiKey;
      const currentPublic = toPublicSettings(this.settings);
      const mergedRaw = mergeSettingsInput(currentPublic, incoming);
      const next = normalizeWithApiKey(mergedRaw, nextKey);

      await this.storage.writeSettings(toPublicSettings(next));
      this.settings = next;
      this.apiKey = nextKey;

      // 副作用：人格记忆、插件启用状态、窗口置顶、快捷键、托盘、演出配置
      await this.syncMemoryPersonality(next);
      await this.syncRegistryWithSettings(next);
      this.applySideEffects(() => this.sideEffects?.setPetAlwaysOnTop(next.pet?.alwaysOnTop !== false));
      this.applySideEffects(() => this.sideEffects?.refreshTray());
      this.applySideEffects(() =>
        this.sideEffects?.applyShortcut(
          resolveShortcutAccelerator(next.pet),
          resolveVoiceShortcutAccelerator(next.speech),
        ),
      );
      this.applyAutoLaunch(next);

      const previousPayload = this.performancePayload;
      const nextPayload = await this.computePerformancePayload(next);
      const tuningChanged = !previousPayload || !sameJson(previousPayload.tuning, nextPayload.tuning);
      this.performancePayload = nextPayload;
      if (tuningChanged) {
        // 与 reloadPerformanceConfig 一致：广播后渲染进程会重读图集
        this.atlasLoad = null;
        this.broadcast(IPC_CHANNELS.performanceConfig, nextPayload);
      }

      this.broadcast(IPC_CHANNELS.settingsUpdated, toPublicSettings(this.settings));
      return this.getSnapshot();
    });
  }

  setAlwaysOnTop(value: unknown): Promise<boolean> {
    return this.enqueueSettings(async () => {
      if (typeof value !== 'boolean') return false;
      const current = this.settings.pet?.alwaysOnTop !== false;
      if (current === value) {
        this.applySideEffects(() => this.sideEffects?.setPetAlwaysOnTop(value));
        return value;
      }
      const currentPublic = toPublicSettings(this.settings);
      const next = normalizeWithApiKey(
        {
          ...currentPublic,
          pet: { ...(this.settings.pet ?? {}), alwaysOnTop: value },
        },
        this.apiKey,
      );
      await this.storage.writeSettings(toPublicSettings(next));
      this.settings = next;
      this.applySideEffects(() => this.sideEffects?.setPetAlwaysOnTop(value));
      this.applySideEffects(() => this.sideEffects?.refreshTray());
      this.broadcast(IPC_CHANNELS.settingsUpdated, toPublicSettings(this.settings));
      return value;
    });
  }

  setPluginEnabled(pluginId: unknown, enabled: unknown): Promise<boolean> {
    return this.enqueueSettings(async () => {
      if (typeof pluginId !== 'string' || pluginId.length === 0) return false;
      if (!this.registry.get(pluginId)) return false;
      const nextEnabled = enabled === true;
      const plugins = { ...(this.settings.plugins ?? {}), [pluginId]: { enabled: nextEnabled } };
      const next = normalizeWithApiKey(
        { ...toPublicSettings(this.settings), plugins },
        this.apiKey,
      );
      await this.storage.writeSettings(toPublicSettings(next));
      this.settings = next;
      await this.safeSetRegistryEnabled(pluginId, nextEnabled);
      this.broadcast(IPC_CHANNELS.settingsUpdated, toPublicSettings(this.settings));
      return true;
    });
  }

  savePluginSettings(pluginId: unknown, values: unknown): Promise<boolean> {
    return this.enqueueSettings(async () => {
      if (typeof pluginId !== 'string' || pluginId.length === 0) return false;
      if (!this.registry.get(pluginId)) return false;
      if (!isRecord(values)) return false;
      const pluginSettings = {
        ...(this.settings.pluginSettings ?? {}),
        [pluginId]: values,
      };
      const next = normalizeWithApiKey(
        { ...toPublicSettings(this.settings), pluginSettings },
        this.apiKey,
      );
      await this.storage.writeSettings(toPublicSettings(next));
      this.settings = next;
      this.broadcast(IPC_CHANNELS.settingsUpdated, toPublicSettings(this.settings));
      return true;
    });
  }

  // ── 授权路径、打开与摘要 ─────────────────────────────────

  private async validatePath(candidate: unknown): Promise<PathAccessOutcome> {
    if (typeof candidate !== 'string' || candidate.trim().length === 0) {
      return { ok: false, code: 'PLUGIN_PARAM_INVALID', message: '路径不能为空' };
    }
    const authorizedDirs = await this.storage.readAuthorizedDirs();
    if (authorizedDirs.length === 0) {
      return { ok: false, code: 'PERMISSION_DENIED', message: NO_AUTHORIZED_DIRS_MESSAGE };
    }
    const lexical = validatePathAccess(candidate, authorizedDirs);
    if (!lexical.allowed) {
      return { ok: false, code: 'PERMISSION_DENIED', message: lexicalDenyMessage(lexical.reason) };
    }
    return resolveAuthorizedTarget(candidate, authorizedDirs);
  }

  private async openPathWithShell(targetPath: string, label: string): Promise<boolean> {
    if (process.env.DESKBUDDY_E2E_NO_OPEN === '1') return true;
    try {
      const result = await shell.openPath(targetPath);
      if (result !== '') {
        console.warn(`[deskbuddy] ${label}失败：`, result);
        return false;
      }
      return true;
    } catch (error) {
      console.warn(`[deskbuddy] ${label}失败：`, errorMessage(error));
      return false;
    }
  }

  /** 校验并打开授权目录内的文件；失败返回 false（不抛异常） */
  async openFile(candidate: unknown): Promise<boolean> {
    try {
      const outcome = await this.validatePath(candidate);
      if (!outcome.ok) {
        console.warn('[deskbuddy] 拒绝打开文件：', outcome.message);
        return false;
      }
      if (outcome.target.kind !== 'file') {
        console.warn('[deskbuddy] 打开文件失败：目标不是文件');
        return false;
      }
      return await this.openPathWithShell(outcome.target.realPath, '打开文件');
    } catch (error) {
      console.warn('[deskbuddy] 打开文件失败：', errorMessage(error));
      return false;
    }
  }

  /** 校验并打开授权目录（文件则打开其所在目录）；失败返回 false（不抛异常） */
  async openFolder(candidate: unknown): Promise<boolean> {
    try {
      const outcome = await this.validatePath(candidate);
      if (!outcome.ok) {
        console.warn('[deskbuddy] 拒绝打开目录：', outcome.message);
        return false;
      }
      let folderPath: string;
      if (outcome.target.kind === 'directory') {
        folderPath = outcome.target.realPath;
      } else if (outcome.target.kind === 'file') {
        folderPath = path.dirname(outcome.target.realPath);
        if (!isPathInside(outcome.target.realRoot, folderPath)) {
          console.warn('[deskbuddy] 打开目录失败：目标不在授权目录内');
          return false;
        }
        const relative = path.relative(outcome.target.realRoot, folderPath);
        if (relative.length > 0 && isHiddenOrSystemPath(relative)) {
          console.warn('[deskbuddy] 打开目录失败：不允许访问隐藏或系统目录');
          return false;
        }
      } else {
        console.warn('[deskbuddy] 打开目录失败：目标类型不支持');
        return false;
      }
      return await this.openPathWithShell(folderPath, '打开目录');
    } catch (error) {
      console.warn('[deskbuddy] 打开目录失败：', errorMessage(error));
      return false;
    }
  }

  /** AgentHost.services.summarize：调用当前模型流式生成摘要（入口兜底隐私模式拦截） */
  async summarizeDocument(input: {
    path: string;
    fileName: string;
    text: string;
    maxLength?: number;
    signal?: AbortSignal;
  }): Promise<string> {
    const settings = this.getFullSettings();
    if (settings.privacy?.privacyMode === true) {
      throw new BuddyError('PERMISSION_DENIED', '隐私模式下不可上传文档正文');
    }
    const maxLength = isFiniteNumber(input.maxLength) && input.maxLength > 0 ? Math.floor(input.maxLength) : 0;
    const messages: ChatCompletionMessage[] = [
      { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
      {
        role: 'user',
        content: `文件名：${input.fileName || path.basename(input.path)}\n请输出不超过 ${maxLength > 0 ? maxLength : 500} 字的摘要。\n\n文档内容：\n${input.text}`,
      },
    ];
    const request: ChatCompletionRequest = {
      model: settings.model,
      messages,
      stream: true,
      ...(input.signal ? { signal: input.signal } : {}),
    };
    let summary = '';
    for await (const event of this.llm.chatStream(request)) {
      if (event.type === 'text_delta') summary += event.delta;
    }
    const trimmed = summary.trim();
    if (trimmed.length === 0) {
      throw new BuddyError('PLUGIN_FAILED', '模型未返回摘要内容', { retriable: true });
    }
    return trimmed;
  }

  // ── 云端语音 API（DeepSeek TTS / ASR） ────────────────────

  /** 语音服务 Base URL：优先语音专用地址，留空跟随模型 baseUrl */
  private resolveSpeechBaseUrl(): string {
    const configured = typeof this.settings.speech.speechBaseUrl === 'string'
      ? this.settings.speech.speechBaseUrl.trim()
      : '';
    return configured.length > 0 ? configured : this.settings.model.baseUrl;
  }

  /**
   * DeepSeek 语音合成：由主进程携带加密存储的 API Key 调用 /v1/tools/tts，
   * 返回 WAV 音频字节；错误统一以 { ok: false, error } 返回，保留错误码。
   */
  async synthesizeSpeech(rawRequest: unknown): Promise<SpeechServiceResult<SpeechSynthesizeResultData>> {
    try {
      const request = isRecord(rawRequest) ? rawRequest : {};
      const text = typeof request.text === 'string' ? request.text : '';
      const voiceId = normalizeDeepSeekTtsVoice(request.voiceId);
      const filterMarkdown = request.filterMarkdown !== false;
      const data = await synthesizeDeepSeekSpeech(text, {
        apiKey: this.apiKey,
        baseUrl: this.resolveSpeechBaseUrl(),
        voiceId,
        filterMarkdown,
      });
      return { ok: true, data };
    } catch (error) {
      return { ok: false, error: toAppError(error) };
    }
  }

  /**
   * DeepSeek 语音识别：接收渲染层录制的整段音频（16 位 PCM WAV 等），
   * 由主进程以 multipart/form-data 上传 /v1/tools/asr 并返回文本。
   */
  async transcribeSpeech(rawRequest: unknown): Promise<SpeechServiceResult<SpeechTranscribeResultData>> {
    try {
      const request = isRecord(rawRequest) ? rawRequest : {};
      const rawAudio = request.audio;
      let audio: Uint8Array = new Uint8Array(0);
      if (rawAudio instanceof Uint8Array) {
        audio = new Uint8Array(rawAudio);
      } else if (rawAudio instanceof ArrayBuffer) {
        audio = new Uint8Array(rawAudio);
      } else if (ArrayBuffer.isView(rawAudio)) {
        audio = Uint8Array.from(
          new Uint8Array(rawAudio.buffer, rawAudio.byteOffset, rawAudio.byteLength),
        );
      }
      const mimeType = typeof request.mimeType === 'string' ? request.mimeType : undefined;
      const fileName = typeof request.fileName === 'string' ? request.fileName : undefined;
      const data = await transcribeDeepSeekSpeech(
        { data: audio, mimeType, fileName },
        { apiKey: this.apiKey, baseUrl: this.resolveSpeechBaseUrl() },
      );
      return { ok: true, data };
    } catch (error) {
      return { ok: false, error: toAppError(error) };
    }
  }

  // ── 文件系统 API（授权目录内） ────────────────────────────

  /** 一键放开授权候选目录：Windows 为所有存在的盘符根目录，其他平台为用户主目录 */
  getQuickAuthorizeDirs(): string[] {
    return listQuickAuthorizeDirs();
  }

  async pickDirectory(parent?: BrowserWindow | null): Promise<string | null> {
    const options: OpenDialogOptions = {
      title: '选择授权目录',
      properties: ['openDirectory'],
    };
    try {
      const owner = parent && !parent.isDestroyed() ? parent : BrowserWindow.getFocusedWindow() ?? undefined;
      const result = owner
        ? await dialog.showOpenDialog(owner, options)
        : await dialog.showOpenDialog(options);
      if (result.canceled) return null;
      const selected = result.filePaths[0];
      return selected ? path.resolve(selected) : null;
    } catch (error) {
      console.warn('[deskbuddy] 选择目录失败：', errorMessage(error));
      return null;
    }
  }

  async listDirectory(rawPath: unknown): Promise<{ entries: FileMeta[]; total: number; truncated: boolean }> {
    if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
      const dirs = await this.storage.readAuthorizedDirs();
      const listing = await listAuthorizedRoots(dirs);
      return { entries: listing.entries, total: listing.total, truncated: listing.truncated };
    }
    const outcome = await this.validatePath(rawPath);
    if (!outcome.ok) throw new Error(outcome.message);
    if (outcome.target.kind !== 'directory') throw new Error('目标路径不是目录');
    const listing = await listDirectoryEntries(outcome.target.realPath, {
      maxEntries: MAX_DIRECTORY_ENTRIES,
    });
    return { entries: listing.entries, total: listing.total, truncated: listing.truncated };
  }

  async searchFiles(rawFilter: unknown): Promise<FileSearchData> {
    const input: Record<string, unknown> = isRecord(rawFilter) ? rawFilter : {};
    const rawRoot =
      typeof input.directory === 'string' && input.directory.trim().length > 0
        ? input.directory
        : typeof input.root === 'string' && input.root.trim().length > 0
          ? input.root
          : '';
    let roots: string[];
    if (rawRoot) {
      const outcome = await this.validatePath(rawRoot);
      if (!outcome.ok) throw new Error(outcome.message);
      if (outcome.target.kind !== 'directory') throw new Error('搜索目录不是有效目录');
      roots = [outcome.target.realPath];
    } else {
      roots = await this.storage.readAuthorizedDirs();
    }
    if (roots.length === 0) {
      return { files: [], total: 0, truncated: false };
    }
    const filter = sanitizeFileSearchFilter(input);
    const pluginSettings = this.getPluginSettingsMerged(fileSearchPlugin.manifest.id);
    const limit = resolveSearchLimit(isFiniteNumber(input.limit) ? input.limit : undefined, pluginSettings);
    const sort = normalizeSortMode(input.sort);
    const result = await searchFilesInDirs(roots, filter, limit, { sort });
    return { files: result.files, total: result.total, truncated: result.truncated };
  }

  // ── 会话 ──────────────────────────────────────────────────

  listSessions(): Promise<SessionMeta[]> {
    return this.storage.listSessions();
  }

  async createSession(rawTitle?: unknown): Promise<SessionMeta> {
    const now = Date.now();
    const title =
      typeof rawTitle === 'string' && rawTitle.trim().length > 0 ? rawTitle.trim() : '新会话';
    const session: ChatSession = {
      id: createId('session'),
      title,
      createdAt: now,
      updatedAt: now,
      messageCount: 0,
      messages: [],
    };
    await this.storage.saveSession(session);
    return {
      id: session.id,
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      messageCount: 0,
    };
  }

  deleteSession(rawId: unknown): Promise<boolean> {
    if (typeof rawId !== 'string' || rawId.length === 0) return Promise.resolve(false);
    return this.storage.deleteSession(rawId);
  }

  getSession(rawId: unknown): Promise<ChatSession | null> {
    if (typeof rawId !== 'string' || rawId.length === 0) return Promise.resolve(null);
    return this.storage.getSession(rawId);
  }

  getTrace(rawId: unknown): Promise<SessionEvent[]> {
    if (typeof rawId !== 'string' || rawId.length === 0) return Promise.resolve([]);
    return this.storage.readTrace(rawId);
  }

  // ── 记忆与羁绊 ────────────────────────────────────────────

  listMemory(rawCategory: unknown): Promise<MemoryEntry[]> {
    const category =
      rawCategory === 'personality' || rawCategory === 'preference' || rawCategory === 'fact'
        ? (rawCategory as MemoryCategory)
        : undefined;
    return this.memory.list(category);
  }

  async saveMemory(input: unknown): Promise<MemoryEntry> {
    // 人格设定统一经 settings:save 写入并同步记忆条目，禁止通过 memory:save 绕过设置
    if (
      isRecord(input) &&
      (input.category === 'personality' ||
        input.allowPersonalityWrite === true ||
        input.id === PERSONALITY_ENTRY_ID)
    ) {
      throw new BuddyError('PERMISSION_DENIED', '人格设定仅在设置页「人格」中维护');
    }
    return this.memory.remember(input as MemorySaveInput);
  }

  forgetMemory(rawId: unknown): Promise<boolean> {
    if (typeof rawId !== 'string' || rawId.length === 0) return Promise.resolve(false);
    return this.memory.forget(rawId);
  }

  clearMemory(): Promise<number> {
    return this.memory.clear();
  }

  getBond(): Promise<BondState | null> {
    return this.storage.readBond();
  }

  async saveBond(rawBond: unknown): Promise<BondState> {
    const saved = await this.storage.writeBond(rawBond as BondState);
    this.broadcast(IPC_CHANNELS.petBondChange, saved);
    return saved;
  }

  // ── Agent 确认 ────────────────────────────────────────────

  /**
   * 持久化「上传文档已确认」：仅写内存与 settings.json（脱敏、不含 apiKey），
   * 写盘失败只记录日志，不影响本次确认结果。
   */
  private async persistUploadDocumentConfirmed(): Promise<void> {
    try {
      await this.enqueueSettings(async () => {
        if (this.settings.privacy.uploadDocumentConfirmed === true) return;
        const currentPublic = toPublicSettings(this.settings);
        const next = normalizeWithApiKey(
          {
            ...currentPublic,
            privacy: { ...currentPublic.privacy, uploadDocumentConfirmed: true },
          },
          this.apiKey,
        );
        await this.storage.writeSettings(toPublicSettings(next));
        this.settings = next;
        this.broadcast(IPC_CHANNELS.settingsUpdated, toPublicSettings(this.settings));
      });
    } catch (error) {
      console.warn('[deskbuddy] 持久化「记住上传文档确认」失败：', errorMessage(error));
    }
  }

  async confirm(requestId: unknown, decision: unknown): Promise<boolean> {
    if (typeof requestId !== 'string' || requestId.length === 0) return false;
    const normalized: ConfirmDecision = {
      approved: isRecord(decision) && decision.approved === true,
    };
    if (isRecord(decision) && typeof decision.remember === 'boolean') {
      normalized.remember = decision.remember;
    }
    // 先读取 pending 副本：respondConfirm 触发结算回调时会立刻删除该条目并广播 resolved
    const pending = this.pendingConfirms.get(requestId);
    const resolved = this.host.respondConfirm(requestId, normalized);
    if (!resolved) {
      // 宿主已不存在该请求（可能已被取消/销毁并清理）：若本地仍有残留则兜底清理并通知渲染层
      if (this.pendingConfirms.delete(requestId)) {
        this.broadcast(IPC_CHANNELS.agentConfirmResolved, requestId);
      }
      return false;
    }
    if (shouldRememberDocumentUpload(pending, normalized)) {
      await this.persistUploadDocumentConfirmed();
    }
    return true;
  }

  listPlugins(): PluginSummary[] {
    return this.registry.list();
  }

}
