import type { AgentStreamEvent, ChatRequest, InvokeToolRequest } from './chat';
import type { FileMeta, FileSearchData, FileSearchFilter, OpenPathData } from './files';
import type { MemoryCategory, MemoryEntry, MemorySaveInput } from './memory';
import type { AtlasDocument } from './atlas';
import type { CharacterModelPayload } from './characterModel';
import type { BondState, LineTemplate, PerformancePool, PerformanceTuning } from './mood';
import type { PerformanceContentConfig } from './performanceContent';
import type { ConfirmDecision, ConfirmRequest, PluginResult, PluginSummary } from './plugin';
import type { ChatSession, SessionEvent, SessionMeta } from './session';
import type { SaveSettingsRequest, SettingsSnapshot, AppSettingsWithoutSecrets } from './settings';
import type { PetStateChangePayload } from './events';
import type { McpApi } from './mcp';
import type { ScheduleApi, ScheduleFiredPayload } from './schedule';
import type { SpeechApi } from './speech';
import type { MoodState } from './mood';

export interface PerformanceConfigReloadResult {
  ok: boolean;
  candidates: number;
  templates: number;
  errors: string[];
  warnings: string[];
  loadedFrom: string;
}

/** 主进程加载并校验合并后的演出配置（工程 config/ 导出 + 内置默认） */
export interface PerformanceConfigPayload {
  pool: PerformancePool;
  templates: LineTemplate[];
  tuning: PerformanceTuning;
  /** 演出内容配置（待机演出 / 点击回应 / 表演指令 / 快捷指令；缺省回退内置默认） */
  content: PerformanceContentConfig;
  loadedFrom: string;
  errors: string[];
  warnings: string[];
}

/** 编辑器导出的图集资源（atlas.json + atlas.png 转 data URL），主进程读取并校验 */
export interface AtlasAssetsPayload {
  document: AtlasDocument;
  imageDataUrl: string;
  loadedFrom: string;
  errors: string[];
  warnings: string[];
}

export interface AgentApi {
  /**
   * 发起一次聊天请求并订阅流式事件；返回取消函数。
   * 实际实现通过 IPC invoke 启动，再由主进程逐条推送事件。
   */
  chat(request: ChatRequest, onEvent: (event: AgentStreamEvent) => void): () => void;
  cancelChat(streamId: string): void;
  invokePluginTool(request: InvokeToolRequest): Promise<PluginResult>;
  getPlugins(): Promise<PluginSummary[]>;
  setPluginEnabled(pluginId: string, enabled: boolean): Promise<boolean>;
  getPluginSettings(pluginId: string): Promise<Record<string, unknown>>;
  savePluginSettings(pluginId: string, values: Record<string, unknown>): Promise<boolean>;
  getSessions(): Promise<SessionMeta[]>;
  createSession(title?: string): Promise<SessionMeta>;
  deleteSession(sessionId: string): Promise<boolean>;
  getSession(sessionId: string): Promise<ChatSession | null>;
  confirm(requestId: string, decision: ConfirmDecision): Promise<boolean>;
  /** 订阅主进程广播的确认请求（对话内工具确认与直接调用工具确认共用） */
  onConfirmRequest(listener: (request: ConfirmRequest) => void): () => void;
  /** 订阅确认请求已处理广播（任一窗口确认/拒绝后，其余窗口关闭同一确认弹窗） */
  onConfirmResolved(listener: (requestId: string) => void): () => void;
  getTrace(sessionId: string): Promise<SessionEvent[]>;
  reloadPerformanceConfig(): Promise<PerformanceConfigReloadResult>;
  /** 获取当前生效的演出配置（候选池、台词模板、调优参数） */
  getPerformanceConfig(): Promise<PerformanceConfigPayload>;
  /** 订阅演出配置重载广播（设置页「重载演出配置」或托盘菜单触发） */
  onPerformanceConfig(listener: (payload: PerformanceConfigPayload) => void): () => void;
  /** 获取编辑器导出的图集资源；未导出或校验失败返回 null（回退程序化占位角色） */
  getAtlasAssets(): Promise<AtlasAssetsPayload | null>;
  /**
   * 获取角色模型包（model.json + textures/*）。
   * 各候选目录均未找到模型包返回 null；找到但校验/读取失败返回 status:'invalid'（宠物窗回退图集/占位角色）。
   */
  getCharacterModel(): Promise<CharacterModelPayload | null>;
  /** 清除模型缓存并重读，随后向所有窗口广播 character:model-updated */
  reloadCharacterModel(): Promise<CharacterModelPayload | null>;
  /** 订阅角色模型重载广播（宠物窗据此重新拉取模型） */
  onCharacterModelUpdated(listener: () => void): () => void;
  /** 订阅定时任务触发的自动对话请求（对话窗据此发送 prompt） */
  onRunPrompt(listener: (payload: ScheduleFiredPayload) => void): () => void;
}

export interface MemoryApi {
  list(category?: MemoryCategory): Promise<MemoryEntry[]>;
  save(input: MemorySaveInput): Promise<MemoryEntry>;
  forget(memoryId: string): Promise<boolean>;
  clear(): Promise<number>;
  getBond(): Promise<BondState | null>;
  saveBond(bond: BondState): Promise<BondState>;
}

export interface SettingsApi {
  get(): Promise<SettingsSnapshot>;
  save(request: SaveSettingsRequest): Promise<SettingsSnapshot>;
}

export interface FsApi {
  pickDirectory(): Promise<string | null>;
  /** 一键放开授权的候选目录（Windows 为可用盘符根目录，其他平台为用户主目录） */
  getQuickAuthorizeDirs(): Promise<string[]>;
  listDirectory(path: string): Promise<{ entries: FileMeta[]; total: number; truncated: boolean }>;
  searchFiles(filter: FileSearchFilter & { root?: string }): Promise<FileSearchData>;
  openFile(path: string): Promise<OpenPathData>;
  openFolder(path: string): Promise<OpenPathData>;
}

export interface PetApi {
  onStateChange(callback: (payload: PetStateChangePayload) => void): () => void;
  onMoodChange(callback: (mood: MoodState) => void): () => void;
  /** 订阅主进程广播的全部 Agent 流式事件（宠物窗用于阶段信号/气泡/结果联动，不区分发起窗口） */
  onAgentEvent(callback: (event: AgentStreamEvent) => void): () => void;
  /** 订阅关系熟悉度变化（设置页修改恋爱开关或交互加分后主进程广播） */
  onBondChange(callback: (bond: BondState) => void): () => void;
  /** 订阅设置更新（设置页保存后主进程广播脱敏设置，用于即时调整气泡/缩放/语音等） */
  onSettingsUpdated(callback: (settings: AppSettingsWithoutSecrets) => void): () => void;
  setAlwaysOnTop(value: boolean): Promise<boolean>;
  /** 鼠标穿透：透明区域不拦截桌面点击 */
  setMousePassthrough(ignore: boolean): void;
  /** 按屏幕像素增量移动宠物窗口（拖拽角色时由渲染进程连续调用） */
  moveBy(dx: number, dy: number): void;
  openSettings(): void;
  hideWindow(): void;
  showWindow(): void;
  minimizeWindow(): void;
  /** 宠物窗运行时渲染出的情绪回传主进程（用于广播与状态同步） */
  reportMood(mood: MoodState): void;
  /** 显示/隐藏对话窗口（宠物窗工具栏调用） */
  toggleChat(): void;
  /** 显示并聚焦对话窗口（宠物窗语音/交互后拉起） */
  showChat(): void;
  /** 拉起对话窗并触发一次语音输入（开始/结束录音），宠物窗麦克风按钮使用 */
  triggerVoice(): void;
  /** 订阅全局语音快捷键或宠物窗触发的语音输入事件（对话窗使用） */
  onVoiceHotkey(callback: () => void): () => void;
  /** 订阅定时提醒广播（宠物窗据此展示气泡并朗读） */
  onReminder(listener: (payload: ScheduleFiredPayload) => void): () => void;
}

/** Preload 通过 contextBridge 暴露给渲染进程的白名单 API：window.deskBuddy */
export interface DesktopApi {
  platform: string;
  versions: {
    electron: string;
    chrome: string;
    node: string;
  };
  agent: AgentApi;
  memory: MemoryApi;
  settings: SettingsApi;
  fs: FsApi;
  pet: PetApi;
  speech: SpeechApi;
  schedule: ScheduleApi;
  mcp: McpApi;
}
